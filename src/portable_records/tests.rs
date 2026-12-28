use super::*;
use serde_json::json;
use std::{
    fs,
    io::{Read, Write},
};

async fn database() -> (SqlitePool, String) {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    seed_database(pool).await
}

async fn disk_database(path: &FsPath) -> (SqlitePool, String) {
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    seed_database(pool).await
}

async fn seed_database(pool: SqlitePool) -> (SqlitePool, String) {
    crate::db::run_migrations(&pool).await.unwrap();
    let id =
        crate::db::create_user_with_master_layer(&pool, "fielduser", "not-an-actual-secret", false)
            .await
            .unwrap()
            .id;
    (pool, id)
}

fn request(id: Uuid, bytes: &[u8]) -> ImportRequest {
    let mut headers = HeaderMap::new();
    headers.insert("idempotency-key", id.to_string().parse().unwrap());
    ImportRequest::portable(&headers, Sha256::digest(bytes).into()).unwrap()
}

fn input(bytes: &[u8]) -> File {
    let mut file = tempfile::tempfile().unwrap();
    file.write_all(bytes).unwrap();
    file
}

fn png() -> Vec<u8> {
    let mut image = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(30, 30)
        .write_to(&mut image, image::ImageFormat::Png)
        .unwrap();
    image.into_inner()
}

async fn attachment(
    pool: &SqlitePool,
    user: &str,
    root: &FsPath,
    ext: &str,
    bytes: &[u8],
) -> String {
    let name = format!("{}.{ext}", Uuid::new_v4());
    let dir = root.join(&name[..5]);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(&name), bytes).unwrap();
    sqlx::query("INSERT INTO image_model (id,user_id,filename,uuid_filename,create_at) VALUES ($1,$2,$3,$4,CURRENT_TIMESTAMP)")
        .bind(Uuid::new_v4().to_string()).bind(user).bind(format!("観測.{ext}")).bind(&name)
        .execute(pool).await.unwrap();
    name
}

const PDF: &[u8] = b"%PDF-1.7\nexample";

