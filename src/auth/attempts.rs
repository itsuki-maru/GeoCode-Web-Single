//! 失敗回数は操作者ごとに全ワーカーで共有する。未ログインの試行は設定変更に影響させない。
use super::keyed_hash;
use crate::error::AppError;
use futures_util::future::BoxFuture;
use sqlx::{Sqlite, SqliteConnection, SqlitePool, Transaction};
use std::time::Duration;
use tokio::time::Instant;
use uuid::Uuid;

const LIMIT: i32 = 5;
const WINDOW_SECONDS: i32 = 600;
// 端末での操作を終えた後のサーバー内照合のみ。結果確定まで余裕を持たせる。
const VERIFICATION_TIMEOUT: Duration = Duration::from_secs(20);
const LEASE_SECONDS: i32 = 30;

#[derive(Clone, Copy)]
pub(crate) enum Scope {
    TotpLogin,
    Reauth,
}

struct Bucket {
    scope: &'static str,
    subject: Vec<u8>,
}

/// 書き込み権を先に確保する。短時間のTOTP検証ではこのまま同じ接続を使う。
pub(crate) struct Attempt {
    bucket: Bucket,
    tx: Transaction<'static, Sqlite>,
    window: i64,
    deadline: Option<i64>,
}

struct Reservation {
    bucket: Bucket,
    window: i64,
    id: Uuid,
}

fn stale() -> AppError {
    AppError::Unauthorized("Unauthorized".into())
}

// 読み取り後の書き込み昇格を避け、枠の確認と更新を同じトランザクションで行う。
async fn transaction(pool: &SqlitePool) -> Result<Transaction<'static, Sqlite>, AppError> {
    Ok(pool.begin_with("BEGIN IMMEDIATE").await?)
}

impl Scope {
    fn bucket(self, actor: &str) -> Bucket {
        Bucket {
            scope: match self {
                Self::TotpLogin => "totp-login",
                Self::Reauth => "reauth",
            },
            subject: keyed_hash("passkey-limits", actor.as_bytes()),
        }
    }

    /// 確認だけでは新しい時間枠を開始しない。
    pub(crate) async fn check(self, pool: &SqlitePool, actor: &str) -> Result<(), AppError> {
        let bucket = self.bucket(actor);
        let mut tx = transaction(pool).await?;
        if bucket.current_window(&mut tx).await?.is_some() {
            bucket.check_capacity(&mut tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn begin(self, pool: &SqlitePool, actor: &str) -> Result<Attempt, AppError> {
        let bucket = self.bucket(actor);
        let mut tx = transaction(pool).await?;
        let changed = sqlx::query(
            "INSERT INTO passkey_rate_limit AS r(scope,subject_hash,attempt_count)
             VALUES($1,$2,0)
             ON CONFLICT(scope,subject_hash) DO UPDATE SET
                window_started_at=unixepoch(), attempt_count=0, pending_count=0
             WHERE r.window_started_at <= unixepoch()-$3",
        )
        .bind(bucket.scope)
        .bind(&bucket.subject)
        .bind(WINDOW_SECONDS)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if changed == 1 {
            sqlx::query("DELETE FROM auth_attempt_reservation WHERE scope=$1 AND subject_hash=$2")
                .bind(bucket.scope)
                .bind(&bucket.subject)
                .execute(&mut *tx)
                .await?;
        } else {
            bucket.check_capacity(&mut tx).await?;
        }
        let window = sqlx::query_scalar(
            "UPDATE passkey_rate_limit SET pending_count=pending_count+1
             WHERE scope=$1 AND subject_hash=$2 RETURNING window_started_at",
        )
        .bind(bucket.scope)
        .bind(&bucket.subject)
        .fetch_one(&mut *tx)
        .await?;
        Ok(Attempt {
            bucket,
            tx,
            window,
            deadline: None,
        })
    }

    /// bcryptや署名検証中は書き込み権・DB接続を保持しない。
    pub(crate) async fn verify<T: Send + 'static, F>(
        self,
        pool: &SqlitePool,
        actor: &str,
        verification: impl FnOnce(Instant) -> F + Send + 'static,
    ) -> Result<Option<T>, AppError>
    where
        F: Future<Output = Result<Option<T>, AppError>> + Send + 'static,
    {
        self.verify_then(pool, actor, verification, |_, value| {
            Box::pin(async move { Ok(Some(value)) })
        })
        .await
    }

    /// 通信が途切れても照合済みの誤入力を記録する。予約失効後は後続の操作へ進めない。
    pub(crate) async fn verify_then<T: Send + 'static, F>(
        self,
        pool: &SqlitePool,
        actor: &str,
        verification: impl FnOnce(Instant) -> F + Send + 'static,
        on_verified: impl for<'a> FnOnce(
            &'a mut SqliteConnection,
            T,
        ) -> BoxFuture<'a, Result<Option<T>, AppError>>
        + Send
        + 'static,
    ) -> Result<Option<T>, AppError>
    where
        F: Future<Output = Result<Option<T>, AppError>> + Send + 'static,
    {
        let attempt = self.begin(pool, actor).await?;
        let pool = pool.clone();
        tokio::spawn(async move {
            let reservation = attempt.release_for_verification().await?;
            // DB接続の解放後に、一度だけ期限を決める。実行枠の取得やキューの待ち時間も含む。
            let deadline = Instant::now() + VERIFICATION_TIMEOUT;
            let result = match tokio::time::timeout_at(deadline, verification(deadline)).await {
                // タイマーと遅延完了が同時に通知された場合も、期限切れの結果を採用しない。
                Ok(result) if Instant::now() < deadline => result,
                _ => Err(AppError::InternalServerError),
            };
            let mut attempt = reservation.resume(&pool).await?;
            let result = match result {
                Ok(Some(value)) => on_verified(attempt.db(), value).await,
                other => other,
            };
            match result {
                Ok(value) => attempt.finish(value).await,
                Err(error) => {
                    // 失敗試行に含めない。SQL障害で精算できない場合も期限で回収する。
                    attempt.finish(Some(())).await?;
                    Err(error)
                },
            }
        })
        .await
        .map_err(|_| AppError::InternalServerError)?
    }
}

