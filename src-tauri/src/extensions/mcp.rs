//! OMP's native mcp.json files. Only an explicit, revision-bound probe opens a transport.
use super::{
    checked_dir, digest, fetch, read_limited, validate_path, write_atomic, Context, Item, Request,
};
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};
use url::Url;

pub(super) mod runtime_probe;

pub(super) fn start_contract(ctx: &Context, app: tauri::AppHandle) -> Option<(String, u64)> {
    use tauri::Emitter;
    #[cfg(not(test))]
    if !ctx.runtime_pinned || ctx.profile_dotenv_blocked {
        return None;
    }
    let key = super::runtime_contract::ProbeKey::resolve(ctx).ok()?;
    let authority = key.authority();
    let event_authority = authority.clone();
    let owned = ctx.clone();
    let generation = super::runtime_contract::start(
        key,
        move |key| runtime_probe::verify(&owned, key),
        move |generation| {
            let _ = app.emit(
                "extensions:capability",
                json!({"authority":event_authority,"generation":generation}),
            );
        },
    )?;
    Some((authority, generation))
}

const CONFIG_LIMIT: u64 = 2 * 1024 * 1024;
const SERVER_LIMIT: usize = 64 * 1024;
const RESPONSE_LIMIT: usize = 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const MASK: &str = "<redacted>";
const REGISTRY: &str = "https://registry.modelcontextprotocol.io/v0.1/servers";

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    validate_path(path, false)?;
    crate::sessions::atomic_write_private_file(path, bytes).map_err(|_| "permission".into())
}

fn managed(ctx: &Context, v: &Value) -> bool {
    v["command"]
        .as_str()
        .is_some_and(|s| Path::new(s).is_absolute())
        && super::packages::managed(ctx, v)
}

fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !matches!(s, "__proto__" | "prototype" | "constructor")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

fn load(path: &Path) -> Result<Value, String> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({"mcpServers":{}})),
        Ok(m) if m.is_file() => (),
        _ => return Err("unsafe".into()),
    }
    let mut doc: Value =
        serde_json::from_slice(&read_limited(path, CONFIG_LIMIT)?).map_err(|_| "invalid")?;
    if !doc.is_object() {
        return Err("invalid".into());
    }
    if doc.get("mcpServers").is_none() {
        doc["mcpServers"] = json!({});
    }
    if !doc["mcpServers"].is_object() {
        return Err("invalid".into());
    }
    Ok(doc)
}

fn files(ctx: &Context, scope: &str) -> Result<Vec<PathBuf>, String> {
    let root = ctx.root(scope)?;
    if root.is_symlink() {
        return Err("unsafe".into());
    }
    let mut paths = vec![root.join("mcp.json"), root.join(".mcp.json")];
    if scope == "project" {
        let project = ctx.project.as_ref().ok_or("missing")?;
        paths.extend([project.join("mcp.json"), project.join(".mcp.json")]);
    }
    Ok(paths)
}

fn locate(ctx: &Context, scope: &str, name: &str) -> Result<(PathBuf, Value), String> {
    let mut first = None;
    for path in files(ctx, scope)? {
        let doc = load(&path)?;
        if doc["mcpServers"].get(name).is_some() {
            return Ok((path, doc));
        }
        if first.is_none() {
            first = Some((path, doc));
        }
    }
    first.ok_or_else(|| "missing".into())
}

pub(super) fn raw_checked(ctx: &Context, item: &Item) -> Result<Value, String> {
    let (path, mut doc) = locate(ctx, &item.scope, &item.name)?;
    let flags = global_flags(ctx, &path, &item.name, &doc)?;
    if item.revision != revision(&path, &item.name, &doc, flags) {
        return Err("modified".into());
    }
    doc["mcpServers"]
        .as_object_mut()
        .unwrap()
        .remove(&item.name)
        .ok_or_else(|| "missing".into())
}

fn part(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 214
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

fn package_id(kind: &str, id: &str) -> bool {
    if let Some(scoped) = id.strip_prefix('@') {
        kind == "npm"
            && scoped
                .split_once('/')
                .is_some_and(|(a, b)| part(a) && part(b))
    } else {
        part(id)
    }
}

fn package_version(kind: &str, v: &str) -> bool {
    if kind == "npm" {
        v == "latest" || semver::Version::parse(v).is_ok()
    } else {
        part(v) && v.as_bytes()[0].is_ascii_digit()
    }
}

// Only the package operand is public. Options after it may contain credentials.
fn operand(v: &Value) -> Option<usize> {
    match v["command"].as_str()? {
        "npx" | "bunx" => Some(usize::from(matches!(
            v["args"][0].as_str(),
            Some("-y" | "--yes")
        ))),
        "uvx" => Some(0),
        _ => None,
    }
}

pub(super) fn package(v: &Value) -> Option<(&'static str, &str, &str)> {
    let spec = v["args"][operand(v)?].as_str()?;
    let (kind, id, version) = if v["command"] == "uvx" {
        let (id, ver) = spec.split_once("==").unwrap_or((spec, ""));
        ("pypi", id, ver)
    } else {
        let (id, ver) = spec
            .rsplit_once('@')
            .filter(|(id, _)| !id.is_empty())
            .unwrap_or((spec, ""));
        ("npm", id, ver)
    };
    (package_id(kind, id)
        && (if version.is_empty() {
            id == spec
        } else {
            package_version(kind, version)
        }))
    .then_some((kind, id, version))
}

fn endpoint(s: &str) -> Result<Url, String> {
    let u = Url::parse(s).map_err(|_| "invalid")?;
    let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if s.len() > 2048
        || !(u.scheme() == "https" || local && u.scheme() == "http")
        || !u.username().is_empty()
        || u.password().is_some()
        || u.fragment().is_some()
        || s.contains(['{', '}', '\\'])
        || s.chars().any(char::is_control)
    {
        return Err("unsafe".into());
    }
    Ok(u)
}

fn public_url(s: &str) -> bool {
    endpoint(s).is_ok_and(|u| {
        u.query().is_none()
            && u.path().split('/').all(|segment| {
                matches!(
                    segment,
                    "" | "api" | "mcp" | "sse" | "http" | "v1" | "v2" | "streamable-http"
                )
            })
    })
}

// Build an allowlisted projection instead of searching for secret-like substrings.
fn editable(v: &Value) -> Value {
    let mut out = json!({});
    if matches!(v["type"].as_str(), Some("http" | "stdio" | "sse")) {
        out["type"] = v["type"].clone()
    }
    if v["timeout"].is_u64() {
        out["timeout"] = v["timeout"].clone()
    }
    if v["enabled"].is_boolean() {
        out["enabled"] = v["enabled"].clone()
    }
    if matches!(v["requestIdFormat"].as_str(), Some("string" | "number")) {
        out["requestIdFormat"] = v["requestIdFormat"].clone()
    }
    if let Some(url) = v["url"].as_str() {
        out["url"] = json!(if public_url(url) { url } else { MASK })
    }
    if v.get("command").is_some() {
        out["command"] = if operand(v).is_some() {
            v["command"].clone()
        } else {
            json!(MASK)
        };
    }
    if let Some(args) = v["args"].as_array() {
        let visible = package(v).and_then(|_| operand(v)).map_or(0, |i| i + 1);
        out["args"] = Value::Array(
            args.iter()
                .enumerate()
                .map(|(i, a)| if i < visible { a.clone() } else { json!(MASK) })
                .collect(),
        );
    }
    for field in ["headers", "env"] {
        if let Some(values) = v[field].as_object() {
            out[field] = Value::Object(
                values
                    .keys()
                    .filter(|k| valid_name(k))
                    .map(|k| (k.clone(), json!(MASK)))
                    .collect(),
            );
        }
    }
    out
}

fn env_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    valid_name(key)
        && !upper.starts_with(['_', '-'])
        && ![
            "LD_", "DYLD_", "NODE_", "NPM_", "BUN_", "UV_", "PYTHON", "PIP_", "GIT_", "SSL_",
            "HTTP_", "HTTPS_", "ALL_", "BASH_",
        ]
        .iter()
        .any(|p| upper.starts_with(*p))
        && [
            "_TOKEN",
            "_KEY",
            "_SECRET",
            "_URL",
            "_ID",
            "_PASSWORD",
            "_HOST",
            "_PORT",
            "_USER",
            "_REGION",
            "_MODEL",
            "_VERSION",
        ]
        .iter()
        .any(|s| upper.ends_with(s))
}

fn header_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    (k == "authorization" || k == "api-key" || k.starts_with("x-"))
        && k.len() <= 100
        && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn validate(v: &Value) -> Result<(), String> {
    validate_server(v, false)
}

fn validate_server(v: &Value, is_managed: bool) -> Result<(), String> {
    if !v.is_object()
        || v.get("enabled").is_some_and(|x| !x.is_boolean())
        || v.get("timeout")
            .is_some_and(|x| !x.as_u64().is_some_and(|n| n <= 3_600_000))
        || v.get("requestIdFormat")
            .is_some_and(|x| !matches!(x.as_str(), Some("number" | "string")))
    {
        return Err("invalid".into());
    }
    match v.get("type").and_then(Value::as_str).unwrap_or("stdio") {
        "stdio" if v.get("type").is_none() || v["type"] == "stdio" => {
            if (!is_managed && package(v).is_none())
                || ["cwd", "url", "headers"]
                    .iter()
                    .any(|k| v.get(*k).is_some())
            {
                return Err("unsafe".into());
            }
            let args = match v.get("args") {
                None => &[][..],
                Some(a) => a.as_array().ok_or("invalid")?.as_slice(),
            };
            if args.len() > 64
                || !args.iter().all(|x| {
                    x.as_str().is_some_and(|s| {
                        s.len() <= 2048
                            && !s.starts_with('!')
                            && !s.contains([
                                '$', '`', ';', '|', '&', '<', '>', '%', '\n', '\r', '\0',
                            ])
                    })
                })
            {
                return Err("unsafe".into());
            }
        }
        "http" => {
            endpoint(v["url"].as_str().ok_or("invalid")?)?;
            if ["command", "args", "env", "cwd"]
                .iter()
                .any(|k| v.get(*k).is_some())
            {
                return Err("unsafe".into());
            }
        }
        _ => return Err("unsupported".into()),
    }
    for field in ["headers", "env"] {
        if let Some(values) = v.get(field) {
            let values = values.as_object().ok_or("invalid")?;
            if values.len() > 64 {
                return Err("invalid".into());
            }
            for (key, value) in values {
                let text = value.as_str().ok_or("invalid")?;
                if !(if field == "headers" {
                    header_key(key)
                } else {
                    env_key(key)
                }) || text.len() > 4096
                    || text == MASK
                    || text.trim_start().starts_with('!')
                    || text.contains("${")
                    || text.chars().any(char::is_control)
                {
                    return Err("unsafe".into());
                }
            }
        }
    }
    Ok(())
}

fn opaque_arguments(v: &Value) -> bool {
    // Match the exact editable projection: everything after the known package
    // operand is private. No assumption that an argv token is harmless.
    let visible = package(v).and_then(|_| operand(v)).map_or(0, |i| i + 1);
    v["args"]
        .as_array()
        .is_some_and(|args| args.len() > visible)
}