#[tokio::test]
async fn records_cross_two_databases_with_new_ids_and_no_foreign_media() {
    let (pool, user) = database().await;
    let other = crate::db::create_user_with_master_layer(&pool, "another", "dummy", false)
        .await
        .unwrap()
        .id;
    let source = tempfile::tempdir().unwrap();
    let photo = attachment(&pool, &user, source.path(), "png", &png()).await;
    let pdf = attachment(&pool, &user, source.path(), "pdf", PDF).await;
    let foreign = attachment(&pool, &other, source.path(), "pdf", b"%PDF-FOREIGN").await;
    let deleted = attachment(&pool, &user, source.path(), "pdf", b"removed").await;
    fs::remove_file(source.path().join(&deleted[..5]).join(&deleted)).unwrap();
    let icon = Uuid::new_v4().to_string();
    let icon_name = format!("{}.png", Uuid::new_v4());
    fs::create_dir(source.path().join("marker-icons")).unwrap();
    fs::write(source.path().join("marker-icons").join(&icon_name), png()).unwrap();
    sqlx::query("INSERT INTO marker_icon_model (id,user_id,filename,uuid_filename,create_at) VALUES ($1,$2,'icon.png',$3,CURRENT_TIMESTAMP)")
        .bind(&icon).bind(&user).bind(&icon_name).execute(&pool).await.unwrap();
    let now = Utc::now();
    let url = format!("/static/images/{photo}");
    let text = format!(
        "[資料](/static/images/{pdf}) [他人](/static/images/{foreign}) [削除](/static/images/{deleted}) ![外部](https://example.invalid/static/images/{photo})\n\n"
    );
    let answer = format!("![写真]({url})");
    let schema = json!({"fields":[]});
    let data: TransferPackage = serde_json::from_value(json!({
        "format":"geocode-web","version":3,"image_policy":"references_only","exported_at":now,
        "layers":[{"key":"l1","layer_name":"調査","is_master":false,"created_at":now,"updated_at":now}],
        "markers":[{"key":"m1","layer_key":"l1","marker_name":"地点","latitude":35.4,"longitude":139.1,
            "detail":format!("{text}{answer}"),"created_at":now,"updated_at":now,
            "body_parts":[{"type":"text","text":text},{"type":"answer","key":"a1"}]}],
        "shapes":[{"key":"g1","layer_key":"l1","shape_type":"polyline","name":"経路",
            "geojson":{"type":"Feature","geometry":{"type":"LineString","coordinates":[[139,35],[140,36]]},"properties":{"memo":answer}},
            "created_at":now,"updated_at":now}],
        "common_forms":[{"key":"f1","version":2,"deleted":false,"form_title":"観測","form_description":"",
            "form_schema":schema,"revisions":[{"version":1,"form_schema":schema},{"version":2,"form_schema":schema}],
            "created_at":now,"updated_at":now}],
        "form_configs":[],
        "submissions":[{"key":"a1","target":{"type":"marker","key":"m1"},
            "submitted_values":{"photo":{"url":url,"filename":"現場.png","content_type":"image/png"}},
            "rendered_markdown":answer,"source_form":{"form_key":"f1","version":1},"created_at":now,"source_order":1}]
    })).unwrap();
    let mut tx = pool.begin().await.unwrap();
    v3::insert_records(
        &mut tx,
        &user,
        &data,
        &HashMap::from([("l1".into(), icon.clone())]),
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let layer: String = sqlx::query_scalar("SELECT id FROM layer_model WHERE layer_name='調査'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(matches!(
        export(&pool, &other, &layer, source.path()).await,
        Err(AppError::NotFound)
    ));
    let (mut pack, skipped) = export(&pool, &user, &layer, source.path()).await.unwrap();
    assert_eq!(skipped, 3);
    let mut bytes = vec![];
    pack.read_to_end(&mut bytes).unwrap();
    for excluded in [
        &user,
        &other,
        &layer,
        &photo,
        &pdf,
        &icon,
        &icon_name,
        &foreign,
        &deleted,
        "example.invalid",
        "%PDF-FOREIGN",
        "not-an-actual-secret",
    ] {
        assert!(
            !String::from_utf8_lossy(&bytes).contains(excluded),
            "{excluded}"
        );
    }
    let mut previous = photo;
    for _ in 0..2 {
        let (target, owner) = database().await;
        let dest = tempfile::tempdir().unwrap();
        let path = dest.path().to_path_buf();
        let id = Uuid::new_v4();
        let mut broken = bytes.clone();
        broken[22] ^= 1;
        assert!(
            restore(
                &target,
                &owner,
                path.clone(),
                input(&broken),
                MIB,
                request(id, &broken)
            )
            .await
            .is_err()
        );
        assert!(archive::read(input(&bytes[..bytes.len() - 1]), MIB).is_err());
        assert!(matches!(
            archive::read(input(&bytes), 1),
            Err(AppError::PayloadTooLarge(_))
        ));
        // 意図的に検査値を作り直しても、添付実体の形式と本文の参照先を再検証する。
        for needle in [b"%PDF-".as_slice(), b"/static/images/".as_slice()] {
            let mut forged = bytes.clone();
            let pos = forged
                .windows(needle.len())
                .position(|v| v == needle)
                .unwrap();
            if needle == b"%PDF-" {
                forged[pos] = b'x';
            } else {
                let original = forged[pos + needle.len()..pos + needle.len() + 36].to_vec();
                let replacement = Uuid::new_v4().to_string();
                // すべての本文・回答だけを書き換え、対応表には元の名前を残す。
                let len = u32::from_le_bytes(forged[8..12].try_into().unwrap()) as usize;
                let records = &mut forged[16..16 + len];
                let offsets: Vec<_> = records
                    .windows(36)
                    .enumerate()
                    .filter_map(|(at, slice)| (slice == original.as_slice()).then_some(at))
                    .collect();
                assert!(!offsets.is_empty());
                for at in offsets {
                    records[at..at + 36].copy_from_slice(replacement.as_bytes());
                }
            }
            let end = forged.len() - 32;
            let digest = Sha256::digest(&forged[..end]);
            forged[end..].copy_from_slice(&digest);
            assert!(
                restore(
                    &target,
                    &owner,
                    path.clone(),
                    input(&forged),
                    MIB,
                    request(id, &forged)
                )
                .await
                .is_err()
            );
        }
        let count =
            || sqlx::query_scalar::<_, i64>("SELECT count(*) FROM image_model").fetch_one(&target);
        assert_eq!(count().await.unwrap(), 0);
        for limit in [MIB, 1] {
            restore(
                &target,
                &owner,
                path.clone(),
                input(&bytes),
                limit,
                request(id, &bytes),
            )
            .await
            .unwrap();
        }
        assert_eq!(count().await.unwrap(), 2);
        let revisions: i64 = sqlx::query_scalar("SELECT count(*) FROM common_form_revision_model")
            .fetch_one(&target)
            .await
            .unwrap();
        assert_eq!(revisions, 2);
        let current_pdf: String = sqlx::query_scalar(
            "SELECT uuid_filename FROM image_model WHERE user_id=$1 AND filename='観測.pdf'",
        )
        .bind(&owner)
        .fetch_one(&target)
        .await
        .unwrap();
        assert_eq!(
            fs::read(path.join(&current_pdf[..5]).join(&current_pdf)).unwrap(),
            PDF
        );
        let (marker, geo, stored, rendered, source_version, parts, answer_id): (String,String,String,String,i64,String,String) = sqlx::query_as(
            "SELECT m.detail,g.geojson,s.submitted_values,s.rendered_markdown,json_extract(s.source_form,'$.version'),m.form_body_parts,s.id
             FROM marker_info_model m JOIN shape_model g ON g.layer_id=m.layer_id JOIN marker_form_submission_model s ON s.marker_id=m.id"
        ).fetch_one(&target).await.unwrap();
        let current: String = sqlx::query_scalar(
            "SELECT uuid_filename FROM image_model WHERE user_id=$1 AND filename='観測.png'",
        )
        .bind(&owner)
        .fetch_one(&target)
        .await
        .unwrap();
        assert_ne!(previous, current);
        assert_eq!(source_version, 1);
        assert!(parts.contains(&answer_id));
        for field in [marker, geo, stored, rendered] {
            assert!(field.contains(&current));
        }
        assert_eq!(
            fs::read(path.join(&current[..5]).join(&current)).unwrap(),
            png()
        );
        assert!(
            path.join(&current[..5])
                .join("thumb")
                .join(&current)
                .is_file()
        );
        let current_icon: String = sqlx::query_scalar("SELECT i.uuid_filename FROM layer_model l JOIN marker_icon_model i ON i.id=l.marker_icon_id AND i.user_id=l.user_id WHERE l.user_id=$1")
            .bind(&owner).fetch_one(&target).await.unwrap();
        assert_eq!(
            fs::read(path.join("marker-icons").join(current_icon)).unwrap(),
            png()
        );
        let exported: String =
            sqlx::query_scalar("SELECT id FROM layer_model WHERE layer_name='調査'")
                .fetch_one(&target)
                .await
                .unwrap();
        let (mut next, _) = export(&target, &owner, &exported, &path).await.unwrap();
        let mut next_bytes = vec![];
        next.read_to_end(&mut next_bytes).unwrap();
        assert!(matches!(
            restore(
                &target,
                &owner,
                path,
                input(&next_bytes),
                MIB,
                request(id, &next_bytes)
            )
            .await,
            Err(AppError::IdempotencyConflict)
        ));
        bytes = next_bytes;
        previous = current;
    }
}

