//! 実行構成の認定と、描画・取り込みに関係する解決済み依存の確認。
//! 補助的な検証情報であり、描画世代の計算には使用しない。

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub const DEPENDENCY_ROOTS: &[&str] = &[
    "tiny-skia",
    "libm",
    "rusqlite",
    "serde_json",
    "sha2",
    "osmpbfreader",
    "protobuf",
    "flate2",
];

pub const STANDARD_DEPENDENCY_ROOTS: &[&str] = &[
    "tiny-skia",
    "libm",
    "rusqlite",
    "serde_json",
    "sha2",
    "osmpbfreader",
    "protobuf",
    "flate2",
    "quick-xml",
    "crc32fast",
];

pub const OSM_DEPENDENCY_ROOTS: &[&str] = &[
    "tiny-skia",
    "libm",
    "rusqlite",
    "serde_json",
    "sha2",
    "osmpbfreader",
    "protobuf",
    "flate2",
    "quick-xml",
    "crc32fast",
    "harfrust",
    "skrifa",
    "unicode-segmentation",
];

#[derive(Debug, Clone)]
pub struct ExecutionConfig {
    pub compiler: String,
    pub target: String,
    pub opt_level: String,
    pub target_features: Vec<String>,
    pub rustflags: Vec<String>,
    pub application_features: Vec<String>,
    pub compiler_wrapper: bool,
}

/// パスや製品版を含めず、関係する依存の版・取得元・機能・依存辺を固定順で確認する。
pub fn dependency_fingerprint(metadata: &Value) -> Result<String, String> {
    dependency_fingerprint_for_roots(metadata, DEPENDENCY_ROOTS)
}

/// 標準地図だけの入力依存を含め、道路用の認定とは独立して確認する。
pub fn standard_dependency_fingerprint(metadata: &Value) -> Result<String, String> {
    dependency_fingerprint_for_roots(metadata, STANDARD_DEPENDENCY_ROOTS)
}

pub fn osm_dependency_fingerprint(metadata: &Value) -> Result<String, String> {
    dependency_fingerprint_for_roots(metadata, OSM_DEPENDENCY_ROOTS)
}