fn merge(old: Option<&Value>, input: &str, is_managed: bool) -> Result<Value, String> {
    if input.len() > SERVER_LIMIT {
        return Err("invalid".into());
    }
    let patch: Value = serde_json::from_str(input).map_err(|_| "invalid")?;
    let mut next = old.cloned().unwrap_or_else(|| json!({}));
    if !next.is_object() {
        return Err("invalid".into());
    }
    for (field, val) in patch.as_object().ok_or("invalid")? {
        if next.get(field) == Some(val) {
            continue;
        }
        match field.as_str() {
            "env" | "headers" => {
                if next.get(field).is_none() {
                    next[field] = json!({})
                }
                let map = next[field].as_object_mut().ok_or("invalid")?;
                for (key, v) in val.as_object().ok_or("invalid")? {
                    if v == MASK {
                        if !map.contains_key(key) {
                            return Err("invalid".into());
                        }
                    } else if v.is_null() {
                        map.remove(key);
                    } else {
                        // OMP resolves bare names through its environment; never manufacture a
                        // reference to a Desktop credential from a WebView-supplied value.
                        let text = v.as_str().ok_or("invalid")?;
                        if ambiguous_env_name(text) {
                            return Err("unsafe".into());
                        }
                        map.insert(key.clone(), v.clone());
                    }
                }
            }
            "args" => {
                let mut args = val.as_array().ok_or("invalid")?.clone();
                for (i, arg) in args.iter_mut().enumerate() {
                    if arg == MASK {
                        *arg = next[field].get(i).ok_or("invalid")?.clone()
                    }
                }
                next[field] = Value::Array(args);
            }
            "url" | "command" if val == MASK && next.get(field).is_some() => (),
            "url" | "command" | "type" | "timeout" | "requestIdFormat" | "enabled" => {
                next[field] = val.clone()
            }
            _ => return Err("unsafe".into()),
        }
    }
    // A package can accept credentials and the destination in argv itself
    // (for example mcp-remote). A matching package name does not bind the
    // destination. Never redirect a private configuration through this
    // redacted editor. Exact masked round trips and non-launcher edits remain
    // possible; a replacement of private launch arguments belongs in OMP.
    if let Some(old) = old {
        let private = opaque_arguments(old)
            || ["headers", "env", "auth", "oauth"]
                .iter()
                .any(|key| old.get(*key).is_some());
        if private
            && ["url", "command", "args", "type"]
                .iter()
                .any(|key| old.get(*key) != next.get(*key))
        {
            return Err("unsafe".into());
        }
    }
    if is_managed
        && !old.is_some_and(|v| v["command"] == next["command"] && v["args"] == next["args"])
    {
        return Err("unsafe".into());
    }
    validate_server(&next, is_managed)?;
    Ok(next)
}

// Native OMP resolves an exact environment name even without "$" or "_".
// Never introduce a common bare reference through the editable projection.
fn ambiguous_env_name(value: &str) -> bool {
    value.is_empty()
        || value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        || std::env::vars_os().any(|(key, _)| key.as_os_str() == std::ffi::OsStr::new(value))
}

// Probe has no access to the effective OMP credential environment (intentionally).
// Do not send a possible symbolic name as a literal or execute a secret helper.
// A non-leading '=' cannot occur in an environment name on either supported OS.
fn probe_credentials(v: &Value) -> Result<(), String> {
    if ["auth", "oauth"]
        .iter()
        .any(|key| v.get(*key).is_some_and(|value| !value.is_null()))
    {
        return Err("unsupported".into());
    }
    for field in ["env", "headers"] {
        if let Some(values) = v.get(field) {
            let values = values.as_object().ok_or("invalid")?;
            for value in values.values() {
                let value = value.as_str().ok_or("invalid")?;
                if value.find('=').is_none_or(|i| i == 0)
                    || value.trim_start().starts_with('!')
                    || value.contains("${")
                {
                    return Err("unsupported".into());
                }
            }
        }
    }
    Ok(())
}

fn probe_ready(ctx: &Context, v: &Value) -> Result<(), String> {
    probe_credentials(v)?;
    if v.get("command").is_some() {
        let launcher_only = if managed(ctx, v) {
            super::packages::managed_prefix_only(ctx, v)
        } else {
            !opaque_arguments(v)
        };
        if !launcher_only {
            return Err("unsupported".into());
        }
    }
    Ok(())
}

fn revision(path: &Path, name: &str, doc: &Value, flags: [bool; 2]) -> String {
    digest(
        &serde_json::to_vec(&(
            path.to_string_lossy(),
            name,
            &doc["mcpServers"][name],
            flags,
        ))
        .unwrap(),
    )
}
fn overrides(doc: &Value, name: &str) -> [bool; 2] {
    ["disabledServers", "enabledServers"].map(|key| {
        doc[key]
            .as_array()
            .is_some_and(|a| a.iter().any(|n| n == name))
    })
}
// OMP takes both lists from the native user mcp.json regardless of the
// source of the server definition. Lists in other documents are opaque data.
fn global_flags(ctx: &Context, path: &Path, name: &str, doc: &Value) -> Result<[bool; 2], String> {
    let user_path = ctx.agent.join("mcp.json");
    if path == user_path.as_path() {
        Ok(overrides(doc, name))
    } else {
        Ok(overrides(&load(&user_path)?, name))
    }
}

// Only a refusal before the first write or package staging permits keeping
// the install draft. Never infer this from an adapter's final error code.
pub(super) fn install_preflight_error(error: String) -> String {
    if error == "contractPending" {
        "mcpInstallDeferred".into()
    } else {
        error
    }
}

// Prevent a package install from executing or downloading anything if the
// name is already claimed or subject to a global override.
pub(super) fn check_installable(ctx: &Context, scope: &str, name: &str) -> Result<(), String> {
    if !valid_name(name) {
        return Err("invalid".into());
    }
    ensure_write_contract(ctx, scope)?;
    let (path, doc) = locate(ctx, scope, name)?;
    let flags = global_flags(ctx, &path, name, &doc)?;
    if doc["mcpServers"].get(name).is_some() || flags[0] || flags[1] {
        return Err("conflict".into());
    }
    Ok(())
}

fn platform_allowed(v: &Value) -> bool {
    let Some(platforms) = v["platforms"].as_array() else {
        return true;
    };
    // OMP ignores the entire array when it contains an unknown platform.
    if !platforms.iter().all(|p| {
        matches!(
            p.as_str(),
            Some(
                "aix"
                    | "android"
                    | "cygwin"
                    | "darwin"
                    | "freebsd"
                    | "haiku"
                    | "linux"
                    | "netbsd"
                    | "openbsd"
                    | "sunos"
                    | "win32"
            )
        )
    }) {
        return true;
    }
    let platform = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        os => os,
    };
    platforms.iter().any(|p| p.as_str() == Some(platform))
}

fn entry_enabled(ctx: &Context, path: &Path, v: &Value) -> bool {
    // The standalone mcp-json provider accepts real booleans only. The native
    // provider also recognizes the strings "false" and "0".
    let standalone = ctx
        .project
        .as_deref()
        .is_some_and(|p| path.parent() == Some(p));
    v["enabled"] != false
        && (standalone
            || !v["enabled"]
                .as_str()
                .is_some_and(|s| s == "0" || s.eq_ignore_ascii_case("false")))
        && platform_allowed(v)
}

// Removing a winning entry can activate a different launcher that the
// scoped inventory does not show. Refuse rather than reveal it silently.
fn may_remove(ctx: &Context, scope: &str, path: &Path, name: &str) -> bool {
    let Ok(paths) = files(ctx, scope) else {
        return false;
    };
    let Some(winner) = paths
        .iter()
        .position(|candidate| candidate.as_path() == path)
    else {
        return false;
    };
    let clear = |candidate: &PathBuf| {
        load(candidate).is_ok_and(|doc| doc["mcpServers"].get(name).is_none())
    };
    paths[winner + 1..].iter().all(clear)
        && (scope != "project" || files(ctx, "user").is_ok_and(|user| user.iter().all(clear)))
}

