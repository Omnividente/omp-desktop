//! Byte-preserving edits of the providers mapping. Advanced YAML shapes are
//! deliberately not reserialized to make an edit succeed.
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

pub(super) const MAX_SOURCE_BYTES: usize = 1_048_576;

struct Line<'a> {
    body: &'a str,
    start: usize,
    end: usize,
    indent: usize,
}

impl Line<'_> {
    fn uncommented(&self) -> bool {
        let trimmed = self.body.trim_start();
        !trimmed.is_empty() && !trimmed.starts_with('#')
    }
}

fn lines(source: &str) -> Vec<Line<'_>> {
    let mut offset = 0;
    source
        .split_inclusive('\n')
        .map(|raw| {
            let body = raw.strip_suffix('\n').unwrap_or(raw);
            let mut body = body.strip_suffix('\r').unwrap_or(body);
            let mut start = offset;
            if start == 0 {
                if let Some(stripped) = body.strip_prefix('\u{feff}') {
                    body = stripped;
                    start += '\u{feff}'.len_utf8();
                }
            }
            offset += raw.len();
            Line {
                body,
                start,
                end: offset,
                indent: body.bytes().take_while(|b| *b == b' ').count(),
            }
        })
        .collect()
}

fn separated_comment(suffix: &str) -> bool {
    suffix.is_empty()
        || suffix.starts_with(' ') && {
            let tail = suffix.trim_start_matches(' ');
            tail.is_empty() || tail.starts_with('#')
        }
}

fn matches_provider_key(body: &str, id: &str) -> bool {
    for key in [id.to_owned(), format!("\"{id}\""), format!("'{id}'")] {
        if body
            .strip_prefix(&key)
            .and_then(|tail| tail.strip_prefix(':'))
            .is_some_and(|tail| tail.is_empty() || tail.starts_with(' ') || tail.starts_with('\t'))
        {
            return true;
        }
    }
    false
}

fn additions(
    inserted: &BTreeMap<String, Value>,
    indentation: usize,
    newline: &str,
) -> Option<String> {
    if inserted.is_empty() {
        return Some(String::new());
    }
    let serialized = serde_saphyr::to_string(inserted).ok()?;
    let mut block = String::new();
    for line in serialized.lines() {
        block.push_str(&" ".repeat(indentation));
        block.push_str(line);
        block.push_str(newline);
    }
    Some(block)
}

struct Deletion {
    items: Vec<Range<usize>>,
    comments_within: Vec<Range<usize>>,
}

