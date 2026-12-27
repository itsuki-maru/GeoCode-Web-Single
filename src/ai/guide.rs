//! 公開マニュアルの索引から質問に関連する抜粋を選び、実在する参照先を返す。
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

#[derive(Deserialize)]
struct GuideIndex {
    chapters: Vec<GuideEntry>,
}

#[derive(Deserialize)]
struct GuideEntry {
    id: String,
    title: String,
    url: String,
    excerpt: String,
    #[serde(default)]
    sections: Vec<GuideEntry>,
}

#[derive(Serialize)]
pub(crate) struct Passage<'a> {
    id: &'a str,
    title: &'a str,
    chapter: &'a str,
    excerpt: &'a str,
    #[serde(skip)]
    url: &'a str,
}

struct SearchIndex {
    passages: Vec<Passage<'static>>,
    matches: HashMap<[char; 2], Vec<(usize, usize)>>,
}

static GUIDE: LazyLock<GuideIndex> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../docs/ai-user-guide-index.json"))
        .expect("同梱の公開マニュアル索引を読み込めません")
});

// 日本語の分かち書きを要求せず、連続する2文字で見出し・親章・本文を検索する。
fn terms(text: &str) -> HashSet<[char; 2]> {
    let chars: Vec<_> = text.to_lowercase().chars().collect();
    chars
        .windows(2)
        .filter(|pair| {
            pair.iter().all(|c| c.is_alphanumeric())
                && !pair.iter().all(|c| ('ぁ'..='ゖ').contains(c))
        })
        .map(|pair| [pair[0], pair[1]])
        .collect()
}

static SEARCH: LazyLock<SearchIndex> = LazyLock::new(|| {
    let mut passages = Vec::new();
    let mut matches: HashMap<_, Vec<_>> = HashMap::new();
    for chapter in &GUIDE.chapters {
        for entry in std::iter::once(chapter).chain(&chapter.sections) {
            if entry.excerpt.is_empty() {
                continue;
            }
            let mut weights = HashMap::new();
            for (field, weight) in [(&entry.excerpt, 1), (&chapter.title, 3), (&entry.title, 8)] {
                for term in terms(field) {
                    weights.insert(term, weight);
                }
            }
            for (term, weight) in weights {
                matches
                    .entry(term)
                    .or_default()
                    .push((passages.len(), weight));
            }
            passages.push(Passage {
                id: &entry.id,
                title: &entry.title,
                chapter: &chapter.title,
                excerpt: &entry.excerpt,
                url: &entry.url,
            });
        }
    }
    SearchIndex { passages, matches }
});

fn score(text: &str) -> Vec<usize> {
    let mut query = text.to_owned();
    for phrase in ["操作方法", "使い方", "やり方", "方法", "教えて"] {
        query = query.replace(phrase, " ");
    }
    for (alias, official) in [
        ("ピン", "マーカー"),
        ("シェア", "共有"),
        ("現在地", "現在位置"),
        ("測る", "計測"),
        ("測り", "計測"),
        ("測定", "計測"),
        ("追加", "作成"),
        ("プリント", "印刷"),
    ] {
        if text.contains(alias) {
            query.push(' ');
            query.push_str(official);
        }
    }
    let mut scores = vec![0; SEARCH.passages.len()];
    for term in terms(&query) {
        if let Some(found) = SEARCH.matches.get(&term) {
            let rarity = 1 + (scores.len() / found.len()).ilog2() as usize;
            for &(index, weight) in found {
                scores[index] += weight * rarity;
            }
        }
    }
    scores
}

pub(crate) fn candidates(
    message: &str,
    previous_question: Option<&str>,
) -> Vec<&'static Passage<'static>> {
    let current = score(message);
    let previous = previous_question.map(score);
    let mut ranked: Vec<_> = current
        .iter()
        .enumerate()
        .filter_map(|(index, &value)| {
            let context = previous.as_ref().map_or(0, |scores| scores[index]);
            (value > 0).then_some((value * 3 + context.min(value * 2), index))
        })
        .collect();
    // 「それはどうやるの？」など、今回の発話に検索語がない場合は直前の質問を使う。
    if ranked.is_empty()
        && let Some(scores) = previous
    {
        ranked.extend(
            scores
                .into_iter()
                .enumerate()
                .filter_map(|(i, s)| (s > 0).then_some((s, i))),
        );
    }
    ranked.sort_unstable_by_key(|&(score, index)| (std::cmp::Reverse(score), index));
    ranked
        .into_iter()
        .take(8)
        .map(|(_, index)| &SEARCH.passages[index])
        .collect()
}

