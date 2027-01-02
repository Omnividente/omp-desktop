//! Projection only. OMP 19.5.1 wrote a second display-only custom message;
//! never suppress an extension's prose or infer a pair from similar headings.
use crate::models::{
    TranscriptCompactionMethod as Method, TranscriptEntry, TranscriptEntryCategory as Category,
    TranscriptIdleCompaction as Idle, TranscriptIdleTrigger as Trigger,
};
use serde::{de::IgnoredAny, Deserialize, Deserializer};
use std::collections::{HashMap, HashSet};

const MARKER: &str = "idle-compaction-marker";

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}
fn exists<'de, D: Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    IgnoredAny::deserialize(d).map(|_| true)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Link<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    id: &'a str,
    // Required, though null is legitimate on a root.
    #[serde(deserialize_with = "Option::deserialize")]
    parent_id: Option<&'a str>,
    #[serde(default, deserialize_with = "exists")]
    active_leaf_id: bool,
}

// OMP's optional runtime-identity.ts stamp. Never return any of its strings.
#[derive(Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Runtime<'a> {
    version: &'a str,
    #[serde(default, deserialize_with = "present")]
    commit: Option<&'a str>,
    #[serde(default, deserialize_with = "present")]
    branch: Option<&'a str>,
    #[serde(default, deserialize_with = "present")]
    diff: Option<&'a str>,
    #[serde(default, deserialize_with = "present")]
    label: Option<&'a str>,
}

impl Runtime<'_> {
    fn bounded(&self) -> bool {
        !self.version.is_empty()
            && [
                Some(self.version),
                self.commit,
                self.branch,
                self.diff,
                self.label,
            ]
            .into_iter()
            .flatten()
            .all(|s| s.len() <= 512 && !s.chars().any(char::is_control))
    }
}

// The persisted timestamp is itself visible text on a service entry. Refuse
// custom notes, a missing time, normalized leap seconds and reversed clocks.
fn iso_millis(text: &str) -> Option<i128> {
    const SHAPE: &[u8] = b"0000-00-00T00:00:00.000Z";
    let b = text.as_bytes();
    if b.len() != SHAPE.len()
        || !b.iter().zip(SHAPE).all(|(&c, &p)| {
            if p == b'0' {
                c.is_ascii_digit()
            } else {
                c == p
            }
        })
        || b[17] >= b'6'
    {
        return None;
    }
    let at =
        time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339).ok()?;
    Some(at.unix_timestamp_nanos() / 1_000_000)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Marker<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    custom_type: &'a str,
    id: &'a str,
    #[serde(rename = "parentId")]
    _parent_id: &'a str,
    timestamp: &'a str,
    #[serde(borrow, default, deserialize_with = "present")]
    runtime: Option<Runtime<'a>>,
    display: bool,
    attribution: &'a str,
    exclude_from_context: bool,
    content: &'a str,
    details: Details,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Details {
    method: Method,
    trigger: Trigger,
    tokens_before: u64,
    #[serde(default, deserialize_with = "present")]
    tokens_after: Option<u64>,
    #[serde(default, deserialize_with = "present")]
    tokens_freed: Option<u64>,
    #[serde(default, deserialize_with = "present")]
    fallback_from: Option<Method>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Summary<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    id: &'a str,
    timestamp: &'a str,
    #[serde(borrow, default, deserialize_with = "present")]
    runtime: Option<Runtime<'a>>,
    #[serde(rename = "summary")]
    _summary: std::borrow::Cow<'a, str>,
    #[serde(rename = "firstKeptEntryId")]
    _first_kept: &'a str,
    #[serde(default, deserialize_with = "present")]
    method: Option<Method>,
    tokens_before: u64,
    #[serde(default, deserialize_with = "present")]
    tokens_after: Option<u64>,
    #[serde(default, deserialize_with = "exists")]
    idle: bool,
    #[serde(default)]
    from_extension: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Message<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(rename = "id")]
    _id: &'a str,
    #[serde(rename = "parentId")]
    _parent_id: &'a str,
    timestamp: &'a str,
    #[serde(borrow, default, deserialize_with = "present")]
    runtime: Option<Runtime<'a>>,
    #[serde(borrow)]
    message: Eval<'a>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Eval<'a> {
    role: &'a str,
    custom_type: &'a str,
    display: bool,
    #[serde(rename = "content")]
    _content: String,
    timestamp: u64,
    #[serde(default, deserialize_with = "present")]
    attribution: Option<&'a str>,
}