fn deletion(lines: &[Line<'_>], indent: usize, name: &str) -> Option<Deletion> {
    let mut matches = lines.iter().enumerate().filter(|(_, line)| {
        line.indent == indent
            && line.uncommented()
            && matches_provider_key(&line.body[indent..], name)
    });
    let (idx, head) = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    let mut result = Deletion {
        items: std::iter::once(head.start..head.end).collect(),
        comments_within: Vec::new(),
    };
    for line in &lines[idx + 1..] {
        if line.uncommented() {
            if line.indent <= indent {
                break;
            }
            let last = result.items.last_mut()?;
            if last.end == line.start {
                last.end = line.end;
            } else {
                result.items.push(line.start..line.end);
            }
        } else if line.body.trim_start().starts_with('#') {
            // A line looking like a comment can be content in a YAML
            // literal/folded/quoted scalar. Verify it independently before leaving
            // it behind; comment text can belong to a neighboring provider.
            result.comments_within.push(line.start..line.end);
        }
    }
    Some(result)
}

fn without_ranges(source: &str, mut ranges: Vec<Range<usize>>) -> Option<String> {
    ranges.sort_unstable_by_key(|range| range.start);
    ranges.dedup();
    let mut result = String::with_capacity(source.len());
    let mut from = 0;
    for range in ranges {
        result.push_str(source.get(from..range.start)?);
        from = range.end;
    }
    result.push_str(source.get(from..)?);
    Some(result)
}

pub(super) fn splice(
    source: &str,
    inserted: &BTreeMap<String, Value>,
    removed: &BTreeSet<String>,
    expected: &Value,
) -> Option<String> {
    if source.len() > MAX_SOURCE_BYTES
        || source.as_bytes().iter().enumerate().any(|(offset, byte)| {
            *byte == b'\r' && source.as_bytes().get(offset + 1) != Some(&b'\n')
        })
        || source.contains(['\u{0085}', '\u{2028}', '\u{2029}'])
    {
        // Do not let a newline understood by a YAML parser hide an unrelated
        // comment inside a physical line our scanner would delete.
        return None;
    }
    let parsed = serde_saphyr::from_str::<Value>(source).ok()?;
    let before = parsed.as_object()?;
    let after = expected.get("providers")?.as_object()?;
    let source_lines = lines(source);
    let newline = if source
        .split_once('\n')
        .is_some_and(|(head, _)| head.ends_with('\r'))
    {
        "\r\n"
    } else {
        "\n"
    };
    let mut result = source.to_owned();
    match before.get("providers") {
        None if removed.is_empty() && !inserted.is_empty() => {
            if before.is_empty() {
                // An existing empty root mapping can be promoted without
                // disturbing an optional BOM or surrounding comments.
                let empty = source_lines.iter().find(|line| line.uncommented())?;
                let suffix = empty.body.strip_prefix("{}")?;
                if !separated_comment(suffix) {
                    return None;
                }
                let block = additions(inserted, 2, newline)?;
                let head = if source[..empty.end].ends_with('\n') {
                    ""
                } else {
                    newline
                };
                result.insert_str(empty.end, &format!("{head}{block}"));
                result.replace_range(empty.start..empty.start + 2, "providers:");
            } else {
                if !result.is_empty() && !result.ends_with('\n') {
                    result.push_str(newline);
                }
                result.push_str("providers:");
                result.push_str(newline);
                result.push_str(&additions(inserted, 2, newline)?);
            }
        }
        Some(existing) => {
            let existing = existing.as_object()?;
            let mut headers = source_lines
                .iter()
                .enumerate()
                .filter(|(_, line)| line.indent == 0 && line.body.starts_with("providers:"));
            let (index, header) = headers.next()?;
            if headers.next().is_some() {
                return None;
            }
            let suffix = header.body.strip_prefix("providers:")?;
            if existing.is_empty() {
                if !removed.is_empty() {
                    return None;
                }
                let after_spaces = suffix.trim_start_matches(' ');
                let whitespace = suffix.len() - after_spaces.len();
                if whitespace == 0 || !separated_comment(after_spaces.strip_prefix("{}")?) {
                    return None;
                }
                let brace = header.start + "providers:".len() + whitespace;
                result.replace_range(brace - 1..brace + 2, "");
                let end = header.end - 3;
                let add = additions(inserted, 2, newline)?;
                if !source[..header.end].ends_with('\n') {
                    result.insert_str(end, &format!("{newline}{add}"));
                } else {
                    result.insert_str(end, &add);
                }
            } else {
                if !separated_comment(suffix) {
                    return None;
                }
                let rest = &source_lines[index + 1..];
                let section_end = rest
                    .iter()
                    .position(|line| line.uncommented() && line.indent == 0)
                    .unwrap_or(rest.len());
                let section = &rest[..section_end];
                let indent = section.iter().find(|line| line.uncommented())?.indent;
                if !(1..=16).contains(&indent) {
                    return None;
                }
                let mut ranges = Vec::new();
                let mut comment_probes = Vec::new();
                for key in removed {
                    let removed = deletion(section, indent, key)?;
                    ranges.extend(removed.items);
                    comment_probes.extend(removed.comments_within);
                }
                if !comment_probes.is_empty() {
                    let probe = without_ranges(source, comment_probes)?;
                    if serde_saphyr::from_str::<Value>(&probe).ok()? != parsed {
                        return None;
                    }
                }
                if !ranges.is_empty() {
                    result = without_ranges(source, ranges)?;
                }
                if after.is_empty() {
                    result.insert_str(header.start + "providers:".len(), " {}");
                } else if !inserted.is_empty() {
                    result.insert_str(header.end, &additions(inserted, indent, newline)?);
                }
            }
        }
        _ => return None,
    }
    if result.len() > MAX_SOURCE_BYTES {
        return None;
    }
    let reparsed = serde_saphyr::from_str::<Value>(&result).ok()?;
    (&reparsed == expected).then_some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn edit(source: &str, inserted: &BTreeMap<String, Value>, removed: &[&str]) -> Option<String> {
        let mut expected = serde_saphyr::from_str::<Value>(source).ok()?;
        let providers = expected
            .as_object_mut()?
            .entry("providers")
            .or_insert(json!({}))
            .as_object_mut()?;
        for key in removed {
            providers.remove(*key)?;
        }
        providers.extend(inserted.clone());
        splice(
            source,
            inserted,
            &removed.iter().map(|s| (*s).to_owned()).collect(),
            &expected,
        )
    }

    const SOURCE: &str = concat!(
        "# Документ\r\n",
        "providers: # header\r\n",
        "    # untouched provider\r\n",
        "    saved:\r\n",
        "        apiKey: SYNTHETIC\r\n",
        "        modelOverrides: # omp-desktop: context window\r\n",
        "            \"model\": # omp-desktop: context window\r\n",
        "                contextWindow: 500000\r\n",
        "    # remove provider comment remains\r\n",
        "    \"drop-me\":\r\n",
        "        baseUrl: https://example.invalid\r\n",
        "    # trailing comment remains\r\n",
        "other: [keep, flow, here] # untouched\r\n",
    );

    #[test]
    fn insertion_and_removal_preserve_every_unrelated_byte_including_markers() {
        let remove = edit(SOURCE, &BTreeMap::new(), &["drop-me"]).unwrap();
        assert_eq!(
            remove,
            SOURCE.replace(
                "    \"drop-me\":\r\n        baseUrl: https://example.invalid\r\n",
                ""
            )
        );
        let inserted = BTreeMap::from([("new-one".to_owned(), json!({"api":"openai-responses"}))]);
        let addition = edit(&remove, &inserted, &[]).unwrap();
        assert_eq!(
            addition.replace("    new-one:\r\n      api: openai-responses\r\n", ""),
            remove
        );
    }

    #[test]
    fn last_deletion_keeps_header_comment_and_explicit_empty_map() {
        let source = "# read me\nproviders: # provider section\n  one: {opaque: true}\n  # mapped comment\nother: true\n";
        let got = edit(source, &BTreeMap::new(), &["one"]).unwrap();
        assert_eq!(
            got,
            "# read me\nproviders: {} # provider section\n  # mapped comment\nother: true\n"
        );
    }

    #[test]
    fn existing_empty_and_absent_provider_maps_accept_an_insertion() {
        let new = BTreeMap::from([("test".to_owned(), json!({"api":"openai-completions"}))]);
        for source in [
            "providers: {} # before",
            "providers: {} # before\nother: true\n",
            "# before\nother: true",
        ] {
            let written = edit(source, &new, &[]).unwrap();
            assert!(written.contains("# before"));
            assert!(written.contains("    api: openai-completions"));
            if source.contains("other") {
                assert!(written.contains("other: true"));
            }
        }
    }

    #[test]
    fn outdented_comment_and_empty_line_are_preserved_between_removed_fields() {
        let source = concat!(
            "providers:\n",
            "  drop:\n",
            "    api: fixture\n",
            "# Global configuration note\n",
            "\n",
            "    model: fixture\n",
            "  keep: {}\n",
        );
        assert_eq!(
            edit(source, &BTreeMap::new(), &["drop"]).unwrap(),
            "providers:\n# Global configuration note\n\n  keep: {}\n"
        );
    }

    #[test]
    fn keep_intervening_and_deep_trailing_comments_byte_for_byte() {
        let source = concat!(
            "providers:\n",
            "  drop:\n",
            "    api: fixture\n",
            "    # relates to the next provider\n",
            "  keep: {}\n",
        );
        assert_eq!(
            edit(source, &BTreeMap::new(), &["drop"]).unwrap(),
            "providers:\n    # relates to the next provider\n  keep: {}\n"
        );
    }

    #[test]
    fn refuse_to_leave_comment_like_scalar_data_behind() {
        for source in [
            "providers:\n  drop:\n    opaque: |\n      # private literal fixture\n  keep: {}\n",
            "providers:\n  drop:\n    opaque: \"joined\n      # private quoted fixture\n      text\"\n  keep: {}\n",
        ] {
            assert!(edit(source, &BTreeMap::new(), &["drop"]).is_none(), "{source}");
        }
    }

    #[test]
    fn empty_flow_root_and_spaced_empty_providers_keep_bom_and_comment() {
        let new = BTreeMap::from([("fixture".to_owned(), json!({"api":"openai-completions"}))]);
        for source in [
            "\u{feff}{} # root\r\n# end\r\n",
            "\u{feff}providers:  {} # root\r\n# end\r\n",
        ] {
            let actual = edit(source, &new, &[]).unwrap();
            assert!(actual.starts_with("\u{feff}providers:"));
            assert!(actual.contains("# root\r\n"));
            assert!(actual.ends_with("# end\r\n"));
        }
    }

    #[test]
    fn refuses_unsupported_line_separators_before_scanning() {
        for separator in ['\r', '\u{0085}', '\u{2028}', '\u{2029}'] {
            let source = format!(
                "providers:\n  drop:\n    api: fixture{separator}# Global note\r\n  keep: {{}}\n"
            );
            assert!(edit(&source, &BTreeMap::new(), &["drop"]).is_none());
        }
    }

    #[test]
    fn add_remove_round_trip_does_not_grow_empty_map_spacing() {
        let source = "providers: {} # original\n";
        let new = BTreeMap::from([("fixture".to_owned(), json!({"api":"openai-completions"}))]);
        let added = edit(source, &new, &[]).unwrap();
        let after = edit(&added, &BTreeMap::new(), &["fixture"]).unwrap();
        assert_eq!(after, source);
    }

    #[test]
    fn refuses_flow_alias_nonliteral_or_semantically_unsafe_case() {
        let new = BTreeMap::from([("test".to_owned(), json!({"api":"openai-completions"}))]);
        for source in [
            "providers: {old: {api: openai-completions}}\n",
            "template: &copy {old: {api: openai-completions}}\nproviders: *copy\n",
            "\"providers\":\n  old: {api: openai-completions}\n",
            "other: true\n...\n",
        ] {
            assert!(edit(source, &new, &[]).is_none(), "{source}");
        }
    }
}
