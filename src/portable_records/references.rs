//! 本文・回答の参照を同じ規則で変換する。URLからディスク上のパスは作らない。
use super::{AppError, Entry, invalid};
use crate::model::transfer::{BodyPart, TransferPackage};
use pulldown_cmark::{Event, Parser, Tag};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};

const PREFIXES: [&str; 4] = [
    "/static/images/",
    "/images/html/",
    "/images/glb/",
    "/images/spz/",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Reason {
    Missing,
    External,
    Icon,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(deny_unknown_fields)]
pub(super) struct Skipped {
    pub record: String,
    pub reason: Reason,
}

impl Skipped {
    pub fn message(&self) -> String {
        let label = match self.reason {
            Reason::Missing => "本人の添付を確認できません",
            Reason::External => "外部または未対応のリンクを除外しました",
            Reason::Icon => "レイヤのアイコンを確認できません",
        };
        format!("{}　{label}", self.record)
    }
}

// 絶対URLは自アプリのループバックのみ相対化する。機器再起動でポートが変わる。
fn local(url: &str) -> Option<(&'static str, &str)> {
    let path = if let Some(rest) = url.strip_prefix("http://") {
        let (host, _) = rest.split_once('/')?;
        let (host_name, port) = host.split_once(':')?;
        if !matches!(host_name, "localhost" | "127.0.0.1") || port.parse::<u16>().is_err() {
            return None;
        }
        &rest[host.len()..]
    } else {
        url
    };
    let path = path.split(['?', '#']).next()?;
    let prefix = PREFIXES
        .into_iter()
        .find(|prefix| path.starts_with(prefix))?;
    let name = path.strip_prefix(prefix)?;
    super::extension(name).ok()?;
    if (prefix == "/images/glb/" && !name.ends_with(".glb"))
        || (prefix == "/images/spz/" && !name.ends_with(".spz"))
    {
        return None;
    }
    Some((prefix, name))
}

#[derive(Default)]
pub(super) struct References {
    pub names: BTreeSet<String>,
    pub skipped: BTreeSet<Skipped>,
    // 同じ本文は回答・本文断片・表示用データに重複し得る。参照先の文字列は外に出さない。
    missing: HashSet<(String, [u8; 32])>,
}

impl References {
    // 1回目は所有権を確認する候補だけ収集。2回目は照合済みの名前だけ許可する。
    pub fn rewrite(
        &mut self,
        package: &mut TransferPackage,
        mapping: Option<&HashMap<String, String>>,
        importing: bool,
    ) -> Result<(), AppError> {
        let mut resolve = |record: &str, url: &str| -> Result<Option<String>, AppError> {
            if url.len() > 4096 {
                return Err(invalid("添付の参照先が長すぎます。"));
            }
            let reason = if let Some((prefix, name)) = local(url) {
                self.names.insert(name.to_owned());
                if self.names.len() > super::MAX_FILES {
                    return Err(super::too_large());
                }
                match mapping {
                    None => return Ok(Some(format!("{prefix}{name}"))),
                    Some(names) => {
                        if let Some(new) = names.get(name) {
                            return Ok(Some(format!("{prefix}{new}")));
                        }
                    },
                }
                Reason::Missing
            } else {
                Reason::External
            };
            if importing {
                return Err(invalid("添付の参照先が対応表にありません。"));
            }
            if self
                .missing
                .insert((record.to_owned(), Sha256::digest(url.as_bytes()).into()))
            {
                if self.missing.len() > 8192 {
                    return Err(invalid(
                        "未解決の参照が多すぎます。対象レイヤを分けてください。",
                    ));
                }
                self.skipped.insert(Skipped {
                    record: format!("{record}（参照 {}）", self.missing.len()),
                    reason,
                });
            }
            Ok(None)
        };
        for marker in &mut package.markers {
            let record = format!("マーカー {}", marker.key);
            markdown(&mut marker.detail, &mut |url| resolve(&record, url))?;
            parts(&mut marker.body_parts, &mut |url| resolve(&record, url))?;
        }
        for shape in &mut package.shapes {
            let record = format!("図形 {}", shape.key);
            if let Some(Value::String(memo)) = shape.geojson.pointer_mut("/properties/memo") {
                markdown(memo, &mut |url| resolve(&record, url))?;
            }
            parts(&mut shape.body_parts, &mut |url| resolve(&record, url))?;
        }
        for answer in &mut package.submissions {
            let record = format!("回答 {}", answer.key);
            markdown(&mut answer.rendered_markdown, &mut |url| {
                resolve(&record, url)
            })?;
            // 最上位のキーは任意のフォーム項目ID。url や filename も有効なIDになる。
            if let Value::Object(fields) = &mut answer.submitted_values {
                for field in fields.values_mut() {
                    values(field, &mut |url| resolve(&record, url))?;
                }
            }
            if let Some(Value::String(description)) = answer
                .form_snapshot
                .as_mut()
                .and_then(|v| v.get_mut("form_description"))
            {
                markdown(description, &mut |url| resolve(&record, url))?;
            }
        }
        for form in &mut package.common_forms {
            let record = format!("共通フォーム {}", form.key);
            markdown(&mut form.form_description, &mut |url| resolve(&record, url))?;
        }
        for form in &mut package.form_configs {
            let record = format!("フォーム {}", form.target.key);
            markdown(&mut form.form_description, &mut |url| resolve(&record, url))?;
        }
        Ok(())
    }

    pub fn check(&self, entries: &[Entry]) -> Result<(), AppError> {
        let images: HashSet<_> = entries
            .iter()
            .filter(|e| !e.icon())
            .map(|e| &e.name)
            .collect();
        if images.len() != self.names.len() || self.names.iter().any(|n| !images.contains(n)) {
            return Err(invalid("添付と本文の対応が不正です。"));
        }
        Ok(())
    }
}

type Resolve<'a> = dyn FnMut(&str) -> Result<Option<String>, AppError> + 'a;

fn parts(parts: &mut Option<Vec<BodyPart>>, resolve: &mut Resolve<'_>) -> Result<(), AppError> {
    for part in parts.iter_mut().flatten() {
        if let BodyPart::Text { text } = part {
            markdown(text, resolve)?;
        }
    }
    Ok(())
}

fn values(value: &mut Value, resolve: &mut Resolve<'_>) -> Result<(), AppError> {
    match value {
        Value::String(text) => markdown(text, resolve)?,
        Value::Array(items) => {
            for item in items {
                values(item, resolve)?;
            }
        },
        Value::Object(fields) => {
            if fields.contains_key("url") {
                let url = fields
                    .get("url")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid("画像回答のURLが不正です。"))?;
                if let Some(url) = resolve(url)? {
                    if fields
                        .get("filename")
                        .and_then(Value::as_str)
                        .is_some_and(|name| {
                            name.contains(['/', '\\', ':']) || name.chars().any(char::is_control)
                        })
                    {
                        return Err(invalid("画像回答にパスを含むファイル名は使用できません。"));
                    }
                    fields.insert("url".into(), Value::String(url));
                } else {
                    *value = Value::Null;
                }
            } else {
                for field in fields.values_mut() {
                    values(field, resolve)?;
                }
            }
        },
        _ => {},
    }
    Ok(())
}