impl Bucket {
    async fn current_window(&self, db: &mut SqliteConnection) -> Result<Option<i64>, AppError> {
        Ok(sqlx::query_scalar(
            "SELECT window_started_at FROM passkey_rate_limit
             WHERE scope=$1 AND subject_hash=$2",
        )
        .bind(self.scope)
        .bind(&self.subject)
        .fetch_optional(db)
        .await?)
    }

    async fn check_capacity(&self, db: &mut SqliteConnection) -> Result<(), AppError> {
        reclaim_expired(db, Some(self)).await?;
        let retry: Option<i32> = sqlx::query_scalar(
            "SELECT CASE WHEN attempt_count >= $3 THEN
                MAX(1, $4 + window_started_at - unixepoch())
                ELSE 1 END
             FROM passkey_rate_limit WHERE scope=$1 AND subject_hash=$2
               AND attempt_count + pending_count >= $3
               AND window_started_at > unixepoch() - $4",
        )
        .bind(self.scope)
        .bind(&self.subject)
        .bind(LIMIT)
        .bind(WINDOW_SECONDS)
        .fetch_optional(db)
        .await?;
        match retry {
            Some(seconds) => Err(AppError::AuthRateLimited(seconds as u32)),
            None => Ok(()),
        }
    }
}

impl Attempt {
    pub(crate) fn db(&mut self) -> &mut SqliteConnection {
        &mut self.tx
    }

    async fn release_for_verification(mut self) -> Result<Reservation, AppError> {
        let id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO auth_attempt_reservation(id,scope,subject_hash,window_started_at,expires_at)
             VALUES ($1,$2,$3,$4,unixepoch()+$5)",
        )
        .bind(id.to_string())
        .bind(self.bucket.scope)
        .bind(&self.bucket.subject)
        .bind(self.window)
        .bind(LEASE_SECONDS)
        .execute(&mut *self.tx)
        .await?;
        self.tx.commit().await?;
        Ok(Reservation {
            bucket: self.bucket,
            window: self.window,
            id,
        })
    }

    /// None は誤入力または使用済みコード。429の場合も記録を確定してから返す。
    pub(crate) async fn finish<T>(mut self, value: Option<T>) -> Result<Option<T>, AppError> {
        let (failures, remaining): (i32, i32) = sqlx::query_as(
            "UPDATE passkey_rate_limit
             SET pending_count=pending_count-1, attempt_count=attempt_count+$4
             WHERE scope=$1 AND subject_hash=$2 AND window_started_at=$3 AND pending_count>0
               AND window_started_at > unixepoch()-$5
               AND ($6 IS NULL OR $6 > unixepoch())
             RETURNING attempt_count, MAX(1, $5 + window_started_at - unixepoch())",
        )
        .bind(self.bucket.scope)
        .bind(&self.bucket.subject)
        .bind(self.window)
        .bind(i32::from(value.is_none()))
        .bind(WINDOW_SECONDS)
        .bind(self.deadline)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or_else(stale)?;
        self.tx.commit().await?;
        if value.is_none() && failures >= LIMIT {
            return Err(AppError::AuthRateLimited(remaining as u32));
        }
        Ok(value)
    }
}

