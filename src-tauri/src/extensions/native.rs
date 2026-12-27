//! OMP owns the registries, package stores and runtime links. Never synthesize
//! entries in its files or pass a WebView-supplied command line to the CLI.
use super::{digest, fetch, read_limited, safe_name, validate_path, Context, Item, Request};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn json(bytes: &[u8]) -> Result<Value, String> {
    serde_json::from_slice(bytes).map_err(|_| "invalid".into())
}

fn optional_json(path: &Path) -> Result<Value, String> {
    match read_limited(path, 4 * 1024 * 1024) {
        Ok(data) => json(&data),
        Err(e) if e == "missing" => Ok(Value::Null),
        Err(e) => Err(e),
    }
}

// Windows canonicalize() prefixes local paths with \\?\, unlike OMP.
fn same_path(recorded: &str, expected: &Path) -> bool {
    #[cfg(windows)]
    {
        let plain = |s: &str| s.strip_prefix(r"\\?\").unwrap_or(s).replace('/', "\\");
        plain(recorded).eq_ignore_ascii_case(&plain(&expected.to_string_lossy()))
    }
    #[cfg(not(windows))]
    {
        Path::new(recorded) == expected
    }
}

// Check directories without creating them: an empty .omp changes project discovery.
fn below(base: &Path, relative: &Path) -> Result<PathBuf, String> {
    let mut path = base.to_owned();
    for component in relative.components() {
        let std::path::Component::Normal(part) = component else {
            return Err("unsafe".into());
        };
        path.push(part);
        validate_path(&path, true)?;
    }
    Ok(path)
}

fn skillshare_home(ctx: &Context) -> Result<&Path, String> {
    // OMP 19.8.14/.15 put this store beside getAgentDir(). Plugins use the
    // separate config/data resolver, not the parent of a custom agent dir.
    ctx.agent.parent().ok_or_else(|| "invalid".into())
}

fn env_value(ctx: &Context, key: &str) -> Result<Option<String>, String> {
    if let Some(value) = ctx.env.get(key) {
        return Ok(Some(value.clone()));
    }
    std::env::var_os(key)
        .map(|value| value.into_string().map_err(|_| "unsupported".into()))
        .transpose()
}

fn directory_chain(path: &Path) -> Result<bool, String> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("unsupported".into());
    }
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(std::path::Component::Prefix(p))
            if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_))
    ) {
        return Err("unsupported".into());
    }
    for parent in path.ancestors().skip(1).filter(|p| p.is_absolute()) {
        validate_path(parent, true)?;
    }
    validate_path(path, true)
}

fn selected_profile(
    canonical: Option<&str>,
    legacy: Option<&str>,
) -> Result<Option<String>, String> {
    let parse = |value: &str| {
        let name = value.trim();
        if name.is_empty() || name == "default" {
            return Ok(None);
        }
        // Strict portable subset of OMP's named-profile grammar.
        if !safe_name(name)
            || name.len() > 64
            || !name.as_bytes()[0].is_ascii_alphanumeric()
            || !name
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
            || matches!(name.split('.').next().unwrap_or_default(), "com0" | "lpt0")
        {
            return Err("unsupported".to_string());
        }
        Ok(Some(name.to_string()))
    };
    let chosen = parse(canonical.or(legacy).unwrap_or_default())?;
    // The upstream pre-profile agent baseline also consults PI_PROFILE.
    if canonical.is_some() && legacy.is_some() && chosen != parse(legacy.unwrap_or_default())? {
        return Err("unsupported".into());
    }
    Ok(chosen)
}

fn plugin_data_home(
    home: &Path,
    agent: &Path,
    profile: Option<&str>,
    override_agent: Option<&Path>,
    xdg: Option<&Path>,
) -> Result<(PathBuf, PathBuf), String> {
    // OMP 19.8.14/.15 dirs.ts: default configRoot is ~/.omp (or its
    // profiles/<name>); PI_CODING_AGENT_DIR does NOT change configRoot.
    if !directory_chain(home)? || !directory_chain(agent)? {
        return Err("unsupported".into());
    }
    let mut config = home.join(".omp");
    if let Some(profile) = profile {
        config = config.join("profiles").join(profile);
    }
    directory_chain(&config)?;
    let default_agent = config.join("agent");
    let is_default = match (profile, override_agent) {
        (Some(_), _) | (None, None) => {
            if !same_path(&agent.to_string_lossy(), &default_agent) {
                return Err("unsupported".into());
            }
            true
        }
        (None, Some(value)) => {
            if !value.is_absolute()
                || !same_path(&value.to_string_lossy(), agent)
                || !directory_chain(value)?
            {
                return Err("unsupported".into());
            }
            // Upstream's default-agent check is a string equality. Refuse
            // ambiguous alias/case spellings rather than choosing wrong XDG.
            if same_path(&value.to_string_lossy(), &default_agent)
                && value != default_agent.as_path()
            {
                return Err("unsupported".into());
            }
            value == default_agent.as_path()
        }
    };
    let mut data = config.clone();
    if is_default && cfg!(any(target_os = "linux", target_os = "macos")) {
        if let Some(xdg) = xdg {
            directory_chain(xdg)?;
            let mut candidate = xdg.join("omp");
            if let Some(profile) = profile {
                candidate = candidate.join("profiles").join(profile);
            }
            if directory_chain(&candidate)? {
                data = candidate;
            }
        }
    }
    Ok((config, data))
}