// Markdownの参照定義や本文に直接書かれたURL、リンク内の画像も処理する。
fn fragment(text: &str, out: &mut String, resolve: &mut Resolve<'_>) -> Result<(), AppError> {
    let mut cursor = 0;
    for (at, _) in text.match_indices(['/', 'h', 'H', 'f', 'F']) {
        if at < cursor {
            continue;
        }
        let rest = &text[at..];
        let absolute = ["http://", "https://", "file://"].iter().any(|p| {
            rest.get(..p.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(p))
        });
        if !absolute && !rest.starts_with("//") && !PREFIXES.iter().any(|p| rest.starts_with(p)) {
            continue;
        }
        let end = rest
            .find(|c: char| {
                c.is_whitespace()
                    || matches!(c, '<' | '>' | '"' | '\'' | ')' | ']' | '`' | '。' | '、')
            })
            .unwrap_or(rest.len());
        let url = &rest[..end];
        out.push_str(&text[cursor..at]);
        if let Some(path) = resolve(url)? {
            out.push_str(&path);
        } else {
            out.push_str("（参照先を除外）");
        }
        cursor = at + end;
    }
    out.push_str(&text[cursor..]);
    Ok(())
}

fn markdown(text: &mut String, resolve: &mut Resolve<'_>) -> Result<(), AppError> {
    if !text.contains(['[', '<', '/', ':']) {
        return Ok(());
    }
    let mut out = String::new();
    let mut cursor = 0;
    for (event, range) in Parser::new(text).into_offset_iter() {
        if range.start < cursor {
            continue;
        }
        let (url, image) = match event {
            Event::Start(Tag::Image { dest_url, .. }) => (dest_url, true),
            Event::Start(Tag::Link { dest_url, .. }) => (dest_url, false),
            _ => continue,
        };
        if !image && url.starts_with('#') {
            continue;
        }
        let original = &text[range.clone()];
        let safe = resolve(&url)?;
        fragment(&text[cursor..range.start], &mut out, resolve)?;
        if let Some(path) = safe {
            // Markdownの参照記法でも、取り込み後はインラインの相対URLに統一する。
            if original.starts_with('<') {
                out.push_str("[添付]");
            } else {
                let end = original
                    .rfind("](")
                    .or_else(|| original.find("]["))
                    .or_else(|| original.rfind(']'))
                    .ok_or_else(|| invalid("添付のMarkdown記法を解釈できません。"))?;
                fragment(&original[..=end], &mut out, resolve)?;
            }
            out.push('(');
            out.push_str(&path);
            out.push(')');
        } else {
            out.push_str("（参照先を除外）");
        }
        cursor = range.end;
    }
    fragment(&text[cursor..], &mut out, resolve)?;
    *text = out;
    Ok(())
}