async fn interrupted_pdf(
    pool: &SqlitePool,
    root: &FsPath,
    committed_owner: Option<&str>,
) -> PathBuf {
    let entry = Entry {
        name: format!("{}.pdf", Uuid::new_v4()),
        filename: "example.pdf".into(),
        size: PDF.len() as u64,
        layers: vec![],
    };
    let mut bytes = input(PDF);
    use std::io::Seek;
    bytes.rewind().unwrap();
    let mut stage = storage::prepare(
        root,
        std::slice::from_ref(&entry),
        &mut bytes,
        storage::lock(pool, root).await.unwrap(),
    )
    .unwrap();
    let name = stage.names[&entry.name].clone();
    let file = root.join(&name[..5]).join(&name);
    stage.publish().unwrap();
    stage.pending();
    if let Some(owner) = committed_owner {
        sqlx::query("INSERT INTO image_model (id,user_id,filename,uuid_filename,create_at) VALUES ($1,$2,'example.pdf',$3,CURRENT_TIMESTAMP)")
                .bind(Uuid::new_v4().to_string()).bind(owner).bind(&name).execute(pool).await.unwrap();
    }
    file
}

async fn recover_interrupted(pool: &SqlitePool, root: &FsPath) {
    let lock = storage::lock(pool, root).await.unwrap();
    storage::recover(pool, root, &lock).await.unwrap();
}