fn reviewed_plugin_version(version: &str) -> bool {
    matches!(
        version,
        "19.8.14" | "omp/19.8.14" | "19.8.15" | "omp/19.8.15"
    )
}

fn plugin_home(ctx: &Context, scope: &str) -> Result<PathBuf, String> {
    // utils/env.ts refreshes dirs after loading .env. Do not parse credential
    // files or guess a different root. Refuse ambiguous launch environments.
    if !reviewed_plugin_version(&ctx.runtime_version)
        || ctx.agent_raw.canonicalize().map_err(|_| "unsupported")? != ctx.agent
    {
        return Err("unsupported".into());
    }
    let config_name = env_value(ctx, "PI_CONFIG_DIR")?.unwrap_or_default();
    if !config_name.is_empty() && config_name != ".omp" {
        return Err("unsupported".into());
    }
    let home_key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let home = PathBuf::from(env_value(ctx, home_key)?.ok_or("unsupported")?);
    let canonical = env_value(ctx, "OMP_PROFILE")?;
    let legacy = env_value(ctx, "PI_PROFILE")?;
    let profile = selected_profile(canonical.as_deref(), legacy.as_deref())?;
    let agent_override = env_value(ctx, "PI_CODING_AGENT_DIR")?
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let xdg = env_value(ctx, "XDG_DATA_HOME")?
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let (config, data) = plugin_data_home(
        &home,
        &ctx.agent_raw,
        profile.as_deref(),
        agent_override.as_deref(),
        xdg.as_deref(),
    )?;
    let cwd = ctx.cli_dir(scope)?;
    for dir in [home.as_path(), config.as_path(), ctx.agent.as_path(), cwd] {
        directory_chain(dir)?;
        if validate_path(&dir.join(".env"), false)? {
            return Err("unsupported".into());
        }
    }
    let mode = env_value(ctx, "NODE_ENV")?.unwrap_or_default();
    if !mode.is_empty() && !matches!(mode.as_str(), "development" | "production" | "test") {
        return Err("unsupported".into());
    }
    for name in [
        ".env.local",
        ".env.development",
        ".env.development.local",
        ".env.production",
        ".env.production.local",
        ".env.test",
        ".env.test.local",
    ] {
        if validate_path(&cwd.join(name), false)? {
            return Err("unsupported".into());
        }
    }
    // getMarketplacesRegistryPath adopts a legacy file under XDG; don't
    // trigger a migration as a side effect of a Desktop action.
    if data != config
        && validate_path(&config.join("marketplaces.json"), false)?
        && !validate_path(&data.join("marketplaces.json"), false)?
    {
        return Err("unsupported".into());
    }
    Ok(data)
}

fn verify_plugin_root(ctx: &Context, r: &Request, item: &Item) -> Result<(), String> {
    let scope = &r.scope;
    let data = plugin_home(ctx, scope)?;
    let version = ctx.cli(scope, &["--version"], false)?;
    if !reviewed_plugin_version(version.trim_end_matches(['\r', '\n'])) {
        return Err("unsupported".into());
    }
    let raw = ctx.cli(scope, &["config", "path"], false)?;
    let agent = raw
        .strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .unwrap_or(&raw);
    if agent.chars().any(char::is_control)
        || Path::new(agent) != ctx.agent_raw.as_path()
        || plugin_home(ctx, scope)? != data
    {
        return Err("conflict".into());
    }
    // A launcher could keep the same agent path but alter the plugin root.
    // Compare the actual CLI's installed rows/paths before a mutation, not
    // just the guessed directory. An empty npm list cannot witness a root.
    let actual = json(
        ctx.cli(scope, &["plugin", "list", "--json"], false)?
            .as_bytes(),
    )?;
    if r.source == "marketplace" {
        let mut rows = actual["marketplace"]
            .as_array()
            .ok_or("unsupported")?
            .iter()
            .filter(|row| row["id"] == r.name && row["scope"] == r.scope);
        let row = rows.next().ok_or("conflict")?;
        if rows.next().is_some()
            || row["entries"].as_array().map(Vec::len) != Some(1)
            || digest(row["entries"][0].to_string().as_bytes()) != item.revision
        {
            return Err("conflict".into());
        }
    } else {
        let root = data.join("plugins");
        let npm = actual["npm"].as_array().ok_or("unsupported")?;
        if npm.is_empty()
            || npm.iter().any(|row| {
                let name = text(&row["name"]);
                !valid_npm(name)
                    || !same_path(text(&row["path"]), &root.join("node_modules").join(name))
            })
        {
            return Err("unsupported".into());
        }
        let mut rows = npm.iter().filter(|row| row["name"] == r.name);
        if r.op == "install" {
            if rows.next().is_some() {
                return Err("conflict".into());
            }
        } else {
            let row = rows.next().ok_or("conflict")?;
            let package = optional_json(&root.join("package.json"))?;
            let dep = text(&package["dependencies"][&r.name]);
            if rows.next().is_some() || digest(format!("{row}\0{dep}").as_bytes()) != item.revision
            {
                return Err("conflict".into());
            }
        }
    }
    Ok(())
}

fn valid_skill(id: &str) -> bool {
    let Some((owner, name)) = id.strip_prefix('@').and_then(|s| s.split_once('/')) else {
        return false;
    };
    let alnum = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    (3..=32).contains(&owner.len())
        && !owner.starts_with('_')
        && owner.bytes().all(|c| alnum(c) || c == b'_')
        && name.len() <= 64
        && name
            .split('-')
            .all(|p| !p.is_empty() && p.bytes().all(alnum))
        && safe_name(name)
}

