//! Settings overlays for title actions made from a verified terminal tab.
//! Unlike the historical path-wide map, these keys are never canonicalized.
use serde::{Deserialize, Serialize};

pub(crate) type Key<'a> = (&'a str, &'a str, &'a str, &'a str);
const LIMIT: usize = 256;
const MAX_TEXT_BYTES: usize = 128 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    path: String,
    id: String,
    cwd: String,
    created_at: String,
    // Required even when null: a malformed/missing field must not become an unpin.
    #[serde(deserialize_with = "Option::deserialize")]
    title: Option<String>,
}

impl Entry {
    fn key(&self) -> Key<'_> {
        (&self.path, &self.id, &self.cwd, &self.created_at)
    }
    fn text_bytes(&self) -> usize {
        self.path.len()
            + self.id.len()
            + self.cwd.len()
            + self.created_at.len()
            + self.title.as_deref().map_or(0, str::len)
    }
}

fn validate(key: Key<'_>, title: Option<&str>) -> Result<(), String> {
    if [key.0, key.2]
        .iter()
        .any(|s| s.is_empty() || s.len() > 16_384)
        || [key.1, key.3]
            .iter()
            .any(|s| s.is_empty() || s.len() > 1024)
        || title.is_some_and(|s| {
            s.len() > 320 || crate::sessions::normalize_pinned_title(s).as_deref() != Ok(s)
        })
    {
        return Err("Некорректная запись названия вкладки".into());
    }
    Ok(())
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(try_from = "Vec<Entry>")]
pub struct TabTitlePins(Vec<Entry>);

impl TryFrom<Vec<Entry>> for TabTitlePins {
    type Error = String;

    fn try_from(mut entries: Vec<Entry>) -> Result<Self, String> {
        if entries.len() > LIMIT
            || entries.iter().map(Entry::text_bytes).sum::<usize>() > MAX_TEXT_BYTES
        {
            return Err("Слишком много сохранённых названий вкладок".into());
        }
        for entry in &entries {
            validate(entry.key(), entry.title.as_deref())?;
        }
        entries.sort_by(|a, b| a.key().cmp(&b.key()));
        if entries.windows(2).any(|p| p[0].key() == p[1].key()) {
            return Err("Неоднозначная запись названия вкладки".into());
        }
        Ok(Self(entries))
    }
}

impl TabTitlePins {
    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(crate) fn has_path(&self, path: &str) -> bool {
        self.0
            .binary_search_by(|e| e.path.as_str().cmp(path))
            .is_ok()
    }

    pub(crate) fn get(&self, key: Key<'_>) -> Option<&Option<String>> {
        self.0
            .binary_search_by(|e| e.key().cmp(&key))
            .ok()
            .map(|i| &self.0[i].title)
    }

    pub(crate) fn titles(&self) -> impl Iterator<Item = &String> {
        self.0.iter().filter_map(|e| e.title.as_ref())
    }

    pub(crate) fn remove(&mut self, key: Key<'_>) {
        if let Ok(index) = self.0.binary_search_by(|e| e.key().cmp(&key)) {
            self.0.remove(index);
        }
    }

    pub(crate) fn remove_path(&mut self, literal: &str) -> bool {
        let before = self.0.len();
        self.0.retain(|entry| entry.path != literal);
        before != self.0.len()
    }

    pub(crate) fn set(
        &mut self,
        key: Key<'_>,
        title: Option<String>,
        has_legacy: bool,
    ) -> Result<(), String> {
        validate(key, title.as_deref())?;
        if title.is_none() && !has_legacy {
            self.remove(key);
            return Ok(());
        }
        let position = self.0.binary_search_by(|e| e.key().cmp(&key));
        let old_bytes = position.ok().map_or(0, |i| self.0[i].text_bytes());
        let next_bytes = self.0.iter().map(Entry::text_bytes).sum::<usize>() - old_bytes
            + key.0.len()
            + key.1.len()
            + key.2.len()
            + key.3.len()
            + title.as_deref().map_or(0, str::len);
        if next_bytes > MAX_TEXT_BYTES {
            return Err("Исчерпан объём для названий вкладок".into());
        }
        match position {
            Ok(index) => self.0[index].title = title,
            Err(index) if self.0.len() < LIMIT => self.0.insert(
                index,
                Entry {
                    path: key.0.to_owned(),
                    id: key.1.to_owned(),
                    cwd: key.2.to_owned(),
                    created_at: key.3.to_owned(),
                    title,
                },
            ),
            Err(_) => return Err(format!("Достигнут лимит названий вкладок ({LIMIT})")),
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn total_text_budget_refuses_only_the_new_entry() {
        let cwd = "x".repeat(16_384);
        let mut pins = TabTitlePins::default();
        for n in 0..7 {
            pins.set(
                ("path", "id", &cwd, &n.to_string()),
                Some("saved".into()),
                false,
            )
            .unwrap();
        }
        let before = serde_json::to_value(&pins).unwrap();
        assert!(pins
            .set(("path", "id", &cwd, "8"), Some("overflow".into()), false)
            .is_err());
        assert_eq!(before, serde_json::to_value(&pins).unwrap());
    }

    #[test]
    fn bounded_without_eviction_or_merging_distinct_tuples() {
        let mut pins = TabTitlePins::default();
        for index in 0..LIMIT {
            pins.set(
                ("p", "id", "cwd", &index.to_string()),
                Some(index.to_string()),
                false,
            )
            .unwrap();
        }
        let last = ("p", "id", "cwd", "new");
        let before = serde_json::to_value(&pins).unwrap();
        assert!(pins.set(last, Some("overflow".into()), false).is_err());
        assert_eq!(before, serde_json::to_value(&pins).unwrap());
        pins.set(("p", "id", "cwd", "0"), None, false).unwrap();
        pins.set(last, None, true).unwrap();
        let reread: TabTitlePins =
            serde_json::from_slice(&serde_json::to_vec(&pins).unwrap()).unwrap();
        assert_eq!(reread.get(last), Some(&None));
        assert_eq!(reread.get(("p", "id", "cwd", "1")), Some(&Some("1".into())));
        for other in [
            ("P", "id", "cwd", "new"),
            ("p", "ID", "cwd", "new"),
            ("p", "id", "cwd ", "new"),
            ("p", "id", "cwd", "new "),
        ] {
            assert!(reread.get(other).is_none());
        }
        let mut wire = serde_json::to_value(&pins).unwrap();
        let entries = wire.as_array_mut().unwrap();
        entries.pop();
        entries.push(entries[0].clone());
        assert!(serde_json::from_value::<TabTitlePins>(wire).is_err());
        assert!(serde_json::from_value::<TabTitlePins>(
            serde_json::json!([{"path":"p","id":"i","cwd":"c","createdAt":"t"}])
        )
        .is_err());
    }
}
