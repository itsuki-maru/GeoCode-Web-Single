use crate::{
    error::AppError,
    handler::marker_forms::validate_config,
    model::{MarkerFormConfigUpdate, MarkerFormField, MarkerFormSchema},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CommonFormDraft {
    name: String,
    description: String,
    fields: Vec<DraftField>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct DraftField {
    label: String,
    #[serde(rename = "type")]
    field_type: String,
    required: bool,
    #[serde(default)]
    choices: Vec<String>,
    max_length: Option<usize>,
}

pub(crate) fn common_form_config(
    name: String,
    description: String,
    form_schema: MarkerFormSchema,
) -> MarkerFormConfigUpdate {
    MarkerFormConfigUpdate {
        form_title: name,
        form_description: description,
        form_schema,
        enabled: true,
        source_form: None,
        password_mode: String::new(),
        password: None,
    }
}

impl CommonFormDraft {
    fn schema(&self, operation_id: Uuid) -> MarkerFormSchema {
        let fields = self
            .fields
            .iter()
            .enumerate()
            .map(|(index, field)| {
                MarkerFormField {
                    // 同じ確認操作を再送しても、項目のIDと順序を維持する。
                    id: format!("f_{}_{}", operation_id.simple(), index + 1),
                    label: field.label.trim().to_owned(),
                    field_type: field.field_type.clone(),
                    required: field.required,
                    choices: field.choices.iter().map(|c| c.trim().to_owned()).collect(),
                    max_length: field.max_length,
                }
            })
            .collect();
        MarkerFormSchema { fields }
    }

    pub(crate) fn validate(&self) -> Result<(), AppError> {
        self.prepare(Uuid::nil()).map(drop)
    }

    pub(crate) fn prepare(&self, operation_id: Uuid) -> Result<MarkerFormConfigUpdate, AppError> {
        if self.name.chars().any(char::is_control) {
            return Err(AppError::Validation(
                "フォーム名に制御文字は使用できません。".into(),
            ));
        }
        if self.description.contains('\0') {
            return Err(AppError::Validation(
                "フォームの説明にNUL文字は使用できません。".into(),
            ));
        }
        for field in &self.fields {
            if field.label.chars().any(char::is_control) {
                return Err(AppError::Validation(
                    "項目名に制御文字は使用できません。".into(),
                ));
            }
            if !field.choices.is_empty() && !matches!(field.field_type.as_str(), "select" | "radio")
            {
                return Err(AppError::Validation(
                    "選択肢はセレクトまたはラジオボタンに指定してください。".into(),
                ));
            }
            if field.max_length.is_some()
                && !matches!(field.field_type.as_str(), "text" | "textarea")
            {
                return Err(AppError::Validation(
                    "最大文字数はテキスト項目に指定してください。".into(),
                ));
            }
            if field
                .choices
                .iter()
                .any(|choice| choice.chars().any(char::is_control))
            {
                return Err(AppError::Validation(
                    "選択肢に改行などの制御文字は使用できません。".into(),
                ));
            }
        }
        let config = common_form_config(
            self.name.trim().to_owned(),
            self.description.trim().to_owned(),
            self.schema(operation_id),
        );
        validate_config(&config)?;
        Ok(config)
    }
}

pub(crate) fn action_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["type", "name", "description", "fields"],
        "properties": {
            "type": {"const": "create_common_form"},
            "name": {"type": "string", "minLength": 1, "maxLength": 100},
            "description": {"type": "string", "maxLength": 1000},
            "fields": {
                "type": "array", "minItems": 1, "maxItems": 30,
                "items": {
                    "type": "object", "additionalProperties": false,
                    "required": ["label", "type", "required"],
                    "properties": {
                        "label": {"type": "string", "minLength": 1, "maxLength": 80},
                        "type": {"enum": ["text", "textarea", "number", "date", "select", "radio", "checkbox", "image"]},
                        "required": {"type": "boolean"},
                        "choices": {"type": "array", "maxItems": 30, "items": {"type": "string", "minLength": 1, "maxLength": 100}},
                        "max_length": {"type": ["integer", "null"], "minimum": 1, "maximum": 5000}
                    }
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // 複数行の説明は保持し、1行項目の制御文字と説明中のNULは準備段階で拒否する。
    #[test]
    fn rejects_control_characters_in_single_line_values_and_nul_in_descriptions() {
        let valid = json!({
            "name":"道路点検","description":"路線名を記録\n現場で入力",
            "fields":[{"label":"危険度","type":"select","required":true,"choices":["低","高"]}]
        });
        let draft = serde_json::from_value::<CommonFormDraft>(valid.clone()).unwrap();
        assert_eq!(
            draft.prepare(Uuid::nil()).unwrap().form_description,
            "路線名を記録\n現場で入力"
        );
        for (path, bad_value) in [
            ("/name", "道路点検\r"),
            ("/description", "路線\0名"),
            ("/fields/0/label", "\t危険度"),
            ("/fields/0/choices/0", "低\u{007f}"),
        ] {
            let mut value = valid.clone();
            *value.pointer_mut(path).unwrap() = json!(bad_value);
            let draft: CommonFormDraft = serde_json::from_value(value).unwrap();
            assert!(draft.validate().is_err(), "{path}");
        }
    }
}