fn version(v: &str) -> bool {
    v.len() <= 128 && semver::Version::parse(v).is_ok()
}

fn market_id(id: &str) -> Option<(&str, &str)> {
    let (plugin, market) = id.split_once('@')?;
    let valid = |s: &str| {
        safe_name(s)
            && s.len() <= 64
            && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && s.as_bytes().last().is_some_and(u8::is_ascii_alphanumeric)
            && !s.contains('_')
    };
    (id.len() <= 128 && valid(plugin) && valid(market)).then_some((plugin, market))
}

fn valid_npm(name: &str) -> bool {
    let valid =
        |s: &str| safe_name(s) && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric);
    name.len() <= 214
        && match name.strip_prefix('@') {
            Some(rest) => rest
                .split_once('/')
                .is_some_and(|(owner, pkg)| valid(owner) && valid(pkg)),
            None => valid(name),
        }
}

fn package_dir(ctx: &Context, id: &str, ver: &str) -> Result<PathBuf, String> {
    if !valid_skill(id) || !version(ver) {
        return Err("invalid".into());
    }
    below(
        skillshare_home(ctx)?,
        &Path::new("skillshare").join(id).join(ver),
    )
}

pub(super) fn skills(ctx: &Context, scope: &str) -> Result<Vec<Item>, String> {
    let root = ctx.root(scope)?;
    if !validate_path(&root, true)? {
        return Ok(vec![]);
    }
    let manifest = optional_json(&root.join("skills.json"))?;
    let lock = optional_json(&root.join("skills.lock.json"))?;
    if !lock.is_null() && lock["version"] != 1 {
        return Err("unsupported".into());
    }
    let mut ids = BTreeSet::new();
    for doc in [&manifest, &lock] {
        if let Some(map) = doc.get("skills") {
            ids.extend(map.as_object().ok_or("invalid")?.keys());
        }
    }
    let mut result = Vec::with_capacity(ids.len());
    for id in ids {
        if !valid_skill(id) {
            return Err("invalid".into());
        }
        let entry = &lock["skills"][id];
        let range = text(&manifest["skills"][id]);
        let ver = text(&entry["version"]);
        let mut stored = false;
        if !entry.is_null() {
            let dir = package_dir(ctx, id, ver)?;
            let marker = dir.join(".skillshare-integrity");
            let integrity = text(&entry["integrity"]);
            stored = !integrity.is_empty()
                && validate_path(&marker, false)?
                && validate_path(&dir.join("SKILL.md"), false)?
                && String::from_utf8_lossy(&read_limited(&marker, 512)?).trim() == integrity;
        }
        // Uninstall/update may prune a shared old version; even first
        // install can replace an existing store directory.
        let mut actions = vec!["check".into()];
        if stored {
            actions.push("detail".into());
        }
        result.push(Item {
            kind: "skill".into(),
            source: "registry".into(),
            scope: scope.into(),
            name: id.clone(),
            version: ver.into(),
            enabled: stored,
            actions,
            issue: if stored {
                String::new()
            } else {
                "missing".into()
            },
            revision: digest(format!("{entry}\0{range}\0{stored}").as_bytes()),
            ..Item::default()
        });
    }
    Ok(result)
}

fn plugin_root(ctx: &Context, scope: &str) -> Result<PathBuf, String> {
    let base = if scope == "user" {
        plugin_home(ctx, scope)?
    } else {
        ctx.root(scope)?
    };
    directory_chain(&base)?;
    below(&base, Path::new("plugins"))
}

fn cache_version(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 128
        && !v.contains("..")
        && v.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
}

fn toggles(enabled: bool) -> Vec<String> {
    vec![
        "detail".into(),
        if enabled { "disable" } else { "enable" }.into(),
    ]
}