// 公開ガイドの抜粋にある固定値は、回答に使うときだけこの環境の実効上限に置き換える。
pub(crate) fn help_context(candidates: &[&Passage], upload_mib: usize) -> Value {
    let mut help = json!(candidates);
    for (index, passage) in candidates.iter().enumerate() {
        if passage.id == "guide-section-15-1" {
            help[index]["excerpt"] = json!(passage.excerpt.replace(
                "1 ファイルの上限は 100MB です。",
                &format!("1 ファイルの上限は {upload_mib} MiB です。")
            ));
        }
    }
    help
}

pub(crate) fn extend_schema(schema: &mut Value, candidates: &[&Passage]) {
    let ids: Vec<_> = std::iter::once(Value::Null)
        .chain(candidates.iter().map(|p| json!(p.id)))
        .collect();
    schema["properties"]["guide_id"] = json!({"enum": ids});
    schema["required"]
        .as_array_mut()
        .unwrap()
        .push(json!("guide_id"));
}

pub(crate) fn attach_reference(
    response: &mut Value,
    id: &Value,
    candidates: &[&Passage],
    structured: bool,
) {
    if id.is_null() || response["outcome"] == "denied" || response["outcome"] == "clarify" {
        return;
    }
    let passage = candidates.iter().find(|p| Some(p.id) == id.as_str());
    let Some(p) =
        passage.filter(|_| response["outcome"] == "answer" && response["action"].is_null())
    else {
        *response = json!({"message":"どの画面で、どの操作をしたいか教えてください。","action":null,"outcome":"clarify"});
        return;
    };
    if structured {
        response["guide_link"] = json!({"title": p.title, "url": p.url});
    } else {
        response["message"] = json!(format!(
            "{}\n\n{}\n{}",
            response["message"].as_str().unwrap_or_default(),
            p.title,
            p.url
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_operation_and_uses_the_previous_question_for_followups() {
        for (message, previous, expected) in [
            (
                "フォームの公開 URL を共有するには？",
                None,
                "guide-section-14-3",
            ),
            ("自分の現在位置を共有するには？", None, "guide-section-24-3"),
            ("地図にピンを追加するには？", None, "guide-section-8-2"),
            ("距離を測るには？", None, "guide-section-13-8"),
            (
                "それを印刷するには？",
                Some("通常地図で色分けするには？"),
                "guide-section-16-5",
            ),
            (
                "それはどうやるの？",
                Some("自分の現在位置を共有するには？"),
                "guide-section-24-3",
            ),
        ] {
            assert_eq!(candidates(message, previous)[0].id, expected, "{message}");
        }
        assert!(candidates("使い方を教えて", None).is_empty());
    }

    #[test]
    fn file_help_uses_the_configured_limit_without_modifying_the_index() {
        let selected = candidates("画像の対応形式と1ファイルの上限", None);
        let index = selected
            .iter()
            .position(|p| p.id == "guide-section-15-1")
            .unwrap();
        for size in [500, 100] {
            let help = help_context(&selected, size);
            let excerpt = help[index]["excerpt"].as_str().unwrap();
            assert!(excerpt.contains("PNG"));
            assert!(excerpt.contains(&format!("{size} MiB")));
            assert!(!excerpt.contains("100MB"));
        }
    }

    #[test]
    fn rejects_unoffered_references_and_keeps_clarifications_unlinked() {
        let candidates = candidates("距離を測るには？", None);
        for id in ["guide-section-14-3", "https://example.com/"] {
            let mut response = json!({"message":"測ります。","outcome":"answer","action":null});
            attach_reference(&mut response, &json!(id), &candidates, true);
            assert_eq!(response["outcome"], "clarify");
            assert!(response.get("guide_link").is_none());
        }
        let mut response = json!({"message":"どの画面ですか？","outcome":"clarify","action":null});
        attach_reference(&mut response, &json!(candidates[0].id), &candidates, true);
        assert!(response.get("guide_link").is_none());
    }
}