impl Reservation {
    async fn resume(self, pool: &SqlitePool) -> Result<Attempt, AppError> {
        let mut tx = transaction(pool).await?;
        if self.bucket.current_window(&mut tx).await? != Some(self.window) {
            return Err(stale());
        }
        let deadline = sqlx::query_scalar(
            "DELETE FROM auth_attempt_reservation
             WHERE id=$1 AND scope=$2 AND subject_hash=$3 AND window_started_at=$4
               AND expires_at>unixepoch() RETURNING expires_at",
        )
        .bind(self.id.to_string())
        .bind(self.bucket.scope)
        .bind(&self.bucket.subject)
        .bind(self.window)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(stale)?;
        Ok(Attempt {
            bucket: self.bucket,
            tx,
            window: self.window,
            deadline: Some(deadline),
        })
    }
}

/// 期限切れの予約を削除し、同じ時間枠で実際に削除した分だけを返す。
/// 呼び出し元が確保した書き込み権を精算が済むまで保持する。
async fn reclaim_expired(
    db: &mut SqliteConnection,
    bucket: Option<&Bucket>,
) -> Result<(), AppError> {
    let removed: Vec<(String, Vec<u8>, i64)> = sqlx::query_as(
        "DELETE FROM auth_attempt_reservation WHERE id IN (
             SELECT id FROM auth_attempt_reservation
             WHERE expires_at <= unixepoch()
               AND ($1 IS NULL OR (scope=$1 AND subject_hash=$2))
             ORDER BY expires_at LIMIT 1000
         ) RETURNING scope, subject_hash, window_started_at",
    )
    .bind(bucket.map(|b| b.scope))
    .bind(bucket.map(|b| &b.subject))
    .fetch_all(&mut *db)
    .await?;
    for (scope, subject, window) in removed {
        sqlx::query(
            "UPDATE passkey_rate_limit SET pending_count=pending_count-1
             WHERE scope=$1 AND subject_hash=$2 AND window_started_at=$3",
        )
        .bind(scope)
        .bind(subject)
        .bind(window)
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}