// Use the exact project registry, not a parent found by OMP's upward walk.
// Never dereference an arbitrary installPath supplied by a project checkout.
pub(super) fn plugins(ctx: &Context, scope: &str) -> Result<Vec<Item>, String> {
    let root = plugin_root(ctx, scope)?;
    let registry = optional_json(&root.join("installed_plugins.json"))?;
    let mut out = Vec::new();
    if !registry.is_null() {
        if registry["version"] != 2 {
            return Err("unsupported".into());
        }
        for (id, entries) in registry["plugins"].as_object().ok_or("invalid")? {
            let (pkg, market) = market_id(id).ok_or("invalid")?;
            let entry = &entries[0];
            let ver = text(&entry["version"]);
            if !cache_version(ver)
                || entry["scope"] != scope
                || entries.as_array().map(Vec::len) != Some(1)
            {
                return Err("invalid".into());
            }
            let expected = below(
                &plugin_home(ctx, scope)?,
                &Path::new("plugins/cache/plugins").join(format!("{market}___{pkg}___{ver}")),
            )?;
            let enabled = entry["enabled"].as_bool().unwrap_or(true);
            let mut actions = toggles(enabled);
            let issue = if same_path(text(&entry["installPath"]), &expected) {
                // An upgrade cannot bind the reviewed marketplace source.
                actions.extend(["remove".into(), "check".into()]);
                String::new()
            } else {
                actions.truncate(1);
                "unsafe".into()
            };
            out.push(Item {
                kind: "plugin".into(),
                scope: scope.into(),
                source: "marketplace".into(),
                name: id.clone(),
                enabled,
                version: ver.into(),
                actions,
                issue,
                revision: digest(entry.to_string().as_bytes()),
                ..Item::default()
            });
        }
    }
    if scope == "project" || !validate_path(&root, true)? {
        return Ok(out);
    }
    let list = json(
        ctx.cli("user", &["plugin", "list", "--json"], false)?
            .as_bytes(),
    )?;
    let package = optional_json(&root.join("package.json"))?;
    for row in list["npm"].as_array().ok_or("invalid")? {
        let name = text(&row["name"]);
        if !valid_npm(name) {
            continue;
        }
        let enabled = row["enabled"].as_bool().ok_or("invalid")?;
        let mut actions = toggles(enabled);
        let dep = text(&package["dependencies"][name]);
        // Bare plugin upgrade/uninstall otherwise targets the marketplace first.
        if !out.iter().any(|i| {
            i.source == "marketplace" && i.name.split_once('@').is_some_and(|(n, _)| n == name)
        }) {
            actions.push("remove".into());
            if !dep.is_empty()
                && dep
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-+^~*<>=| ".contains(&b))
            {
                actions.extend(["check".into(), "update".into()]);
            } else if github_dependency(dep) {
                actions.push("update".into());
            }
        }
        let expected = root.join("node_modules").join(name);
        let issue = if same_path(text(&row["path"]), &expected) {
            String::new()
        } else {
            actions.truncate(1);
            "unsafe".into()
        };
        out.push(Item {
            kind: "plugin".into(),
            scope: scope.into(),
            source: "plugin".into(),
            name: name.into(),
            enabled,
            version: text(&row["version"]).into(),
            actions,
            issue,
            description: text(&row["manifest"]["description"])
                .chars()
                .take(1000)
                .collect(),
            revision: digest(format!("{row}\0{dep}").as_bytes()),
            ..Item::default()
        });
    }
    Ok(out)
}

// In 19.8 the skill install/search/info handlers construct their own client;
// --registry does not override settings there. Don't send requests to a URL
// chosen by a checkout. Search and check never need project settings at all.
fn check_registry(ctx: &Context, scope: &str) -> Result<(), String> {
    let url = ctx.cli(scope, &["config", "get", "skills.registryUrl"], false)?;
    if url.trim().trim_end_matches('/') != "https://skills.omp.sh" {
        return Err("unsafe".into());
    }
    Ok(())
}

fn github_repo(repo: &str) -> bool {
    repo.split_once('/').is_some_and(|(a, b)| {
        safe_name(a) && safe_name(b) && !a.starts_with('-') && !b.starts_with('-')
    })
}

fn github_dependency(dep: &str) -> bool {
    let (repo, reference) = dep.split_once('#').unwrap_or((dep, ""));
    let repo = repo
        .strip_prefix("github:")
        .or_else(|| repo.strip_prefix("git+https://github.com/"))
        .or_else(|| repo.strip_prefix("https://github.com/"))
        .unwrap_or(repo);
    github_repo(repo) && (reference.is_empty() || reference.split('/').all(safe_name))
}

fn approved_source(source: &Value) -> bool {
    if let Some(path) = source.as_str() {
        return path
            .strip_prefix("./")
            .unwrap_or(path)
            .split('/')
            .all(safe_name);
    }
    match text(&source["source"]) {
        "github" => github_repo(text(&source["repo"])),
        "url" | "git-subdir" => text(&source["url"])
            .strip_prefix("https://github.com/")
            .is_some_and(github_repo),
        _ => false,
    }
}

// `plugin discover --json` still prints a human-readable table without the
// marketplace IDs. Read the same user-configured cache, never a project URL.
fn markets(
    ctx: &Context,
    scope: &str,
    query: &str,
    exact: Option<&str>,
) -> Result<Vec<Item>, String> {
    let home = plugin_home(ctx, scope)?;
    let reg = optional_json(&home.join("marketplaces.json"))?;
    if reg.is_null() {
        return Ok(vec![]);
    }
    let q = query.to_lowercase();
    let mut out = Vec::new();
    for entry in reg["marketplaces"].as_array().ok_or("invalid")? {
        let market = text(&entry["name"]);
        if !safe_name(market) || exact.is_some_and(|id| market_id(id).map(|p| p.1) != Some(market))
        {
            continue;
        }
        let path = below(&home, &Path::new("plugins/cache/marketplaces").join(market))?
            .join("marketplace.json");
        if !same_path(text(&entry["catalogPath"]), &path) {
            continue;
        }
        let catalog = optional_json(&path)?;
        if catalog["name"] != market {
            continue;
        }
        for plugin in catalog["plugins"].as_array().ok_or("invalid")? {
            let id = format!("{}@{market}", text(&plugin["name"]));
            let desc = text(&plugin["description"]);
            if market_id(&id).is_none()
                || exact.is_some_and(|e| e != id)
                || (!q.is_empty()
                    && !id.to_lowercase().contains(&q)
                    && !desc.to_lowercase().contains(&q))
            {
                continue;
            }
            let ver = text(&plugin["version"]);
            if !ver.is_empty() && !cache_version(ver) {
                continue;
            }
            let allowed = approved_source(&plugin["source"]);
            out.push(Item {
                kind: "plugin".into(),
                source: "marketplace".into(),
                name: id,
                scope: scope.into(),
                version: ver.into(),
                description: desc.chars().take(1000).collect(),
                author: text(&plugin["author"]["name"]).chars().take(128).collect(),
                // A preview of a mutable marketplace row is not a pin
                // accepted by OMP's real install command.
                actions: vec![],
                issue: if allowed { "unsupported" } else { "unsafe" }.into(),
                revision: marketplace_revision(scope, entry, plugin),
                ..Item::default()
            });
            if out.len() == 100 {
                return Ok(out);
            }
        }
    }
    Ok(out)
}

