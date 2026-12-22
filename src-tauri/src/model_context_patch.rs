// Pure edits for an explicit static model's local window. Never reserialize models.yml.
use serde::Deserialize;
use serde_json::{json, Value};
use serde_saphyr::Spanned;
use std::{collections::BTreeMap, ops::Range};

const MARKER: &str = " # omp-desktop: context window";
const MAX_FILE_BYTES: usize = 1_048_576;
const MIN_WINDOW: u64 = 32_768;
const MAX_JS_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Deserialize)]
struct Document {
    providers: BTreeMap<String, Spanned<Value>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Provider {
    model_overrides: Option<Spanned<BTreeMap<String, Spanned<Value>>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Edit {
    Lower { observed: u64, requested: u64 },
    DeclaredLower { requested: u64 },
    Restore { observed: u64 },
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ManualInsertion {
    pub before_line: usize,
    pub yaml: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Change {
    pub contents: String,
    pub expected_window: u64,
    pub declared_window: u64,
    pub output_tokens: u64,
    pub manual_insertion: Option<ManualInsertion>,
}

pub(super) fn plan(source: &str, provider_id: &str, model_id: &str, edit: Edit) -> Option<Change> {
    if source.len() > MAX_FILE_BYTES
        || source
            .as_bytes()
            .iter()
            .enumerate()
            .any(|(i, byte)| *byte == b'\r' && source.as_bytes().get(i + 1) != Some(&b'\n'))
        || source.contains(['\u{0085}', '\u{2028}', '\u{2029}'])
        || model_id.is_empty()
        || model_id.len() > 256
        || model_id.chars().any(char::is_control)
        || matches!(model_id, "__proto__" | "constructor" | "prototype")
    {
        return None;
    }
    let document: Document = serde_saphyr::from_str(source).ok()?;
    let provider = document.providers.get(provider_id)?;
    if !provider.value.is_object() {
        return None;
    }
    let provider_line = first_block_line(source, provider)?;
    // Don't infer the baseline from a possibly cached or discovered catalog row.
    if provider.value.get("discovery").is_some() || provider.value.get("maxContextWindow").is_some()
    {
        return None;
    }
    let models = provider.value.get("models")?.as_array()?;
    let mut matching = models
        .iter()
        .filter(|model| model.get("id").and_then(Value::as_str) == Some(model_id));
    let model = matching.next()?;
    if matching.next().is_some() || model.get("maxContextWindow").is_some() {
        return None;
    }
    let baseline = model.get("contextWindow")?.as_u64()?;
    let output = model.get("maxTokens")?.as_u64()?;
    let manual_only = matches!(edit, Edit::DeclaredLower { .. });
    let edit = match edit {
        // A read-only plan deliberately doesn't run the runtime's model listing:
        // it can load extensions and do network discovery on an empty cache.
        Edit::DeclaredLower { requested } => {
            // The suggested key must affect only this model; YAML quoting does
            // not escape OMP's wildcard.
            if model_id.contains('*') {
                return None;
            }
            let api = model
                .get("api")
                .or_else(|| provider.value.get("api"))
                .and_then(Value::as_str);
            if !supported_manual_api(api)
                || model
                    .get("kind")
                    .is_some_and(|kind| kind.as_str() != Some("chat"))
            {
                return None;
            }
            Edit::Lower {
                observed: baseline,
                requested,
            }
        }
        edit => edit,
    };
    if baseline > MAX_JS_INTEGER || output == 0 {
        return None;
    }
    let acceptable = |window| window >= MIN_WINDOW && window > output && window < baseline;

    let spans;
    let overrides = if provider.value.get("modelOverrides").is_some() {
        // Parse the selected provider's *nested* span from the whole source (not a
        // reserialized subtree). Reject explicit null/flow/aliased mappings.
        spans = serde_saphyr::from_str::<SpannedProviders>(source).ok()?;
        let overrides = spans.providers.get(provider_id)?.model_overrides.as_ref()?;
        // OMP layers all matching wildcards. Without a live observation,
        // refuse any layer that could invalidate the static model or its limits.
        if manual_only
            && overrides.value.iter().any(|(key, entry)| {
                wildcard_matches(key, model_id) && blocks_manual_plan(&entry.value)
            })
        {
            return None;
        }
        let line = first_block_line(source, overrides)?;
        if line.indent.len() <= provider_line.indent.len() {
            return None;
        }
        Some((overrides, line))
    } else {
        None
    };
    let current = overrides
        .as_ref()
        .and_then(|(overrides, _)| overrides.value.get(model_id));
    let key = serde_json::to_string(model_id).ok()?;
    let mut intended: Value = serde_saphyr::from_str(source).ok()?;
    let selected = intended
        .get_mut("providers")?
        .get_mut(provider_id)?
        .as_object_mut()?;
    let mut modified = source.to_owned();
    let mut manual_insertion = None;
    let expected_window = match edit {
        Edit::Lower {
            observed,
            requested,
        } if observed == baseline && acceptable(requested) && current.is_none() => {
            let annotation = if manual_only { "" } else { MARKER };
            let (start, block) = if let Some((_, line)) = &overrides {
                let rows = selected.get_mut("modelOverrides")?.as_object_mut()?;
                rows.insert(model_id.to_owned(), json!({ "contextWindow": requested }));
                (
                    line.start,
                    row(line.indent, line.newline, &key, requested, annotation),
                )
            } else {
                let indent = provider_line.indent;
                let nl = provider_line.newline;
                let block = format!(
                    "{indent}modelOverrides:{annotation}{nl}{}",
                    row(&format!("{indent}  "), nl, &key, requested, annotation)
                );
                selected.insert(
                    "modelOverrides".to_owned(),
                    json!({ model_id: { "contextWindow": requested } }),
                );
                (provider_line.start, block)
            };
            modified.insert_str(start, &block);
            manual_insertion = Some(ManualInsertion {
                before_line: source
                    .get(..start)?
                    .bytes()
                    .filter(|byte| *byte == b'\n')
                    .count()
                    + 1,
                yaml: block,
            });
            requested
        }
        Edit::Restore { observed }
            if acceptable(observed)
                && current
                    .is_some_and(|entry| entry.value == json!({ "contextWindow": observed })) =>
        {
            let (_, line) = overrides.as_ref()?;
            let block = row(line.indent, line.newline, &key, observed, MARKER);
            let records = selected.get_mut("modelOverrides")?.as_object_mut()?;
            // Anchor the generated row at the parsed value of the exact provider
            // and ID, never a byte-identical row under a different provider.
            let value_line = first_block_line(source, current?)?;
            let key_line_length = block.split_once('\n')?.0.len() + 1;
            let start = value_line.start.checked_sub(key_line_length)?;
            let removal = start..start.checked_add(block.len())?;
            if source.get(removal.clone())? != block || !source.get(..start)?.ends_with('\n') {
                return None;
            }
            if records.len() == 1 {
                let indent = provider_line.indent;
                let nl = line.newline;
                let header = format!("{indent}modelOverrides:{MARKER}{nl}");
                let start = removal.start.checked_sub(header.len())?;
                if start.checked_add(header.len())? != removal.start
                    || source.get(start..removal.start)? != header
                    || !source.get(..start)?.ends_with('\n')
                    || removal.start != line.start
                {
                    return None;
                }
                let section = start..removal.end;
                // External comments/blank lines immediately following the row
                // are allowed only when they're not nested in the created section.
                if has_following_nested_comment(source, &section, indent.len()) {
                    return None;
                }
                selected.remove("modelOverrides")?;
                modified.replace_range(section, "");
            } else {
                records.remove(model_id)?;
                modified.replace_range(removal, "");
            }
            baseline
        }
        _ => return None,
    };
    if modified.len() > MAX_FILE_BYTES {
        return None;
    }
    let reparsed: Value = serde_saphyr::from_str(&modified).ok()?;
    (reparsed == intended).then_some(Change {
        contents: modified,
        expected_window,
        declared_window: baseline,
        output_tokens: output,
        manual_insertion,
    })
}

fn supported_manual_api(api: Option<&str>) -> bool {
    matches!(
        api,
        Some("openai-completions" | "openai-responses" | "anthropic-messages")
    )
}

fn blocks_manual_plan(override_value: &Value) -> bool {
    !override_value.is_object()
        || ["contextWindow", "maxContextWindow", "maxTokens"]
            .iter()
            .any(|field| override_value.get(*field).is_some())
        || override_value
            .get("api")
            .is_some_and(|api| !supported_manual_api(api.as_str()))
        || override_value
            .get("kind")
            .is_some_and(|kind| kind.as_str() != Some("chat"))
}

// OMP matches the whole ID case-sensitively: only '*' is special, including across '/'.
fn wildcard_matches(key: &str, id: &str) -> bool {
    let mut parts = key.split('*');
    let (Some(head), Some(tail)) = (parts.next(), parts.next_back()) else {
        return false;
    };
    let Some(mut middle) = id.strip_prefix(head).and_then(|s| s.strip_suffix(tail)) else {
        return false;
    };
    for part in parts {
        let Some((_, rest)) = middle.split_once(part) else {
            return false;
        };
        middle = rest;
    }
    true
}

#[derive(Deserialize)]
struct SpannedProviders {
    providers: BTreeMap<String, Provider>,
}

struct Line<'a> {
    start: usize,
    indent: &'a str,
    newline: &'static str,
}

fn first_block_line<'a, T>(source: &'a str, block: &Spanned<T>) -> Option<Line<'a>> {
    if block.defined != block.referenced {
        return None;
    }
    let span = block.referenced.span();
    if span.byte_len()? != 0 {
        return None;
    }
    let offset = usize::try_from(span.byte_offset()?).ok()?;
    let start = source.get(..offset)?.rfind('\n')? + 1;
    let indent = source.get(start..offset)?;
    if !(1..=64).contains(&indent.len()) || !indent.bytes().all(|b| b == b' ') {
        return None;
    }
    let first = source.get(offset..)?.split_once('\n')?.0;
    let newline = if first.ends_with('\r') { "\r\n" } else { "\n" };
    Some(Line {
        start,
        indent,
        newline,
    })
}

fn row(indent: &str, newline: &str, key: &str, window: u64, annotation: &str) -> String {
    format!("{indent}{key}:{annotation}{newline}{indent}  contextWindow: {window}{newline}")
}

fn has_following_nested_comment(
    source: &str,
    removed: &Range<usize>,
    parent_indent: usize,
) -> bool {
    source[removed.end..]
        .lines()
        .find(|line| !line.trim().is_empty())
        .is_some_and(|line| {
            line.trim_start().starts_with('#')
                && line.len() - line.trim_start().len() > parent_indent
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = concat!(
        "# Default model descriptions (тест)\n",
        "providers:\n",
        "  alpha:\n",
        "    # Leave this comment\n",
        "    baseUrl: https://example.invalid\n",
        "    api: openai-completions\n",
        "    apiKey: FAKE_RUNTIME_ENV\n",
        "    models:\n",
        "      - id: \"org/model:\\\"\"\n",
        "        contextWindow: 600000\n",
        "        maxTokens: 16000\n",
        "      - id: neighbour\n",
        "        contextWindow: 640000\n",
        "        maxTokens: 16000\n",
        "  beta:\n",
        "    models:\n",
        "      - id: \"org/model:\\\"\"\n",
        "        contextWindow: 650000\n",
        "        maxTokens: 16000\n",
    );
    const MODEL: &str = "org/model:\"";
    const LOWER: Edit = Edit::Lower {
        observed: 600_000,
        requested: 500_000,
    };
    const RESTORE: Edit = Edit::Restore { observed: 500_000 };

    fn round_trip(source: &str) {
        let change = plan(source, "alpha", MODEL, LOWER).unwrap();
        assert_eq!(change.expected_window, 500_000);
        assert!(change.contents.contains(MARKER));
        assert!(plan(&change.contents, "alpha", MODEL, LOWER).is_none());
        assert!(plan(&change.contents, "beta", MODEL, RESTORE).is_none());
        let restored = plan(&change.contents, "alpha", MODEL, RESTORE).unwrap();
        assert_eq!(restored.expected_window, 600_000);
        assert_eq!(restored.contents, source);
    }

    #[test]
    fn new_override_round_trip_preserves_original_lf_and_crlf_bytes() {
        round_trip(SAMPLE);
        round_trip(&SAMPLE.replace('\n', "\r\n"));
    }

    #[test]
    fn manual_block_replays_only_the_validated_insertion_without_exposing_other_yaml() {
        for source in [SAMPLE.to_owned(), SAMPLE.replace('\n', "\r\n")] {
            let change = plan(
                &source,
                "alpha",
                MODEL,
                Edit::DeclaredLower { requested: 500_000 },
            )
            .unwrap();
            assert_eq!(change.declared_window, 600_000);
            let manual = change.manual_insertion.unwrap();
            let offset = source
                .match_indices('\n')
                .nth(manual.before_line - 2)
                .unwrap()
                .0
                + 1;
            let mut replayed = source.clone();
            replayed.insert_str(offset, &manual.yaml);
            assert_eq!(replayed, change.contents);
            assert!(manual.yaml.starts_with("    modelOverrides:"));
            assert!(!manual.yaml.contains(MARKER));
            assert!(manual.yaml.contains("contextWindow: 500000"));
            for private in [
                "FAKE_RUNTIME_ENV",
                "Leave this comment",
                "neighbour",
                "baseUrl",
            ] {
                assert!(!manual.yaml.contains(private));
            }
            assert_eq!(manual.yaml.contains("\r\n"), source.contains("\r\n"));
            assert!(plan(&change.contents, "alpha", MODEL, RESTORE).is_none());
            let next_row = plan(
                &change.contents,
                "alpha",
                "neighbour",
                Edit::Lower {
                    observed: 640_000,
                    requested: 520_000,
                },
            )
            .unwrap()
            .manual_insertion
            .unwrap();
            assert!(next_row.yaml.starts_with("      \"neighbour\": "));
            assert!(!next_row.yaml.contains("modelOverrides"));
        }
    }

    const STATIC: &str = "\
providers:
  alpha:
    api: openai-completions
    models:
      - id: family/a
        contextWindow: 1000000
        maxTokens: 8192
";

    fn with_overrides(rows: &str) -> String {
        format!("{STATIC}    modelOverrides:\n{rows}")
    }

    const MANUAL: Edit = Edit::DeclaredLower { requested: 400_000 };

    #[test]
    fn manual_refuses_sizing_from_any_matching_wildcard_layer() {
        for field in [
            "contextWindow: 500000",
            "maxContextWindow: 1200000",
            "maxTokens: 480000",
        ] {
            let source = with_overrides(&format!(
                "      'family/*': {{{field}}}\n      '*/a': {{headers: {{x-test: local}}}}\n"
            ));
            assert!(
                plan(&source, "alpha", "family/a", MANUAL).is_none(),
                "{field}"
            );
        }
    }

    #[test]
    fn manual_refuses_nonchat_or_unrecognized_matching_wildcard_layers() {
        for row in [
            "{api: openai-embeddings}",
            "{api: openai-speech, kind: chat}",
            "{api: unrecognized}",
            "{api: null}",
            "{api: 42}",
            "{kind: embedding}",
            "{kind: null}",
            "{kind: [chat]}",
            "null",
        ] {
            let source = with_overrides(&format!("      'family/*': {row}\n"));
            assert!(
                plan(&source, "alpha", "family/a", MANUAL).is_none(),
                "{row}"
            );
        }
    }

    #[test]
    fn manual_admits_compatible_wildcard_api_and_kind() {
        for api in [
            "openai-completions",
            "openai-responses",
            "anthropic-messages",
        ] {
            let source = with_overrides(&format!(
                "      'family/*': {{api: {api}}}\n      '*/a': {{kind: chat}}\n      'other/*': {{api: openai-embeddings}}\n"
            ));
            let change = plan(&source, "alpha", "family/a", MANUAL).unwrap();
            assert_eq!(change.expected_window, 400_000);
            assert!(change
                .contents
                .contains(&format!("'family/*': {{api: {api}}}")));
        }
    }

    #[test]
    fn manual_preserves_unrelated_overrides_and_never_replaces_an_existing_exact_key() {
        let rows = "      'other/*': {contextWindow: 500000} # keep\n      'family/*': {name: Alias, headers: {x-test: local}}\n";
        let source = with_overrides(rows);
        let change = plan(&source, "alpha", "family/a", MANUAL).unwrap();
        assert_eq!(
            (change.declared_window, change.expected_window),
            (1_000_000, 400_000)
        );
        let insertion = change.manual_insertion.unwrap();
        assert_eq!(
            change.contents,
            source.replacen(rows, &format!("{}{rows}", insertion.yaml), 1)
        );
        assert!(plan(
            &with_overrides(&format!("{rows}      family/a: {{name: Exact}}\n")),
            "alpha",
            "family/a",
            MANUAL
        )
        .is_none());
    }

    #[test]
    fn wildcard_keys_match_the_whole_model_id_with_literal_nonstar_text() {
        for (key, id, matched) in [
            ("*", "a/b", true),
            ("org/*", "org/a/b", true),
            ("a**c", "ac", true),
            ("a*b*c", "abc", true),
            ("a*b*b", "ab", false),
            ("aba*aba", "ababa", false),
            ("a?*[b]", "a?中/b[b]", true),
            ("a?*[b]", "ab", false),
            ("org/*", "prefix/org/a", false),
            ("*/a", "org/abc", false),
            ("ORG/*", "org/a", false),
            ("family/a", "family/a", false), // Exact keys are handled separately.
        ] {
            assert_eq!(wildcard_matches(key, id), matched, "{key}: {id}");
        }
    }

    #[test]
    fn manual_never_inserts_a_model_id_as_a_wildcard_over_other_models() {
        let source = STATIC.replace("family/a", "family/*")
            + "      - id: family/b\n        contextWindow: 1000000\n        maxTokens: 8192\n";
        assert!(plan(&source, "alpha", "family/*", MANUAL).is_none());
    }

    #[test]
    fn observed_edit_still_refuses_a_window_different_from_the_static_declaration() {
        let source = with_overrides("      'family/*': {contextWindow: 500000}\n");
        assert!(plan(
            &source,
            "alpha",
            "family/a",
            Edit::Lower {
                observed: 500_000,
                requested: 400_000
            }
        )
        .is_none());
    }

    #[test]
    fn manual_block_refuses_changed_nonchat_or_unrecognized_protocols() {
        let manual = Edit::DeclaredLower { requested: 500_000 };
        for api in ["openai-embeddings", "openai-speech", "unrecognized"] {
            let changed = SAMPLE.replace("api: openai-completions", &format!("api: {api}"));
            assert!(plan(&changed, "alpha", MODEL, manual).is_none());
        }
        let no_api = SAMPLE.replace("    api: openai-completions\n", "");
        assert!(plan(&no_api, "alpha", MODEL, manual).is_none());
        let stale_chat = SAMPLE.replacen(
            "        contextWindow: 600000",
            "        api: openai-embeddings\n        kind: chat\n        contextWindow: 600000",
            1,
        );
        assert!(plan(&stale_chat, "alpha", MODEL, manual).is_none());
    }

    #[test]
    fn identical_marker_rows_in_two_providers_restore_independently() {
        for source in [SAMPLE.to_owned(), SAMPLE.replace('\n', "\r\n")] {
            let alpha = plan(&source, "alpha", MODEL, LOWER).unwrap().contents;
            let lower_beta = Edit::Lower {
                observed: 650_000,
                requested: 500_000,
            };
            let beta = plan(&source, "beta", MODEL, lower_beta).unwrap().contents;
            let both = plan(&alpha, "beta", MODEL, lower_beta).unwrap().contents;
            assert_eq!(plan(&both, "alpha", MODEL, RESTORE).unwrap().contents, beta);
            assert_eq!(plan(&both, "beta", MODEL, RESTORE).unwrap().contents, alpha);
            assert_eq!(
                plan(&beta, "beta", MODEL, RESTORE).unwrap().contents,
                source
            );
        }
    }

    #[test]
    fn existing_sibling_override_round_trip_preserves_its_unknown_fields() {
        let source = SAMPLE.replacen(
            "    models:",
            "    modelOverrides:\n      neighbour: {thinking: {min: 12}} # nearby\n    models:",
            1,
        );
        round_trip(&source);
        round_trip(&source.replace('\n', "\r\n"));
    }

    #[test]
    fn refuses_widening_stale_catalog_and_an_unknown_or_too_small_window() {
        for (observed, requested) in [
            (600_000, 700_000),
            (650_000, 500_000),
            (600_000, 12_000),
            (600_000, 0),
        ] {
            assert!(plan(
                SAMPLE,
                "alpha",
                MODEL,
                Edit::Lower {
                    observed,
                    requested
                }
            )
            .is_none());
        }
        assert!(plan(SAMPLE, "alpha", "unknown", LOWER).is_none());
    }

    #[test]
    fn refuses_client_managed_configuration_and_runtime_ambiguity() {
        for extra in [
            "    discovery: {type: openai-models-list}\n",
            "    maxContextWindow: 720000\n",
            "    modelOverrides: {}\n",
            "    modelOverrides: null\n",
        ] {
            let source = SAMPLE.replacen("    models:", &format!("{extra}    models:"), 1);
            assert!(plan(&source, "alpha", MODEL, LOWER).is_none(), "{extra}");
        }
        let tiered = SAMPLE.replacen(
            "        contextWindow: 600000\n",
            "        contextWindow: 600000\n        maxContextWindow: 720000\n",
            1,
        );
        assert!(plan(&tiered, "alpha", MODEL, LOWER).is_none());
        let aliased = SAMPLE
            .replacen("  alpha:", "  alpha: &shared", 1)
            .split("  beta:")
            .next()
            .unwrap()
            .to_owned()
            + "  beta: *shared\n";
        assert!(plan(&aliased, "alpha", MODEL, LOWER).is_none());
        assert!(plan(&aliased, "beta", MODEL, LOWER).is_none());
    }

    #[test]
    fn restore_does_not_remove_unmanaged_manually_edited_or_moved_rows() {
        let edit = plan(SAMPLE, "alpha", MODEL, LOWER).unwrap().contents;
        let downgraded = edit.replace(MARKER, " # my override");
        assert!(plan(&downgraded, "alpha", MODEL, RESTORE).is_none());
        let modified = edit.replacen("contextWindow: 500000", "contextWindow: 500000 # mine", 1);
        assert!(plan(&modified, "alpha", MODEL, RESTORE).is_none());
        let modified = edit.replacen(
            "contextWindow: 500000\n",
            "contextWindow: 500000\n      # belongs to the override section\n",
            1,
        );
        assert!(plan(&modified, "alpha", MODEL, RESTORE).is_none());
        let changed_unrelated = edit.replace("FAKE_RUNTIME_ENV", "FAKE_RUNTIME_ENV_NEW");
        let restored = plan(&changed_unrelated, "alpha", MODEL, RESTORE).unwrap();
        assert_eq!(
            restored.contents,
            SAMPLE.replace("FAKE_RUNTIME_ENV", "FAKE_RUNTIME_ENV_NEW")
        );
    }

    #[test]
    fn restores_only_its_managed_row_when_the_section_gained_another_row() {
        let edit = plan(SAMPLE, "alpha", MODEL, LOWER).unwrap().contents;
        let edit = edit.replacen(
            "        contextWindow: 500000\n",
            "        contextWindow: 500000\n      neighbour: {contextWindow: 550000} # new\n",
            1,
        );
        let restored = plan(&edit, "alpha", MODEL, RESTORE).unwrap();
        assert!(restored
            .contents
            .contains("      neighbour: {contextWindow: 550000} # new"));
        assert!(!restored.contents.contains("        contextWindow: 500000"));
    }
}