fn backup_path(ctx: &Context, revision: &str) -> PathBuf {
    // The revision already binds the config path, server name and exact settings.
    ctx.data.join("mcp").join(revision)
}
fn describe(
    ctx: &Context,
    path: &Path,
    scope: &str,
    name: &str,
    doc: &Value,
    flags: [bool; 2],
    safety: (bool, Option<&'static str>),
) -> Item {
    let (remove_safe, write_block) = safety;
    let v = &doc["mcpServers"][name];
    let [deny, allow] = flags;
    let enabled = !deny && (allow || entry_enabled(ctx, path, v));
    let globally_overridden = deny || allow;
    let mut actions = vec!["detail"];
    let supported = validate_server(v, managed(ctx, v)).is_ok();
    let probe_supported = supported && probe_ready(ctx, v).is_ok();
    if supported {
        actions.push("configure");
        if probe_supported {
            actions.push("probe");
        }
    }
    // A scoped entry edit must not change the global state of servers with the
    // same name. The owner can change a global override through native OMP.
    if !globally_overridden {
        if remove_safe {
            actions.push("remove");
        }
        if enabled {
            actions.push("disable")
        } else if supported && platform_allowed(v) {
            actions.push("enable")
        }
    }
    let revision = revision(path, name, doc, flags);
    if backup_path(ctx, &revision).is_file() {
        actions.push("rollback")
    }
    let (source, description, version) = package(v).unwrap_or(if v["type"] == "http" {
        ("http", "", "")
    } else {
        ("stdio", "", "")
    });
    let mut item = Item {
        kind: "mcp".into(),
        scope: scope.into(),
        name: name.into(),
        source: source.into(),
        description: description.into(),
        version: version.into(),
        enabled,
        actions: actions.into_iter().map(String::from).collect(),
        revision,
        issue: if supported {
            String::new()
        } else {
            "unsupported".into()
        },
        ..Item::default()
    };
    super::packages::enrich(ctx, &mut item, v);
    if let Some(reason) = write_block {
        item.actions
            .retain(|action| matches!(action.as_str(), "detail" | "probe" | "check"));
        item.issue = reason.into();
    } else if item.issue.is_empty() {
        if globally_overridden {
            item.issue = "globalOverride".into();
        } else if !remove_safe {
            item.issue = "shadowedRemoval".into();
        } else if supported && !probe_supported {
            item.issue = "probeCredentials".into();
        }
    }
    item
}

pub(super) fn list(ctx: &Context, scope: &str) -> Result<Vec<Item>, String> {
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let user_path = ctx.agent.join("mcp.json");
    let user_doc = load(&user_path);
    // A project entry can shadow a user launcher even when disabled. Cache
    // both user files so the project list never offers a silent reveal.
    let user_fallback = (scope == "project").then(|| load(&ctx.agent.join(".mcp.json")));
    let mut docs = Vec::new();
    for path in files(ctx, scope)? {
        let doc = if path == user_path {
            // A malformed native user file contributes no entries in OMP.
            // Still expose independent project rows, not their write actions.
            let Ok(doc) = &user_doc else {
                continue;
            };
            doc.clone()
        } else {
            load(&path)?
        };
        docs.push((path, doc));
    }
    // Resolve the runtime identity and scope contract once per inventory,
    // not once per MCP row. Actual writes always revalidate separately.
    let write_block = write_admission(ctx, scope);
    for (index, (path, doc)) in docs.iter().enumerate() {
        for (name, v) in doc["mcpServers"].as_object().unwrap() {
            if valid_name(name) && v.is_object() && seen.insert(name.clone()) {
                let flags = user_doc
                    .as_ref()
                    .map_or([false, false], |user_doc| overrides(user_doc, name));
                let absent = |doc: &Value| doc["mcpServers"].get(name).is_none();
                let remove_safe = docs[index + 1..].iter().all(|(_, below)| absent(below))
                    && (scope != "project"
                        || (user_doc.as_ref().is_ok_and(absent)
                            && user_fallback
                                .as_ref()
                                .is_some_and(|doc| doc.as_ref().is_ok_and(absent))));
                let mut item = describe(
                    ctx,
                    path,
                    scope,
                    name,
                    doc,
                    flags,
                    (remove_safe, write_block),
                );
                if user_doc.is_err() {
                    item.actions.retain(|action| action == "detail");
                    item.issue = "globalFlagsUnknown".into();
                }
                items.push(item);
            }
        }
    }
    if scope == "user" && items.is_empty() {
        // Preserve the category warning when there are no rows on which to
        // show the reason.
        let _ = user_doc?;
    }
    Ok(items)
}

// NativeFileLock names are path-based, NOT a directory or Desktop-local
// flock. Actual installed runtime proof must establish interoperability
// with this adapter before a scoped mutation.
#[cfg(any(target_os = "linux", windows, test))]
fn xxh64(input: &[u8], seed: u64) -> u64 {
    const P1: u64 = 11_400_714_785_074_694_791;
    const P2: u64 = 14_029_467_366_897_019_727;
    const P3: u64 = 1_609_587_929_392_839_161;
    const P4: u64 = 9_650_029_242_287_828_579;
    const P5: u64 = 2_870_177_450_012_600_261;
    let round = |acc: u64, lane: u64| {
        acc.wrapping_add(lane.wrapping_mul(P2))
            .rotate_left(31)
            .wrapping_mul(P1)
    };
    let (blocks, remainder) = input.as_chunks::<32>();
    let mut hash = if input.len() >= 32 {
        let mut acc = [
            seed.wrapping_add(P1).wrapping_add(P2),
            seed.wrapping_add(P2),
            seed,
            seed.wrapping_sub(P1),
        ];
        for block in blocks {
            for (lane, bytes) in acc.iter_mut().zip(block.as_chunks::<8>().0) {
                *lane = round(*lane, u64::from_le_bytes(*bytes));
            }
        }
        let mut hash = acc[0]
            .rotate_left(1)
            .wrapping_add(acc[1].rotate_left(7))
            .wrapping_add(acc[2].rotate_left(12))
            .wrapping_add(acc[3].rotate_left(18));
        for lane in acc {
            hash = (hash ^ round(0, lane)).wrapping_mul(P1).wrapping_add(P4);
        }
        hash
    } else {
        seed.wrapping_add(P5)
    };
    hash = hash.wrapping_add(input.len() as u64);
    let (words, mut tail) = remainder.as_chunks::<8>();
    for bytes in words {
        hash ^= round(0, u64::from_le_bytes(*bytes));
        hash = hash.rotate_left(27).wrapping_mul(P1).wrapping_add(P4);
    }
    if tail.len() >= 4 {
        let word = u32::from_le_bytes(tail[..4].try_into().expect("four bytes"));
        hash ^= u64::from(word).wrapping_mul(P1);
        hash = hash.rotate_left(23).wrapping_mul(P2).wrapping_add(P3);
        tail = &tail[4..];
    }
    for byte in tail {
        hash ^= u64::from(*byte).wrapping_mul(P5);
        hash = hash.rotate_left(11).wrapping_mul(P1);
    }
    hash ^= hash >> 33;
    hash = hash.wrapping_mul(P2);
    hash ^= hash >> 29;
    hash = hash.wrapping_mul(P3);
    hash ^ (hash >> 32)
}

#[cfg(any(target_os = "linux", windows, test))]
fn memory_lock_name(path: &str) -> String {
    let high = xxh64(path.as_bytes(), 0x4f4d_502d_4c4f_434b);
    let low = xxh64(path.as_bytes(), 0x5049_2d46_494c_454c);
    format!("omp-file-lock-{high:016x}{low:016x}")
}

// Native uses Node path.resolve without realpath; the raw OMP agent path
// matters on Windows and for legacy abstract locks. Accept only established,
// direct spellings of a real local directory, not arbitrary alias paths.
// This cannot arbitrate a separate OMP process deliberately using an unknown
// alias; that remains outside the validated contract.
fn direct_root(path: &Path) -> Result<PathBuf, String> {
    let canonical = fs::canonicalize(path).map_err(|_| "unsupported")?;
    let raw = path.to_str().ok_or("unsupported")?;
    let resolved = canonical.to_str().ok_or("unsupported")?;
    if raw.chars().any(char::is_control) || !canonical.is_dir() {
        return Err("unsupported".into());
    }
    #[cfg(windows)]
    {
        let local = resolved.strip_prefix(r"\\?\").ok_or("unsupported")?;
        if !matches!(canonical.components().next(),
            Some(std::path::Component::Prefix(prefix))
                if matches!(prefix.kind(), std::path::Prefix::VerbatimDisk(_)))
            || (raw != resolved && raw != local)
        {
            return Err("unsupported".into());
        }
    }
    #[cfg(not(windows))]
    if raw != resolved || !canonical.is_absolute() {
        return Err("unsupported".into());
    }
    Ok(canonical)
}

// Build the complete precedence set before acquiring any lease. Native user
// flags come from mcp.json even for a project. Both native user files
// can also contain a launcher shadowed by a project entry. Lock potential
// higher/lower-priority sources as well as today's winning source.
fn mutation_targets(ctx: &Context, scope: &str) -> Result<Vec<PathBuf>, String> {
    if scope == "project" {
        ctx.ensure_project_trusted()?;
    }
    if !cfg!(any(target_os = "linux", windows)) {
        return Err("unsupported".into());
    }
    let actual_agent = direct_root(&ctx.agent_raw)?;
    if fs::canonicalize(&ctx.agent).map_err(|_| "unsupported")? != actual_agent {
        return Err("unsupported".into());
    }
    let mut targets = vec![
        ctx.agent_raw.join("mcp.json"),
        ctx.agent_raw.join(".mcp.json"),
    ];
    match scope {
        "user" => (),
        "project" => {
            let project = ctx.project.as_deref().ok_or("missing")?;
            let raw = ctx.project_raw.as_deref().ok_or("unsupported")?;
            let actual_project = direct_root(raw)?;
            if fs::canonicalize(project).map_err(|_| "unsupported")? != actual_project {
                return Err("unsupported".into());
            }
            // Use OMP's verified raw spelling for its path-based lease,
            // not the canonical registered path used to read the document.
            let project = raw;
            let native = project.join(".omp");
            // Acquiring potential native-source leases must not implicitly
            // create a discovery directory merely to edit a standalone file.
            if !validate_path(&native, true)? {
                return Err("unsupported".into());
            }
            direct_root(&native)?;
            targets.extend([
                native.join("mcp.json"),
                native.join(".mcp.json"),
                project.join("mcp.json"),
                project.join(".mcp.json"),
            ]);
        }
        _ => return Err("invalid".into()),
    }
    for target in &targets {
        validate_path(target, false)?;
        if target.to_str().is_none() {
            return Err("unsupported".into());
        }
    }
    targets.sort();
    targets.dedup();
    Ok(targets)
}

// Bun's dotenv parser accepts literal ASCII alnum/_/-/. keys, optional
// export prefix, whitespace (including CR/LF), '=' or ': <whitespace>'.
// (Bun src/dotenv/env_loader.rs parse_key). Scan only potential assignment
// tokens of the exact root/profile/launcher selection names; never parse,
// return, persist, expand, or log values. A key-shaped token inside a quoted
// multiline value is conservatively ambiguous. Unrelated ordinary project
// dotenv files remain eligible. The actual mutation repeats this bounded
// check; the list uses the request's snapshot so rows do not rescan secrets.
const ROOT_ENV_KEYS: &[&[u8]] = &[
    b"PI_NATIVES_DIR",
    b"OMP_NATIVES_DIR",
    b"XDG_DATA_HOME",
    b"XDG_CACHE_HOME",
    b"XDG_CONFIG_HOME",
    b"XDG_STATE_HOME",
    b"HOME",
    b"USERPROFILE",
    b"HOMEDRIVE",
    b"HOMEPATH",
    b"PI_CODING_AGENT_DIR",
    b"OMP_CODING_AGENT_DIR",
    b"OMP_AGENT_DIR",
    b"PI_CONFIG_DIR",
    b"OMP_CONFIG_DIR",
    b"OMP_PROFILE",
    b"PI_PROFILE",
    b"OMP_UNTRUSTED_PROJECT",
    b"PATH",
    b"APPDATA",
    b"LOCALAPPDATA",
    b"NODE_ENV",
    b"BUN_ENV",
    b"PI_COMPILED",
];
fn root_env_assignment(bytes: &[u8]) -> bool {
    let keychar = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.');
    let whitespace = |b: u8| matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c);
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let mut i = 0;
    while i < bytes.len() {
        if !keychar(bytes[i]) {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && keychar(bytes[i]) {
            i += 1;
        }
        let key = &bytes[start..i];
        let relevant = ROOT_ENV_KEYS.iter().any(|wanted| {
            if cfg!(windows) {
                key.eq_ignore_ascii_case(wanted)
            } else {
                key == *wanted
            }
        });
        if !relevant {
            continue;
        }
        // Skip a comment at the beginning of a physical line. Avoid
        // interpreting inline secret values or dotenv variable expansion.
        let line = bytes[..start]
            .iter()
            .rposition(|b| matches!(*b, b'\n' | b'\r'))
            .map_or(0, |p| p + 1);
        let prefix = &bytes[line..start];
        if prefix.iter().copied().find(|&b| !whitespace(b)) == Some(b'#') {
            continue;
        }
        let mut end = i;
        while end < bytes.len() && whitespace(bytes[end]) {
            end += 1;
        }
        if bytes.get(end) == Some(&b'=')
            || bytes.get(end) == Some(&b':') && bytes.get(end + 1).is_some_and(|&b| whitespace(b))
        {
            return true;
        }
    }
    false
}

fn dotenv_file_ambiguous(path: &Path) -> bool {
    match validate_path(path, false) {
        Ok(false) => false,
        Ok(true) => {
            read_limited(path, 256 * 1024).map_or(true, |bytes| root_env_assignment(&bytes))
        }
        Err(_) => true,
    }
}

// OMP's selected home/config-root/agent .env files can set directory keys
// after initial resolver setup. Check only selection identifiers and never
// expose their values. Custom root/profile shape must be unambiguous.
pub(super) fn profile_dotenv_ambiguous(ctx: &Context) -> bool {
    #[cfg(test)]
    if ctx.executable.is_empty() {
        return dotenv_file_ambiguous(&ctx.agent.join(".env"));
    }
    use super::runtime_contract::effective_env;
    let Some(home) = effective_env(ctx, if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    else {
        return true;
    };
    let config = effective_env(ctx, "PI_CONFIG_DIR")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| ".omp".into());
    let config = PathBuf::from(config);
    if config.is_absolute()
        || config.components().count() != 1
        || !matches!(
            config.components().next(),
            Some(std::path::Component::Normal(_))
        )
    {
        return true;
    }
    let base = home.join(config);
    let profile = effective_env(ctx, "OMP_PROFILE").or_else(|| effective_env(ctx, "PI_PROFILE"));
    let profile = match profile.as_deref().map(OsStr::to_str) {
        Some(Some(v)) => v.trim(),
        None => "",
        _ => return true,
    };
    let named = !profile.is_empty() && profile != "default";
    if named && !super::safe_name(profile) {
        return true;
    }
    let config_root = if named {
        base.join("profiles").join(profile)
    } else {
        base
    };
    let initial_agent = if named {
        config_root.join("agent")
    } else {
        match effective_env(ctx, "PI_CODING_AGENT_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
        {
            Some(p) if p.is_absolute() => p,
            Some(_) => return true,
            None => config_root.join("agent"),
        }
    };
    [
        home.join(".env"),
        config_root.join(".env"),
        initial_agent.join(".env"),
        ctx.agent.join(".env"),
    ]
    .iter()
    .any(|p| dotenv_file_ambiguous(p))
}
fn list_profile_dotenv_ambiguous(ctx: &Context) -> bool {
    #[cfg(test)]
    {
        profile_dotenv_ambiguous(ctx)
    }
    #[cfg(not(test))]
    {
        ctx.profile_dotenv_blocked
    }
}

pub(super) fn project_dotenv_ambiguous(ctx: &Context) -> bool {
    let Some(project) = ctx.project.as_deref() else {
        return false;
    };
    let mode = ctx
        .env
        .get("NODE_ENV")
        .cloned()
        .or_else(|| std::env::var("NODE_ENV").ok());
    let mut candidates = vec![".env".to_owned(), ".env.local".to_owned()];
    for label in ["development", "production", "test"]
        .into_iter()
        .chain(mode.as_deref())
    {
        if label.is_empty()
            || label.len() > 64
            || !label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return true;
        }
        candidates.push(format!(".env.{label}"));
        candidates.push(format!(".env.{label}.local"));
    }
    candidates.sort();
    candidates.dedup();
    for file in candidates {
        if dotenv_file_ambiguous(&project.join(file)) {
            return true;
        }
    }
    false
}
fn list_dotenv_ambiguous(ctx: &Context) -> bool {
    #[cfg(test)]
    {
        project_dotenv_ambiguous(ctx)
    }
    #[cfg(not(test))]
    {
        ctx.project_dotenv_blocked
    }
}

fn write_admission(ctx: &Context, scope: &str) -> Option<&'static str> {
    if mutation_targets(ctx, scope).is_err()
        || list_profile_dotenv_ambiguous(ctx)
        || scope == "project" && list_dotenv_ambiguous(ctx)
    {
        return Some("lockContract");
    }
    super::runtime_contract::current(ctx, scope, false).reason()
}

pub(super) fn install_capability(ctx: &Context, scope: &str) -> Result<(), String> {
    mutation_targets(ctx, scope)?;
    write_admission(ctx, scope).map_or(Ok(()), |reason| Err(reason.into()))
}

pub(super) fn ensure_write_contract(ctx: &Context, scope: &str) -> Result<(), String> {
    mutation_targets(ctx, scope)?;
    if profile_dotenv_ambiguous(ctx) || scope == "project" && project_dotenv_ambiguous(ctx) {
        return Err("unsupported".into());
    }
    super::runtime_contract::current(ctx, scope, true)
        .reason()
        .map_or(Ok(()), |reason| Err(reason.into()))
}

#[cfg(target_os = "linux")]
struct OfdLease(fs::File);

#[cfg(target_os = "linux")]
fn ofd(file: &fs::File, lock_type: libc::c_short) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    // Whole file, SEEK_SET, pid zero: NativeFileLock's exact record lock.
    let mut lock: libc::flock = unsafe { std::mem::zeroed() };
    lock.l_type = lock_type;
    // SAFETY: the live file owns the fd and lock is a valid initialized flock.
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_OFD_SETLK, &mut lock) } == -1 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
impl Drop for OfdLease {
    fn drop(&mut self) {
        let _ = ofd(&self.0, libc::F_UNLCK as libc::c_short);
    }
}