pub fn dependency_fingerprint_for_roots(
    metadata: &Value,
    roots: &[&str],
) -> Result<String, String> {
    let packages = metadata["packages"]
        .as_array()
        .ok_or("Cargo依存一覧がありません。")?;
    let nodes = metadata["resolve"]["nodes"]
        .as_array()
        .ok_or("Cargoの解決済み依存がありません。")?;
    let root = metadata["resolve"]["root"]
        .as_str()
        .ok_or("本体の依存ルートがありません。")?;
    let mut package_by_id = BTreeMap::new();
    for package in packages {
        let id = package["id"].as_str().ok_or("依存のIDがありません。")?;
        if package_by_id.insert(id, package).is_some() {
            return Err("依存のIDが重複しています。".into());
        }
    }
    let mut node_by_id = BTreeMap::new();
    for node in nodes {
        let id = node["id"]
            .as_str()
            .ok_or("解決済み依存のIDがありません。")?;
        if node_by_id.insert(id, node).is_some() {
            return Err("解決済み依存のIDが重複しています。".into());
        }
    }
    let root_node = node_by_id
        .get(root)
        .ok_or("本体の依存ノードがありません。")?;
    let edges = |node: &Value| -> Result<Vec<String>, String> {
        let mut result = Vec::new();
        for edge in node["deps"].as_array().ok_or("依存辺がありません。")? {
            let package = edge["pkg"].as_str().ok_or("依存辺の参照先がありません。")?;
            let kinds = edge["dep_kinds"]
                .as_array()
                .filter(|kinds| !kinds.is_empty())
                .ok_or("依存辺の種類がありません。")?;
            let mut included = false;
            for kind in kinds {
                match kind.get("kind") {
                    Some(Value::Null) => included = true,
                    Some(Value::String(kind)) if kind == "build" => included = true,
                    Some(Value::String(kind)) if kind == "dev" => {},
                    _ => return Err("未対応の依存辺の種類です。".into()),
                }
            }
            if included {
                result.push(package.to_owned());
            }
        }
        Ok(result)
    };
    let mut pending = Vec::new();
    let mut found = BTreeSet::new();
    for id in edges(root_node)? {
        let package = package_by_id
            .get(id.as_str())
            .ok_or("直接依存の情報がありません。")?;
        if let Some(name) = package["name"].as_str().filter(|name| roots.contains(name)) {
            found.insert(name);
            pending.push(id);
        }
    }
    if found.len() != roots.len() {
        return Err("必要な描画・取り込み依存を確認できません。".into());
    }
    let package_key = |package: &Value| -> Result<String, String> {
        let name = package["name"].as_str().ok_or("依存名がありません。")?;
        let version = package["version"].as_str().ok_or("依存版がありません。")?;
        let source = package["source"]
            .as_str()
            .ok_or("ローカル差替え依存は未認定です。")?;
        Ok(format!("{name}@{version}@{source}"))
    };
    let mut visited = BTreeSet::new();
    let mut records = BTreeMap::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id.clone()) {
            continue;
        }
        let package = package_by_id
            .get(id.as_str())
            .ok_or("依存の詳細がありません。")?;
        let node = node_by_id
            .get(id.as_str())
            .ok_or("依存の解決結果がありません。")?;
        let children = edges(node)?;
        let mut dependencies = Vec::new();
        for child in &children {
            dependencies.push(package_key(
                package_by_id
                    .get(child.as_str())
                    .ok_or("子依存がありません。")?,
            )?);
        }
        dependencies.sort();
        dependencies.dedup();
        let mut features: Vec<_> = node["features"]
            .as_array()
            .ok_or("依存の機能情報がありません。")?
            .iter()
            .map(|feature| feature.as_str().ok_or("依存の機能名が不正です。"))
            .collect::<Result<_, _>>()?;
        features.sort();
        features.dedup();
        records.insert(
            package_key(package)?,
            json!({
                "dependencies":dependencies,"features":features,"name":package["name"],
                "source":package["source"],"version":package["version"]
            }),
        );
        pending.extend(children);
    }
    let bytes = serde_json::to_vec(&records.into_values().collect::<Vec<_>>())
        .map_err(|_| "依存の検証情報を直列化できません。")?;
    let mut hash = Sha256::new();
    hash.update(b"geocode-render-execution-dependencies-v1\0");
    hash.update(bytes);
    Ok(format!("{:x}", hash.finalize()))
}

const COMPILER_MISMATCH: &str = "コンパイラの構成が未認定です。";

/// CLI・HTTP にも使う認定理由をそのまま保ち、ビルド警告にだけ比較値を添える。
pub fn build_warning(
    series: &str,
    result: &Result<(), String>,
    policy: Option<&Value>,
    config: &ExecutionConfig,
) -> Option<String> {
    let reason = result.as_ref().err()?;
    let message = format!("{series}の新規生成は未認定構成のため停止します: {reason}");
    if reason != COMPILER_MISMATCH {
        return Some(message);
    }

    // ビルドスクリプトの出力は行単位で Cargo に解釈される。
    let single_line = |value: &str, fallback: &str| {
        let value: String = value
            .chars()
            .filter(|c| !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}'))
            .collect();
        if value.trim().is_empty() {
            fallback.to_owned()
        } else {
            value
        }
    };
    let expected = policy
        .and_then(|p| p["configurations"][&config.target]["compiler"].as_str())
        .unwrap_or_default();
    Some(format!(
        "{message}対象={}、認定値={}、使用値={}",
        single_line(&config.target, "取得不可"),
        single_line(expected, "未登録"),
        single_line(&config.compiler, "取得不可"),
    ))
}

