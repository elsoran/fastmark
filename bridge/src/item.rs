//! Review item model shared with the extension (ARCHITECTURE.md: Captured data).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use time::OffsetDateTime;
use time::format_description::FormatItem;
use time::macros::format_description;

const RFC3339_MS: &[FormatItem<'static>] =
    format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Draft,
    Sent,
    Claimed,
    NeedsInput,
    Resolved,
    Accepted,
    Reopened,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Sent => "sent",
            Self::Claimed => "claimed",
            Self::NeedsInput => "needs_input",
            Self::Resolved => "resolved",
            Self::Accepted => "accepted",
            Self::Reopened => "reopened",
        }
    }

    /// Whether the item still needs agent work.
    pub fn is_open(self) -> bool {
        matches!(
            self,
            Self::Sent | Self::Claimed | Self::NeedsInput | Self::Reopened
        )
    }

    /// Whether agents may see the item at all. Resolved and accepted items
    /// stay readable so an agent can look back at its work.
    pub fn is_visible(self) -> bool {
        self != Self::Draft
    }
}

impl fmt::Display for Status {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

fn is_zero_f64(v: &f64) -> bool {
    *v == 0.0
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Viewport {
    pub width: f64,
    pub height: f64,
    pub dpr: f64,
    pub zoom: f64,
    pub emulated: bool,
    pub mobile: bool,
    pub color_scheme: String,
    #[serde(default, skip_serializing_if = "is_zero_f64")]
    pub scroll_x: f64,
    #[serde(default, skip_serializing_if = "is_zero_f64")]
    pub scroll_y: f64,
    #[serde(default, skip_serializing_if = "is_zero_f64")]
    pub scroll_width: f64,
    #[serde(default, skip_serializing_if = "is_zero_f64")]
    pub scroll_height: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ElementContext {
    pub selector: String,
    pub tag: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub role: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub attributes: BTreeMap<String, String>,
    pub rect: Rect,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shadow_hosts: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub frame: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub styles: BTreeMap<String, String>,
    #[serde(
        default,
        rename = "outerHTML",
        skip_serializing_if = "String::is_empty"
    )]
    pub outer_html: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ancestors: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TextQuote {
    pub exact: String,
    pub prefix: String,
    pub suffix: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Anchor {
    pub selector: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset_pct: Option<Point>,
    pub doc_point: Point,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_quote: Option<TextQuote>,
}

fn is_false(v: &bool) -> bool {
    !*v
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TextEdit {
    pub original: String,
    pub replacement: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub stale: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Stroke {
    pub tool: String,
    pub points: Vec<[f64; 2]>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Drawing {
    pub bbox: Rect,
    pub strokes: Vec<Stroke>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Screenshot {
    pub role: String,
    pub blob: String,
    pub width: i32,
    pub height: i32,
}

fn is_zero_i32(v: &i32) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PageError {
    #[serde(rename = "type")]
    pub kind: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    #[serde(default, skip_serializing_if = "is_zero_i32")]
    pub status: i32,
    #[serde(default)]
    pub at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Message {
    pub author: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub agent: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
    pub at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Resolution {
    pub summary: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub commit: String,
    pub at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Item {
    pub id: String,
    pub kind: String,
    pub status: Status,
    pub comment: String,
    #[serde(default)]
    pub site: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub viewport: Viewport,
    #[serde(default)]
    pub targets: Vec<ElementContext>,
    #[serde(default)]
    pub anchor: Anchor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_edit: Option<TextEdit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawing: Option<Drawing>,
    #[serde(default)]
    pub screenshots: Vec<Screenshot>,
    #[serde(default)]
    pub errors: Vec<PageError>,
    #[serde(default)]
    pub thread: Vec<Message>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<Resolution>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

impl Default for Item {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: String::new(),
            status: Status::Draft,
            comment: String::new(),
            site: String::new(),
            url: String::new(),
            title: String::new(),
            viewport: Viewport::default(),
            targets: Vec::new(),
            anchor: Anchor::default(),
            text_edit: None,
            drawing: None,
            screenshots: Vec::new(),
            errors: Vec::new(),
            thread: Vec::new(),
            resolution: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }
}

fn is_valid_kind(s: &str) -> bool {
    matches!(s, "comment" | "pick" | "draw" | "text")
}

fn is_valid_role(s: &str) -> bool {
    matches!(s, "crop" | "before" | "after" | "viewport")
}

fn is_valid_tool(s: &str) -> bool {
    matches!(s, "pen" | "rect" | "arrow")
}

fn is_valid_err_type(s: &str) -> bool {
    matches!(s, "console" | "exception" | "rejection" | "request")
}

impl Item {
    /// Validates an item coming from the extension.
    pub fn validate(&self) -> Result<(), String> {
        if !valid_id(&self.id) {
            return Err(format!("item: bad id {:?}", self.id));
        }
        if !is_valid_kind(&self.kind) {
            return Err(format!("item: bad kind {:?}", self.kind));
        }
        for s in &self.screenshots {
            if !is_valid_role(&s.role)
                || !valid_blob(&s.blob)
                || !s.blob.starts_with(&self.id)
                || s.blob.as_bytes().get(self.id.len()) != Some(&b'-')
            {
                return Err(format!("item: bad screenshot {:?}/{:?}", s.role, s.blob));
            }
        }
        if let Some(d) = &self.drawing {
            for s in &d.strokes {
                if !is_valid_tool(&s.tool) {
                    return Err(format!("item: bad stroke tool {:?}", s.tool));
                }
            }
        }
        for e in &self.errors {
            if !is_valid_err_type(&e.kind) {
                return Err(format!("item: bad error type {:?}", e.kind));
            }
        }
        if self.comment.trim().is_empty() {
            return Err("item: comment required".to_string());
        }
        if self.comment.len() > 20_000 {
            return Err("item: comment too long".to_string());
        }
        Ok(())
    }
}

/// Accepts a 26-character Crockford base32 ULID.
pub fn valid_id(id: &str) -> bool {
    if id.len() != 26 {
        return false;
    }
    id.bytes().all(|b| {
        (b.is_ascii_digit() || b.is_ascii_uppercase()) && !matches!(b, b'I' | b'L' | b'O' | b'U')
    })
}

/// Accepts blob names made by the extension: `<ulid>-<role>.png`.
pub fn valid_blob(name: &str) -> bool {
    let b = name.as_bytes();
    if b.len() < 32 || b.len() > 44 || b[26] != b'-' || !name.ends_with(".png") {
        return false;
    }
    valid_id(&name[..26]) && is_valid_role(&name[27..name.len() - 4])
}

/// RFC 3339 UTC millisecond timestamp used throughout.
pub fn now_utc() -> String {
    format_utc(OffsetDateTime::now_utc())
}

pub fn format_utc(dt: OffsetDateTime) -> String {
    dt.format(RFC3339_MS)
        .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ids_and_blobs() {
        let id = "01JF8Q7Z3K4M5N6P7Q8R9S0T1V";
        assert!(valid_id(id));
        assert!(!valid_id("short"));
        assert!(!valid_id("01JF8Q7Z3K4M5N6P7Q8R9S0T1I"));
        assert!(valid_blob(&format!("{id}-crop.png")));
        assert!(valid_blob(&format!("{id}-viewport.png")));
        assert!(valid_blob(&format!("{id}-before.png")));
        assert!(valid_blob(&format!("{id}-after.png")));
        assert!(!valid_blob(&format!("{id}-other.png")));
        assert!(!valid_blob("../etc/passwd"));
    }

    #[test]
    fn validates_item() {
        let mut it = Item {
            id: "01JF8Q7Z3K4M5N6P7Q8R9S0T1V".into(),
            kind: "comment".into(),
            status: Status::Draft,
            comment: "Fix spacing".into(),
            ..Default::default()
        };
        assert!(it.validate().is_ok());
        it.comment = "   ".into();
        assert!(it.validate().is_err());
    }
}