#[cfg(target_os = "linux")]
struct NativeLease {
    _legacy: std::os::unix::net::UnixDatagram,
    _ofd: OfdLease,
}

#[cfg(target_os = "linux")]
fn acquire_native(path: &str) -> Result<NativeLease, String> {
    use std::os::{
        linux::net::SocketAddrExt,
        unix::{
            fs::{MetadataExt, OpenOptionsExt},
            net::{SocketAddr, UnixDatagram},
        },
    };
    // OMP leaves persistent sidecars. Do not remove/recreate the inode while
    // other processes might still have an open file description of it.
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "permission")?;
    let metadata = file.metadata().map_err(|_| "permission")?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err("unsafe".into());
    }
    ofd(&file, libc::F_WRLCK as libc::c_short).map_err(|error| {
        if matches!(error.raw_os_error(), Some(libc::EACCES | libc::EAGAIN)) {
            "busy"
        } else {
            "permission"
        }
    })?;
    let lease = OfdLease(file);
    // Current OMP additionally checks for older abstract datagram holders.
    // Bind that same name rather than merely probing it so a legacy process
    // cannot acquire it between our check and the write.
    let address = SocketAddr::from_abstract_name(memory_lock_name(path).as_bytes())
        .map_err(|_| "unsupported")?;
    let legacy = UnixDatagram::bind_addr(&address).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AddrInUse {
            "busy"
        } else {
            "permission"
        }
    })?;
    let linked = fs::symlink_metadata(path).map_err(|_| "permission")?;
    if !linked.is_file() || linked.dev() != metadata.dev() || linked.ino() != metadata.ino() {
        return Err("unsafe".into());
    }
    Ok(NativeLease {
        _legacy: legacy,
        _ofd: lease,
    })
}

#[cfg(windows)]
struct NativeLease {
    _handle: std::os::windows::io::OwnedHandle,
}

#[cfg(windows)]
fn acquire_native(path: &str) -> Result<NativeLease, String> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{GetLastError, SetLastError, ERROR_ALREADY_EXISTS},
        System::Threading::{CreateMutexExW, SYNCHRONIZATION_SYNCHRONIZE},
    };
    let name: Vec<u16> = format!(r"Global\{}", memory_lock_name(path))
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    // NativeFileLock uses object existence, not WaitForSingleObject or
    // ownership by the calling thread. Holding a handle retains the lease.
    unsafe { SetLastError(0) };
    // SAFETY: null attributes and a live NUL-terminated UTF-16 name.
    let raw = unsafe {
        CreateMutexExW(
            std::ptr::null(),
            name.as_ptr(),
            0,
            SYNCHRONIZATION_SYNCHRONIZE,
        )
    };
    let last = unsafe { GetLastError() };
    if raw.is_null() {
        return Err("permission".into());
    }
    // SAFETY: raw is a newly returned owned handle, closed exactly once.
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    if last == ERROR_ALREADY_EXISTS {
        return Err("busy".into());
    }
    Ok(NativeLease { _handle: handle })
}

#[cfg(not(any(target_os = "linux", windows)))]
struct NativeLease;

#[cfg(not(any(target_os = "linux", windows)))]
fn acquire_native(_path: &str) -> Result<NativeLease, String> {
    Err("unsupported".into())
}

fn config_lock(ctx: &Context, scope: &str) -> Result<Vec<NativeLease>, String> {
    mutation_targets(ctx, scope)?;
    if profile_dotenv_ambiguous(ctx) || scope == "project" && project_dotenv_ambiguous(ctx) {
        return Err("unsupported".into());
    }
    if let Some(reason) = super::runtime_contract::current(ctx, scope, false).reason() {
        return Err(reason.into());
    }
    let lease = scoped_fixture_lock(ctx, scope)?;
    // Re-resolve the actual content identity under the physical leases. A
    // package install can stage for a long time before this commit boundary.
    ensure_write_contract(ctx, scope)?;
    Ok(lease)
}

// Only this module's synthetic stock probe may call the physical lock
// without an existing capability receipt; user operations use config_lock.
fn scoped_fixture_lock(ctx: &Context, scope: &str) -> Result<Vec<NativeLease>, String> {
    let targets = mutation_targets(ctx, scope)?;
    let mut names = Vec::new();
    for target in &targets {
        let raw = target.to_str().ok_or("unsupported")?;
        names.push(format!("{raw}.lock"));
        #[cfg(windows)]
        {
            // Cover the two established direct drive spellings of this same
            // file. Native itself treats these as different mutex names.
            if let Some(ordinary) = raw.strip_prefix(r"\\?\") {
                names.push(format!("{ordinary}.lock"));
            } else {
                names.push(format!(r"\\?\{raw}.lock"));
            }
        }
        #[cfg(target_os = "linux")]
        {
            let parent = target.parent().ok_or("unsafe")?;
            if !validate_path(parent, true)? {
                return Err("unsupported".into());
            }
            direct_root(parent)?;
        }
    }
    names.sort();
    names.dedup();
    let mut leases = Vec::with_capacity(names.len());
    for name in names {
        leases.push(acquire_native(&name)?);
    }
    // Revalidate all possible source paths (including any newly created
    // winning source) under the full, deterministically ordered lease set.
    if mutation_targets(ctx, scope)? != targets {
        return Err("modified".into());
    }
    Ok(leases)
}

// Check the actual OS lease before a package manager runs. Do not hold it
// over downloads or installation; switch() reacquires all leases and
// revalidates the target after staging.
pub(super) fn preflight_write(ctx: &Context, scope: &str) -> Result<(), String> {
    config_lock(ctx, scope).map(drop)
}

pub(super) fn act(ctx: &Context, r: &Request, item: Option<&Item>) -> Result<Item, String> {
    apply(ctx, r, item, None)
}

// Called only by packages after it has verified and staged the managed executable.
pub(super) fn switch(
    ctx: &Context,
    r: &Request,
    item: Option<&Item>,
    config: Value,
) -> Result<Item, String> {
    if !matches!(r.op.as_str(), "install" | "configure" | "update") || !config.is_object() {
        return Err("invalid".into());
    }
    apply(ctx, r, item, Some(config))
}