pub(super) fn catalog(ctx: &Context, r: &Request) -> Result<Vec<Item>, String> {
    ctx.root(&r.scope)?;
    let q = r.value.trim();
    if q.len() > 256 || q.chars().any(char::is_control) {
        return Err("invalid".into());
    }
    match (r.kind.as_str(), r.source.as_str()) {
        ("plugin", "marketplace") => markets(ctx, &r.scope, q, None),
        ("skill", "registry") => {
            if q.is_empty() || q.starts_with('-') {
                return Err("invalid".into());
            }
            check_registry(ctx, "user")?;
            let data = json(
                ctx.cli("user", &["skill", "search", q, "--json"], false)?
                    .as_bytes(),
            )?;
            Ok(data["hits"]
                .as_array()
                .ok_or("invalid")?
                .iter()
                .filter_map(|hit| {
                    let id = format!("@{}/{}", text(&hit["scope"]), text(&hit["name"]));
                    let ver = text(&hit["version"]);
                    (valid_skill(&id) && version(ver)).then(|| Item {
                        kind: "skill".into(),
                        scope: r.scope.clone(),
                        source: "registry".into(),
                        name: id,
                        description: text(&hit["description"]).chars().take(1000).collect(),
                        author: text(&hit["publisher"]["username"])
                            .chars()
                            .take(128)
                            .collect(),
                        version: ver.into(),
                        actions: vec![],
                        issue: "unsupported".into(),
                        ..Item::default()
                    })
                })
                .take(100)
                .collect())
        }
        _ => Err("unsupported".into()),
    }
}

fn marketplace_revision(scope: &str, market: &Value, plugin: &Value) -> String {
    // Bind both the catalog's source and marketplace origin, not merely ID
    // and version (which stay equal when a repository is replaced).
    digest(
        serde_json::json!([scope, market, plugin])
            .to_string()
            .as_bytes(),
    )
}

fn market_entry(ctx: &Context, item: &Item) -> Result<Item, String> {
    let mut matches = markets(ctx, &item.scope, "", Some(&item.name))?.into_iter();
    let first = matches.next().ok_or("missing")?;
    if matches.next().is_some() {
        return Err("conflict".into());
    }
    Ok(first)
}

fn validate_market_review(ctx: &Context, r: &Request) -> Result<(), String> {
    let target = Item {
        name: r.name.clone(),
        source: r.source.clone(),
        kind: r.kind.clone(),
        scope: r.scope.clone(),
        ..Item::default()
    };
    let entry = market_entry(ctx, &target)?;
    if r.revision.is_empty() || r.revision != entry.revision || r.version != entry.version {
        return Err("conflict".into());
    }
    Ok(())
}

fn inspect(ctx: &Context, item: &Item, check: bool) -> Result<Item, String> {
    let mut updated = item.clone();
    match item.source.as_str() {
        "registry" if check => {
            check_registry(ctx, "user")?;
            let data = json(
                ctx.cli("user", &["skill", "info", &item.name, "--json"], false)?
                    .as_bytes(),
            )?;
            let latest = text(&data["distTags"]["latest"]);
            if !version(latest) {
                return Err("missing".into());
            }
            updated.latest = latest.into();
        }
        "registry" => {
            let path = package_dir(ctx, &item.name, &item.version)?.join("SKILL.md");
            updated.detail =
                String::from_utf8(read_limited(&path, 512 * 1024)?).map_err(|_| "invalid")?;
        }
        "marketplace" if check => {
            let preview = ctx.cli(
                &item.scope,
                &[
                    "plugin",
                    "upgrade",
                    &item.name,
                    "--scope",
                    &item.scope,
                    "--dry-run",
                ],
                false,
            )?;
            let (_, target) = preview.trim().rsplit_once(" -> ").ok_or("unavailable")?;
            if !cache_version(target) {
                return Err("unavailable".into());
            }
            updated.latest = target.into();
        }
        "plugin" if check => {
            let name = item.name.replace('/', "%2F");
            let data = json(&fetch(
                &format!("https://registry.npmjs.org/{name}/latest"),
                1024 * 1024,
            )?)?;
            let latest = text(&data["version"]);
            if !version(latest) || data["name"] != item.name {
                return Err("invalid".into());
            }
            updated.latest = latest.into();
        }
        "marketplace" | "plugin" => {
            if item.source == "marketplace" {
                if let Some(entry) = markets(ctx, &item.scope, "", Some(&item.name))?
                    .into_iter()
                    .next()
                {
                    updated.description = entry.description;
                    updated.author = entry.author;
                }
            }
            updated.detail = format!(
                "{} {}\n{}\n{}",
                item.name, item.version, updated.author, updated.description
            )
            .trim()
            .into();
        }
        _ => return Err("unsupported".into()),
    }
    Ok(updated)
}