/// 未認定構成は世代を増やさず、公開PNGの新規生成を停止する。
pub fn assess(
    manifest: &Value,
    config: &ExecutionConfig,
    dependency_hash: &str,
) -> Result<(), String> {
    if manifest["format"].as_u64() != Some(2) {
        return Err("実行構成の認定記録が未対応です。".into());
    }
    // 対象の構成を先に1件だけ選択する。複数OSの許可リストの直積を認定しない。
    let approved = manifest["configurations"]
        .get(&config.target)
        .ok_or("描画対象の実行環境が未認定です。")?;
    if approved["dependency_fingerprint"].as_str() != Some(dependency_hash) {
        return Err("描画・取り込み依存の構成が未認定です。".into());
    }
    if approved["compiler"].as_str() != Some(&config.compiler) {
        return Err(COMPILER_MISMATCH.into());
    }
    if !approved["opt_levels"].as_array().is_some_and(|levels| {
        levels
            .iter()
            .any(|value| value.as_str() == Some(&config.opt_level))
    }) {
        return Err("描画の最適化設定が未認定です。".into());
    }
    // 有無だけではラッパー自体を同定できないため、使用する構成は引き続き拒否する。
    if config.compiler_wrapper || approved["compiler_wrapper"] != false {
        return Err("コンパイラのラッパーが未認定です。".into());
    }
    if approved["target_features"] != json!(config.target_features) {
        return Err("CPU機能の構成が未認定です。".into());
    }
    if approved["rustflags"] != json!(config.rustflags) {
        return Err("描画ビルドの追加フラグが未認定です。".into());
    }
    if approved["application_features"] != json!(config.application_features) {
        return Err("アプリケーションの機能構成が未認定です。".into());
    }
    Ok(())
}