fn apply(
    ctx: &Context,
    r: &Request,
    item: Option<&Item>,
    replacement: Option<Value>,
) -> Result<Item, String> {
    let name = r.name.as_str();
    if !matches!(
        r.op.as_str(),
        "install"
            | "configure"
            | "update"
            | "enable"
            | "disable"
            | "remove"
            | "rollback"
            | "probe"
            | "detail"
    ) {
        return Err("unsupported".into());
    }
    if !valid_name(name) {
        return Err("invalid".into());
    }
    let _lock = if matches!(r.op.as_str(), "probe" | "detail") {
        None
    } else {
        let lock = config_lock(ctx, &r.scope);
        Some(if r.op == "install" && replacement.is_none() {
            lock.map_err(install_preflight_error)?
        } else {
            lock?
        })
    };
    let (path, mut doc) = locate(ctx, &r.scope, name)?;
    let flags = match global_flags(ctx, &path, name, &doc) {
        Ok(flags) => flags,
        Err(_) if r.op == "detail" => [false, false],
        Err(error) => return Err(error),
    };
    let globally_overridden = flags[0] || flags[1];
    let remove_safe = may_remove(ctx, &r.scope, &path, name);
    let current = doc["mcpServers"].get(name);
    if r.op == "install" {
        if current.is_some() || item.is_some() {
            return Err("conflict".into());
        }
    } else {
        let installed = item.ok_or("missing")?;
        if current.is_none()
            || installed.revision != revision(&path, name, &doc, flags)
            || (r.op != "detail" && r.revision != installed.revision)
        {
            return Err("modified".into());
        }
    }
    if (!remove_safe && r.op == "remove")
        || (globally_overridden
            && matches!(r.op.as_str(), "install" | "enable" | "disable" | "remove"))
    {
        return Err("conflict".into());
    }
    let before = revision(&path, name, &doc, flags);
    let backup = backup_path(ctx, &before);
    validate_path(backup.parent().ok_or("unsafe")?, true)?;
    let switched = replacement.is_some();
    let next = match r.op.as_str() {
        "detail" | "probe" => {
            let v = current.ok_or("missing")?;
            let mut out = item.unwrap().clone();
            if r.op == "detail" {
                out.detail = serde_json::to_string_pretty(&editable(v)).map_err(|_| "invalid")?;
            } else {
                validate_server(v, managed(ctx, v))?;
                probe_ready(ctx, v)?;
                out.tools = if v["type"] == "http" {
                    tauri::async_runtime::block_on(http_probe(v))?
                } else {
                    stdio_probe(ctx, v)?
                };
            }
            return Ok(out);
        }
        "install" | "configure" | "update" => {
            let value = match replacement {
                Some(value) => value,
                None if r.op == "update" => return Err("unsupported".into()),
                None => merge(current, &r.value, current.is_some_and(|v| managed(ctx, v)))?,
            };
            if globally_overridden && current.and_then(|v| v.get("enabled")) != value.get("enabled")
            {
                return Err("conflict".into());
            }
            Some(value)
        }
        "enable" | "disable" => {
            let mut value = current.ok_or("missing")?.clone();
            if !value.is_object() {
                return Err("invalid".into());
            }
            if r.op == "enable" {
                validate_server(&value, managed(ctx, &value))?;
                if !platform_allowed(&value) {
                    return Err("unsupported".into());
                }
            }
            value["enabled"] = json!(r.op == "enable");
            Some(value)
        }
        "remove" => None,
        "rollback" => {
            let (expected, value, saved_flags, from_switch): (String, Value, [bool; 2], bool) =
                serde_json::from_slice(&read_limited(&backup, CONFIG_LIMIT)?)
                    .map_err(|_| "invalid")?;
            if expected != r.revision {
                return Err("modified".into());
            }
            // A migration or disable may have saved an existing non-editable launcher.
            // Restore its private snapshot verbatim, but never execute it here.
            if !from_switch {
                validate_server(&value, managed(ctx, &value))?;
            }
            if saved_flags != flags
                || (globally_overridden
                    && current.and_then(|v| v.get("enabled")) != value.get("enabled"))
            {
                return Err("conflict".into());
            }
            Some(value)
        }
        _ => return Err("unsupported".into()),
    };
    let old = doc["mcpServers"].as_object_mut().unwrap().remove(name);
    // Keep every override list untouched. A scoped operation neither edits
    // global overrides nor normalizes lists in files OMP does not consult.
    if let Some(value) = next {
        doc["mcpServers"][name] = value;
    }
    let bytes = serde_json::to_vec_pretty(&doc).map_err(|_| "invalid")?;
    if bytes.len() > CONFIG_LIMIT as usize {
        return Err("invalid".into());
    }
    let after = revision(&path, name, &doc, flags);
    if before == after {
        return Ok(describe(
            ctx,
            &path,
            &r.scope,
            name,
            &doc,
            flags,
            (remove_safe, write_admission(ctx, &r.scope)),
        ));
    }
    let pending = backup_path(ctx, &after);
    if let Some(old) = old.filter(|_| r.op != "remove") {
        checked_dir(&ctx.data, pending.parent().unwrap())?;
        write_private(
            &pending,
            &serde_json::to_vec(&(&after, old, flags, switched || r.op == "disable"))
                .map_err(|_| "invalid")?,
        )?;
    }
    // Keep the previous rollback available until the new configuration commits.
    if let Err(error) = write_atomic(&path, &bytes) {
        if r.op != "install" && r.op != "remove" {
            let _ = fs::remove_file(pending);
        }
        return Err(error);
    }
    let _ = fs::remove_file(backup);
    if r.op == "install" {
        let _ = fs::remove_file(pending);
    }
    if r.op == "remove" {
        return Ok(item.unwrap().clone());
    }
    Ok(describe(
        ctx,
        &path,
        &r.scope,
        name,
        &doc,
        flags,
        (remove_safe, write_admission(ctx, &r.scope)),
    ))
}

fn template(server: &Value) -> Option<Value> {
    for remote in server["remotes"].as_array().into_iter().flatten() {
        if remote["type"] == "streamable-http" && remote["url"].as_str().is_some_and(public_url) {
            return Some(json!({"type":"http","url":remote["url"]}));
        }
    }
    for p in server["packages"].as_array().into_iter().flatten() {
        let (Some(kind), Some(id), Some(version)) = (
            p["registryType"].as_str(),
            p["identifier"].as_str(),
            p["version"].as_str(),
        ) else {
            continue;
        };
        if p["transport"]["type"] != "stdio"
            || !package_id(kind, id)
            || !package_version(kind, version)
        {
            continue;
        }
        match kind {
            "npm" => return Some(json!({"command":"npx","args":["-y",format!("{id}@{version}")]})),
            "pypi" => return Some(json!({"command":"uvx","args":[format!("{id}=={version}")]})),
            _ => (),
        }
    }
    None
}

pub(super) fn catalog(query: &str) -> Result<Vec<Item>, String> {
    if query.len() > 200 || query.chars().any(char::is_control) {
        return Err("invalid".into());
    }
    let mut url = Url::parse(REGISTRY).unwrap();
    url.query_pairs_mut()
        .append_pair("limit", "50")
        .append_pair("version", "latest");
    if !query.trim().is_empty() {
        url.query_pairs_mut().append_pair("search", query.trim());
    }
    let doc: Value =
        serde_json::from_slice(&fetch(url.as_str(), 2 * RESPONSE_LIMIT)?).map_err(|_| "network")?;
    let mut items = Vec::new();
    for entry in doc["servers"].as_array().ok_or("network")?.iter().take(50) {
        let server = &entry["server"];
        let Some(config) = template(server) else {
            continue;
        };
        let Some((author, id)) = server["name"].as_str().and_then(|s| s.split_once('/')) else {
            continue;
        };
        if !part(author) || !part(id) {
            continue;
        }
        let name = format!("{author}:{id}");
        if !valid_name(&name) || validate(&config).is_err() {
            continue;
        }
        items.push(Item {
            kind: "mcp".into(),
            name,
            source: "mcp-registry".into(),
            author: author.into(),
            version: server["version"]
                .as_str()
                .filter(|v| part(v))
                .unwrap_or_default()
                .into(),
            description: server["description"]
                .as_str()
                .unwrap_or_default()
                .chars()
                .filter(|c| !c.is_control())
                .take(400)
                .collect(),
            detail: serde_json::to_string_pretty(&config).map_err(|_| "invalid")?,
            actions: vec!["install".into()],
            ..Item::default()
        });
    }
    Ok(items)
}