fn change_plugin(ctx: &Context, r: &Request) -> Result<(), String> {
    let root = plugin_root(ctx, &r.scope)?;
    for path in [
        "installed_plugins.json",
        "installed_plugins.json.tmp",
        "omp-plugins.lock.json",
        "omp-plugins.lock.json.tmp",
        "package.json",
    ] {
        validate_path(&root.join(path), false)?;
    }
    let modules = root.join("node_modules");
    if validate_path(&modules, true)? {
        // Scoped package links live below @scope/. The link itself is owned by
        // OMP, but a symlinked scope directory could redirect writes elsewhere.
        for entry in std::fs::read_dir(modules).map_err(|_| "permission")? {
            let entry = entry.map_err(|_| "permission")?;
            if entry.file_name().to_string_lossy().starts_with('@') {
                validate_path(&entry.path(), true)?;
            }
        }
    }
    let cmd = match r.op.as_str() {
        "install" => "install",
        "update" => "upgrade",
        "remove" => "uninstall",
        "enable" => "enable",
        "disable" => "disable",
        _ => return Err("unsupported".into()),
    };
    if r.source == "marketplace" {
        if matches!(cmd, "install" | "upgrade") {
            return Err("unsupported".into());
        }
        ctx.cli(
            &r.scope,
            &["plugin", cmd, &r.name, "--scope", &r.scope],
            true,
        )?;
    } else {
        let spec = if cmd == "install" && !r.version.is_empty() {
            if !version(&r.version) {
                return Err("invalid".into());
            }
            format!("{}@{}", r.name, r.version)
        } else {
            r.name.clone()
        };
        ctx.cli("user", &["plugin", cmd, &spec], true)?;
    }
    Ok(())
}

