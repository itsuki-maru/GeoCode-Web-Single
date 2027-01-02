//! 描画コードの確認漏れを検出する。ここで作る指紋は描画世代へ使用しない。

use std::{
    collections::BTreeMap,
    env, fs,
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};

use proc_macro2::{Delimiter, Group, TokenStream, TokenTree};
use quote::ToTokens;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[path = "../../../build_support/render_execution.rs"]
#[allow(dead_code)]
mod execution;

const FORMAT: u32 = 2;
const WINDOWS: &str = "x86_64-pc-windows-msvc";
const LINUX: &str = "x86_64-unknown-linux-gnu";
const NORMALIZATION: &str = "syn-rust-tokens-without-doc-v1";
const RECORD: &str = "tests/fixtures/render-compatibility-review.json";
const GOLDEN: &str = "tests/fixtures/render-golden/manifest.json";
const FONT_ASSETS: &[&str] = &[
    "res/fonts/NotoSansCJKjp-Regular.otf",
    "res/fonts/manifest.json",
    "res/fonts/OFL.txt",
];

fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes.as_ref()))
}

/// 構文解析済みのトークンから説明属性を除く。文字列内のコメント記号は保持する。
fn without_docs(stream: TokenStream) -> TokenStream {
    let input: Vec<_> = stream.into_iter().collect();
    let mut output = TokenStream::new();
    let mut index = 0;
    while index < input.len() {
        if matches!(&input[index], TokenTree::Punct(value) if value.as_char() == '#') {
            let attribute = index
                + 1
                + usize::from(
                    matches!(input.get(index + 1), Some(TokenTree::Punct(value)) if value.as_char() == '!'),
                );
            if let Some(TokenTree::Group(group)) = input.get(attribute) {
                if group.delimiter() == Delimiter::Bracket
                    && matches!(group.stream().into_iter().next(), Some(TokenTree::Ident(value)) if value == "doc")
                {
                    index = attribute + 1;
                    continue;
                }
            }
        }
        let token = match &input[index] {
            TokenTree::Group(group) => {
                TokenTree::Group(Group::new(group.delimiter(), without_docs(group.stream())))
            },
            other => other.clone(),
        };
        output.extend([token]);
        index += 1;
    }
    output
}

fn source_fingerprint(source: &str) -> Result<String, String> {
    let parsed =
        syn::parse_file(source).map_err(|error| format!("Rustの構文を解析できません: {error}"))?;
    Ok(digest(without_docs(parsed.into_token_stream()).to_string()))
}

fn font_fingerprints(root: &Path) -> Result<BTreeMap<String, String>, String> {
    FONT_ASSETS
        .iter()
        .map(|asset| {
            let bytes = fs::read(root.join(asset)).map_err(|error| {
                format!("固定フォントの必須ファイルを読み取れません: {asset}: {error}")
            })?;
            Ok(((*asset).to_owned(), digest(bytes)))
        })
        .collect()
}

fn collect_sources(root: &Path) -> Result<BTreeMap<String, String>, String> {
    let mut result = BTreeMap::new();
    let mut pending = vec![root.join("src/tilegen")];
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let path = entry.path();
            let kind = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
            if kind.file_type().is_symlink() {
                return Err(format!(
                    "リンクされた描画ソースは検査できません: {}",
                    path.display()
                ));
            }
            if kind.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|value| value == "rs") {
                let relative = path
                    .strip_prefix(root)
                    .map_err(|error| error.to_string())?
                    .to_string_lossy()
                    .replace('\\', "/");
                let source = fs::read_to_string(&path).map_err(|error| error.to_string())?;
                result.insert(relative, source_fingerprint(&source)?);
            }
        }
    }
    // 固定画像の入力を変更した場合も、基準の差し替えを見逃さない。
    for relative in [
        "tests/render_golden_support/mod.rs",
        "tests/render_golden.rs",
        "tests/standard_tile_render.rs",
        "tests/carto_tile_render.rs",
        "build_support/render_execution.rs",
        "build.rs",
        "src/local_tiles/profile.rs",
    ] {
        result.insert(
            relative.into(),
            source_fingerprint(
                &fs::read_to_string(root.join(relative)).map_err(|error| error.to_string())?,
            )?,
        );
    }
    let execution_record = "res/tile-render-execution.json";
    let value: Value = serde_json::from_slice(
        &fs::read(root.join(execution_record)).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    result.insert(
        execution_record.into(),
        digest(serde_json::to_vec(&value).map_err(|error| error.to_string())?),
    );
    result.extend(font_fingerprints(root)?);
    Ok(result)
}

