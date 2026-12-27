//! OMP's native mcp.json files. Only an explicit, revision-bound probe opens a transport.
use super::{
    checked_dir, digest, fetch, read_limited, validate_path, write_atomic, Context, Item, Request,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};
use url::Url;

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
    if !doc.is_object()
        || ["disabledServers", "enabledServers"]
            .iter()
            .any(|k| doc.get(*k).is_some_and(|v| !v.is_array()))
    {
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
        paths.extend([project.join(".mcp.json"), project.join("mcp.json")]);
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
    if item.revision != revision(&path, &item.name, &doc) {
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
                        if text.contains('_')
                            && text
                                .bytes()
                                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                        {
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
    // Never redirect preserved credentials to another server, including opaque OAuth data.
    if let Some(old) = old {
        if old.get("url") != next.get("url")
            && ["headers", "auth", "oauth"]
                .iter()
                .any(|k| old.get(*k).is_some())
        {
            return Err("unsafe".into());
        }
        if package(old).map(|(k, id, _)| (k, id)) != package(&next).map(|(k, id, _)| (k, id))
            && (old.get("env").is_some()
                || old.get("auth").is_some()
                || old["args"]
                    .as_array()
                    .is_some_and(|a| a.len() > operand(old).unwrap_or(0) + 1))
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

fn revision(path: &Path, name: &str, doc: &Value) -> String {
    digest(
        &serde_json::to_vec(&(
            path.to_string_lossy(),
            name,
            &doc["mcpServers"][name],
            overrides(doc, name),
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
fn backup_path(ctx: &Context, revision: &str) -> PathBuf {
    // The revision already binds the config path, server name and exact settings.
    ctx.data.join("mcp").join(revision)
}
fn describe(ctx: &Context, path: &Path, scope: &str, name: &str, doc: &Value) -> Item {
    let v = &doc["mcpServers"][name];
    let [deny, allow] = overrides(doc, name);
    let enabled = !deny
        && (allow
            || !(v["enabled"] == false
                || v["enabled"] == "0"
                || v["enabled"]
                    .as_str()
                    .is_some_and(|s| s.eq_ignore_ascii_case("false"))));
    let mut actions = vec!["detail", "remove"];
    let supported = validate_server(v, managed(ctx, v)).is_ok();
    if supported {
        actions.extend(["configure", "probe"])
    }
    if enabled {
        actions.push("disable")
    } else if supported {
        actions.push("enable")
    }
    let revision = revision(path, name, doc);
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
    item
}

pub(super) fn list(ctx: &Context, scope: &str) -> Result<Vec<Item>, String> {
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for path in files(ctx, scope)? {
        let doc = load(&path)?;
        for (name, v) in doc["mcpServers"].as_object().unwrap() {
            if valid_name(name) && v.is_object() && seen.insert(name.clone()) {
                items.push(describe(ctx, &path, scope, name, &doc));
            }
        }
    }
    Ok(items)
}

fn config_lock(ctx: &Context) -> Result<fs::File, String> {
    use fs2::FileExt;
    checked_dir(&ctx.data, &ctx.data)?;
    let path = ctx.data.join("mcp.lock");
    validate_path(&path, false)?;
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|_| "permission")?;
    file.try_lock_exclusive().map_err(|_| "busy")?;
    Ok(file)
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
    if !valid_name(name) {
        return Err("invalid".into());
    }
    let _lock = if matches!(r.op.as_str(), "probe" | "detail") {
        None
    } else {
        Some(config_lock(ctx)?)
    };
    let (path, mut doc) = locate(ctx, &r.scope, name)?;
    let current = doc["mcpServers"].get(name);
    if r.op == "install" {
        if current.is_some() || item.is_some() {
            return Err("conflict".into());
        }
    } else {
        let installed = item.ok_or("missing")?;
        if current.is_none()
            || installed.revision != revision(&path, name, &doc)
            || (r.op != "detail" && r.revision != installed.revision)
        {
            return Err("modified".into());
        }
    }
    let before = revision(&path, name, &doc);
    let backup = backup_path(ctx, &before);
    validate_path(backup.parent().ok_or("unsafe")?, true)?;
    let mut overrides_after = [false, false];
    let switched = replacement.is_some();
    let next = match r.op.as_str() {
        "detail" | "probe" => {
            let v = current.ok_or("missing")?;
            let mut out = item.unwrap().clone();
            if r.op == "detail" {
                out.detail = serde_json::to_string_pretty(&editable(v)).map_err(|_| "invalid")?;
            } else {
                validate_server(v, managed(ctx, v))?;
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
            if current.is_some() && current.and_then(|v| v.get("enabled")) == value.get("enabled") {
                overrides_after = overrides(&doc, name)
            }
            Some(value)
        }
        "enable" | "disable" => {
            let mut value = current.ok_or("missing")?.clone();
            if !value.is_object() {
                return Err("invalid".into());
            }
            if r.op == "enable" {
                validate_server(&value, managed(ctx, &value))?
            }
            value["enabled"] = json!(r.op == "enable");
            Some(value)
        }
        "remove" => None,
        "rollback" => {
            let (expected, value, flags, from_switch): (String, Value, [bool; 2], bool) =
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
            overrides_after = flags;
            Some(value)
        }
        _ => return Err("unsupported".into()),
    };
    let flags = overrides(&doc, name);
    let old = doc["mcpServers"].as_object_mut().unwrap().remove(name);
    for (key, include) in ["disabledServers", "enabledServers"]
        .into_iter()
        .zip(overrides_after)
    {
        if let Some(a) = doc.get_mut(key).and_then(Value::as_array_mut) {
            a.retain(|n| n != name)
        }
        if include {
            if doc.get(key).is_none() {
                doc[key] = json!([])
            }
            doc[key].as_array_mut().unwrap().push(json!(name));
        }
    }
    if let Some(value) = next {
        doc["mcpServers"][name] = value;
    }
    let bytes = serde_json::to_vec_pretty(&doc).map_err(|_| "invalid")?;
    if bytes.len() > CONFIG_LIMIT as usize {
        return Err("invalid".into());
    }
    let after = revision(&path, name, &doc);
    if before == after {
        return Ok(describe(ctx, &path, &r.scope, name, &doc));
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
    Ok(describe(ctx, &path, &r.scope, name, &doc))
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
    let temp = tempfile::tempdir().map_err(|_| "failed")?;
    let path = ctx
        .env
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
        .map(|(_, v)| v.into())
        .or_else(|| std::env::var_os("PATH"))
        .ok_or("missing")?;
    let paths: Vec<_> = std::env::split_paths(&path)
        .filter(|p| {
            p.is_absolute() && !ctx.project.as_ref().is_some_and(|root| p.starts_with(root))
        })
        .collect();
    let command = v["command"].as_str().ok_or("invalid")?;
    let binary = if Path::new(command).is_absolute() {
        Some(PathBuf::from(command))
    } else {
        paths
            .iter()
            .map(|p| p.join(format!("{command}{}", std::env::consts::EXE_SUFFIX)))
            .find(|p| p.is_file())
    };
    #[cfg(windows)]
    let mut cmd = if command == "npx" && binary.is_none() {
        // Bypass npx.cmd entirely, including cmd.exe argument expansion.
        let dir = paths
            .iter()
            .find(|p| {
                p.join("node.exe").is_file() && p.join("node_modules/npm/bin/npx-cli.js").is_file()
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

    #[test]
    fn stale_probe_and_package_reads_fail_before_launch_and_rollback_preserves_other_servers() {
        let temp = tempfile::tempdir().unwrap();
        let ctx = Context {
            agent: temp.path().join("agent"),
            project: None,
            data: temp.path().join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        let mut r=Request{scope:"user".into(),name:"demo".into(),op:"install".into(),value:json!({"type":"http","url":"https://example.org/mcp","headers":{"Authorization":"hidden"}}).to_string(),..Default::default()};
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
        let ctx = Context {
            agent: temp.path().join("agent"),
            project: None,
            data: temp.path().join("data"),
            env: Default::default(),
            executable: String::new(),
        };
        let held = config_lock(&ctx).unwrap();
        assert_eq!(config_lock(&ctx).unwrap_err(), "busy");
        drop(held);
        assert!(config_lock(&ctx).is_ok());
    }

    #[test]
    fn package_migration_restores_original_unmanaged_entry() {
        let temp = tempfile::tempdir().unwrap();
        let ctx = Context {
            agent: temp.path().join("agent"),
            project: None,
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
