use super::{
    inventory, perform, read_limited, write_atomic, Context, Item, Request, Response, Warning,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, time::SystemTime};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Event {
    pub time: u64,
    op: String,
    name: String,
    scope: String,
    status: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Installation {
    policy: String,
    revision: String,
    previous: String,
    latest: String,
    checked: u64,
    deferred: bool,
    registry_change: Option<(String, String)>,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct State {
    entries: BTreeMap<String, Installation>,
    history: Vec<Event>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn identity(item: &Item) -> String {
    format!("{}:{}", item.kind, item.name)
}

fn can_auto(item: &Item) -> bool {
    item.enabled
        && !item.modified
        && item.issue.is_empty()
        && item.scope == "user"
        && item.actions.iter().any(|a| a == "check")
        && item.actions.iter().any(|a| a == "update")
        && match item.kind.as_str() {
            "skill" => {
                item.source.starts_with("https://github.com/")
                    && item.version.len() == 40
                    && item.version.bytes().all(|c| c.is_ascii_hexdigit())
            }
            "mcp" => semver::Version::parse(&item.version).is_ok_and(|v| v.pre.is_empty()),
            _ => false,
        }
}

#[cfg(test)]
fn compatible(item: &Item) -> bool {
    if !can_auto(item) || item.latest.is_empty() || item.latest == item.version {
        return false;
    }
    if item.kind == "skill" {
        return item.latest.len() == 40 && item.latest.bytes().all(|c| c.is_ascii_hexdigit());
    }
    let (Ok(old), Ok(new)) = (
        semver::Version::parse(&item.version),
        semver::Version::parse(&item.latest),
    ) else {
        return false;
    };
    new.pre.is_empty()
        && new > old
        && old.major == new.major
        && (old.major != 0 || old.minor == new.minor)
}

fn warn_once(out: &mut Response, kind: &str, scope: &str, status: &str) {
    let kind = match kind {
        "skill" => "skill",
        "plugin" => "plugin",
        "mcp" => "mcp",
        _ => return,
    };
    if !out
        .warnings
        .iter()
        .any(|w| w.kind == kind && w.scope == scope && w.status == status)
    {
        out.warnings.push(Warning {
            kind,
            scope: scope.into(),
            status: status.into(),
        });
    }
}

fn warn_paused_auto(item: &Item, out: &mut Response) {
    if item.policy == "auto" {
        warn_once(out, &item.kind, &item.scope, "auto-paused");
    }
}

fn finish_metadata(
    result: Result<Item, String>,
    saved: Result<(), String>,
    op: &Request,
    out: &mut Response,
) -> Result<Item, String> {
    let item = result?;
    if let Err(error) = saved {
        match op.op.as_str() {
            "check" => {
                // A read-only check succeeded; return the observed version
                // even though the timestamp/result could not be persisted.
                warn_once(out, &op.kind, &op.scope, "check-state-failed");
            }
            "policy" | "probe" | "detail" => return Err(error),
            _ => {
                // The adapter already returned its committed installation.
                // A metadata failure is not authorization to retry a write.
                warn_once(out, &op.kind, &op.scope, "metadata-failed");
            }
        }
    }
    Ok(item)
}

impl State {
    pub(super) fn load(ctx: &Context) -> Result<Self, String> {
        match read_limited(&ctx.data.join("state.json"), 2 * 1024 * 1024) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "invalid".into()),
            Err(e) if e == "missing" => Ok(Self::default()),
            Err(e) => Err(e),
        }
    }

    fn save(&self, ctx: &Context) -> Result<(), String> {
        let bytes = serde_json::to_vec(self).map_err(|_| "failed")?;
        if bytes.len() > 2 * 1024 * 1024 {
            return Err("invalid".into());
        }
        write_atomic(&ctx.data.join("state.json"), &bytes)
    }

    // The CLI commits its registry before Desktop can save the new revision.
    fn reconcile_registry(&mut self, item: &Item) {
        if item.source != "registry" || !item.enabled {
            return;
        }
        let Some(entry) = self.entries.get_mut(&identity(item)) else {
            return;
        };
        if entry
            .registry_change
            .as_ref()
            .is_some_and(|(_, target)| target == &item.version)
        {
            let (previous, _) = entry.registry_change.take().unwrap();
            *entry = Installation {
                previous,
                revision: item.revision.clone(),
                ..Default::default()
            };
        }
    }

    fn decorate(&self, item: &mut Item) {
        item.policy = "manual".into();
        // Never apply a previous opt-in to a replacement with the same name.
        let entry = self
            .entries
            .get(&identity(item))
            .filter(|entry| entry.revision == item.revision);
        // Skillshare operations may prune versions used by other projects.
        // Old Desktop recovery metadata is not authorization to re-enable them.
        if item.source == "registry" {
            item.actions
                .retain(|a| matches!(a.as_str(), "detail" | "check"));
        }
        let Some(entry) = entry else { return };
        item.latest.clone_from(&entry.latest);
        if !entry.policy.is_empty() {
            item.policy.clone_from(&entry.policy);
        }
    }

    fn record(&mut self, req: &Request, status: &str) {
        self.history.insert(
            0,
            Event {
                time: now(),
                op: req.op.clone(),
                name: req.name.clone(),
                scope: req.scope.clone(),
                status: status.into(),
            },
        );
        self.history.truncate(100);
    }

    fn apply(
        &mut self,
        ctx: &Context,
        req: &Request,
        current: Option<&Item>,
    ) -> Result<Item, String> {
        let mut op = req.clone();
        if let Some(item) = current {
            if item.revision != req.revision {
                return Err("conflict".into());
            }
            if op.op == "policy" {
                if !matches!(
                    op.policy.as_str(),
                    "auto" | "notify" | "manual" | "pinned" | "ignore"
                ) || (op.policy == "auto" && !can_auto(item))
                {
                    return Err("unsupported".into());
                }
                let mut changed = item.clone();
                let entry = self.entries.entry(identity(item)).or_default();
                if entry.revision != item.revision {
                    *entry = Installation::default();
                }
                entry.revision.clone_from(&item.revision);
                entry.policy.clone_from(&op.policy);
                entry.deferred = false;
                changed.policy = op.policy;
                return Ok(changed);
            }
            if !item.actions.contains(&op.op) {
                return Err("unsupported".into());
            }
            if op.op == "update" {
                if item.modified {
                    return Err("modified".into());
                }
                if matches!(item.policy.as_str(), "pinned" | "ignore") {
                    return Err("unsupported".into());
                }
                if !item.latest.is_empty() && !op.version.is_empty() && op.version != item.latest {
                    return Err("conflict".into());
                }
                if item.kind == "plugin" && !op.version.is_empty() {
                    // OMP upgrade selects the release; never silently drop an exact target.
                    return Err("unsupported".into());
                }
            }
            if op.op == "rollback" && item.source == "registry" {
                op.version = self
                    .entries
                    .get(&identity(item))
                    .filter(|e| e.revision == item.revision && !e.previous.is_empty())
                    .ok_or("missing")?
                    .previous
                    .clone();
            }
            if item.source == "registry" && matches!(op.op.as_str(), "update" | "rollback") {
                if op.version.is_empty() {
                    return Err("invalid".into());
                }
                if !item.version.is_empty() && item.version != op.version {
                    self.entries
                        .entry(identity(item))
                        .or_default()
                        .registry_change = Some((item.version.clone(), op.version.clone()));
                    self.save(ctx)?;
                }
            }
            op.source.clone_from(&item.source);
        }
        let mut result = perform(ctx, &op, current)?;
        if let Some(item) = current {
            let key = identity(item);
            match op.op.as_str() {
                "check" => {
                    let entry = self.entries.entry(key).or_default();
                    if entry.revision != item.revision {
                        *entry = Installation::default();
                    }
                    entry.revision.clone_from(&item.revision);
                    entry.checked = now();
                    entry.deferred = false;
                    entry.latest.clone_from(&result.latest);
                    result.revision.clone_from(&item.revision);
                    result.policy.clone_from(&item.policy);
                }
                "remove" => {
                    self.entries.remove(&key);
                }
                "detail" | "probe" => {
                    result.policy.clone_from(&item.policy);
                }
                _ => {
                    // Adapters return the committed installation, not the requested version.
                    let entry = self.entries.entry(key).or_default();
                    if entry.revision != item.revision {
                        *entry = Installation::default();
                    }
                    entry.revision.clone_from(&result.revision);
                    entry.registry_change = None;
                    entry.deferred = false;
                    entry.policy = if matches!(op.op.as_str(), "rollback" | "track" | "configure")
                        || (item.policy == "auto" && !can_auto(&result))
                    {
                        "manual".into()
                    } else {
                        item.policy.clone()
                    };
                    if matches!(op.op.as_str(), "update" | "rollback")
                        && result.version != item.version
                    {
                        entry.previous.clone_from(&item.version);
                    }
                    entry.latest.clone_from(&result.latest);
                    entry.checked = if op.op == "update" { now() } else { 0 };
                    self.decorate(&mut result);
                }
            }
        } else {
            self.entries.remove(&identity(&result));
        }
        Ok(result)
    }

    fn run(
        &mut self,
        ctx: &Context,
        op: &Request,
        item: Option<&Item>,
        out: &mut Response,
    ) -> Result<Item, String> {
        let result = self.apply(ctx, op, item);
        if op.op != "detail" {
            let mut event = op.clone();
            if event.name.is_empty() {
                if let Ok(added) = &result {
                    event.name.clone_from(&added.name);
                }
            }
            self.record(&event, result.as_ref().err().map_or("ok", String::as_str));
            let saved = self.save(ctx);
            return self.finish_recorded(result, saved, op, out);
        }
        result
    }

    fn finish_recorded(
        &mut self,
        result: Result<Item, String>,
        saved: Result<(), String>,
        op: &Request,
        out: &mut Response,
    ) -> Result<Item, String> {
        if result.is_ok() && saved.is_err() && op.op == "check" {
            // The caller has just recorded this event. Do not retry the
            // failed save or report a persisted success in background history.
            self.history[0].status = "check-state-failed".into();
        }
        finish_metadata(result, saved, op, out)
    }

    pub(super) fn handle(
        &mut self,
        ctx: &Context,
        scope: &str,
        req: &Request,
        out: &mut Response,
        _busy: impl Fn() -> bool,
    ) -> Result<(), String> {
        let background = req.op == "background";
        let time = now();
        let due = |e: &Installation| {
            matches!(e.policy.as_str(), "notify" | "auto")
                && time.saturating_sub(e.checked) >= 86400
        };
        if background && !self.entries.values().any(due) {
            return Ok(());
        }
        if req.op == "history" || req.op == "list" {
            out.history.extend_from_slice(&self.history);
            out.checked_at = out
                .checked_at
                .max(self.entries.values().map(|e| e.checked).max().unwrap_or(0));
            if req.op == "history" {
                return Ok(());
            }
        }
        if !background
            && req.op != "list"
            && !matches!(req.kind.as_str(), "skill" | "plugin" | "mcp")
        {
            return Err("invalid".into());
        }
        let mut items = inventory(
            ctx,
            scope,
            if background || req.op == "list" {
                ""
            } else {
                &req.kind
            },
            out,
        )?;
        for item in &mut items {
            self.reconcile_registry(item);
            self.decorate(item);
            if background || req.op == "list" {
                warn_paused_auto(item, out);
            }
        }
        if req.op == "list" {
            out.items.extend(items);
            return Ok(());
        }
        if background {
            for mut item in items {
                if !matches!(item.policy.as_str(), "auto" | "notify")
                    || !item.actions.iter().any(|a| a == "check")
                    || !self.entries.get(&identity(&item)).is_some_and(due)
                {
                    continue;
                }
                let op = Request {
                    op: "check".into(),
                    kind: item.kind.clone(),
                    name: item.name.clone(),
                    scope: scope.into(),
                    revision: item.revision.clone(),
                    ..Default::default()
                };
                // Rate-limit failed background checks as well as successful ones.
                if let Some(entry) = self.entries.get_mut(&identity(&item)) {
                    entry.checked = time;
                    entry.deferred = false;
                }
                let check = self.run(ctx, &op, Some(&item), out);
                out.history.push(self.history[0].clone());
                if let Ok(checked) = check {
                    item.latest = checked.latest;
                    // An idle check before a network fetch cannot reserve
                    // against a concurrent terminal launch. Auto remains a
                    // saved preference, but background execution is notify-only
                    // until a shared session-start/commit admission exists.
                    warn_paused_auto(&item, out);
                    out.items.push(item);
                }
            }
            return Ok(());
        }
        let current = items
            .iter()
            .find(|row| row.kind == req.kind && row.name == req.name);
        if req.op == "install" {
            if current.is_some() {
                return Err("conflict".into());
            }
        } else if current.is_none() {
            return Err("missing".into());
        }
        let result = self.run(ctx, req, current, out)?;
        warn_paused_auto(&result, out);
        out.checked_at = self.entries.values().map(|e| e.checked).max().unwrap_or(0);
        out.items.push(result);
        out.history.extend_from_slice(&self.history);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server() -> Item {
        Item {
            scope: "user".into(),
            kind: "mcp".into(),
            name: "demo".into(),
            enabled: true,
            actions: vec!["check".into(), "update".into()],
            version: "1.2.3".into(),
            latest: "1.3.0".into(),
            revision: "original".into(),
            ..Default::default()
        }
    }

    #[test]
    fn background_updates_skip_unreviewed_or_incompatible_replacements() {
        let mut item = server();
        assert!(compatible(&item));
        for target in ["1.2.2", "1.2.3", "1.3.0-beta.1", "2.0.0", "latest"] {
            item.latest = target.into();
            assert!(!compatible(&item));
        }
        item.version = "0.7.2".into();
        item.latest = "0.8.0".into();
        assert!(!compatible(&item));
        item.latest = "0.7.3".into();
        assert!(compatible(&item));
        item.modified = true;
        assert!(!compatible(&item));
        item.modified = false;
        item.scope = "project".into();
        assert!(!compatible(&item));
    }

    #[test]
    fn interrupted_registry_update_recovers_previous_version_only_for_its_target() {
        let mut state = State::default();
        let mut item = Item {
            kind: "skill".into(),
            source: "registry".into(),
            name: "@org/demo".into(),
            version: "3.0.0".into(),
            revision: "new".into(),
            enabled: true,
            ..Default::default()
        };
        let key = identity(&item);
        state.entries.insert(
            key.clone(),
            Installation {
                registry_change: Some(("1.0.0".into(), "2.0.0".into())),
                ..Default::default()
            },
        );
        state.reconcile_registry(&item);
        assert!(state.entries[&key].previous.is_empty());
        item.version = "2.0.0".into();
        state.reconcile_registry(&item);
        assert_eq!(state.entries[&key].previous, "1.0.0");
        assert_eq!(state.entries[&key].revision, "new");
    }

    #[test]
    fn paused_auto_is_reported_without_rewriting_preference() {
        let mut state = State::default();
        let mut item = server();
        state.entries.insert(
            identity(&item),
            Installation {
                revision: item.revision.clone(),
                policy: "auto".into(),
                deferred: true,
                ..Default::default()
            },
        );
        state.decorate(&mut item);
        let mut out = Response::default();
        warn_paused_auto(&item, &mut out);
        warn_paused_auto(&item, &mut out);
        assert_eq!(item.policy, "auto");
        assert_eq!(state.entries[&identity(&item)].policy, "auto");
        assert_eq!(out.warnings.len(), 1);
        assert_eq!(out.warnings[0].status, "auto-paused");
    }

    #[test]
    fn successful_check_with_unsaved_state_preserves_observed_update_and_warning() {
        let mut state = State::default();
        let mut out = Response::default();
        let req = Request {
            op: "check".into(),
            kind: "mcp".into(),
            scope: "user".into(),
            name: "demo".into(),
            ..Default::default()
        };
        let observed = server();
        state.record(&req, "ok");
        let result = state
            .finish_recorded(Ok(observed), Err("permission".into()), &req, &mut out)
            .unwrap();
        assert_eq!(result.latest, "1.3.0");
        assert_eq!(result.version, "1.2.3");
        assert_eq!(state.history[0].status, "check-state-failed");
        assert_eq!(out.warnings.len(), 1);
        assert_eq!(out.warnings[0].status, "check-state-failed");
    }

    #[test]
    fn choosing_manual_does_not_report_old_auto_preference() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let agent = root.join("agent");
        let skill = agent.join("skills/demo");
        std::fs::create_dir_all(&skill).unwrap();
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: demo\ndescription: Example\n---\nHello",
        )
        .unwrap();
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "omp/19.8.14".into(),
            project: None,
            project_raw: None,
            data: root.join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let mut state = State::default();
        let mut out = Response::default();
        let item = inventory(&ctx, "user", "skill", &mut out)
            .unwrap()
            .pop()
            .unwrap();
        let key = identity(&item);
        state.entries.insert(
            key.clone(),
            Installation {
                revision: item.revision.clone(),
                policy: "auto".into(),
                ..Default::default()
            },
        );
        let req = Request {
            op: "policy".into(),
            kind: item.kind,
            name: item.name,
            scope: item.scope,
            revision: item.revision,
            policy: "manual".into(),
            ..Default::default()
        };
        state
            .handle(&ctx, "user", &req, &mut out, || false)
            .unwrap();
        assert_eq!(out.items[0].policy, "manual");
        assert!(out.warnings.iter().all(|w| w.status != "auto-paused"));
        assert_eq!(State::load(&ctx).unwrap().entries[&key].policy, "manual");
    }

    #[test]
    fn successful_mutation_with_metadata_failure_returns_actual_item_and_warning() {
        let mut out = Response::default();
        let req = Request {
            kind: "mcp".into(),
            scope: "user".into(),
            op: "update".into(),
            ..Default::default()
        };
        let mut item = server();
        item.version = "1.3.0".into();
        let committed =
            finish_metadata(Ok(item), Err("permission".into()), &req, &mut out).unwrap();
        assert_eq!(committed.version, "1.3.0");
        assert_eq!(out.warnings[0].status, "metadata-failed");
        let req = Request {
            op: "policy".into(),
            ..req
        };
        assert_eq!(
            finish_metadata(Ok(committed), Err("permission".into()), &req, &mut out)
                .err()
                .as_deref(),
            Some("permission")
        );
    }

    #[test]
    fn replacing_an_installation_revokes_auto_consent() {
        let mut state = State::default();
        let mut item = server();
        state.entries.insert(
            identity(&item),
            Installation {
                revision: item.revision.clone(),
                policy: "auto".into(),
                ..Default::default()
            },
        );
        state.decorate(&mut item);
        assert_eq!(item.policy, "auto");
        item.revision = "replacement".into();
        state.decorate(&mut item);
        assert_eq!(item.policy, "manual");
    }
}