fn golden_fingerprint(root: &Path) -> Result<String, String> {
    let bytes = fs::read(root.join(GOLDEN)).map_err(|error| error.to_string())?;
    let manifest: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if manifest["source_ref"].as_str() != Some("9c30ae1") {
        return Err("固定画像の移行前基準が一致しません。".into());
    }
    let entries = manifest["cases"]
        .as_array()
        .ok_or("固定画像の一覧がありません。")?;
    if entries.len() < 30 {
        return Err("固定画像の検証範囲が不足しています。".into());
    }
    let mut hash = Sha256::new();
    let carto_root = root.join("tests/fixtures/carto-render-golden");
    let carto_bytes = fs::read(carto_root.join("manifest.json")).map_err(|e| e.to_string())?;
    let carto: Value = serde_json::from_slice(&carto_bytes).map_err(|e| e.to_string())?;
    let carto_entries = carto["cases"]
        .as_array()
        .filter(|cases| cases.len() >= 2)
        .ok_or("名称付き地図の固定画像が不足しています。")?;
    if carto["style_version"].as_str() != Some("osm-like-v1") {
        return Err("名称付き地図の固定画像契約が不正です。".into());
    }
    hash.update(&carto_bytes);
    for item in carto_entries {
        let name = item["name"]
            .as_str()
            .filter(|name| {
                !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
            .ok_or("名称付き地図の固定画像名が不正です。")?;
        hash.update(name.as_bytes());
        hash.update(fs::read(carto_root.join(format!("{name}.png"))).map_err(|e| e.to_string())?);
    }
    let standard_root = root.join("tests/fixtures/standard-render-golden");
    let standard_bytes =
        fs::read(standard_root.join("manifest.json")).map_err(|e| e.to_string())?;
    let standard: Value = serde_json::from_slice(&standard_bytes).map_err(|e| e.to_string())?;
    let standard_entries = standard["cases"]
        .as_array()
        .filter(|c| c.len() >= 5)
        .ok_or("標準地図の固定画像が不足しています。")?;
    if standard["style_version"].as_str() != Some("standard-terrain-v1") {
        return Err("標準地図の固定画像契約が不正です。".into());
    }
    hash.update(&standard_bytes);
    for item in standard_entries {
        let name = item["name"]
            .as_str()
            .filter(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))
            .ok_or("標準地図の固定画像名が不正です。")?;
        hash.update(name.as_bytes());
        hash.update(
            fs::read(standard_root.join(format!("{name}.png"))).map_err(|e| e.to_string())?,
        );
    }
    hash.update(&bytes);
    for entry in entries {
        let name = entry["name"].as_str().ok_or("固定画像の名前が不正です。")?;
        if name.is_empty()
            || !name
                .bytes()
                .all(|value| value.is_ascii_alphanumeric() || value == b'-')
        {
            return Err("固定画像の名前に未対応の文字があります。".into());
        }
        hash.update(name.as_bytes());
        hash.update(
            fs::read(
                root.join("tests/fixtures/render-golden")
                    .join(format!("{name}.png")),
            )
            .map_err(|error| error.to_string())?,
        );
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn metadata(root: &Path, target: &str, offline: bool) -> Result<Value, String> {
    let mut command = Command::new("cargo");
    command.current_dir(root).args([
        "metadata",
        "--locked",
        "--format-version",
        "1",
        "--filter-platform",
        target,
    ]);
    if offline {
        command.arg("--offline");
    }
    let output = command.output().map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "依存グラフを取得できません: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    serde_json::from_slice(&output.stdout).map_err(|error| error.to_string())
}

fn compare_files(expected: &Value, actual: &BTreeMap<String, String>) -> Vec<String> {
    let expected: BTreeMap<String, String> =
        serde_json::from_value(expected.clone()).unwrap_or_default();
    let mut paths: Vec<_> = expected.keys().chain(actual.keys()).cloned().collect();
    paths.sort();
    paths.dedup();
    paths
        .into_iter()
        .filter(|path| expected.get(path) != actual.get(path))
        .collect()
}

fn common_review(sources: &BTreeMap<String, String>, golden: &str) -> Value {
    json!({
        "format": FORMAT,
        "normalization": NORMALIZATION,
        "source_scope": "src/tilegen/**/*.rs + render-profile-policy + execution-certification + fixed-golden-inputs + font-assets",
        "files": sources,
        "dependency_roots": execution::DEPENDENCY_ROOTS,
        "standard_dependency_roots": execution::STANDARD_DEPENDENCY_ROOTS,
        "osm_dependency_roots": execution::OSM_DEPENDENCY_ROOTS,
        "golden_fingerprint": golden,
        "review": {
            "baseline_ref": "9c30ae1",
            "required_validation": "render_golden、standard_tile_render、carto_tile_render、取り込み・SDK・世代管理の回帰試験"
        }
    })
}

// 片方だけを記録しても、共通ソースや固定画像の変更を他方が承認済みにならないようにする。
fn update_review(
    previous: Option<Value>,
    mut common: Value,
    target: &str,
    dependencies: &Value,
    reason: &str,
) -> Result<Value, String> {
    if reason.trim().chars().count() < 20 {
        return Err(
            "記録の更新には20文字以上の互換性判断理由を--reasonで指定してください。".into(),
        );
    }
    let mut targets = match previous {
        None => json!({}),
        Some(mut old) if old["format"] == FORMAT && old["targets"].is_object() => {
            old["targets"].take()
        },
        // 旧形式の確認対象は Windows のみ。依存指紋と判断理由を保持し、新形式で再確認を求める。
        Some(old) if old["format"] == 1 && old.get("targets").is_none() => json!({
            (WINDOWS): {
                "common_fingerprint": digest(old.to_string()),
                "dependency_fingerprints": {
                    "roads": old["dependency_fingerprint"],
                    "standard": old["standard_dependency_fingerprint"],
                    "osm": old["osm_dependency_fingerprint"]
                },
                "reason": old["review"]["reason"]
            }
        }),
        _ => return Err("確認記録の形式が不正なため上書きできません。".into()),
    };
    targets[target] = json!({
        "common_fingerprint": digest(common.to_string()),
        "dependency_fingerprints": dependencies,
        "reason": reason
    });
    common["targets"] = targets;
    Ok(common)
}

fn verify_review(
    mut saved: Value,
    common: &Value,
    target: &str,
    dependencies: &Value,
    sources: &BTreeMap<String, String>,
) -> Result<(), String> {
    let targets = saved
        .as_object_mut()
        .and_then(|record| record.remove("targets"))
        .ok_or("対象別の描画互換性の確認記録がありません。")?;
    let entry = &targets[target];
    if entry["reason"]
        .as_str()
        .is_none_or(|reason| reason.trim().chars().count() < 20)
    {
        return Err(format!("{target} の互換性判断理由が未記録または不正です。"));
    }
    let mut differences = compare_files(&saved["files"], sources);
    if saved["golden_fingerprint"] != common["golden_fingerprint"] {
        differences.push("固定した基準画像・来歴".into());
    }
    if &saved != common || entry["common_fingerprint"] != digest(common.to_string()) {
        differences.push(format!("共通の確認内容（{target} で再確認が必要）"));
    }
    for (key, label) in [
        ("roads", "道路"),
        ("standard", "標準地図"),
        ("osm", "名称付き地図"),
    ] {
        if entry["dependency_fingerprints"][key] != dependencies[key] {
            differences.push(format!("{label}の描画・取り込み依存グラフ（{target}）"));
        }
    }
    if !differences.is_empty() {
        return Err(format!(
            "描画関連の変更に互換性判断が必要です:\n{}\n結果が変わる場合は契約版を更新し、同じ場合は理由と固定画像の比較結果を記録してください。",
            differences.join("\n")
        ));
    }
    Ok(())
}

fn run() -> Result<(), String> {
    let mut root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut target = None;
    let mut record = false;
    let mut reason = None;
    let mut offline = false;
    let mut fingerprints_only = false;
    let mut args = env::args().skip(1);
    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--root" => {
                root = args
                    .next()
                    .map(PathBuf::from)
                    .ok_or("--rootの値がありません。")?
            },
            "--target" => {
                if target.is_some() {
                    return Err("--targetは1回だけ指定してください。".into());
                }
                target = Some(args.next().ok_or("--targetの値がありません。")?);
            },
            "--record" => record = true,
            "--reason" => reason = args.next(),
            "--offline" => offline = true,
            "--execution-fingerprints" => fingerprints_only = true,
            _ => return Err(format!("未対応の引数: {argument}")),
        }
    }
    let target = target.as_deref().unwrap_or(WINDOWS);
    if !matches!(target, WINDOWS | LINUX) {
        return Err(format!("未対応の対象です: {target}"));
    }
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    let resolved = metadata(&root, target, offline)?;
    let dependencies = json!({
        "roads": execution::dependency_fingerprint(&resolved)?,
        "standard": execution::standard_dependency_fingerprint(&resolved)?,
        "osm": execution::osm_dependency_fingerprint(&resolved)?
    });
    if fingerprints_only {
        println!("{dependencies}");
        return Ok(());
    }
    let sources = collect_sources(&root)?;
    let common = common_review(&sources, &golden_fingerprint(&root)?);
    let path = root.join(RECORD);
    let saved = match fs::read(&path) {
        Ok(bytes) => Some(serde_json::from_slice(&bytes).map_err(|error| error.to_string())?),
        Err(error) if record && error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.to_string()),
    };
    if record {
        let value = update_review(
            saved,
            common,
            target,
            &dependencies,
            reason.as_deref().unwrap_or_default(),
        )?;
        fs::write(
            path,
            serde_json::to_string_pretty(&value).map_err(|error| error.to_string())? + "\n",
        )
        .map_err(|error| error.to_string())?;
        println!(
            "{target} の描画互換性の判断を記録しました。共通部分の変更時は両環境の検証結果を記録してください。"
        );
        return Ok(());
    }
    verify_review(
        saved.ok_or("描画互換性の確認記録がありません。")?,
        &common,
        target,
        &dependencies,
        &sources,
    )?;
    println!(
        "描画互換性の確認記録: OK（{target}、{}ソース、道路・標準・名称付き地図の固定画像、フォント、系列別の推移的依存を照合）",
        sources.len()
    );
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REASON: &str = "道路・地形・名称付き地図の基準画像と取り込み結果が一致するため維持する。";

    #[test]
    fn preserve_platform_reviews_but_require_both_to_review_common_changes() {
        let sources = BTreeMap::from([("code.rs".into(), "first".into())]);
        let common = common_review(&sources, "golden");
        let win = json!({"roads":"w1", "standard":"w2", "osm":"w3"});
        let linux = json!({"roads":"l1", "standard":"l2", "osm":"l3"});
        let first = update_review(None, common.clone(), WINDOWS, &win, REASON).unwrap();
        assert!(verify_review(first.clone(), &common, LINUX, &linux, &sources).is_err());
        let both =
            update_review(Some(first.clone()), common.clone(), LINUX, &linux, REASON).unwrap();
        assert_eq!(first["targets"][WINDOWS], both["targets"][WINDOWS]);
        assert!(verify_review(both.clone(), &common, WINDOWS, &win, &sources).is_ok());
        assert!(verify_review(both.clone(), &common, LINUX, &linux, &sources).is_ok());
        assert!(verify_review(both.clone(), &common, LINUX, &win, &sources).is_err());
        let mut new_linux = linux.clone();
        new_linux["standard"] = json!("changed");
        assert!(verify_review(both.clone(), &common, LINUX, &new_linux, &sources).is_err());

        let changed = common_review(&sources, "updated-golden");
        let one =
            update_review(Some(both.clone()), changed.clone(), WINDOWS, &win, REASON).unwrap();
        assert_eq!(both["targets"][LINUX], one["targets"][LINUX]);
        assert!(verify_review(one.clone(), &changed, LINUX, &linux, &sources).is_err());
        assert!(verify_review(one.clone(), &changed, WINDOWS, &win, &sources).is_ok());
        let updated = update_review(Some(one), changed.clone(), LINUX, &linux, REASON).unwrap();
        assert!(verify_review(updated.clone(), &changed, LINUX, &linux, &sources).is_ok());
        assert!(verify_review(updated, &changed, WINDOWS, &win, &sources).is_ok());
    }

    #[test]
    fn retain_windows_history_when_recording_linux_first_and_refuse_invalid_updates() {
        let sources = BTreeMap::new();
        let common = common_review(&sources, "golden");
        let previous = json!({"format":1,"review":{"reason":REASON},
            "dependency_fingerprint":"w1", "standard_dependency_fingerprint":"w2",
            "osm_dependency_fingerprint":"w3"});
        let win = json!({"roads":"w1", "standard":"w2", "osm":"w3"});
        let linux = json!({"roads":"l1", "standard":"l2", "osm":"l3"});
        let migrated =
            update_review(Some(previous), common.clone(), LINUX, &linux, REASON).unwrap();
        assert_eq!(migrated["targets"][WINDOWS]["reason"], REASON);
        assert_eq!(migrated["targets"][WINDOWS]["dependency_fingerprints"], win);
        assert!(verify_review(migrated, &common, WINDOWS, &win, &sources).is_err());
        for unsupported in [
            json!({"format":3,"targets":{}}),
            json!({"format":2,"targets":false}),
        ] {
            assert!(
                update_review(Some(unsupported), common.clone(), LINUX, &linux, REASON).is_err()
            );
        }
        assert!(update_review(None, common, LINUX, &linux, "短すぎる理由").is_err());
    }

    #[test]
    fn keep_fingerprints_stable_for_comments_documentation_attributes_and_formatting() {
        let plain = "pub fn value() -> &'static str { r#\"// literal /* value */\"# }";
        let documented = "//! モジュールの説明\n/// 関数の説明\n#[doc = \"別の説明\"] pub fn value ( ) -> &'static str { /* 外 /* 内 */ 終 */ r#\"// literal /* value */\"# // 行末\n}";
        assert_eq!(
            source_fingerprint(plain).unwrap(),
            source_fingerprint(documented).unwrap()
        );
    }

    #[test]
    fn retain_logic_and_string_changes_when_excluding_documentation_comments() {
        assert_ne!(
            source_fingerprint("fn value(){let x=1;}").unwrap(),
            source_fingerprint("fn value(){let x=2;}").unwrap()
        );
        assert_ne!(
            source_fingerprint("fn value(){let x=\"// one\";}").unwrap(),
            source_fingerprint("fn value(){let x=\"// two\";}").unwrap()
        );
        assert!(source_fingerprint("fn value( { ").is_err());
    }

    #[test]
    fn detect_added_removed_and_changed_files() {
        let expected = json!({"kept":"one","removed":"two"});
        let actual = BTreeMap::from([
            ("kept".into(), "changed".into()),
            ("added".into(), "three".into()),
        ]);
        assert_eq!(
            compare_files(&expected, &actual),
            vec!["added", "kept", "removed"]
        );
    }

    #[test]
    fn detect_changed_or_missing_fonts_attribution_and_licenses() {
        let temporary = env::temp_dir().join(format!(
            "geocode-render-font-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(temporary.join("res/fonts")).unwrap();
        for asset in FONT_ASSETS {
            fs::write(temporary.join(asset), asset.as_bytes()).unwrap();
        }
        let baseline = font_fingerprints(&temporary).unwrap();
        for asset in FONT_ASSETS {
            fs::write(temporary.join(asset), "変更後の内容".as_bytes()).unwrap();
            assert_ne!(
                baseline[*asset],
                font_fingerprints(&temporary).unwrap()[*asset]
            );
            fs::remove_file(temporary.join(asset)).unwrap();
            assert!(font_fingerprints(&temporary).unwrap_err().contains(asset));
            fs::write(temporary.join(asset), asset.as_bytes()).unwrap();
        }
        fs::remove_dir_all(temporary).unwrap();
    }

    #[test]
    fn track_only_relevant_transitive_dependencies_and_ignore_unrelated_updates_and_paths() {
        let mut packages =
            vec![json!({"id":"root","name":"geocode_web_single","version":"1.0.0","source":null})];
        let mut nodes = Vec::new();
        let mut root_dependencies = Vec::new();
        for name in execution::DEPENDENCY_ROOTS {
            packages
                .push(json!({"id":name,"name":name,"version":"1.0.0","source":"registry+test"}));
            nodes.push(json!({"id":name,"features":[],"deps":if *name == "tiny-skia" {json!([{"pkg":"child","dep_kinds":[{"kind":null}]}])} else {json!([])}}));
            root_dependencies.push(json!({"pkg":name,"dep_kinds":[{"kind":null}]}));
        }
        for name in ["child", "unrelated"] {
            packages
                .push(json!({"id":name,"name":name,"version":"1.0.0","source":"registry+test"}));
            nodes.push(json!({"id":name,"features":[],"deps":[]}));
        }
        root_dependencies.push(json!({"pkg":"unrelated","dep_kinds":[{"kind":null}]}));
        nodes.push(json!({"id":"root","features":[],"deps":root_dependencies}));
        let metadata = json!({"packages":packages,"resolve":{"root":"root","nodes":nodes}});
        let expected = execution::dependency_fingerprint(&metadata).unwrap();
        let mut changed = metadata.clone();
        let unrelated = changed["packages"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|package| package["id"] == "unrelated")
            .unwrap();
        unrelated["version"] = json!("2.0.0");
        assert_eq!(
            expected,
            execution::dependency_fingerprint(&changed).unwrap()
        );
        let child = changed["packages"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|package| package["id"] == "child")
            .unwrap();
        child["version"] = json!("2.0.0");
        assert_ne!(
            expected,
            execution::dependency_fingerprint(&changed).unwrap()
        );
        let child = changed["packages"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|package| package["id"] == "child")
            .unwrap();
        child["source"] = Value::Null;
        assert!(execution::dependency_fingerprint(&changed).is_err());
    }
}