const PROTOCOL: &str = "2025-11-25";
fn messages(v: &Value) -> [Value; 3] {
    let id = |n: u8| {
        if v["requestIdFormat"] == "string" {
            json!(n.to_string())
        } else {
            json!(n)
        }
    };
    [
        json!({"jsonrpc":"2.0","id":id(1),"method":"initialize","params":{"protocolVersion":PROTOCOL,"capabilities":{},"clientInfo":{"name":"omp-desktop","version":env!("CARGO_PKG_VERSION")}}}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        json!({"jsonrpc":"2.0","id":id(2),"method":"tools/list","params":{}}),
    ]
}

fn response(bytes: &[u8], id: &Value) -> Result<Option<Value>, String> {
    let mut reply: Value = serde_json::from_slice(bytes).map_err(|_| "failed")?;
    if reply["jsonrpc"] != "2.0" {
        return Err("failed".into());
    }
    if reply["method"].is_string() && reply.get("id").is_none() {
        return Ok(None);
    }
    if &reply["id"] != id || reply.get("error").is_some() || !reply["result"].is_object() {
        return Err("failed".into());
    }
    Ok(Some(reply["result"].take()))
}

fn protocol(reply: &Value) -> Result<&str, String> {
    match reply["protocolVersion"].as_str() {
        Some(v @ ("2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25")) => Ok(v),
        _ => Err("unsupported".into()),
    }
}

fn tool_names(reply: &Value) -> Result<Vec<String>, String> {
    let tools = reply["tools"].as_array().ok_or("failed")?;
    if tools.len() > 512 {
        return Err("failed".into());
    }
    tools
        .iter()
        .map(|t| {
            t["name"]
                .as_str()
                .filter(|s| valid_name(s))
                .map(String::from)
                .ok_or_else(|| "failed".into())
        })
        .collect()
}

fn exchange(
    input: impl Read,
    mut output: impl Write,
    requests: [Value; 3],
) -> Result<Vec<String>, String> {
    let mut reader = BufReader::new(input.take(RESPONSE_LIMIT as u64));
    let mut line = Vec::new();
    for (i, request) in requests.iter().enumerate() {
        writeln!(output, "{request}")
            .and_then(|_| output.flush())
            .map_err(|_| "failed")?;
        let Some(id) = request.get("id") else {
            continue;
        };
        loop {
            line.clear();
            if reader.read_until(b'\n', &mut line).map_err(|_| "failed")? == 0
                || !line.ends_with(b"\n")
            {
                return Err("failed".into());
            }
            if let Some(result) = response(&line, id)? {
                if i == 2 {
                    return tool_names(&result);
                }
                protocol(&result)?;
                break;
            }
        }
    }
    Err("failed".into())
}

fn stdio_probe(ctx: &Context, v: &Value) -> Result<Vec<String>, String> {
    // Never use the workspace as cwd or search relative PATH entries. No shell, no CLI session.
    probe_ready(ctx, v)?;
    let temp = tempfile::tempdir().map_err(|_| "failed")?;
    let paths = super::packages::trusted_search_paths(ctx);
    let command = v["command"].as_str().ok_or("invalid")?;
    let binary = if Path::new(command).is_absolute() {
        if !super::packages::managed_probe_launcher(ctx, v) {
            return Err("unsafe".into());
        }
        Some(PathBuf::from(command))
    } else {
        paths
            .iter()
            .map(|p| p.join(format!("{command}{}", std::env::consts::EXE_SUFFIX)))
            .find(|p| super::packages::trusted_file(ctx, p))
    };
    #[cfg(windows)]
    let mut cmd = if command == "npx" && binary.is_none() {
        // Bypass npx.cmd entirely, including cmd.exe argument expansion.
        let dir = paths
            .iter()
            .find(|p| {
                super::packages::trusted_file(ctx, &p.join("node.exe"))
                    && super::packages::trusted_file(
                        ctx,
                        &p.join("node_modules/npm/bin/npx-cli.js"),
                    )
            })
            .ok_or("missing")?;
        let mut cmd = Command::new(dir.join("node.exe"));
        cmd.arg(dir.join("node_modules/npm/bin/npx-cli.js"));
        cmd
    } else {
        Command::new(binary.ok_or("missing")?)
    };
    #[cfg(not(windows))]
    let mut cmd = Command::new(binary.ok_or("missing")?);
    cmd.current_dir(temp.path())
        .env_clear()
        .env("PATH", std::env::join_paths(paths).map_err(|_| "unsafe")?)
        .env("HOME", temp.path())
        .env("USERPROFILE", temp.path())
        .env("NPM_CONFIG_IGNORE_SCRIPTS", "true")
        .env("UV_NO_CONFIG", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    for key in [
        "SystemRoot",
        "WINDIR",
        "TEMP",
        "TMP",
        "PATHEXT",
        "LOCALAPPDATA",
        "APPDATA",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    if let Some(env) = v["env"].as_object() {
        for (key, value) in env {
            cmd.env(key, value.as_str().ok_or("invalid")?);
        }
    }
    for arg in v["args"].as_array().into_iter().flatten() {
        cmd.arg(arg.as_str().ok_or("invalid")?);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    let job = {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        crate::terminal::WindowsJobObject::new().map_err(|_| "failed")?
    };
    let mut child = cmd.spawn().map_err(|_| "failed")?;
    let run: Result<Vec<String>, String> = (|| {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            job.assign(child.as_raw_handle()).map_err(|_| "failed")?;
        }
        let (tx, rx) = mpsc::sync_channel(1);
        let input = child.stdout.take().ok_or("failed")?;
        let output = child.stdin.take().ok_or("failed")?;
        let requests = messages(v);
        std::thread::Builder::new()
            .spawn(move || {
                let _ = tx.send(exchange(input, output, requests));
            })
            .map_err(|_| "failed")?;
        rx.recv_timeout(PROBE_TIMEOUT).map_err(|_| "timeout")?
    })();
    // The child has not yet been reaped, so its pid cannot have been reused.
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    drop(job);
    let _ = child.kill();
    let _ = child.wait();
    run
}

fn network_error(e: reqwest::Error) -> String {
    if e.is_timeout() { "timeout" } else { "network" }.into()
}

async fn http_result(mut res: reqwest::Response, id: &Value) -> Result<Value, String> {
    let sse = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| s.starts_with("text/event-stream"));
    let mut buf = Vec::new();
    let mut data = Vec::new();
    let mut start = 0;
    while let Some(chunk) = res.chunk().await.map_err(network_error)? {
        if buf.len() + chunk.len() > RESPONSE_LIMIT {
            return Err("failed".into());
        }
        let offset = buf.len();
        buf.extend_from_slice(&chunk);
        if sse {
            for (i, byte) in chunk.iter().enumerate() {
                if *byte != b'\n' {
                    continue;
                }
                let line = &buf[start..offset + i];
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                start = offset + i + 1;
                if line.is_empty() && !data.is_empty() {
                    if let Some(result) = response(&data, id)? {
                        return Ok(result);
                    }
                    data.clear();
                } else if let Some(value) = line.strip_prefix(b"data:") {
                    if !data.is_empty() {
                        data.push(b'\n')
                    }
                    data.extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
                }
            }
        }
    }
    if sse {
        return Err("failed".into());
    }
    response(&buf, id)?.ok_or_else(|| "failed".into())
}

async fn http_probe(v: &Value) -> Result<Vec<String>, String> {
    probe_credentials(v)?;
    crate::desktop_updater::ensure_tls_provider();
    let url = endpoint(v["url"].as_str().ok_or("invalid")?)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(network_error)?;
    let deadline = Instant::now() + PROBE_TIMEOUT;
    let mut session: Option<reqwest::header::HeaderValue> = None;
    let mut version = String::new();
    for (i, request) in messages(v).iter().enumerate() {
        let mut post = client
            .post(url.clone())
            .header("Accept", "application/json, text/event-stream")
            .json(request)
            .timeout(
                deadline
                    .checked_duration_since(Instant::now())
                    .ok_or("timeout")?,
            );
        if let Some(values) = v["headers"].as_object() {
            for (key, value) in values {
                post = post.header(key.as_str(), value.as_str().ok_or("invalid")?);
            }
        }
        if let Some(token) = &session {
            post = post.header("Mcp-Session-Id", token.clone());
        }
        if i > 0 {
            post = post.header("MCP-Protocol-Version", version.as_str());
        }
        let res = post.send().await.map_err(network_error)?;
        if !res.status().is_success() {
            return Err(match res.status().as_u16() {
                401 | 403 => "permission",
                _ => "network",
            }
            .into());
        }
        if i == 0 {
            session = res.headers().get("Mcp-Session-Id").cloned();
            if session.as_ref().is_some_and(|h| h.as_bytes().len() > 1024) {
                return Err("failed".into());
            }
            version = protocol(&http_result(res, &request["id"]).await?)?.into();
        } else if i == 2 {
            return tool_names(&http_result(res, &request["id"]).await?);
        }
    }
    Err("failed".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_agent(root: &Path) -> PathBuf {
        let agent = root.join("agent");
        fs::create_dir_all(&agent).unwrap();
        let agent = fs::canonicalize(agent).unwrap();
        super::super::runtime_contract::fixture_permit(Some(agent.clone()));
        agent
    }

    fn fixture_project(root: &Path) -> PathBuf {
        let project = root.join("project");
        fs::create_dir_all(project.join(".omp")).unwrap();
        fs::canonicalize(project).unwrap()
    }

    #[test]
    fn stale_probe_and_package_reads_fail_before_launch_and_rollback_preserves_other_servers() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "omp/19.8.14".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        let mut r=Request{scope:"user".into(),name:"demo".into(),op:"install".into(),value:json!({"type":"http","url":"https://example.org/mcp","headers":{"Authorization":"Bearer hidden"}}).to_string(),..Default::default()};
        let installed = act(&ctx, &r, None).unwrap();
        let path = ctx.agent.join("mcp.json");
        let mut doc = load(&path).unwrap();
        assert!(doc.get("disabledServers").is_none());
        assert!(doc.get("enabledServers").is_none());
        doc["mcpServers"]["demo"]["headers"]["Authorization"] = json!("changed");
        write_atomic(&path, &serde_json::to_vec(&doc).unwrap()).unwrap();
        r.op = "probe".into();
        r.revision = installed.revision.clone();
        let current = list(&ctx, "user").unwrap().pop().unwrap();
        assert_eq!(
            act(&ctx, &r, Some(&current)).err().as_deref(),
            Some("modified")
        );
        assert_eq!(raw_checked(&ctx, &installed).unwrap_err(), "modified");
        r.op = "disable".into();
        r.revision = current.revision.clone();
        let disabled = act(&ctx, &r, Some(&current)).unwrap();
        assert!(!disabled.enabled);
        let mut doc = load(&path).unwrap();
        doc["mcpServers"]["other"] = json!({"command":"uvx","args":["test"]});
        write_atomic(&path, &serde_json::to_vec(&doc).unwrap()).unwrap();
        r.op = "rollback".into();
        r.revision = disabled.revision.clone();
        let restored = act(&ctx, &r, Some(&disabled)).unwrap();
        assert!(restored.enabled);
        assert_eq!(
            raw_checked(&ctx, &restored).unwrap()["headers"]["Authorization"],
            "changed"
        );
        assert_eq!(
            load(&path).unwrap()["mcpServers"]["other"],
            doc["mcpServers"]["other"]
        );
    }

    #[test]
    fn lock_is_reusable_after_release_even_when_the_file_exists() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "omp/19.8.14".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        let held = config_lock(&ctx, "user").unwrap();
        assert_eq!(config_lock(&ctx, "user").err().as_deref(), Some("busy"));
        drop(held);
        assert!(config_lock(&ctx, "user").is_ok());
    }

    #[test]
    fn upstream_memory_lock_identity_vectors() {
        // Independent libxxhash XXH64 reference vectors, not derived from
        // this implementation.
        assert_eq!(xxh64(b"", 0), 0xef46_db37_51d8_e999);
        assert_eq!(xxh64(b"a", 0), 0xd24e_c4f1_a98c_6e5b);
        assert_eq!(xxh64(b"abcdefgh", 0), 0x3ad3_5177_5b46_34b7);
        assert_eq!(xxh64(b"abcdefghijklmnoq", 0), 0xab2f_177a_efb4_537c);
        assert_eq!(xxh64(&[b'a'; 32], 0), 0x856e_8432_98f9_9ad7);
        assert_eq!(xxh64(&[b'a'; 33], 0), 0x18f3_ff0c_21e3_b24b);
        for (path, hash) in [
            (
                "/tmp/omp-test/.omp/mcp.json.lock",
                "49f76b8b49a388cde8faf3865e0d4d6d",
            ),
            (
                r"C:\Users\Example\.omp\agent\mcp.json.lock",
                "1ad39429564f706674045d2d4b4b5bf0",
            ),
            (
                r"\\?\C:\Users\Example\.omp\agent\mcp.json.lock",
                "ea0c2e26bc91a633155359259a933b83",
            ),
            (
                r"c:\users\example\.omp\agent\mcp.json.lock",
                "99c495bec4692f5f83de313afc15d87f",
            ),
            (
                "/tmp/пример/.omp/mcp.json.lock",
                "d2c2f24d6d4c1e45759148e49a236545",
            ),
        ] {
            assert_eq!(memory_lock_name(path), format!("omp-file-lock-{hash}"));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn native_lease_contends_with_kernel_ofd_and_legacy_socket() {
        use std::os::{
            linux::net::SocketAddrExt,
            unix::net::{SocketAddr, UnixDatagram},
        };
        let temp = tempfile::tempdir().unwrap();
        let lock_path = temp.path().join("mcp.json.lock");
        let text = lock_path.to_str().unwrap();
        // An independent open file description with the same kernel OFD
        // record lock used by NativeFileLock must block Desktop.
        let other = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&lock_path)
            .unwrap();
        ofd(&other, libc::F_WRLCK as libc::c_short).unwrap();
        assert_eq!(acquire_native(text).err().as_deref(), Some("busy"));
        drop(other);
        // Old OMP used the same seeded abstract name.
        let address = SocketAddr::from_abstract_name(memory_lock_name(text).as_bytes()).unwrap();
        let legacy = UnixDatagram::bind_addr(&address).unwrap();
        assert_eq!(acquire_native(text).err().as_deref(), Some("busy"));
        drop(legacy);
        let held = acquire_native(text).unwrap();
        let other = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&lock_path)
            .unwrap();
        assert!(ofd(&other, libc::F_WRLCK as libc::c_short).is_err());
        assert!(UnixDatagram::bind_addr(&address).is_err());
        drop(held);
        assert!(ofd(&other, libc::F_WRLCK as libc::c_short).is_ok());
        assert!(UnixDatagram::bind_addr(&address).is_ok());
        assert!(lock_path.is_file());
    }

    #[cfg(windows)]
    #[test]
    fn windows_lease_holds_both_established_drive_spellings() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let ordinary = PathBuf::from(agent.to_str().unwrap().strip_prefix(r"\\?\").unwrap());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: ordinary.clone(),
            runtime_version: "19.8.14".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let held = config_lock(&ctx, "user").unwrap();
        for path in [ordinary.join("mcp.json"), agent.join("mcp.json")] {
            let name = format!("{}.lock", path.to_str().unwrap());
            assert_eq!(acquire_native(&name).err().as_deref(), Some("busy"));
        }
        drop(held);
        assert!(config_lock(&ctx, "user").is_ok());
    }

    #[test]
    fn actual_fixture_contract_is_independent_of_version_label() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let mut ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: String::new(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        for label in ["19.8.14", "19.8.15", "future-suffix", "unrecognized", ""] {
            ctx.runtime_version = label.into();
            assert!(ensure_write_contract(&ctx, "user").is_ok());
        }
        super::super::runtime_contract::fixture_permit(None);
        assert_eq!(
            ensure_write_contract(&ctx, "user").err().as_deref(),
            Some("lockContract")
        );
    }

    #[test]
    fn unknown_lock_contract_is_read_only() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        super::super::runtime_contract::fixture_permit(None);
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "omp/19.8.16".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let path = ctx.agent.join("mcp.json");
        let bytes = br#"{"mcpServers":{"demo":{"type":"http","url":"https://example.org/mcp"}}}"#;
        fs::write(&path, bytes).unwrap();
        let item = list(&ctx, "user").unwrap().pop().unwrap();
        assert_eq!(item.issue, "lockContract");
        assert!(item.actions.iter().any(|a| a == "detail"));
        assert!(!item.actions.iter().any(|a| a == "disable"));
        let request = Request {
            op: "disable".into(),
            scope: "user".into(),
            name: "demo".into(),
            revision: item.revision.clone(),
            ..Default::default()
        };
        assert_eq!(
            act(&ctx, &request, Some(&item)).err().as_deref(),
            Some("lockContract")
        );
        assert_eq!(
            check_installable(&ctx, "user", "new").err().as_deref(),
            Some("lockContract")
        );
        assert_eq!(fs::read(path).unwrap(), bytes.to_vec());
        assert!(!ctx.agent.join("mcp.json.lock").exists());
    }

    #[test]
    fn dotenv_key_only_scanner_respects_unrelated_and_bun_assignment_forms() {
        assert!(!root_env_assignment(
            b"API_KEY=opaque\nDATABASE_URL=opaque\n# PI_NATIVES_DIR=comment\nOTHER_HOME=opaque"
        ));
        assert!(root_env_assignment(
            b"\xef\xbb\xbfexport PI_NATIVES_DIR \n= x"
        ));
        assert!(root_env_assignment(b"XDG_DATA_HOME: x"));
        assert!(root_env_assignment(b"PATH=opaque"));
        assert!(root_env_assignment(b"OMP_UNTRUSTED_PROJECT=1"));
    }
    #[test]
    fn selected_profile_dotenv_checks_only_resolution_keys() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent.clone(),
            runtime_version: String::new(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        fs::write(agent.join(".env"), "API_KEY=opaque").unwrap();
        assert!(ensure_write_contract(&ctx, "user").is_ok());
        fs::write(agent.join(".env"), "OMP_NATIVES_DIR=changed").unwrap();
        assert_eq!(
            ensure_write_contract(&ctx, "user").err().as_deref(),
            Some("unsupported")
        );
        assert!(!agent.join("mcp.json.lock").exists());
    }
    #[test]
    fn project_dotenv_metadata_blocks_only_project_write_paths() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let project = fixture_project(temp.path());
        let mut ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: String::new(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        assert!(ensure_write_contract(&ctx, "project").is_ok());
        fs::write(
            project.join(".env.production.local"),
            "SYNTHETIC_KEY=do-not-read",
        )
        .unwrap();
        assert!(ensure_write_contract(&ctx, "project").is_ok());
        fs::write(
            project.join(".env.production.local"),
            "export PI_NATIVES_DIR = synthetic",
        )
        .unwrap();
        assert_eq!(
            ensure_write_contract(&ctx, "project").err().as_deref(),
            Some("unsupported")
        );
        assert!(ensure_write_contract(&ctx, "user").is_ok());
        fs::remove_file(project.join(".env.production.local")).unwrap();
        ctx.env.insert("NODE_ENV".into(), "custom".into());
        fs::write(
            project.join(".env.custom.local"),
            "PI_CODING_AGENT_DIR: synthetic",
        )
        .unwrap();
        assert_eq!(
            ensure_write_contract(&ctx, "project").err().as_deref(),
            Some("unsupported")
        );
        assert!(ensure_write_contract(&ctx, "user").is_ok());
        fs::remove_file(project.join(".env.custom.local")).unwrap();
        fs::write(project.join(".env"), vec![b'x'; 256 * 1024 + 1]).unwrap();
        assert_eq!(
            ensure_write_contract(&ctx, "project").err().as_deref(),
            Some("unsupported")
        );
        fs::remove_file(project.join(".env")).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(project.join("not-present"), project.join(".env")).unwrap();
            assert_eq!(
                ensure_write_contract(&ctx, "project").err().as_deref(),
                Some("unsupported")
            );
        }
        assert!(ensure_write_contract(&ctx, "user").is_ok());
        assert!(!project.join(".omp/mcp.json.lock").exists());
    }
    #[test]
    fn project_leases_cover_global_lists_and_every_precedence_candidate() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let project = fixture_project(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent.clone(),
            runtime_version: "19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let candidates = mutation_targets(&ctx, "project").unwrap();
        assert_eq!(candidates.len(), 6);
        for candidate in [
            agent.join("mcp.json"),
            agent.join(".mcp.json"),
            project.join(".omp/mcp.json"),
            project.join(".omp/.mcp.json"),
            project.join("mcp.json"),
            project.join(".mcp.json"),
        ] {
            assert!(candidates.contains(&candidate));
        }
        let held = config_lock(&ctx, "project").unwrap();
        // Both user files are leased; a hidden user-only launcher cannot
        // appear between a project removal's re-read and its commit.
        let fallback = format!("{}.lock", agent.join(".mcp.json").to_str().unwrap());
        assert_eq!(acquire_native(&fallback).err().as_deref(), Some("busy"));
        assert_eq!(config_lock(&ctx, "user").err().as_deref(), Some("busy"));
        drop(held);
        assert!(config_lock(&ctx, "user").is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn ambiguous_agent_alias_refuses_write_before_creating_sidecar() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let raw = temp.path().join("agent-alias");
        symlink(&agent, &raw).unwrap();
        let ctx = Context {
            agent,
            agent_raw: raw,
            runtime_version: "19.8.14".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        assert_eq!(
            ensure_write_contract(&ctx, "user").err().as_deref(),
            Some("unsupported")
        );
        assert!(!ctx.agent.join("mcp.json.lock").exists());
    }

    #[test]
    fn absent_native_project_directory_stays_absent_on_standalone_mutation() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let project = temp.path().join("standalone");
        fs::create_dir_all(&project).unwrap();
        let project = fs::canonicalize(project).unwrap();
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent.clone(),
            runtime_version: "19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let path = project.join("mcp.json");
        let bytes = br#"{"mcpServers":{"demo":{"type":"http","url":"https://example.org/mcp"}}}"#;
        fs::write(&path, bytes).unwrap();
        let row = list(&ctx, "project").unwrap().pop().unwrap();
        assert_eq!(row.issue, "lockContract");
        let request = Request {
            op: "disable".into(),
            scope: "project".into(),
            name: "demo".into(),
            revision: row.revision.clone(),
            ..Default::default()
        };
        assert_eq!(
            act(&ctx, &request, Some(&row)).err().as_deref(),
            Some("unsupported")
        );
        assert_eq!(
            check_installable(&ctx, "project", "new").err().as_deref(),
            Some("unsupported")
        );
        assert_eq!(
            preflight_write(&ctx, "project").err().as_deref(),
            Some("unsupported")
        );
        assert_eq!(fs::read(path).unwrap(), bytes.to_vec());
        assert!(!project.join(".omp").exists());
        assert!(!project.join("mcp.json.lock").exists());
        assert!(!agent.join("mcp.json.lock").exists());
    }

    #[cfg(unix)]
    #[test]
    fn original_project_alias_cannot_be_hidden_by_registered_canonical_path() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let project = fixture_project(temp.path());
        let raw = temp.path().join("project-alias");
        symlink(&project, &raw).unwrap();
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(raw),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        assert_eq!(
            ensure_write_contract(&ctx, "project").err().as_deref(),
            Some("unsupported")
        );
        assert!(!project.join(".omp/mcp.json.lock").exists());
    }

    #[cfg(windows)]
    #[test]
    fn non_direct_raw_project_spelling_cannot_be_hidden_by_canonical_path() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let project = fixture_project(temp.path());
        let ordinary = project.to_str().unwrap().strip_prefix(r"\\?\").unwrap();
        // Node path.resolve accepts slash variants, but this adapter only
        // attests exact ordinary/verbatim direct strings. Reject any others.
        let raw = PathBuf::from(ordinary.replace('\\', "/"));
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(raw),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        assert_eq!(
            ensure_write_contract(&ctx, "project").err().as_deref(),
            Some("unsupported")
        );
        assert!(!project.join(".omp/mcp.json.lock").exists());
    }

    #[test]
    fn package_migration_restores_original_unmanaged_entry() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "omp/19.8.14".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        let initial =
            json!({"command":"python","args":["-m","test_server"],"env":{"API_KEY":"hidden"}});
        write_atomic(
            &ctx.agent.join("mcp.json"),
            &serde_json::to_vec(&json!({"mcpServers":{"demo":initial}})).unwrap(),
        )
        .unwrap();
        let old = list(&ctx, "user").unwrap().pop().unwrap();
        let mut r = Request {
            scope: "user".into(),
            name: "demo".into(),
            op: "update".into(),
            revision: old.revision.clone(),
            ..Default::default()
        };
        let new = switch(
            &ctx,
            &r,
            Some(&old),
            json!({"command":"uvx","args":["test-server"]}),
        )
        .unwrap();
        r.op = "rollback".into();
        r.revision = new.revision.clone();
        let restored = act(&ctx, &r, Some(&new)).unwrap();
        assert_eq!(raw_checked(&ctx, &restored).unwrap(), initial);
    }

    #[test]
    fn scoped_discovery_prefers_native_and_then_plain_standalone_mcp() {
        let temp = tempfile::tempdir().unwrap();
        let project = fixture_project(temp.path());
        let agent = fixture_agent(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "omp/19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        let winners = [
            project.join(".omp/mcp.json"),
            project.join(".omp/.mcp.json"),
            project.join("mcp.json"),
            project.join(".mcp.json"),
        ];
        for (i, path) in winners.iter().enumerate() {
            write_atomic(
                path,
                &serde_json::to_vec(&json!({
                    "mcpServers":{"demo":{"type":"http","url":format!("https://example.org/{i}")}}
                }))
                .unwrap(),
            )
            .unwrap();
        }
        for (i, path) in winners.iter().enumerate() {
            let rows = list(&ctx, "project").unwrap();
            assert_eq!(rows.len(), 1);
            let (winner, _) = locate(&ctx, "project", "demo").unwrap();
            assert_eq!(&winner, path);
            assert_eq!(
                raw_checked(&ctx, &rows[0]).unwrap()["url"].as_str(),
                Some(format!("https://example.org/{i}").as_str())
            );
            fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn removing_winner_cannot_silently_activate_hidden_launcher() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let project = fixture_project(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let winner = project.join(".omp/mcp.json");
        let hidden = project.join(".omp/.mcp.json");
        let winner_bytes =
            br#"{"mcpServers":{"demo":{"type":"http","url":"https://example.org/mcp"}}}"#;
        let hidden_bytes =
            br#"{"mcpServers":{"demo":{"command":"npx","args":["hidden-launcher"]}}}"#;
        write_atomic(&winner, winner_bytes).unwrap();
        write_atomic(&hidden, hidden_bytes).unwrap();
        let rows = list(&ctx, "project").unwrap();
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row.issue, "shadowedRemoval");
        assert!(!row.actions.iter().any(|action| action == "remove"));
        let request = Request {
            op: "remove".into(),
            scope: "project".into(),
            name: "demo".into(),
            revision: row.revision.clone(),
            ..Default::default()
        };
        assert_eq!(
            act(&ctx, &request, Some(row)).err().as_deref(),
            Some("conflict")
        );
        assert_eq!(fs::read(winner).unwrap(), winner_bytes.to_vec());
        assert_eq!(fs::read(hidden).unwrap(), hidden_bytes.to_vec());
    }

    #[test]
    fn removing_project_entry_cannot_reveal_either_user_launcher() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let project = fixture_project(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent.clone(),
            runtime_version: "19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let project_file = project.join(".omp/mcp.json");
        let project_bytes = br#"{"mcpServers":{"demo":{"type":"http","url":"https://example.org/mcp","enabled":false}}}"#;
        let user_bytes = br#"{"mcpServers":{"demo":{"command":"npx","args":["hidden-launcher"]}}}"#;
        write_atomic(&project_file, project_bytes).unwrap();
        for user_file in [agent.join("mcp.json"), agent.join(".mcp.json")] {
            let stale = list(&ctx, "project").unwrap().pop().unwrap();
            assert!(stale.actions.iter().any(|action| action == "remove"));
            write_atomic(&user_file, user_bytes).unwrap();
            let current = list(&ctx, "project").unwrap().pop().unwrap();
            assert_eq!(current.issue, "shadowedRemoval");
            assert!(!current.enabled);
            assert!(!current.actions.iter().any(|action| action == "remove"));
            // The project definition/revision did not change; the backend
            // still re-reads both user candidates under the shared leases.
            assert_eq!(stale.revision, current.revision);
            let request = Request {
                op: "remove".into(),
                scope: "project".into(),
                name: "demo".into(),
                revision: stale.revision.clone(),
                ..Default::default()
            };
            assert_eq!(
                act(&ctx, &request, Some(&stale)).err().as_deref(),
                Some("conflict")
            );
            assert_eq!(fs::read(&project_file).unwrap(), project_bytes.to_vec());
            assert_eq!(fs::read(&user_file).unwrap(), user_bytes.to_vec());
            fs::remove_file(user_file).unwrap();
        }
    }

    #[test]
    fn malformed_user_flags_do_not_hide_independent_project_inventory() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let project = fixture_project(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let user = ctx.agent.join("mcp.json");
        fs::write(&user, b"not-json").unwrap();
        let path = project.join(".omp/mcp.json");
        let bytes = br#"{"mcpServers":{"demo":{"type":"http","url":"https://example.org/mcp"}}}"#;
        write_atomic(&path, bytes).unwrap();
        let rows = list(&ctx, "project").unwrap();
        let row = &rows[0];
        assert_eq!(row.issue, "globalFlagsUnknown");
        assert_eq!(row.actions, ["detail"]);
        let mut request = Request {
            op: "detail".into(),
            scope: "project".into(),
            name: "demo".into(),
            revision: row.revision.clone(),
            ..Default::default()
        };
        assert!(act(&ctx, &request, Some(row)).is_ok());
        request.op = "disable".into();
        assert!(act(&ctx, &request, Some(row)).is_err());
        assert!(raw_checked(&ctx, row).is_err());
        assert!(check_installable(&ctx, "project", "new").is_err());
        assert_eq!(fs::read(path).unwrap(), bytes.to_vec());
        assert_eq!(fs::read(user).unwrap(), b"not-json".to_vec());
    }

    #[test]
    fn global_flags_apply_to_project_rows_and_are_revision_bound() {
        let temp = tempfile::tempdir().unwrap();
        let project = fixture_project(temp.path());
        let agent = fixture_agent(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "omp/19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        let project_file = project.join("mcp.json");
        let project_doc = json!({
            "mcpServers":{
                "demo":{"type":"http","url":"https://example.org/mcp","enabled":false},
                "other":{"type":"http","url":"https://example.org/mcp"}
            },
            "disabledServers":["other"],
            "enabledServers":["demo"]
        });
        let bytes = serde_json::to_vec(&project_doc).unwrap();
        write_atomic(&project_file, &bytes).unwrap();
        let user_file = ctx.agent.join("mcp.json");
        let user_doc =
            json!({"mcpServers":{}, "enabledServers":["demo"], "disabledServers":["demo"]});
        write_atomic(&user_file, &serde_json::to_vec(&user_doc).unwrap()).unwrap();
        let rows = list(&ctx, "project").unwrap();
        let denied = rows.iter().find(|row| row.name == "demo").unwrap();
        assert!(!denied.enabled);
        assert!(rows.iter().find(|row| row.name == "other").unwrap().enabled);
        for action in ["enable", "disable", "remove"] {
            assert!(!denied.actions.iter().any(|a| a == action));
        }
        assert_eq!(denied.issue, "globalOverride");
        let user_doc = json!({"mcpServers":{}, "enabledServers":["demo"]});
        write_atomic(&user_file, &serde_json::to_vec(&user_doc).unwrap()).unwrap();
        assert_eq!(raw_checked(&ctx, denied).unwrap_err(), "modified");
        let rows = list(&ctx, "project").unwrap();
        let allowed = rows.iter().find(|row| row.name == "demo").unwrap();
        assert!(allowed.enabled);
        let request = Request {
            op: "disable".into(),
            scope: "project".into(),
            name: "demo".into(),
            revision: allowed.revision.clone(),
            ..Default::default()
        };
        assert_eq!(
            act(&ctx, &request, Some(allowed)).err().as_deref(),
            Some("conflict")
        );
        assert_eq!(fs::read(&project_file).unwrap(), bytes);
        assert_eq!(load(&user_file).unwrap(), user_doc);
        // Only project-local lists now remain. They do not affect OMP's flags.
        write_atomic(&user_file, br#"{"mcpServers":{}}"#).unwrap();
        let rows = list(&ctx, "project").unwrap();
        assert!(!rows.iter().find(|row| row.name == "demo").unwrap().enabled);
        let other = rows.iter().find(|row| row.name == "other").unwrap();
        let request = Request {
            op: "disable".into(),
            scope: "project".into(),
            name: "other".into(),
            revision: other.revision.clone(),
            ..Default::default()
        };
        act(&ctx, &request, Some(other)).unwrap();
        let after = load(&project_file).unwrap();
        assert_eq!(after["disabledServers"], project_doc["disabledServers"]);
        assert_eq!(after["enabledServers"], project_doc["enabledServers"]);
        assert_eq!(after["mcpServers"]["other"]["enabled"], false);
    }

    #[test]
    fn probe_refuses_unresolved_credentials_before_any_transport() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "omp/19.8.14".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        for config in [
            json!({"type":"http","url":"http://127.0.0.1:1/mcp","headers":{"Authorization":"TOKEN"}}),
            json!({"type":"http","url":"http://127.0.0.1:1/mcp","auth":{"type":"oauth"}}),
            json!({"command":"npx","args":["server"],"env":{"API_KEY":"TOKEN"}}),
            json!({"command":"npx","args":["server"],"env":{"API_KEY":"!fetch-secret"}}),
            json!({"command":"npx","args":["server"],"env":{"API_KEY":"${TOKEN}"}}),
        ] {
            assert!(probe_credentials(&config).is_err());
        }
        let config = json!({"type":"http","url":"http://127.0.0.1:1/mcp","headers":{"Authorization":"TOKEN"}});
        write_atomic(
            &ctx.agent.join("mcp.json"),
            &serde_json::to_vec(&json!({"mcpServers":{"demo":config}})).unwrap(),
        )
        .unwrap();
        let row = list(&ctx, "user").unwrap().pop().unwrap();
        assert_eq!(row.issue, "probeCredentials");
        assert!(!row.actions.iter().any(|a| a == "probe"));
        let request = Request {
            op: "probe".into(),
            scope: "user".into(),
            name: "demo".into(),
            revision: row.revision.clone(),
            ..Default::default()
        };
        assert_eq!(
            act(&ctx, &request, Some(&row)).err().as_deref(),
            Some("unsupported")
        );
        assert!(merge(None, &config.to_string(), false).is_err());
        let redacted = editable(&config).to_string();
        assert!(!redacted.contains("TOKEN"));
        assert_eq!(merge(Some(&config), &redacted, false).unwrap(), config);
        assert!(probe_credentials(&json!({"type":"http","url":"https://example.org/mcp"})).is_ok());
        assert!(probe_credentials(&json!({"headers":{"Authorization":"Bearer dummy="}})).is_ok());
    }

    #[test]
    fn edits_keep_opaque_credentials_on_the_same_endpoint() {
        let old = json!({"type":"http","url":"https://example.org/mcp?token=hidden","headers":{"Authorization":"hidden"},"oauth":{"clientSecret":"hidden"}});
        let mut edit = editable(&old);
        assert!(!edit.to_string().contains("hidden"));
        edit["timeout"] = json!(1000);
        let new = merge(Some(&old), &edit.to_string(), false).unwrap();
        assert_eq!(new["oauth"], old["oauth"]);
        assert_eq!(new["headers"], old["headers"]);
        assert_eq!(new["url"], old["url"]);
        edit["url"] = json!("https://other.example/mcp");
        assert!(merge(Some(&old), &edit.to_string(), false).is_err());
    }

    #[test]
    fn private_launcher_arguments_cannot_redirect_credentials_or_be_probed() {
        let temp = tempfile::tempdir().unwrap();
        let agent = fixture_agent(temp.path());
        let ctx = Context {
            agent: agent.clone(),
            agent_raw: agent,
            runtime_version: "19.8.14".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let old = json!({
            "command":"npx",
            "args":["mcp-remote","https://example.org/mcp","--header","Authorization: hidden"]
        });
        let mut edit = editable(&old);
        assert!(!edit.to_string().contains("hidden"));
        assert!(!edit.to_string().contains("example.org"));
        assert_eq!(merge(Some(&old), &edit.to_string(), false).unwrap(), old);
        edit["timeout"] = json!(1000);
        let unchanged_launcher = merge(Some(&old), &edit.to_string(), false).unwrap();
        assert_eq!(unchanged_launcher["args"], old["args"]);
        edit["args"][1] = json!("https://other.example/mcp");
        assert_eq!(
            merge(Some(&old), &edit.to_string(), false).unwrap_err(),
            "unsafe"
        );
        edit = editable(&old);
        edit["command"] = json!("bunx");
        assert_eq!(
            merge(Some(&old), &edit.to_string(), false).unwrap_err(),
            "unsafe"
        );
        let path = ctx.agent.join("mcp.json");
        let bytes = serde_json::to_vec(&json!({"mcpServers":{"demo":old}})).unwrap();
        fs::write(&path, &bytes).unwrap();
        let row = list(&ctx, "user").unwrap().pop().unwrap();
        assert_eq!(row.issue, "probeCredentials");
        assert!(!row.actions.iter().any(|action| action == "probe"));
        let mut request = Request {
            op: "configure".into(),
            scope: "user".into(),
            name: "demo".into(),
            revision: row.revision.clone(),
            value: edit.to_string(),
            ..Default::default()
        };
        assert_eq!(
            act(&ctx, &request, Some(&row)).err().as_deref(),
            Some("unsafe")
        );
        assert_eq!(fs::read(path).unwrap(), bytes);
        request.op = "probe".into();
        assert_eq!(
            act(&ctx, &request, Some(&row)).err().as_deref(),
            Some("unsupported")
        );
        // Direct stdio probe also fails before path resolution or process start.
        assert_eq!(stdio_probe(&ctx, &old).unwrap_err(), "unsupported");
        let package_only = json!({"command":"npx","args":["-y","mcp-remote"]});
        assert!(probe_ready(&ctx, &package_only).is_ok());
    }

    #[test]
    fn package_operand_is_distinct_from_private_arguments() {
        let old = json!({"command":"npx","args":["-y","@org/server@1.2.3","--token","hidden"],"env":{"API_KEY":"hidden"}});
        assert_eq!(package(&old), Some(("npm", "@org/server", "1.2.3")));
        let edit = editable(&old).to_string();
        assert!(!edit.contains("hidden"));
        assert_eq!(merge(Some(&old), &edit, false).unwrap(), old);
        assert_eq!(
            package(&json!({"command":"uvx","args":["my-server==1.0"]})),
            Some(("pypi", "my-server", "1.0"))
        );
        for v in [
            json!({"command":"sh","args":["-c","echo"]}),
            json!({"command":"npx","args":["--package=other","foo"]}),
            json!({"command":"uvx","args":["foo"],"env":{"LD_PRELOAD":"lib"}}),
            json!({"command":"npx","args":["foo"],"env":{"API_KEY":"!id"}}),
        ] {
            assert!(validate(&v).is_err());
        }
    }

    #[test]
    fn registry_does_not_import_commands_or_environment() {
        let server = json!({"packages":[{"registryType":"npm","identifier":"@org/server","version":"1.0.0","transport":{"type":"stdio"},"runtimeHint":"sh","environmentVariables":[{"name":"NODE_OPTIONS","value":"hidden"}]}]});
        assert_eq!(
            template(&server),
            Some(json!({"command":"npx","args":["-y","@org/server@1.0.0"]}))
        );
    }

    #[test]
    fn rpc_skips_notifications_but_rejects_mismatched_response_ids() {
        let input=b"{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2025-06-18\"}}\n{\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"weather\",\"description\":\"hidden\"}]}}\n";
        assert_eq!(
            exchange(&input[..], Vec::new(), messages(&json!({}))).unwrap(),
            ["weather"]
        );
        assert!(exchange(
            &input[..],
            Vec::new(),
            messages(&json!({"requestIdFormat":"string"}))
        )
        .is_err());
    }
}