fn stock_eval(row: &[u8], runtime: &Option<Runtime<'_>>) -> Option<i128> {
    let r: Message = serde_json::from_slice(row).ok()?;
    let at = iso_millis(r.timestamp)?;
    (r.kind == "message" && r.runtime.as_ref() == runtime.as_ref()
        && r.message.role == "custom" && r.message.custom_type == "eval-state-context"
        && !r.message.display && r.message.attribution.is_none_or(|a| a == "agent")
        // The snapshot is constructed before the summary is committed, then
        // appended in its own envelope. Its creation can predate the summary.
        && i128::from(r.message.timestamp) <= at)
        .then_some(at)
}

fn labels(method: Method) -> (&'static str, &'static str) {
    match method {
        Method::Remote => ("Server compacted", "Server compaction"),
        Method::Snapcompact => ("Snapcompacted", "Snapcompact"),
        Method::Handoff => ("Handed off", "Handoff"),
        Method::Soft => ("Soft compacted", "Soft compaction"),
        Method::Shake => ("Shaken", "Shake"),
        Method::Spotlight => ("Spotlighted", "Spotlight"),
        Method::Smolscan => ("Smolscanned", "Smolscan"),
    }
}

// v19.5.1 pi-utils/format: below 10 of a unit use JS toFixed(1), otherwise
// Math.round. Rust's ties-to-even differs from toFixed at exact binary ties.
fn compact_number(n: u64) -> String {
    let (unit, suffix) = match n {
        0..=999 => return n.to_string(),
        1_000..=999_999 => (1_000, "K"),
        1_000_000..=999_999_999 => (1_000_000, "M"),
        _ => (1_000_000_000, "B"),
    };
    let scaled = n as f64 / unit as f64;
    let digits = if n < 10 * unit {
        let s = if matches!(scaled.fract(), 0.25 | 0.75) {
            format!("{:.1}", (scaled * 10.).round() / 10.)
        } else {
            format!("{scaled:.1}")
        };
        s.strip_suffix(".0").unwrap_or(&s).to_owned()
    } else {
        format!("{:.0}", scaled.round())
    };
    format!("{digits}{suffix}")
}

impl Details {
    fn canonical_label(&self) -> String {
        let action = labels(self.method).0;
        let when = match self.trigger {
            Trigger::ColdResume => " [cold]",
            Trigger::IdleTimer => " · while idle",
            Trigger::ModelSwitch => " · on model switch",
        };
        let before = compact_number(self.tokens_before);
        let delta = match self.tokens_after {
            Some(after) if self.tokens_before > 0 => {
                format!("{before} → {} tokens", compact_number(after))
            }
            _ => format!("{before} tokens"),
        };
        let mut label = format!("{action}{when} · {delta}");
        if let Some(from) = self.fallback_from.filter(|m| *m != self.method) {
            label.push_str(" · fallback from ");
            label.push_str(labels(from).1);
        }
        label
    }
}

struct Pair {
    marker: usize,
    divider: usize,
    info: Details,
}