pub(super) fn act(ctx: &Context, r: &Request, item: Option<&Item>) -> Result<Item, String> {
    let root = ctx.root(&r.scope)?;
    let skill = match (r.kind.as_str(), r.source.as_str()) {
        ("skill", "registry") if valid_skill(&r.name) => true,
        ("plugin", "marketplace") if market_id(&r.name).is_some() => false,
        ("plugin", "plugin") if r.scope == "user" && valid_npm(&r.name) => false,
        _ => return Err("invalid".into()),
    };
    // Reject registry and unpinned marketplace writes before creating a
    // project registry or starting any mutating CLI command.
    if skill && !matches!(r.op.as_str(), "detail" | "check") {
        return Err("unsupported".into());
    }
    if r.source == "marketplace" {
        match r.op.as_str() {
            "install" => {
                validate_market_review(ctx, r)?;
                // Even an exact current row cannot close the race between a
                // dry-run and the audited OMP install accepting only mutable ID.
                return Err("unsupported".into());
            }
            "update" => return Err("unsupported".into()),
            _ => {}
        }
    }
    let target;
    let current = if r.op == "install" {
        if item.is_some() {
            return Err("conflict".into());
        }
        target = Item {
            name: r.name.clone(),
            source: r.source.clone(),
            kind: r.kind.clone(),
            scope: r.scope.clone(),
            ..Item::default()
        };
        &target
    } else {
        let current = item.ok_or("missing")?;
        if current.name != r.name
            || current.source != r.source
            || current.scope != r.scope
            || current.kind != r.kind
        {
            return Err("conflict".into());
        }
        if !current.actions.contains(&r.op) {
            return Err("unsupported".into());
        }
        if matches!(r.op.as_str(), "detail" | "check") {
            return inspect(ctx, current, r.op == "check");
        }
        current
    };
    // No implicit project registry creation. Existing .omp and scoped
    // registry must have been observed before passing a write to the CLI.
    if r.scope == "project" && !validate_path(&root, true)? {
        return Err("missing".into());
    }
    verify_plugin_root(ctx, r, current)?;
    change_plugin(ctx, r)?;
    let after = plugins(ctx, &r.scope)?;
    let found = after
        .into_iter()
        .find(|i| i.name == r.name && i.source == r.source);
    match (r.op.as_str(), found) {
        ("remove", None) => Ok(current.clone()),
        ("remove", _) | (_, None) => Err("failed".into()),
        ("enable", Some(i)) if !i.enabled => Err("failed".into()),
        ("disable", Some(i)) if i.enabled => Err("failed".into()),
        (_, Some(i)) => Ok(i),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Explicit isolated path inputs; no process-global environment mutation.
    fn context(home: &Path, agent: &Path, project: Option<PathBuf>) -> Context {
        let home_string = home.to_string_lossy().into_owned();
        Context {
            agent: agent.to_owned(),
            agent_raw: agent.to_owned(),
            runtime_version: "omp/19.8.14".into(),
            project_raw: project.clone(),
            project,
            data: home.to_owned(),
            executable: String::new(),
            env: [
                ("HOME".into(), home_string.clone()),
                ("USERPROFILE".into(), home_string),
                ("PI_CONFIG_DIR".into(), ".omp".into()),
                ("OMP_PROFILE".into(), "default".into()),
                ("PI_PROFILE".into(), "default".into()),
                (
                    "PI_CODING_AGENT_DIR".into(),
                    agent.to_string_lossy().into_owned(),
                ),
                ("XDG_DATA_HOME".into(), String::new()),
                ("NODE_ENV".into(), String::new()),
            ]
            .into_iter()
            .collect(),
        }
    }

    #[test]
    fn plugin_contract_accepts_only_reviewed_exact_versions() {
        for version in ["19.8.14", "omp/19.8.14", "19.8.15", "omp/19.8.15"] {
            assert!(reviewed_plugin_version(version), "{version}");
        }
        for version in [
            "19.8.13",
            "omp/19.8.16",
            "19.8.150",
            "19.8.15-beta.1",
            "19.8.15+local",
            "omp 19.8.15",
        ] {
            assert!(!reviewed_plugin_version(version), "{version}");
        }
    }

    #[test]
    fn custom_agent_does_not_redirect_plugin_cache_and_project_registry() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let agent = home.join("custom/agent");
        std::fs::create_dir_all(&agent).unwrap();
        let xdg = home.join("xdg");
        std::fs::create_dir_all(xdg.join("omp")).unwrap();
        let ctx = context(&home, &agent, Some(home.join("project")));
        let mut ctx = ctx;
        ctx.env
            .insert("XDG_DATA_HOME".into(), xdg.to_string_lossy().into_owned());
        assert_eq!(plugin_home(&ctx, "user").unwrap(), home.join(".omp"));
        assert_eq!(
            plugin_root(&ctx, "user").unwrap(),
            home.join(".omp/plugins")
        );
        assert_eq!(
            plugin_root(&ctx, "project").unwrap(),
            home.join("project/.omp/plugins")
        );
        assert_eq!(skillshare_home(&ctx).unwrap(), home.join("custom"));
        std::fs::write(home.join(".env"), b"PI_CONFIG_DIR=.other").unwrap();
        assert_eq!(plugin_home(&ctx, "user").unwrap_err(), "unsupported");
        assert!(!home.join(".other").exists());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn xdg_is_selected_only_for_migrated_default_or_named_profile() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let agent = home.join(".omp/agent");
        std::fs::create_dir_all(&agent).unwrap();
        let xdg = home.join("xdg");
        std::fs::create_dir_all(&xdg).unwrap();
        assert_eq!(
            plugin_data_home(&home, &agent, None, None, Some(&xdg))
                .unwrap()
                .1,
            home.join(".omp")
        );
        std::fs::create_dir(xdg.join("omp")).unwrap();
        assert_eq!(
            plugin_data_home(&home, &agent, None, None, Some(&xdg))
                .unwrap()
                .1,
            xdg.join("omp")
        );
        let profile_agent = home.join(".omp/profiles/work/agent");
        std::fs::create_dir_all(&profile_agent).unwrap();
        assert_eq!(
            plugin_data_home(&home, &profile_agent, Some("work"), None, Some(&xdg))
                .unwrap()
                .1,
            home.join(".omp/profiles/work")
        );
        std::fs::create_dir_all(xdg.join("omp/profiles/work")).unwrap();
        assert_eq!(
            plugin_data_home(&home, &profile_agent, Some("work"), None, Some(&xdg))
                .unwrap()
                .1,
            xdg.join("omp/profiles/work")
        );
        assert!(selected_profile(Some("default"), Some("work")).is_err());
    }

    #[test]
    fn registry_writes_refused_even_for_new_project_and_forged_action() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let agent = home.join(".omp/agent");
        std::fs::create_dir_all(&agent).unwrap();
        let package = home.join(".omp/skillshare/@bob/pdf/1.0.0");
        std::fs::create_dir_all(&package).unwrap();
        let original = b"locally edited shared bytes";
        std::fs::write(package.join("SKILL.md"), original).unwrap();
        let lock = br#"{"version":1,"skills":{"@bob/pdf":{"version":"1.0.0","integrity":"sha512-old","resolved":""}}}"#;
        for project in [home.join("one/.omp"), home.join("two/.omp"), agent.clone()] {
            std::fs::create_dir_all(&project).unwrap();
            std::fs::write(project.join("skills.lock.json"), lock).unwrap();
        }
        let project = home.join("new");
        std::fs::create_dir(&project).unwrap();
        let ctx = context(&home, &agent, Some(project.clone()));
        let mut row = Item {
            name: "@bob/pdf".into(),
            kind: "skill".into(),
            source: "registry".into(),
            scope: "project".into(),
            actions: vec!["remove".into(), "update".into(), "rollback".into()],
            ..Default::default()
        };
        for scope in ["user", "project"] {
            row.scope = scope.into();
            for op in ["install", "remove", "update", "rollback"] {
                let r = Request {
                    name: row.name.clone(),
                    kind: row.kind.clone(),
                    source: row.source.clone(),
                    scope: scope.into(),
                    op: op.into(),
                    version: "2.0.0".into(),
                    ..Default::default()
                };
                assert_eq!(
                    act(&ctx, &r, (op != "install").then_some(&row))
                        .err()
                        .as_deref(),
                    Some("unsupported")
                );
            }
        }
        assert!(!project.join(".omp").exists());
        assert_eq!(
            std::fs::read(package.join("SKILL.md")).unwrap().as_slice(),
            original
        );
        for project in [home.join("one/.omp"), home.join("two/.omp"), agent] {
            assert_eq!(
                std::fs::read(project.join("skills.lock.json"))
                    .unwrap()
                    .as_slice(),
                lock
            );
        }
    }

    #[test]
    fn market_same_version_replaced_source_never_installs() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let agent = home.join(".omp/agent");
        std::fs::create_dir_all(&agent).unwrap();
        let ctx = context(&home, &agent, None);
        let catalog = home.join(".omp/plugins/cache/marketplaces/shop/marketplace.json");
        std::fs::create_dir_all(catalog.parent().unwrap()).unwrap();
        std::fs::write(
            home.join(".omp/marketplaces.json"),
            serde_json::json!({"marketplaces":[{"name":"shop","catalogPath":catalog}]}).to_string(),
        )
        .unwrap();
        let write_catalog = |repo: &str| {
            std::fs::write(
                &catalog,
                serde_json::json!({"name":"shop","plugins":[{"name":"demo","version":"1.0.0",
                    "source":{"source":"github","repo":repo}}]})
                .to_string(),
            )
            .unwrap()
        };
        write_catalog("team/one");
        let row = markets(&ctx, "user", "", None).unwrap().pop().unwrap();
        assert_eq!(row.issue, "unsupported");
        assert!(row.actions.is_empty());
        let mut req = Request {
            op: "install".into(),
            source: row.source,
            kind: row.kind,
            name: row.name,
            version: row.version,
            scope: row.scope,
            revision: row.revision,
            ..Default::default()
        };
        write_catalog("team/two");
        assert_eq!(act(&ctx, &req, None).err().as_deref(), Some("conflict"));
        req.revision = markets(&ctx, "user", "", None)
            .unwrap()
            .pop()
            .unwrap()
            .revision;
        assert_eq!(act(&ctx, &req, None).err().as_deref(), Some("unsupported"));
        assert!(!home.join(".omp/plugins/installed_plugins.json").exists());
    }

    #[test]
    fn commands_accept_one_qualified_target_only() {
        assert!(valid_skill("@a_1/pdf-tools"));
        for invalid in [
            "@a/pdf",
            "@bob/--all",
            "@bob/pdf@latest",
            "@bob/../x",
            "@bob/a--b",
        ] {
            assert!(!valid_skill(invalid));
        }
        assert_eq!(market_id("demo@team-shop"), Some(("demo", "team-shop")));
        for invalid in ["-g@shop", "foo@a@b", "@org/pkg", "foo@../tmp"] {
            assert!(market_id(invalid).is_none());
        }
        assert!(valid_npm("@team/pkg"));
        for invalid in ["pkg@shop", "-g", "owner/repo", "file:test", "@a/../b"] {
            assert!(!valid_npm(invalid));
        }
    }

    #[test]
    fn catalog_sources_cannot_choose_arbitrary_hosts_or_parent_paths() {
        assert!(approved_source(
            &serde_json::json!({"source":"github","repo":"team/pkg"})
        ));
        assert!(!approved_source(
            &serde_json::json!({"source":"url","url":"https://github.com.evil.example/team/pkg"})
        ));
        assert!(!approved_source(&Value::from("./../private")));
    }

    #[test]
    fn project_registry_never_inherits_a_parent_or_trusts_foreign_install_paths() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let home = dir.path().canonicalize().unwrap();
        let agent = home.join(".omp/agent");
        std::fs::create_dir_all(&agent).unwrap();
        let ctx = context(&home, &agent, Some(project.clone()));
        let registry = dir.path().join(".omp/plugins");
        std::fs::create_dir_all(&registry).unwrap();
        let doc = br#"{"version":2,"plugins":{"demo@shop":[{"scope":"project","version":"1.0.0","installPath":"../untrusted"}]}}"#;
        std::fs::write(registry.join("installed_plugins.json"), doc).unwrap();
        assert!(plugins(&ctx, "project").unwrap().is_empty());
        assert!(!project.join(".omp").exists());
        let root = project.join(".omp/plugins");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("installed_plugins.json"), doc).unwrap();
        let item = plugins(&ctx, "project").unwrap().pop().unwrap();
        assert_eq!(item.issue, "unsafe");
        assert_eq!(item.actions, ["detail"]);
    }

    #[test]
    fn lock_is_not_an_active_skill_without_a_matching_store_marker() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = Context {
            agent: dir.path().join("agent"),
            agent_raw: dir.path().join("agent"),
            runtime_version: "omp/19.8.14".into(),
            project: None,
            project_raw: None,
            executable: String::new(),
            env: Default::default(),
            data: dir.path().to_owned(),
        };
        std::fs::create_dir(&ctx.agent).unwrap();
        std::fs::write(ctx.agent.join("skills.lock.json"), br#"{"version":1,"skills":{"@bob/pdf":{"version":"1.0.0","integrity":"sha512-ok","resolved":""}}}"#).unwrap();
        let store = dir.path().join("skillshare/@bob/pdf/1.0.0");
        std::fs::create_dir_all(&store).unwrap();
        std::fs::write(store.join("SKILL.md"), "content").unwrap();
        let marker = store.join(".skillshare-integrity");
        std::fs::write(&marker, "sha512-other").unwrap();
        let item = skills(&ctx, "user").unwrap().pop().unwrap();
        assert!(!item.enabled);
        assert!(!item.actions.iter().any(|a| a == "detail"));
        std::fs::write(marker, "sha512-ok\n").unwrap();
        let active = skills(&ctx, "user").unwrap().pop().unwrap();
        assert!(active.enabled);
        assert_ne!(active.revision, item.revision);
        assert_eq!(inspect(&ctx, &active, false).unwrap().detail, "content");
    }

    #[cfg(unix)]
    #[test]
    fn refuse_symlinked_registry_parents_even_if_leaf_is_absent() {
        let dir = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("missing", dir.path().join("plugins")).unwrap();
        assert_eq!(
            below(dir.path(), Path::new("plugins/cache")).unwrap_err(),
            "unsafe"
        );
    }
}