/// 固定フォントの差は、名称付き系列だけの認定に反映する。
pub fn assess_osm(
    manifest: &Value,
    config: &ExecutionConfig,
    dependency_hash: &str,
    font: &[u8],
) -> Result<(), String> {
    let actual = format!("{:x}", Sha256::digest(font));
    if manifest["font_sha256"].as_str() != Some(&actual) {
        return Err("固定フォントの内容が認定と一致しません。".into());
    }
    assess(manifest, config, dependency_hash)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(fingerprint: &str, features: &[&str]) -> Value {
        json!({"format":2, "configurations":{"target":{
            "dependency_fingerprint":fingerprint, "compiler":"compiler", "opt_levels":["0", "3"],
            "target_features":features, "rustflags":[], "application_features":[],
            "compiler_wrapper":false
        }}})
    }

    fn metadata() -> Value {
        let mut packages =
            vec![json!({"id":"root","name":"application","version":"1","source":null})];
        let mut nodes = vec![json!({"id":"root","features":[],"deps":[]})];
        for name in DEPENDENCY_ROOTS {
            packages.push(json!({"id":name,"name":name,"version":"1","source":"registry+test"}));
            nodes.push(json!({"id":name,"features":["std"],"deps":[]}));
            nodes[0]["deps"]
                .as_array_mut()
                .unwrap()
                .push(json!({"pkg":name,"dep_kinds":[{"kind":null,"target":null}]}));
        }
        json!({"packages":packages,"resolve":{"root":"root","nodes":nodes}})
    }

    #[test]
    fn keep_dependency_certification_stable_across_unrelated_versions_paths_and_enumeration_order()
    {
        let baseline = metadata();
        let expected = dependency_fingerprint(&baseline).unwrap();
        let mut changed = baseline.clone();
        changed["packages"][0]["version"] = json!("2");
        changed["packages"][0]["manifest_path"] = json!("別の保存先/Cargo.toml");
        changed["packages"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"unrelated","name":"unrelated","version":"99","source":null}));
        changed["resolve"]["nodes"]
            .as_array_mut()
            .unwrap()
            .reverse();
        assert_eq!(expected, dependency_fingerprint(&changed).unwrap());
        changed["packages"][1]["version"] = json!("2");
        assert_ne!(expected, dependency_fingerprint(&changed).unwrap());
    }

    #[test]
    fn reject_missing_dependency_or_feature_information() {
        for mutation in 0..7 {
            let mut changed = metadata();
            match mutation {
                0 => changed["resolve"]["nodes"][0]["deps"][0]["dep_kinds"] = Value::Null,
                1 => changed["resolve"]["nodes"][0]["deps"][0]["pkg"] = Value::Null,
                2 => changed["resolve"]["nodes"][1]["features"] = json!([1]),
                3 => changed["resolve"]["nodes"][0]["deps"][0]["dep_kinds"] = json!([{}]),
                4 => changed["packages"][1]["source"] = Value::Null,
                5 => changed["packages"][1]["id"] = json!("root"),
                _ => {
                    changed["resolve"]["nodes"][0]["deps"]
                        .as_array_mut()
                        .unwrap()
                        .pop();
                },
            }
            assert!(
                dependency_fingerprint(&changed).is_err(),
                "不正情報{mutation}"
            );
        }
    }

    #[test]
    fn keep_road_fingerprints_and_certification_stable_when_standard_only_xml_dependencies_change()
    {
        let mut baseline = metadata();
        for name in STANDARD_DEPENDENCY_ROOTS
            .iter()
            .filter(|name| !DEPENDENCY_ROOTS.contains(name))
        {
            baseline["packages"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":name,"name":name,"version":"1","source":"registry+test"}));
            baseline["resolve"]["nodes"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":name,"features":[],"deps":[]}));
            baseline["resolve"]["nodes"][0]["deps"]
                .as_array_mut()
                .unwrap()
                .push(json!({"pkg":name,"dep_kinds":[{"kind":null}]}));
        }
        let road = dependency_fingerprint(&baseline).unwrap();
        let standard = standard_dependency_fingerprint(&baseline).unwrap();
        let road_manifest = manifest(&road, &[]);
        let standard_manifest = manifest(&standard, &[]);
        let config = ExecutionConfig {
            compiler: "compiler".into(),
            target: "target".into(),
            opt_level: "0".into(),
            target_features: vec![],
            rustflags: vec![],
            application_features: vec![],
            compiler_wrapper: false,
        };
        assert!(assess(&road_manifest, &config, &road).is_ok());
        assert!(assess(&standard_manifest, &config, &standard).is_ok());
        let xml = baseline["packages"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|package| package["name"] == "quick-xml")
            .unwrap();
        xml["version"] = json!("2");
        let changed_road = dependency_fingerprint(&baseline).unwrap();
        let changed_standard = standard_dependency_fingerprint(&baseline).unwrap();
        assert_eq!(road, changed_road);
        assert_ne!(standard, changed_standard);
        assert!(assess(&road_manifest, &config, &changed_road).is_ok());
        assert!(assess(&standard_manifest, &config, &changed_standard).is_err());
        baseline["packages"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|package| package["name"] == "quick-xml")
            .unwrap()["source"] = Value::Null;
        assert!(dependency_fingerprint(&baseline).is_ok());
        assert!(standard_dependency_fingerprint(&baseline).is_err());
    }

    #[test]
    fn change_only_label_series_certification_when_text_engine_or_segmentation_dependencies_change()
    {
        let mut baseline = metadata();
        for name in OSM_DEPENDENCY_ROOTS
            .iter()
            .filter(|name| !DEPENDENCY_ROOTS.contains(name))
        {
            baseline["packages"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":name,"name":name,"version":"1","source":"registry+test"}));
            baseline["resolve"]["nodes"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":name,"features":[],"deps":[]}));
            baseline["resolve"]["nodes"][0]["deps"]
                .as_array_mut()
                .unwrap()
                .push(json!({"pkg":name,"dep_kinds":[{"kind":null}]}));
        }
        let road = dependency_fingerprint(&baseline).unwrap();
        let standard = standard_dependency_fingerprint(&baseline).unwrap();
        let osm = osm_dependency_fingerprint(&baseline).unwrap();
        for name in ["harfrust", "skrifa", "unicode-segmentation"] {
            let mut changed = baseline.clone();
            changed["packages"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|package| package["name"] == name)
                .unwrap()["version"] = json!("2");
            assert_eq!(road, dependency_fingerprint(&changed).unwrap());
            assert_eq!(standard, standard_dependency_fingerprint(&changed).unwrap());
            assert_ne!(osm, osm_dependency_fingerprint(&changed).unwrap(), "{name}");
            changed["packages"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|package| package["name"] == name)
                .unwrap()["source"] = Value::Null;
            assert!(dependency_fingerprint(&changed).is_ok());
            assert!(standard_dependency_fingerprint(&changed).is_ok());
            assert!(osm_dependency_fingerprint(&changed).is_err(), "{name}");
        }
    }

    #[test]
    fn reject_uncertified_configurations_and_exclude_diagnostic_information_from_contract_identity()
    {
        let manifest = manifest("deps", &["sse2"]);
        let config = ExecutionConfig {
            compiler: "compiler".into(),
            target: "target".into(),
            opt_level: "0".into(),
            target_features: vec!["sse2".into()],
            rustflags: vec![],
            application_features: vec![],
            compiler_wrapper: false,
        };
        assert!(assess(&manifest, &config, "deps").is_ok());
        let mut changed = config.clone();
        changed.opt_level = "3".into();
        assert!(assess(&manifest, &changed, "deps").is_ok());
        for change in 0..7 {
            let mut changed = config.clone();
            match change {
                0 => changed.compiler.push('2'),
                1 => changed.target.push('2'),
                2 => changed.target_features.push("fma".into()),
                3 => changed.rustflags.push("-Ctarget-cpu=native".into()),
                4 => changed.application_features.push("experimental".into()),
                5 => changed.opt_level = "s".into(),
                _ => changed.compiler_wrapper = true,
            }
            assert!(assess(&manifest, &changed, "deps").is_err(), "構成{change}");
        }
        assert!(assess(&manifest, &config, "changed-deps").is_err());
        for key in [
            "compiler_wrapper",
            "target_features",
            "rustflags",
            "application_features",
        ] {
            let mut incomplete = manifest.clone();
            incomplete["configurations"]["target"]
                .as_object_mut()
                .unwrap()
                .remove(key);
            assert!(assess(&incomplete, &config, "deps").is_err(), "{key}");
        }
    }

    #[test]
    fn compiler_warning_uses_the_current_series_and_target_only() {
        let mut policies: Value =
            serde_json::from_str(include_str!("../res/tile-render-execution.json")).unwrap();
        for (series, policy) in [
            ("道路地図", ""),
            ("標準地図", "standard"),
            ("名称付き地図", "osm"),
        ] {
            let policy = if policy.is_empty() {
                &mut policies
            } else {
                &mut policies[policy]
            };
            for target in ["x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"] {
                let approved = &mut policy["configurations"][target];
                let hash = approved["dependency_fingerprint"]
                    .as_str()
                    .unwrap()
                    .to_owned();
                let expected = format!("rustc 1.99.1 ({series} {target})");
                approved["compiler"] = json!(expected);
                let mut config = ExecutionConfig {
                    compiler: expected.clone(),
                    target: target.into(),
                    opt_level: "3".into(),
                    target_features: serde_json::from_value(approved["target_features"].clone())
                        .unwrap(),
                    rustflags: vec![],
                    application_features: vec![],
                    compiler_wrapper: false,
                };
                let ok = assess(policy, &config, &hash);
                assert!(ok.is_ok());
                assert_eq!(build_warning(series, &ok, Some(policy), &config), None);
                for actual in [
                    "rustc 1.101.0 (4fe83d837 2026-12-22)",
                    "rustc 1.99.1 (other build)",
                ] {
                    config.compiler = actual.into();
                    let result = assess(policy, &config, &hash);
                    let reason = "コンパイラの構成が未認定です。";
                    assert_eq!(result.as_ref().unwrap_err(), reason);
                    assert_eq!(
                        build_warning(series, &result, Some(policy), &config).unwrap(),
                        format!(
                            "{series}の新規生成は未認定構成のため停止します: {reason}対象={target}、認定値={expected}、使用値={actual}"
                        )
                    );
                }
            }
        }
    }

    #[test]
    fn compiler_warning_handles_missing_values_and_stays_on_one_line() {
        let mut policy = manifest("deps", &[]);
        let mut config = ExecutionConfig {
            compiler: String::new(),
            target: "target".into(),
            opt_level: "3".into(),
            target_features: vec![],
            rustflags: vec![],
            application_features: vec![],
            compiler_wrapper: false,
        };
        let warn = |cfg: &ExecutionConfig, policy: &Value| {
            build_warning("道路地図", &assess(policy, cfg, "deps"), Some(policy), cfg).unwrap()
        };
        policy["configurations"]["target"]["compiler"] = Value::Null;
        assert!(warn(&config, &policy).ends_with("対象=target、認定値=未登録、使用値=取得不可"));
        policy["configurations"]["target"]["compiler"] = json!("old\r\nversion");
        config.compiler = "new\nversion\u{2028}\0".into();
        assert!(
            warn(&config, &policy).ends_with("対象=target、認定値=oldversion、使用値=newversion")
        );
    }

    #[test]
    fn unrelated_failures_keep_the_original_warning() {
        let policy = manifest("deps", &[]);
        let mut config = ExecutionConfig {
            compiler: "different".into(),
            target: "target".into(),
            opt_level: "3".into(),
            target_features: vec![],
            rustflags: vec!["-Ctarget-cpu=native".into()],
            application_features: vec![],
            compiler_wrapper: false,
        };
        let check = |cfg: &ExecutionConfig, result: Result<(), String>| {
            let reason = result.as_ref().unwrap_err();
            assert_ne!(reason, "コンパイラの構成が未認定です。");
            assert_eq!(
                build_warning("標準地図", &result, Some(&policy), cfg).unwrap(),
                format!("標準地図の新規生成は未認定構成のため停止します: {reason}")
            );
        };
        check(&config, assess(&policy, &config, "other-deps"));
        check(&config, assess_osm(&policy, &config, "deps", b"other-font"));
        config.target = "unknown".into();
        check(&config, assess(&policy, &config, "deps"));
        config.target = "target".into();
        config.compiler = "compiler".into();
        check(&config, assess(&policy, &config, "deps"));
    }

    #[test]
    fn verify_each_platform_as_a_unit_and_keep_font_checks_local_to_labels() {
        let policies: Value =
            serde_json::from_str(include_str!("../res/tile-render-execution.json")).unwrap();
        let windows = "x86_64-pc-windows-msvc";
        let linux = "x86_64-unknown-linux-gnu";
        let mut config = ExecutionConfig {
            compiler: "rustc 1.99.1 (58cf8f9c3 2026-10-13)".into(),
            target: windows.into(),
            opt_level: "0".into(),
            target_features: vec![],
            rustflags: vec![],
            application_features: vec![],
            compiler_wrapper: false,
        };
        let windows_features = ["cmpxchg16b", "fxsr", "sse", "sse2", "sse3"].map(String::from);
        let linux_features = ["fxsr", "sse", "sse2"].map(String::from);
        for policy in [&policies, &policies["standard"], &policies["osm"]] {
            for (target, features, other) in [
                (windows, windows_features.as_slice(), linux),
                (linux, linux_features.as_slice(), windows),
            ] {
                let hash = policy["configurations"][target]["dependency_fingerprint"]
                    .as_str()
                    .unwrap();
                config.target = target.into();
                config.target_features = features.to_vec();
                for level in ["0", "3"] {
                    config.opt_level = level.into();
                    assert!(assess(policy, &config, hash).is_ok(), "{target} {level}");
                }
                let other_hash = policy["configurations"][other]["dependency_fingerprint"]
                    .as_str()
                    .unwrap();
                assert!(assess(policy, &config, other_hash).is_err());
                config.target = other.into();
                assert!(assess(policy, &config, other_hash).is_err());
            }
        }
        config.target = linux.into();
        config.target_features = linux_features.to_vec();
        let mut osm = policies["osm"].clone();
        let hash = policies["osm"]["configurations"][linux]["dependency_fingerprint"]
            .as_str()
            .unwrap();
        osm["font_sha256"] = json!(format!("{:x}", Sha256::digest(b"original")));
        assert!(assess_osm(&osm, &config, hash, b"original").is_ok());
        assert!(assess_osm(&osm, &config, hash, b"replacement").is_err());
    }
}