fn pair(
    previous: [&[u8]; 2],
    line: usize,
    row: &[u8],
    marker_index: usize,
    entries: &[TranscriptEntry],
) -> Option<Pair> {
    let marker: Marker = serde_json::from_slice(row).ok()?;
    let info = marker.details;
    if marker.kind != "custom_message"
        || marker.custom_type != MARKER
        || !marker.display
        || marker.attribution != "agent"
        || !marker.exclude_from_context
        || marker.id != entries[marker_index].id
        || info.tokens_before > (1 << 53) - 1
        || info.tokens_after.is_some_and(|n| n > (1 << 53) - 1)
        || info.tokens_freed.is_some_and(|n| {
            info.tokens_after
                .map(|after| info.tokens_before.saturating_sub(after))
                != Some(n)
        })
        || marker.content != info.canonical_label()
    {
        return None;
    }
    let marker_time = iso_millis(marker.timestamp)?;
    let eval_time = stock_eval(previous[1], &marker.runtime);
    let distance = if eval_time.is_some() { 2 } else { 1 };
    let summary: Summary = serde_json::from_slice(previous[2 - distance]).ok()?;
    let summary_time = iso_millis(summary.timestamp)?;
    if summary.kind != "compaction"
        || summary.runtime != marker.runtime
        || marker.runtime.as_ref().is_some_and(|r| !r.bounded())
        || summary_time > marker_time
        || eval_time.is_some_and(|t| t < summary_time || t > marker_time)
        || summary.idle
        || summary.from_extension
        || summary.method.unwrap_or(Method::Soft) != info.method
        || summary.tokens_before != info.tokens_before
        || summary.tokens_after != info.tokens_after
    {
        return None;
    }
    let divider_id = format!("compaction-{}-{}", line.checked_sub(distance)?, summary.id);
    // Eval is not removed, whether or not its current projection has a row.
    let divider = (marker_index.saturating_sub(distance)..marker_index)
        .find(|&i| entries[i].id == divider_id && entries[i].category == Category::Compaction)?;
    Some(Pair {
        marker: marker_index,
        divider,
        info,
    })
}

/// Only called on a stable, complete, bound capture. No second file read.
/// A fork, duplicate, malformed link, concatenation or gap means leave the
/// whole projection alone. Re-scan only when an actual marker was projected.
pub(super) fn fold(
    bytes: &[u8],
    entries: &mut Vec<TranscriptEntry>,
    matched: &mut Option<usize>,
    source_ids: &HashMap<String, usize>,
) {
    let candidates: HashMap<_, _> = entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e.category == Category::Service && e.kind.as_deref() == Some(MARKER))
        .map(|(i, e)| (e.id.as_str(), i))
        .collect();
    if candidates.is_empty() {
        return;
    }
    let mut rows = bytes.split_inclusive(|b| *b == b'\n').enumerate();
    let Some((_, first)) = rows.next() else {
        return;
    };
    let Ok(mut header) = serde_json::from_slice::<crate::saved_branch::BranchRecord>(first) else {
        return;
    };
    if header.value["type"] == "title" {
        if !header.unique_fields || !crate::saved_branch::is_title_slot(&header.value, first) {
            return;
        }
        let Some((_, row)) = rows.next() else { return };
        let Ok(next) = serde_json::from_slice(row) else {
            return;
        };
        header = next;
    }
    if !header.unique_fields
        || header.value["type"] != "session"
        || header.value["version"] != 3
        || header.value["parentSession"]
            .as_str()
            .is_some_and(|p| p.starts_with("codex:"))
    {
        return;
    }
    let mut pairs = Vec::new();
    let mut last_id = None;
    let mut previous: [&[u8]; 2] = [&[], &[]];
    for (line, row) in rows {
        let Ok(link) = serde_json::from_slice::<Link>(row) else {
            return;
        };
        if link.kind == "session"
            || link.active_leaf_id
            || link.parent_id != last_id
            || source_ids.get(link.id) != Some(&1)
        {
            return;
        }
        if link.kind == "custom_message" {
            if let Some(p) = candidates
                .get(link.id)
                .and_then(|i| pair(previous, line, row, *i, entries))
            {
                pairs.push(p);
            }
        }
        last_id = Some(link.id);
        previous = [previous[1], row];
    }
    if pairs.is_empty() {
        return;
    }
    let mut remove = HashSet::new();
    for p in pairs {
        let divider = &mut entries[p.divider];
        divider.compaction_method = Some(p.info.method);
        divider.context_tokens_before = Some(p.info.tokens_before);
        divider.context_tokens_after = p.info.tokens_after;
        divider.idle_compaction = Some(Idle {
            trigger: p.info.trigger,
            fallback_from: p.info.fallback_from.filter(|m| *m != p.info.method),
        });
        remove.insert(p.marker);
    }
    if let Some(i) = matched {
        *i -= remove.iter().filter(|n| **n < *i).count();
    }
    let mut index = 0;
    entries.retain(|_| {
        let keep = !remove.contains(&index);
        index += 1;
        keep
    });
}