#[tokio::test]
async fn interruption_recovery_checks_database_and_file_identity() {
    let temp = tempfile::tempdir().unwrap();
    let (pool, owner) = disk_database(&temp.path().join("app.sqlite")).await;
    let root = temp.path();
    for state in ["pending", "committed", "unrelated"] {
        let file = interrupted_pdf(
            &pool,
            root,
            (state == "committed").then_some(owner.as_str()),
        )
        .await;
        if state == "unrelated" {
            fs::remove_file(&file).unwrap();
            fs::write(&file, b"separate file").unwrap();
        }
        recover_interrupted(&pool, root).await;
        assert_eq!(file.is_file(), state != "pending");
    }
    pool.close().await;
}

#[tokio::test]
async fn switching_databases_never_unlinks_another_databases_media() {
    let temp = tempfile::tempdir().unwrap();
    let shared = temp.path().join("images");
    let (first, owner) = disk_database(&temp.path().join("first.sqlite")).await;
    let (second, _) = disk_database(&temp.path().join("second.sqlite")).await;
    let (unknown, _) = database().await;
    // COMMIT直後と直前の両方でプロセスが終了した状態。旧版の未識別の作業領域も混在。
    let committed = interrupted_pdf(&first, &shared, Some(&owner)).await;
    let pending = interrupted_pdf(&first, &shared, None).await;
    let unbound = interrupted_pdf(&unknown, &shared, None).await;
    let other = interrupted_pdf(&second, &shared, None).await;
    recover_interrupted(&unknown, &shared).await;
    assert!(pending.is_file() && other.is_file() && unbound.is_file());
    recover_interrupted(&second, &shared).await;
    assert!(!other.exists());
    assert!(pending.is_file() && unbound.is_file());
    assert_eq!(fs::read(&committed).unwrap(), PDF);
    recover_interrupted(&first, &shared).await;
    assert!(!pending.exists());
    assert!(unbound.is_file());
    assert_eq!(fs::read(&committed).unwrap(), PDF);
    first.close().await;
    second.close().await;
}

#[test]
fn only_canonical_names_are_valid() {
    let safe = format!("{}.png", Uuid::new_v4());
    assert!(extension(&safe).is_ok());
    for name in [
        format!("../{safe}"),
        format!("C:\\{safe}"),
        format!("{safe}:file"),
        format!("{safe}.html"),
    ] {
        assert!(extension(&name).is_err());
    }
}
