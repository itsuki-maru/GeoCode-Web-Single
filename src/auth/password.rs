//! 設定変更のためのパスワード照合を同時実行数と期限で制限する。
use crate::error::AppError;
use std::sync::{Arc, LazyLock};
use tokio::{sync::Semaphore, time::Instant};

static CHECK_SLOTS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| {
    let processors = std::thread::available_parallelism().map_or(1, usize::from);
    Arc::new(Semaphore::new(processors))
});

pub(crate) async fn verify_current_password(
    deadline: Instant,
    password: String,
    hash: String,
) -> Result<bool, AppError> {
    run_check(deadline, CHECK_SLOTS.clone(), move || {
        bcrypt::verify(password, &hash).map_err(|_| AppError::InternalServerError)
    })
    .await
}

async fn run_check(
    deadline: Instant,
    slots: Arc<Semaphore>,
    check: impl FnOnce() -> Result<bool, AppError> + Send + 'static,
) -> Result<bool, AppError> {
    // 待機時間も呼び出し元で計測する。タイムアウト時も実行中の計算が終わるまで枠を保持する。
    let permit = slots
        .acquire_owned()
        .await
        .map_err(|_| AppError::InternalServerError)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        if Instant::now() >= deadline {
            return Err(AppError::InternalServerError);
        }
        check()
    })
    .await
    .map_err(|_| AppError::InternalServerError)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::{
        sync::oneshot,
        time::{advance, timeout_at},
    };

    const LIMIT: Duration = Duration::from_secs(20);

    // 期限切れになっても、開始済みの照合が枠を占有している間は次の計算を開始しない。
    #[tokio::test(start_paused = true)]
    async fn expired_waiter_never_runs_and_running_job_keeps_its_slot() {
        let slots = Arc::new(Semaphore::new(1));
        let (started, ready) = oneshot::channel();
        let (release, hold) = oneshot::channel();
        let deadline = Instant::now() + LIMIT;
        let first = tokio::spawn(timeout_at(
            deadline,
            run_check(deadline, slots.clone(), move || {
                started.send(()).unwrap();
                let _ = hold.blocking_recv();
                Ok(true)
            }),
        ));
        ready.await.unwrap();
        advance(LIMIT).await;
        assert!(first.await.unwrap().is_err());
        assert_eq!(slots.available_permits(), 0);

        // 元の照合が終了するまでは、別の利用者の要求もこの枠は使えない。
        let next_deadline = Instant::now() + LIMIT;
        let second = tokio::spawn(timeout_at(
            next_deadline,
            run_check(next_deadline, slots.clone(), || Ok(true)),
        ));
        tokio::task::yield_now().await;
        advance(LIMIT).await;
        assert!(second.await.unwrap().is_err());
        release.send(()).unwrap();
        let _permit = slots.acquire().await.unwrap();
    }

    // 待機中に期限を過ぎた計算は実行しない。
    #[test]
    fn queued_check_skips_computation_after_deadline() {
        // 先に別の同期処理でワーカーを占有し、照合をキューで期限切れにする。
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .start_paused(true)
            .max_blocking_threads(1)
            .build()
            .unwrap()
            .block_on(async {
                let slots = Arc::new(Semaphore::new(1));
                let (started, ready) = oneshot::channel();
                let (release, hold) = oneshot::channel();
                let blocker = tokio::task::spawn_blocking(move || {
                    started.send(()).unwrap();
                    let _ = hold.blocking_recv();
                });
                ready.await.unwrap();
                let (ran, observed) = oneshot::channel();
                let deadline = Instant::now() + LIMIT;
                let queued = tokio::spawn(timeout_at(
                    deadline,
                    run_check(deadline, slots.clone(), move || {
                        let _ = ran.send(());
                        Ok(true)
                    }),
                ));
                tokio::task::yield_now().await;
                advance(LIMIT).await;
                assert!(queued.await.unwrap().is_err());
                release.send(()).unwrap();
                blocker.await.unwrap();
                assert!(observed.await.is_err());
                let _permit = slots.acquire().await.unwrap();
            });
    }

    // 正常終了時もエラー時も実行枠を戻す。
    #[tokio::test]
    async fn slot_is_returned_on_success_and_error() {
        let slots = Arc::new(Semaphore::new(1));
        let deadline = Instant::now() + LIMIT;
        for value in [true, false] {
            assert_eq!(
                run_check(deadline, slots.clone(), move || Ok(value))
                    .await
                    .unwrap(),
                value
            );
            assert_eq!(slots.available_permits(), 1);
        }
        let failed = run_check(deadline, slots.clone(), || {
            Err(AppError::InternalServerError)
        });
        assert!(failed.await.is_err());
        assert_eq!(slots.available_permits(), 1);
    }
}