pub(crate) async fn cleanup(pool: &SqlitePool) -> Result<(), AppError> {
    let mut tx = transaction(pool).await?;
    reclaim_expired(&mut tx, None).await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // 実際に複数接続で競合させるため、テストごとに独立した一時ファイルを使う。
    async fn test_pool() -> (tempfile::TempDir, SqlitePool) {
        crate::auth::tests::initialize_test_config();
        let dir = tempfile::tempdir().unwrap();
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(dir.path().join("attempts.sqlite"))
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal);
        let pool = SqlitePool::connect_with(options).await.unwrap();
        crate::db::run_migrations(&pool).await.unwrap();
        (dir, pool)
    }

    async fn counts(pool: &SqlitePool, actor: &str) -> (i32, i32, i64) {
        sqlx::query_as(
            "SELECT attempt_count,pending_count,(SELECT count(*) FROM auth_attempt_reservation
                WHERE scope=r.scope AND subject_hash=r.subject_hash)
             FROM passkey_rate_limit r WHERE scope='reauth' AND subject_hash=$1",
        )
        .bind(Scope::Reauth.bucket(actor).subject)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn reserve(pool: &SqlitePool, actor: &str) -> Reservation {
        Scope::Reauth
            .begin(pool, actor)
            .await
            .unwrap()
            .release_for_verification()
            .await
            .unwrap()
    }

    async fn expire(pool: &SqlitePool, id: Uuid) {
        sqlx::query("UPDATE auth_attempt_reservation SET expires_at=unixepoch()-1 WHERE id=$1")
            .bind(id.to_string())
            .execute(pool)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn abandoned_reservations_are_reclaimed_once_without_touching_other_work() {
        let (_dir, pool) = test_pool().await;
        let actor = "本人";
        let other = "別の利用者";
        let _live = reserve(&pool, other).await;
        let active = reserve(&pool, actor).await;
        let expired = reserve(&pool, actor).await;
        let abandoned = reserve(&pool, actor).await;
        expire(&pool, expired.id).await;
        expire(&pool, abandoned.id).await;
        let (a, b, c) = tokio::join!(cleanup(&pool), cleanup(&pool), async {
            active.resume(&pool).await?.finish(None::<()>).await
        });
        a.unwrap();
        b.unwrap();
        c.unwrap();
        assert!(matches!(
            expired.resume(&pool).await,
            Err(AppError::Unauthorized(_))
        ));
        cleanup(&pool).await.unwrap();
        assert_eq!(counts(&pool, actor).await, (1, 0, 0));
        assert_eq!(counts(&pool, other).await, (0, 1, 1));
        pool.close().await;
    }

    #[tokio::test]
    async fn capacity_recovers_on_check_and_admission_without_a_cleanup_worker() {
        let (_dir, pool) = test_pool().await;
        let actor = "本人";
        for _ in 0..4 {
            Scope::Reauth
                .begin(&pool, actor)
                .await
                .unwrap()
                .finish(None::<()>)
                .await
                .unwrap();
        }
        let last = reserve(&pool, actor).await;
        assert!(matches!(
            Scope::Reauth.check(&pool, actor).await,
            Err(AppError::AuthRateLimited(1))
        ));
        Scope::TotpLogin.check(&pool, actor).await.unwrap();
        expire(&pool, last.id).await;
        Scope::Reauth.check(&pool, actor).await.unwrap();
        assert_eq!(counts(&pool, actor).await, (4, 0, 0));
        let last = reserve(&pool, actor).await;
        expire(&pool, last.id).await;
        assert!(last.resume(&pool).await.is_err());
        let trial = Scope::Reauth.begin(&pool, actor).await.unwrap();
        assert!(matches!(
            trial.finish(None::<()>).await,
            Err(AppError::AuthRateLimited(2..=600))
        ));
        assert_eq!(counts(&pool, actor).await, (5, 0, 0));
        assert!(matches!(
            Scope::Reauth.check(&pool, actor).await,
            Err(AppError::AuthRateLimited(2..=600))
        ));
        pool.close().await;
    }

    #[tokio::test]
    async fn cancelling_a_request_does_not_undo_its_in_flight_result() {
        let (_dir, pool) = test_pool().await;
        let actor = "本人";
        let (started, ready) = tokio::sync::oneshot::channel();
        let (finish, wait) = tokio::sync::oneshot::channel();
        let db = pool.clone();
        let caller = tokio::spawn(async move {
            Scope::Reauth
                .verify(&db, actor, move |_| async move {
                    started.send(()).unwrap();
                    wait.await.unwrap();
                    Ok(None::<()>)
                })
                .await
        });
        ready.await.unwrap();
        caller.abort();
        let _ = caller.await;
        finish.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while counts(&pool, actor).await != (1, 0, 0) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let error = Scope::Reauth
            .verify::<(), _>(&pool, actor, |_| async { Err(AppError::BadRequest) })
            .await;
        assert!(matches!(error, Err(AppError::BadRequest)));
        assert_eq!(counts(&pool, actor).await, (1, 0, 0));
        let short = Scope::Reauth.begin(&pool, actor).await.unwrap();
        drop(short);
        assert_eq!(counts(&pool, actor).await, (1, 0, 0));
        pool.close().await;
    }

    #[tokio::test]
    async fn late_verification_cannot_commit_or_count_as_a_failure() {
        let (_dir, pool) = test_pool().await;
        // DB操作中には時計を進めず、検証中の20秒のみ省略する。
        struct ResumeClock;
        impl Drop for ResumeClock {
            fn drop(&mut self) {
                tokio::time::resume();
            }
        }
        let actor = "本人";
        let result = Scope::Reauth
            .verify_then(
                &pool,
                actor,
                |_| async {
                    tokio::time::pause();
                    let _resume = ResumeClock;
                    tokio::time::advance(VERIFICATION_TIMEOUT).await;
                    Ok(Some(()))
                },
                |_, ()| Box::pin(async { Ok(Some(())) }),
            )
            .await;
        assert!(matches!(result, Err(AppError::InternalServerError)));
        assert_eq!(counts(&pool, actor).await, (0, 0, 0));
        pool.close().await;
    }

    #[tokio::test]
    async fn concurrent_password_checks_share_one_limit_across_connections() {
        let (_dir, pool) = test_pool().await;
        let actor = "本人";
        let hash = bcrypt::hash("test-only-password", bcrypt::DEFAULT_COST).unwrap();
        let results = futures_util::future::join_all((0..LIMIT).map(|_| {
            let hash = hash.clone();
            Scope::Reauth.verify(&pool, actor, move |deadline| async move {
                let valid =
                    crate::auth::password::verify_current_password(deadline, "wrong".into(), hash)
                        .await?;
                Ok(valid.then_some(()))
            })
        }))
        .await;
        assert_eq!(results.iter().filter(|r| matches!(r, Ok(None))).count(), 4);
        assert_eq!(
            results
                .iter()
                .filter(|r| matches!(r, Err(AppError::AuthRateLimited(2..=600))))
                .count(),
            1
        );
        assert_eq!(counts(&pool, actor).await, (LIMIT, 0, 0));
        pool.close().await;
    }

    #[tokio::test]
    async fn expiry_during_settlement_rolls_back_the_whole_transaction() {
        let (_dir, pool) = test_pool().await;
        let actor = "本人";
        let reservation = reserve(&pool, actor).await;
        let id = reservation.id;
        let mut attempt = reservation.resume(&pool).await.unwrap();
        sqlx::query("UPDATE passkey_rate_limit SET attempt_count=3")
            .execute(attempt.db())
            .await
            .unwrap();
        attempt.deadline = Some(0);
        assert!(matches!(
            attempt.finish(Some(())).await,
            Err(AppError::Unauthorized(_))
        ));
        assert_eq!(counts(&pool, actor).await, (0, 1, 1));
        expire(&pool, id).await;
        cleanup(&pool).await.unwrap();
        assert_eq!(counts(&pool, actor).await, (0, 0, 0));
        pool.close().await;
    }

    #[tokio::test]
    async fn legacy_attempts_stay_reserved_until_the_original_window_ends() {
        let (_dir, pool) = test_pool().await;
        let actor = "本人";
        sqlx::query(
            "INSERT INTO passkey_rate_limit(scope,subject_hash,attempt_count,pending_count)
                     VALUES ('reauth',$1,4,1)",
        )
        .bind(Scope::Reauth.bucket(actor).subject)
        .execute(&pool)
        .await
        .unwrap();
        cleanup(&pool).await.unwrap();
        assert!(matches!(
            Scope::Reauth.begin(&pool, actor).await,
            Err(AppError::AuthRateLimited(1))
        ));
        assert_eq!(counts(&pool, actor).await, (4, 1, 0));
        sqlx::query("UPDATE passkey_rate_limit SET window_started_at=unixepoch()-600")
            .execute(&pool)
            .await
            .unwrap();
        Scope::Reauth
            .begin(&pool, actor)
            .await
            .unwrap()
            .finish(Some(()))
            .await
            .unwrap();
        assert_eq!(counts(&pool, actor).await, (0, 0, 0));
        pool.close().await;
    }

    #[tokio::test]
    async fn pending_attempts_count_towards_capacity_but_not_failures() {
        let (_dir, pool) = test_pool().await;
        let scope = Scope::Reauth;
        let actor = "本人";
        for _ in 0..LIMIT - 1 {
            let result = scope
                .verify(&pool, actor, |_| async { Ok(None::<()>) })
                .await;
            assert!(matches!(result, Ok(None)));
        }
        let db = pool.clone();
        scope
            .verify(&pool, actor, move |_| async move {
                // 5件目の照合中は新たな照合を開始できない。
                let blocked = scope
                    .verify::<(), _>(&db, actor, |_| async { panic!("unexpected verification") })
                    .await;
                assert!(matches!(blocked, Err(AppError::AuthRateLimited(1))));
                Ok(Some(()))
            })
            .await
            .unwrap();
        scope.check(&pool, actor).await.unwrap();
        let counts: (i32, i32) = sqlx::query_as(
            "SELECT attempt_count, pending_count FROM passkey_rate_limit WHERE scope='reauth'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(counts, (LIMIT - 1, 0));
        pool.close().await;
    }

    #[tokio::test]
    async fn delayed_completion_does_not_modify_a_new_window() {
        let (_dir, pool) = test_pool().await;
        let scope = Scope::TotpLogin;
        let actor = "本人";
        let db = pool.clone();
        let result = scope
            .verify(&pool, actor, move |_| async move {
                sqlx::query("UPDATE passkey_rate_limit SET window_started_at=unixepoch()-600")
                    .execute(&db)
                    .await?;
                scope
                    .verify(&db, actor, |_| async { Ok(None::<()>) })
                    .await?;
                Ok(Some(()))
            })
            .await;
        assert!(matches!(result, Err(AppError::Unauthorized(_))));
        let counts: (i32, i32) = sqlx::query_as(
            "SELECT attempt_count, pending_count FROM passkey_rate_limit WHERE scope='totp-login'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(counts, (1, 0));
        pool.close().await;
    }
}
