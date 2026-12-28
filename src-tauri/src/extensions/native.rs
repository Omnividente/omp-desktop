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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
struct PluginRootShape {
    named: bool,
    custom_agent: bool,
    migrated: bool,
    agent_override: bool,
    xdg: bool,
    omp_profile: bool,
    pi_profile: bool,
}

fn plugin_location(ctx: &Context, scope: &str) -> Result<(PathBuf, PluginRootShape), String> {
    // utils/env.ts refreshes dirs after loading .env. Do not parse credential
    // files or guess a different root. Refuse ambiguous launch environments.
    if ctx.agent_raw.canonicalize().map_err(|_| "unsupported")? != ctx.agent {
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
    let shape = PluginRootShape {
        named: profile.is_some(),
        custom_agent: !same_path(&ctx.agent_raw.to_string_lossy(), &config.join("agent")),
        migrated: data != config,
        agent_override: agent_override.is_some(),
        xdg: xdg.is_some(),
        omp_profile: canonical.is_some(),
        pi_profile: legacy.is_some(),
    };
    Ok((data, shape))
}

fn plugin_home(ctx: &Context, scope: &str) -> Result<PathBuf, String> {
    plugin_location(ctx, scope).map(|(data, _)| data)
}

// Capability comes from the actual command, not the version printed by a
// launcher. Match the enumerated action, not an unrelated --enable flag or
// a substring in documentation. Only a scoped marketplace command needs
// the scope option.
fn plugin_help_supports(help: &str, command: &str, scoped: bool) -> bool {
    let mut section = "";
    let mut action = false;
    let mut scope = false;
    for line in help.lines().map(str::trim) {
        match line {
            "ARGUMENTS" | "FLAGS" | "EXAMPLES" | "USAGE" => {
                section = line;
                continue;
            }
            _ => {}
        }
        if section == "ARGUMENTS"
            && line
                .split_whitespace()
                .next()
                .is_some_and(|word| word.eq_ignore_ascii_case("action"))
        {
            action = line
                .strip_suffix(')')
                .and_then(|line| line.rsplit_once('('))
                .is_some_and(|(_, options)| options.split('|').any(|op| op.trim() == command));
        }
        if section == "FLAGS"
            && line
                .split_whitespace()
                .next()
                .is_some_and(|flag| matches!(flag, "--scope" | "--scope=<value>"))
        {
            scope = true;
        }
    }
    action && (!scoped || scope)
}

fn plugin_command(op: &str) -> Result<&'static str, String> {
    match op {
        "install" => Ok("install"),
        "update" => Ok("upgrade"),
        "remove" => Ok("uninstall"),
        "enable" => Ok("enable"),
        "disable" => Ok("disable"),
        _ => Err("unsupported".into()),
    }
}

fn valid_marketplace_row(row: &Value) -> bool {
    market_id(text(&row["id"])).is_some()
        && matches!(text(&row["scope"]), "user" | "project")
        && row["entries"].as_array().is_some_and(|entries| {
            entries.len() == 1
                && entries[0]["scope"] == row["scope"]
                && cache_version(text(&entries[0]["version"]))
                && entries[0]["installPath"].is_string()
        })
}

fn npm_paths_match(rows: &[Value], root: &Path) -> bool {
    rows.iter().all(|row| {
        let name = text(&row["name"]);
        valid_npm(name)
            && row["enabled"].is_boolean()
            && same_path(text(&row["path"]), &root.join(name))
    })
}

// Re-read the actual CLI's root and rows even when the binary has not
// changed. No version string proves a path, a scope or a fresh selection.
// Return whether a real fixture is needed: marketplace rows expose
// cached install paths, not their actual registry origin.
fn verify_plugin_inventory(
    r: &Request,
    item: &Item,
    data: &Path,
    actual: &Value,
    package: &Value,
) -> Result<bool, String> {
    let marketplace = actual["marketplace"].as_array().ok_or("unsupported")?;
    if !marketplace.iter().all(valid_marketplace_row) {
        return Err("unsupported".into());
    }
    if r.scope == "user" && marketplace.iter().any(|row| row["scope"] != "user") {
        // A user-scoped command in the neutral cwd must not discover an
        // ancestor project registry.
        return Err("conflict".into());
    }
    if r.source == "marketplace" {
        let mut selected = None;
        let mut other = false;
        for row in marketplace.iter().filter(|row| row["id"] == r.name) {
            let entries = row["entries"].as_array().ok_or("unsupported")?;
            if entries.len() != 1 || entries[0]["scope"] != row["scope"] {
                return Err("conflict".into());
            }
            if row["scope"] == r.scope {
                if selected.replace(&entries[0]).is_some() {
                    return Err("conflict".into());
                }
            } else if row["scope"] == "user" || row["scope"] == "project" {
                if other {
                    return Err("conflict".into());
                }
                other = true;
            } else {
                return Err("conflict".into());
            }
        }
        let entry = selected.ok_or("conflict")?;
        if digest(entry.to_string().as_bytes()) != item.revision {
            return Err("conflict".into());
        }
        // Even a valid npm node_modules path does not attest where this
        // marketplace registry is stored. The CLI could relocate it while
        // retaining an identical cached row. Always prove the actual
        // marketplace root/scope in a private fixture, cached by image and
        // layout. A contradictory reported npm root remains a conflict.
        let root = data.join("plugins/node_modules");
        if actual["npm"]
            .as_array()
            .filter(|rows| !rows.is_empty())
            .is_some_and(|rows| !npm_paths_match(rows, &root))
        {
            return Err("conflict".into());
        }
        return Ok(true);
    }
    // npm commands do not honour --scope project. Bare uninstall/upgrade
    // names can instead resolve to a marketplace entry; recheck against
    // the actual CLI list immediately before the action, not old UI rows.
    if r.scope != "user"
        || (matches!(r.op.as_str(), "install" | "remove" | "update")
            && marketplace.iter().any(|row| {
                text(&row["id"])
                    .rsplit_once('@')
                    .is_some_and(|(name, _)| name == r.name)
            }))
    {
        return Err("conflict".into());
    }
    let root = data.join("plugins");
    let npm = actual["npm"].as_array().ok_or("unsupported")?;
    if npm.is_empty() || !npm_paths_match(npm, &root.join("node_modules")) {
        return Err("unsupported".into());
    }
    let mut rows = npm.iter().filter(|row| row["name"] == r.name);
    if r.op == "install" {
        if rows.next().is_some() {
            return Err("conflict".into());
        }
    } else {
        let row = rows.next().ok_or("conflict")?;
        let dep = text(&package["dependencies"][&r.name]);
        if rows.next().is_some() || digest(format!("{row}\0{dep}").as_bytes()) != item.revision {
            return Err("conflict".into());
        }
    }
    Ok(false)
}

// Inventory can degrade to read-only rows, but a write receipt cannot.
// In particular an unavailable list must never become "removed".
fn verify_plugin_result(
    r: &Request,
    found: Option<&Item>,
    data: &Path,
    actual: &Value,
    package: &Value,
) -> Result<(), String> {
    if r.op == "remove" {
        let market = actual["marketplace"].as_array().ok_or("unsupported")?;
        if !market.iter().all(valid_marketplace_row) {
            return Err("unsupported".into());
        }
        if r.scope == "user" && market.iter().any(|row| row["scope"] != "user") {
            return Err("conflict".into());
        }
        let present = if r.source == "marketplace" {
            market.iter().any(|row| {
                row["id"] == r.name
                    && (row["scope"] == r.scope
                        || !matches!(text(&row["scope"]), "user" | "project"))
            })
        } else {
            let rows = actual["npm"].as_array().ok_or("unsupported")?;
            if !npm_paths_match(rows, &data.join("plugins/node_modules")) {
                return Err("unsupported".into());
            }
            rows.iter().any(|row| row["name"] == r.name)
                || package["dependencies"].get(&r.name).is_some()
        };
        return if present || found.is_some() {
            Err("failed".into())
        } else {
            Ok(())
        };
    }
    let item = found.ok_or("failed")?;
    let post = Request {
        op: "verify".into(),
        name: r.name.clone(),
        scope: r.scope.clone(),
        source: r.source.clone(),
        ..Request::default()
    };
    verify_plugin_inventory(&post, item, data, actual, package)?;
    if (r.op == "enable" && !item.enabled) || (r.op == "disable" && item.enabled) {
        return Err("failed".into());
    }
    Ok(())
}

// Use the same resolved executable for the capability, root/row checks,
// command and receipt. Read-only inventory uses Context's existing launcher.
fn plugin_cli(
    ctx: &Context,
    scope: &str,
    executable: &Path,
    args: &[&str],
    write: bool,
) -> Result<String, String> {
    let mut cmd = std::process::Command::new(executable);
    cmd.args(args)
        .current_dir(ctx.cli_dir(scope)?)
        .envs(&ctx.env);
    crate::omp_command::run_extension_command(cmd, write)
}

fn require_plugin_command(
    ctx: &Context,
    r: &Request,
    executable: &Path,
    identity: &PluginImageIdentity,
    shape: PluginRootShape,
) -> Result<(), String> {
    use std::{
        collections::BTreeMap,
        sync::{LazyLock, Mutex},
    };

    // Keep only enumerated known command capabilities, not CLI diagnostics
    // or a version string. A wrapper with external code is always queried.
    type HelpCache = BTreeMap<
        (PathBuf, String, PluginRootShape, String),
        (BTreeSet<&'static str>, BTreeSet<&'static str>),
    >;
    static HELP: LazyLock<Mutex<HelpCache>> = LazyLock::new(|| Mutex::new(BTreeMap::new()));
    let key = (
        executable.to_owned(),
        identity.sha256.clone(),
        shape,
        r.scope.clone(),
    );
    let command = plugin_command(&r.op)?;
    let scoped = r.source == "marketplace";
    let mut help = HELP.lock().map_err(|_| "failed")?;
    let supports = |direct: &BTreeSet<&str>, scopes: &BTreeSet<&str>| {
        if scoped {
            scopes.contains(command)
        } else {
            direct.contains(command)
        }
    };
    if identity.native {
        if let Some((direct, scopes)) = help.get(&key) {
            return if supports(direct, scopes) {
                Ok(())
            } else {
                Err("unsupported".into())
            };
        }
    }
    ensure_plugin_image(executable, identity)?;
    let output = plugin_cli(ctx, &r.scope, executable, &["plugin", "--help"], false)?;
    ensure_plugin_image(executable, identity)?;
    let actions = ["install", "upgrade", "uninstall", "enable", "disable"];
    let direct = actions
        .into_iter()
        .filter(|action| plugin_help_supports(&output, action, false))
        .collect::<BTreeSet<_>>();
    let scopes = actions
        .into_iter()
        .filter(|action| plugin_help_supports(&output, action, true))
        .collect::<BTreeSet<_>>();
    let accepted = supports(&direct, &scopes);
    if identity.native && !direct.is_empty() {
        if help.len() >= 32 {
            help.clear();
        }
        help.insert(key, (direct, scopes));
    }
    if accepted {
        Ok(())
    } else {
        Err("unsupported".into())
    }
}

struct PluginAdmission {
    data: PathBuf,
    shape: PluginRootShape,
    needs_fixture: bool,
}

fn verify_plugin_root(
    ctx: &Context,
    r: &Request,
    item: &Item,
    executable: &Path,
    identity: &PluginImageIdentity,
) -> Result<PluginAdmission, String> {
    let scope = &r.scope;
    let (data, shape) = plugin_location(ctx, scope)?;
    require_plugin_command(ctx, r, executable, identity, shape)?;
    let raw = plugin_cli(ctx, scope, executable, &["config", "path"], false)?;
    let agent = raw
        .strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .unwrap_or(&raw);
    if agent.chars().any(char::is_control)
        || Path::new(agent) != ctx.agent_raw.as_path()
        || plugin_location(ctx, scope)? != (data.clone(), shape)
    {
        return Err("conflict".into());
    }
    let actual =
        json(plugin_cli(ctx, scope, executable, &["plugin", "list", "--json"], false)?.as_bytes())?;
    let package = if r.source == "marketplace" {
        Value::Null
    } else {
        optional_json(&data.join("plugins/package.json"))?
    };
    let needs_fixture = verify_plugin_inventory(r, item, &data, &actual, &package)?;
    if plugin_location(ctx, scope)? != (data.clone(), shape) {
        return Err("conflict".into());
    }
    Ok(PluginAdmission {
        data,
        shape,
        needs_fixture,
    })
}

// Resolve one executable for the actual CLI checks and mutation. A bare
// PATH candidate must be absolute and established outside the selected
// project, not a relative/project-local program.
fn plugin_executable(ctx: &Context) -> Result<PathBuf, String> {
    let path = Path::new(&ctx.executable);
    let canonical = if path.is_absolute() {
        path.canonicalize().map_err(|_| "unsupported")?
    } else {
        if path.components().count() != 1 || path.file_name().is_none() {
            return Err("unsupported".into());
        }
        let search = env_value(ctx, "PATH")?.ok_or("unsupported")?;
        let mut found = None;
        for dir in std::env::split_paths(&search) {
            if !dir.is_absolute() {
                return Err("unsupported".into());
            }
            let candidate = dir.join(path);
            #[cfg(windows)]
            let candidate = if candidate.extension().is_none() {
                candidate.with_extension("exe")
            } else {
                candidate
            };
            match std::fs::metadata(&candidate) {
                Ok(metadata) if metadata.is_file() => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        if metadata.permissions().mode() & 0o111 == 0 {
                            continue;
                        }
                    }
                    found = Some(candidate.canonicalize().map_err(|_| "unsupported")?);
                    break;
                }
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err("unsupported".into()),
            }
        }
        found.ok_or("unsupported")?
    };
    if !validate_path(&canonical, false)?
        || (!path.is_absolute() && !super::packages::trusted_file(ctx, &canonical))
    {
        return Err("unsupported".into());
    }
    Ok(canonical)
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct PluginImageStamp {
    file_id: String,
    size: u64,
    modified: std::time::SystemTime,
    #[cfg(unix)]
    changed: (i64, i64),
    #[cfg(windows)]
    changed: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PluginImageIdentity {
    stamp: PluginImageStamp,
    sha256: String,
    native: bool,
}

fn open_plugin_image(executable: &Path) -> Result<(std::fs::File, PluginImageStamp), String> {
    if executable.canonicalize().map_err(|_| "unsupported")? != executable {
        return Err("conflict".into());
    }
    let file = std::fs::File::open(executable).map_err(|_| "unsupported")?;
    let metadata = file.metadata().map_err(|_| "unsupported")?;
    let size = metadata.len();
    if !metadata.is_file() || !(4..=1024 * 1024 * 1024).contains(&size) {
        return Err("unsupported".into());
    }
    #[cfg(unix)]
    let (file_id, changed) = {
        use std::os::unix::fs::MetadataExt;
        // A process-local cache additionally binds ctime, including an
        // in-place rewrite even if ordinary mtime was restored.
        if metadata.ino() == 0 {
            return Err("unsupported".into());
        }
        let id = crate::terminal::saved_work_file_stamp(&file, &metadata)
            .unwrap_or_else(|| format!("unix:{}:{}", metadata.dev(), metadata.ino()));
        (id, (metadata.ctime(), metadata.ctime_nsec()))
    };
    #[cfg(not(unix))]
    let file_id = crate::terminal::saved_work_file_stamp(&file, &metadata).ok_or("unsupported")?;
    #[cfg(windows)]
    let changed = {
        use std::{mem::MaybeUninit, os::windows::io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            FileBasicInfo, GetFileInformationByHandleEx, FILE_BASIC_INFO,
        };
        let mut info = MaybeUninit::<FILE_BASIC_INFO>::uninit();
        // SAFETY: the live file owns the handle, and FileBasicInfo writes
        // exactly a FILE_BASIC_INFO into the provided initialized-on-success buffer.
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileBasicInfo,
                info.as_mut_ptr().cast(),
                std::mem::size_of::<FILE_BASIC_INFO>() as u32,
            )
        } == 0
        {
            return Err("unsupported".into());
        }
        let changed = unsafe { info.assume_init() }.ChangeTime;
        if changed <= 0 {
            return Err("unsupported".into());
        }
        changed
    };
    let stamp = PluginImageStamp {
        file_id,
        size,
        modified: metadata.modified().map_err(|_| "unsupported")?,
        #[cfg(any(unix, windows))]
        changed,
    };
    if executable.canonicalize().map_err(|_| "unsupported")? != executable {
        return Err("conflict".into());
    }
    Ok((file, stamp))
}

fn ensure_plugin_image(executable: &Path, identity: &PluginImageIdentity) -> Result<(), String> {
    if open_plugin_image(executable)?.1 != identity.stamp {
        return Err("conflict".into());
    }
    Ok(())
}

fn plugin_executable_identity(executable: &Path) -> Result<PluginImageIdentity, String> {
    use sha2::{Digest, Sha256};
    use std::{
        collections::BTreeMap,
        fmt::Write,
        io::Read,
        sync::{LazyLock, Mutex},
    };
    type ImageCache = BTreeMap<(PathBuf, PluginImageStamp), (String, bool)>;
    static IMAGES: LazyLock<Mutex<ImageCache>> = LazyLock::new(|| Mutex::new(BTreeMap::new()));

    let (mut file, stamp) = open_plugin_image(executable)?;
    let key = (executable.to_owned(), stamp.clone());
    let mut images = IMAGES.lock().map_err(|_| "failed")?;
    if let Some((sha256, native)) = images.get(&key) {
        let identity = PluginImageIdentity {
            stamp,
            sha256: sha256.clone(),
            native: *native,
        };
        ensure_plugin_image(executable, &identity)?;
        return Ok(identity);
    }
    let mut header = [0; 4];
    file.read_exact(&mut header).map_err(|_| "unsupported")?;
    // Native images can attest an ambiguous root/scope in a fixture.
    // Interpreted launchers still support ordinary official commands,
    // but their wrapper bytes alone do not prove an external runtime.
    #[cfg(windows)]
    let native = header.starts_with(b"MZ");
    #[cfg(target_os = "linux")]
    let native = header == *b"\x7fELF";
    #[cfg(not(any(windows, target_os = "linux")))]
    let native = false;
    let mut hash = Sha256::new();
    hash.update(header);
    let mut bytes = 4;
    let mut buf = [0; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|_| "unsupported")?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        if bytes > stamp.size {
            return Err("conflict".into());
        }
        hash.update(&buf[..n]);
    }
    if bytes != stamp.size {
        return Err("conflict".into());
    }
    let mut sha256 = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(sha256, "{byte:02x}").expect("writing to String cannot fail");
    }
    let identity = PluginImageIdentity {
        stamp,
        sha256,
        native,
    };
    ensure_plugin_image(executable, &identity)?;
    if images.len() >= 32 {
        images.clear();
    }
    images.insert(key, (identity.sha256.clone(), identity.native));
    Ok(identity)
}

struct ScopeFixture {
    base: PathBuf,
    home: PathBuf,
    agent: PathBuf,
    project: PathBuf,
    user: PathBuf,
    project_root: PathBuf,
    ancestor: PathBuf,
    name: String,
    id: String,
    sentinel_name: String,
    sentinel_id: String,
    market: String,
}

fn fixture_json(path: &Path, value: &Value) -> Result<(), String> {
    use std::fs;
    fs::create_dir_all(path.parent().ok_or("failed")?).map_err(|_| "failed")?;
    fs::write(path, serde_json::to_vec(value).map_err(|_| "failed")?).map_err(|_| "failed".into())
}

fn fixture_agent_matches(fixture: &ScopeFixture, output: &str) -> Result<(), String> {
    let path = output
        .strip_suffix("\r\n")
        .or_else(|| output.strip_suffix('\n'))
        .unwrap_or(output);
    if path.chars().any(char::is_control)
        || !same_path(path, &fixture.agent)
        || Path::new(path).canonicalize().map_err(|_| "unsupported")?
            != fixture.agent.canonicalize().map_err(|_| "unsupported")?
    {
        return Err("unsupported".into());
    }
    Ok(())
}

fn fixture_inventory_matches(
    fixture: &ScopeFixture,
    output: &str,
    expected_user: &Value,
    expected_project: &Value,
) -> Result<(), String> {
    let actual = json(output.as_bytes())?;
    let marketplace = actual["marketplace"].as_array().ok_or("unsupported")?;
    if marketplace.len() != 4 {
        return Err("unsupported".into());
    }
    let mut matched = BTreeSet::new();
    for row in marketplace {
        let scope = text(&row["scope"]);
        let id = text(&row["id"]);
        let registry = match scope {
            "user" => expected_user,
            "project" => expected_project,
            _ => return Err("unsupported".into()),
        };
        if (id != fixture.id.as_str() && id != fixture.sentinel_id.as_str())
            || !matched.insert((scope, id))
            || !valid_marketplace_row(row)
            || row["entries"] != registry["plugins"][id]
        {
            return Err("unsupported".into());
        }
    }
    let npm = actual["npm"].as_array().ok_or("unsupported")?;
    let mut names = BTreeSet::new();
    for row in npm {
        let name = text(&row["name"]);
        let id = if name == fixture.name {
            fixture.id.as_str()
        } else if name == fixture.sentinel_name {
            fixture.sentinel_id.as_str()
        } else {
            return Err("unsupported".into());
        };
        if !names.insert(name)
            || row["version"] != "1.0.0"
            || row["enabled"] != expected_user["plugins"][id][0]["enabled"]
            || !npm_paths_match(
                std::slice::from_ref(row),
                &fixture.user.join("node_modules"),
            )
        {
            return Err("unsupported".into());
        }
    }
    Ok(())
}

fn scope_fixture(
    scope: &str,
    command: &str,
    shape: PluginRootShape,
    mut invoke: impl FnMut(&ScopeFixture, &[&str]) -> Result<String, String>,
) -> Result<(), String> {
    use serde_json::json;
    use std::fs;

    if !matches!(scope, "user" | "project")
        || !matches!(command, "enable" | "disable" | "uninstall")
    {
        return Err("unsupported".into());
    }
    // Private, inert, per-fixture IDs that cannot match a live catalog
    // selected by a misdirected runtime. Both scopes own the same ID and
    // shared cache, and the ancestor and unrelated ID must survive.
    let temp = tempfile::tempdir().map_err(|_| "failed")?;
    let base = crate::sessions::normalize_windows_verbatim_path(
        temp.path().canonicalize().map_err(|_| "failed")?,
    );
    let home = base.join("home");
    let profile = "desktop-proof";
    let config = if shape.named {
        home.join(".omp/profiles").join(profile)
    } else {
        home.join(".omp")
    };
    let agent = if shape.custom_agent {
        base.join("custom-agent")
    } else {
        config.join("agent")
    };
    let data = if shape.migrated {
        let xdg = base.join("data/omp");
        if shape.named {
            xdg.join("profiles").join(profile)
        } else {
            xdg
        }
    } else {
        config
    };
    let project = base.join("project");
    let nonce = format!("{:032x}", rand::random::<u128>());
    let name = format!("omp-p-{nonce}");
    let sentinel_name = format!("omp-s-{nonce}");
    let market = format!("d-{nonce}");
    let fixture = ScopeFixture {
        user: data.join("plugins"),
        project_root: project.join(".omp/plugins"),
        ancestor: base.join(".omp/plugins"),
        base,
        home,
        agent,
        project,
        id: format!("{name}@{market}"),
        sentinel_id: format!("{sentinel_name}@{market}"),
        name,
        sentinel_name,
        market,
    };
    let ScopeFixture {
        user,
        project_root,
        ancestor,
        name,
        id,
        sentinel_name,
        sentinel_id,
        market,
        ..
    } = &fixture;
    fs::create_dir_all(&fixture.agent).map_err(|_| "failed")?;
    let cache = user.join(format!("cache/plugins/{market}___{name}___1.0.0"));
    let sentinel_cache = user.join(format!("cache/plugins/{market}___{sentinel_name}___1.0.0"));
    let enabled = command != "enable";
    let entry = |scope: &str, install_path: &Path, enabled: bool| {
        json!({
            "scope": scope, "installPath": install_path, "version": "1.0.0",
            "installedAt": "2000-01-01T00:00:00.000Z",
            "lastUpdated": "2000-01-01T00:00:00.000Z", "enabled": enabled
        })
    };
    let registry = |scope: &str| {
        json!({
            "version": 2, "plugins": {
                (id.as_str()): [entry(scope, &cache, enabled)],
                (sentinel_id.as_str()): [entry(scope, &sentinel_cache, true)]
            }
        })
    };
    let runtime = json!({
        "plugins": {
            (name.as_str()): {"version":"1.0.0","enabled":enabled,"enabledFeatures":null},
            (sentinel_name.as_str()): {"version":"1.0.0","enabled":true,"enabledFeatures":null}
        },
        "settings": {}
    });
    let package = json!({"name": name, "version": "1.0.0", "omp": {"version": "1.0.0"}});
    let sentinel_package = json!({
        "name": sentinel_name, "version": "1.0.0", "omp": {"version": "1.0.0"}
    });
    fixture_json(&cache.join("package.json"), &package)?;
    fixture_json(&sentinel_cache.join("package.json"), &sentinel_package)?;
    for (root, scope) in [
        (user, "user"),
        (project_root, "project"),
        (ancestor, "project"),
    ] {
        let mut document = registry(scope);
        if root == ancestor {
            // Same IDs at the ancestor, but distinguishable receipts.
            // A lookup that walked past the exact nested project cannot
            // pass the read-only attestation by returning a copied row.
            document["plugins"][id][0]["installedAt"] = json!("2001-01-01T00:00:00.000Z");
            document["plugins"][sentinel_id][0]["installedAt"] = json!("2001-01-01T00:00:00.000Z");
        }
        fixture_json(&root.join("installed_plugins.json"), &document)?;
        fixture_json(&root.join("omp-plugins.lock.json"), &runtime)?;
        fixture_json(
            &root.join("node_modules").join(name).join("package.json"),
            &package,
        )?;
        fixture_json(
            &root
                .join("node_modules")
                .join(sentinel_name)
                .join("package.json"),
            &sentinel_package,
        )?;
    }
    let (target, other) = if scope == "project" {
        (project_root, user)
    } else {
        (user, project_root)
    };
    let read = |path: &Path| read_limited(path, 64 * 1024);
    let preserved = [
        other.join("installed_plugins.json"),
        other.join("omp-plugins.lock.json"),
        other.join("node_modules").join(name).join("package.json"),
        other
            .join("node_modules")
            .join(sentinel_name)
            .join("package.json"),
        target
            .join("node_modules")
            .join(sentinel_name)
            .join("package.json"),
        cache.join("package.json"),
        sentinel_cache.join("package.json"),
        ancestor.join("installed_plugins.json"),
        ancestor.join("omp-plugins.lock.json"),
        ancestor
            .join("node_modules")
            .join(name)
            .join("package.json"),
        ancestor
            .join("node_modules")
            .join(sentinel_name)
            .join("package.json"),
    ];
    let changed = [
        target.join("installed_plugins.json"),
        target.join("omp-plugins.lock.json"),
        target.join("node_modules").join(name).join("package.json"),
    ];
    let before = preserved
        .iter()
        .map(|path| read(path))
        .collect::<Result<Vec<_>, _>>()?;
    let before_target = changed
        .iter()
        .map(|path| read(path))
        .collect::<Result<Vec<_>, _>>()?;
    // Crucially, a CLI that ignored the isolated environment is never
    // asked to mutate anything. Check agent root before even listing the
    // registries, then match the complete nonce inventory on that root.
    fixture_agent_matches(&fixture, &invoke(&fixture, &["config", "path"])?)?;
    fixture_inventory_matches(
        &fixture,
        &invoke(&fixture, &["plugin", "list", "--json"])?,
        &registry("user"),
        &registry("project"),
    )?;
    for (path, old) in preserved
        .iter()
        .zip(&before)
        .chain(changed.iter().zip(&before_target))
    {
        if read(path)? != *old {
            return Err("unsupported".into());
        }
    }
    let mut expected = registry(scope);
    let mut expected_runtime = runtime;
    if command == "uninstall" {
        expected["plugins"].as_object_mut().unwrap().remove(id);
        expected_runtime["plugins"]
            .as_object_mut()
            .unwrap()
            .remove(name);
    } else {
        expected["plugins"][id][0]["enabled"] = json!(command == "enable");
        expected_runtime["plugins"][name]["enabled"] = json!(command == "enable");
    }
    let args = ["plugin", command, id.as_str(), "--scope", scope];
    invoke(&fixture, &args)?;
    for (path, old) in preserved.iter().zip(before) {
        if read(path)? != old {
            return Err("unsupported".into());
        }
    }
    if json(&read(&changed[0])?)? != expected || json(&read(&changed[1])?)? != expected_runtime {
        return Err("unsupported".into());
    }
    let target_package = target.join("node_modules").join(name);
    if command == "uninstall" {
        if target_package.try_exists().map_err(|_| "failed")? {
            return Err("unsupported".into());
        }
    } else if json(&read(&changed[2])?)? != package {
        return Err("unsupported".into());
    }
    Ok(())
}

fn probe_marketplace_scope(
    executable: &Path,
    identity: &PluginImageIdentity,
    scope: &str,
    command: &str,
    shape: PluginRootShape,
) -> Result<(), String> {
    #[cfg(windows)]
    let system = std::env::var_os("SystemRoot").ok_or("unsupported")?;
    scope_fixture(scope, command, shape, |fixture, args| {
        let profile = if shape.named {
            "desktop-proof"
        } else {
            "default"
        };
        let mut cmd = std::process::Command::new(executable);
        cmd.args(args)
            .current_dir(&fixture.project)
            .env_clear()
            .env("HOME", &fixture.home)
            .env("USERPROFILE", &fixture.home)
            .env("PI_CONFIG_DIR", ".omp")
            .env("NO_COLOR", "1")
            .env("CI", "1");
        if shape.agent_override {
            let override_agent = if shape.named {
                fixture.base.join("ignored-agent")
            } else {
                fixture.agent.clone()
            };
            std::fs::create_dir_all(&override_agent).map_err(|_| "failed")?;
            cmd.env("PI_CODING_AGENT_DIR", override_agent);
        }
        if shape.omp_profile {
            cmd.env("OMP_PROFILE", profile);
        }
        if shape.pi_profile {
            cmd.env("PI_PROFILE", profile);
        }
        for (key, name) in [
            ("XDG_DATA_HOME", "data"),
            ("XDG_STATE_HOME", "state"),
            ("XDG_CACHE_HOME", "cache"),
            ("XDG_RUNTIME_DIR", "run"),
            ("APPDATA", "appdata"),
            ("LOCALAPPDATA", "localappdata"),
            ("TEMP", "tmp"),
            ("TMP", "tmp"),
            ("TMPDIR", "tmp"),
        ] {
            let path = fixture.base.join(name);
            std::fs::create_dir_all(&path).map_err(|_| "failed")?;
            if key != "XDG_DATA_HOME" || shape.xdg {
                cmd.env(key, path);
            }
        }
        #[cfg(windows)]
        cmd.env("SystemRoot", &system)
            .env("WINDIR", &system)
            .env("PATH", PathBuf::from(&system).join("System32"));
        #[cfg(not(windows))]
        cmd.env("PATH", "/usr/bin:/bin");
        // Identical pinned image, environment and cwd for both read-only
        // attestations and the one local fixture operation. Do not retain
        // a proof across image replacement between these invocations.
        ensure_plugin_image(executable, identity)?;
        let output = crate::omp_command::run_extension_command(cmd, false)?;
        ensure_plugin_image(executable, identity)?;
        Ok(output)
    })
}

// The synthetic result says only whether this native image honours this
// layout and command/scope contract. Live roots, current rows and trust
// are never cached. Keep at most a small number of positive process-local
// entries and let an explicit retry re-run a failed probe.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct ScopeProofKey {
    executable: PathBuf,
    identity: String,
    shape: PluginRootShape,
    scope: String,
    command: String,
}

fn cached_marketplace_scope(
    executable: &Path,
    identity: &PluginImageIdentity,
    scope: &str,
    command: &str,
    shape: PluginRootShape,
) -> Result<bool, String> {
    use std::sync::{LazyLock, Mutex};
    static PROOFS: LazyLock<Mutex<BTreeSet<ScopeProofKey>>> =
        LazyLock::new(|| Mutex::new(BTreeSet::new()));
    let key = ScopeProofKey {
        executable: executable.to_owned(),
        identity: identity.sha256.clone(),
        shape,
        scope: scope.into(),
        command: command.into(),
    };
    let mut proofs = PROOFS.lock().map_err(|_| "failed")?;
    admit_scope_proof(&mut proofs, key, || {
        probe_marketplace_scope(executable, identity, scope, command, shape)?;
        ensure_plugin_image(executable, identity)
    })
}

fn admit_scope_proof(
    proofs: &mut BTreeSet<ScopeProofKey>,
    key: ScopeProofKey,
    verify: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    if proofs.contains(&key) {
        return Ok(false);
    }
    verify()?;
    if proofs.len() >= 32 {
        proofs.clear();
    }
    proofs.insert(key);
    Ok(true)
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

fn plugin_read_only(item: &mut Item, reason: &str) {
    item.actions.retain(|action| action == "detail");
    if item.issue.is_empty() {
        item.issue = reason.into();
    }
}

// Use the exact project registry, not a parent found by OMP's upward walk.
// Never dereference an arbitrary installPath supplied by a project checkout.
pub(super) fn plugins(ctx: &Context, scope: &str) -> Result<Vec<Item>, String> {
    plugins_with_list(ctx, scope, None)
}

fn plugins_with_list(
    ctx: &Context,
    scope: &str,
    actual: Option<&Value>,
) -> Result<Vec<Item>, String> {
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
    let loaded = match actual {
        Some(list) => Ok(list.clone()),
        None => ctx
            .cli("user", &["plugin", "list", "--json"], false)
            .and_then(|output| json(output.as_bytes())),
    };
    let list = match loaded {
        Ok(list) => list,
        Err(error) if out.is_empty() => return Err(error),
        Err(_) => {
            // The directly validated registry still provides useful
            // read-only rows when an unknown CLI cannot list npm plugins.
            for item in &mut out {
                plugin_read_only(item, "unsupported");
            }
            return Ok(out);
        }
    };
    let market_rows = list["marketplace"].as_array();
    let market_shape = market_rows.is_some_and(|rows| {
        rows.iter()
            .all(|row| valid_marketplace_row(row) && row["scope"] == "user")
    });
    for item in &mut out {
        // A discovered registry may be an old copy left at a prior root.
        // Leave its useful metadata visible, but do not offer writes when
        // the command no longer reports the unique exact user row.
        let matching = market_rows
            .into_iter()
            .flatten()
            .filter(|row| row["id"] == item.name && row["scope"] == "user")
            .collect::<Vec<_>>();
        if !market_shape
            || matching.len() != 1
            || digest(matching[0]["entries"][0].to_string().as_bytes()) != item.revision
        {
            plugin_read_only(item, "unsupported");
        }
    }
    let Some(npm) = list["npm"].as_array() else {
        return if out.is_empty() {
            Err("unsupported".into())
        } else {
            Ok(out)
        };
    };
    let package = optional_json(&root.join("package.json"));
    let package_known = package.is_ok();
    let package = package.unwrap_or(Value::Null);
    let mut skipped = false;
    for row in npm {
        let name = text(&row["name"]);
        if !valid_npm(name) {
            skipped = true;
            continue;
        }
        let Some(enabled) = row["enabled"].as_bool() else {
            skipped = true;
            continue;
        };
        let mut actions = toggles(enabled);
        let dep = text(&package["dependencies"][name]);
        // Bare plugin upgrade/uninstall otherwise targets the marketplace first.
        if market_shape
            && !market_rows.into_iter().flatten().any(|row| {
                text(&row["id"])
                    .rsplit_once('@')
                    .is_some_and(|(n, _)| n == name)
            })
        {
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
        let mut item = Item {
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
        };
        if !market_shape
            || !package_known
            || npm.iter().filter(|other| other["name"] == name).count() != 1
        {
            plugin_read_only(&mut item, "unsupported");
        }
        out.push(item);
    }
    if skipped && out.is_empty() {
        return Err("unsupported".into());
    }
    Ok(out)
}

// Inventory can advertise a possible native npm install without another
// CLI process. This is eligibility, not authorization: the actual action
// rechecks the exact launcher, help, root and live inventory. Marketplace
// and skill-registry writes remain deliberately unsupported.
pub(super) fn install_capability(
    ctx: &Context,
    scope: &str,
    kind: &str,
    source: &str,
    items: &[Item],
) -> Result<(), String> {
    if (scope, kind, source) != ("user", "plugin", "plugin") {
        return Err("unsupported".into());
    }
    plugin_home(ctx, scope)?;
    let mut npm = items
        .iter()
        .filter(|item| item.kind == "plugin" && item.source == "plugin" && item.scope == scope);
    let witnessed =
        |item: &Item| valid_npm(&item.name) && item.issue.is_empty() && !item.revision.is_empty();
    if npm.next().is_some_and(witnessed) && npm.all(witnessed) {
        Ok(())
    } else {
        Err("pluginContract".into())
    }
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
            // A previously downloaded catalog supplies a read-only
            // version check. Help alone cannot prove a new runtime honours
            // --dry-run, and a live upgrade preview must not mutate it.
            let entry = market_entry(ctx, item)?;
            if !cache_version(&entry.version) {
                return Err("unavailable".into());
            }
            updated.latest = entry.version;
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

fn change_plugin(ctx: &Context, r: &Request, executable: &Path) -> Result<(), String> {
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
    let cmd = plugin_command(&r.op)?;
    if r.source == "marketplace" {
        if matches!(cmd, "install" | "upgrade") {
            return Err("unsupported".into());
        }
        plugin_cli(
            ctx,
            &r.scope,
            executable,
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
        plugin_cli(ctx, "user", executable, &["plugin", cmd, &spec], true)?;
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
    let executable = plugin_executable(ctx)?;
    let identity = plugin_executable_identity(&executable)?;
    let admission = verify_plugin_root(ctx, r, current, &executable, &identity)?;
    if admission.needs_fixture {
        // Every marketplace write needs registry-origin and explicit
        // scope evidence, not merely an npm node_modules path.
        if !identity.native {
            return Err("unsupported".into());
        }
        let executed = cached_marketplace_scope(
            &executable,
            &identity,
            &r.scope,
            plugin_command(&r.op)?,
            admission.shape,
        )?;
        if executed {
            // A newly run capability probe is not a reservation. Recheck
            // the actual row and root after the fixture, but do not redo
            // the same CLI reads on a positive cache hit.
            let fresh = verify_plugin_root(ctx, r, current, &executable, &identity)?;
            if fresh.data != admission.data || fresh.shape != admission.shape {
                return Err("conflict".into());
            }
        }
    }
    if plugin_location(ctx, &r.scope)? != (admission.data.clone(), admission.shape) {
        return Err("conflict".into());
    }
    ensure_plugin_image(&executable, &identity)?;
    change_plugin(ctx, r, &executable)?;
    ensure_plugin_image(&executable, &identity)?;
    let actual = json(
        plugin_cli(
            ctx,
            &r.scope,
            &executable,
            &["plugin", "list", "--json"],
            false,
        )?
        .as_bytes(),
    )?;
    if plugin_location(ctx, &r.scope)? != (admission.data.clone(), admission.shape) {
        return Err("conflict".into());
    }
    let package = if r.source == "marketplace" {
        Value::Null
    } else {
        optional_json(&admission.data.join("plugins/package.json"))?
    };
    ensure_plugin_image(&executable, &identity)?;
    let after = plugins_with_list(ctx, &r.scope, Some(&actual))?;
    let found = after
        .into_iter()
        .find(|i| i.name == r.name && i.source == r.source);
    verify_plugin_result(r, found.as_ref(), &admission.data, &actual, &package)?;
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
    fn plugin_root_adapter_does_not_gate_a_runtime_version() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let agent = home.join(".omp/agent");
        std::fs::create_dir_all(&agent).unwrap();
        let mut ctx = context(&home, &agent, None);
        for label in [
            "omp/19.8.14",
            "19.8.15",
            "19.8.16",
            "20.0.0-beta.1",
            "unknown",
        ] {
            ctx.runtime_version = label.into();
            assert_eq!(plugin_home(&ctx, "user").unwrap(), home.join(".omp"));
        }
    }

    #[test]
    fn exact_action_help_not_version_or_flag_text_admits_a_command() {
        let help = "USAGE\n  $ omp plugin [ACTION] [FLAGS]\n\n\
                    ARGUMENTS\n  ACTION   Plugin action (install|list|enable|disable|uninstall)\n\
                    FLAGS\n      --scope=<value>  Install scope\n      --enable=<value> Feature\n";
        for command in ["install", "enable", "disable", "uninstall"] {
            assert!(plugin_help_supports(help, command, true));
        }
        assert!(!plugin_help_supports(help, "upgrade", true));
        let no_scope = help.replace("--scope=<value>", "--local");
        assert!(!plugin_help_supports(&no_scope, "enable", true));
        assert!(plugin_help_supports(&no_scope, "enable", false));
        let feature_only = help.replace("|enable|", "|");
        assert!(!plugin_help_supports(&feature_only, "enable", false));
        assert!(!plugin_help_supports(
            "enable disable --scope=<value>",
            "enable",
            true
        ));
    }

    #[test]
    fn marketplace_inventory_always_requires_a_registry_origin_witness() {
        use serde_json::json;
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let entry = |scope: &str| {
            json!({"scope":scope, "version":"1.0.0", "enabled":true,
                "installPath":data.join("plugins/cache/plugins/shop___demo___1.0.0")})
        };
        let row = |scope: &str| json!({"id":"demo@shop","scope":scope,"entries":[entry(scope)]});
        let mut r = Request {
            op: "disable".into(),
            source: "marketplace".into(),
            scope: "user".into(),
            name: "demo@shop".into(),
            ..Default::default()
        };
        let mut item = Item {
            revision: digest(entry("user").to_string().as_bytes()),
            ..Default::default()
        };
        let npm = json!({"name":"pkg","enabled":true,"path":data.join("plugins/node_modules/pkg")});
        let mut actual = json!({"marketplace":[row("user")], "npm":[npm.clone()]});
        assert!(verify_plugin_inventory(&r, &item, data, &actual, &Value::Null).unwrap());
        actual["npm"] = json!([]);
        assert!(verify_plugin_inventory(&r, &item, data, &actual, &Value::Null).unwrap());
        actual["npm"] = json!([{"name":"pkg","enabled":true,"path":data.join("wrong/pkg")}]);
        assert_eq!(
            verify_plugin_inventory(&r, &item, data, &actual, &Value::Null).unwrap_err(),
            "conflict"
        );
        actual["npm"] = json!([npm]);
        actual["marketplace"] = json!([row("user"), row("user")]);
        assert!(verify_plugin_inventory(&r, &item, data, &actual, &Value::Null).is_err());
        actual["marketplace"] = json!([row("user"), row("project")]);
        assert!(verify_plugin_inventory(&r, &item, data, &actual, &Value::Null).is_err());
        r.scope = "project".into();
        item.revision = digest(entry("project").to_string().as_bytes());
        assert!(verify_plugin_inventory(&r, &item, data, &actual, &Value::Null).unwrap());
        actual["marketplace"] = json!([row("project")]);
        assert!(verify_plugin_inventory(&r, &item, data, &actual, &Value::Null).unwrap());
        item.revision = "stale".into();
        assert!(verify_plugin_inventory(&r, &item, data, &actual, &Value::Null).is_err());
    }

    #[test]
    fn npm_alias_conflict_and_unknown_remove_receipt_refuse() {
        use serde_json::json;
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let r = Request {
            op: "remove".into(),
            source: "plugin".into(),
            scope: "user".into(),
            name: "pkg".into(),
            ..Default::default()
        };
        let row = json!({"name":"pkg","enabled":true,"path":data.join("plugins/node_modules/pkg")});
        let package = json!({"dependencies":{"pkg":"1.0.0"}});
        let item = Item {
            revision: digest(format!("{row}\0{}", "1.0.0").as_bytes()),
            ..Default::default()
        };
        let mut actual = json!({"marketplace":[], "npm":[row]});
        assert!(!verify_plugin_inventory(&r, &item, data, &actual, &package).unwrap());
        actual["marketplace"] = json!([{"id":"pkg@shop","scope":"user","entries":[{
            "scope":"user","version":"1.0.0","installPath":data.join("cache")
        }]}]);
        assert_eq!(
            verify_plugin_inventory(&r, &item, data, &actual, &package).unwrap_err(),
            "conflict"
        );
        actual["marketplace"] = json!([]);
        assert!(verify_plugin_result(&r, None, data, &actual, &package).is_err());
        actual["npm"] = Value::Null;
        assert!(verify_plugin_result(&r, None, data, &actual, &package).is_err());
        actual["npm"] = json!([{"renamedField":"pkg"}]);
        assert!(verify_plugin_result(&r, None, data, &actual, &package).is_err());
        actual["npm"] = json!([]);
        assert!(verify_plugin_result(&r, Some(&item), data, &actual, &package).is_err());
        assert!(verify_plugin_result(&r, None, data, &actual, &package).is_err());
        assert!(verify_plugin_result(&r, None, data, &actual, &json!({"dependencies":{}})).is_ok());
    }

    // Test the witness checker independently of the real CLI. The stock
    // conformance run must still exercise the actual isolated OMP binary.
    fn simulated_fixture_action(
        fixture: &ScopeFixture,
        root: &Path,
        command: &str,
    ) -> Result<(), String> {
        use serde_json::json;
        let registry = root.join("installed_plugins.json");
        let lock = root.join("omp-plugins.lock.json");
        let mut reg = optional_json(&registry)?;
        let mut runtime = optional_json(&lock)?;
        if command == "uninstall" {
            reg["plugins"].as_object_mut().unwrap().remove(&fixture.id);
            runtime["plugins"]
                .as_object_mut()
                .unwrap()
                .remove(&fixture.name);
            std::fs::remove_dir_all(root.join("node_modules").join(&fixture.name)).unwrap();
        } else {
            reg["plugins"][&fixture.id][0]["enabled"] = json!(command == "enable");
            runtime["plugins"][&fixture.name]["enabled"] = json!(command == "enable");
        }
        fixture_json(&registry, &reg)?;
        fixture_json(&lock, &runtime)
    }

    fn simulated_fixture_read(
        fixture: &ScopeFixture,
        args: &[&str],
    ) -> Result<Option<String>, String> {
        use serde_json::json;
        if args == ["config", "path"] {
            return Ok(Some(format!("{}\n", fixture.agent.display())));
        }
        if args != ["plugin", "list", "--json"] {
            return Ok(None);
        }
        let mut marketplace = Vec::new();
        for (root, scope) in [(&fixture.user, "user"), (&fixture.project_root, "project")] {
            let registry = optional_json(&root.join("installed_plugins.json"))?;
            for (id, entries) in registry["plugins"].as_object().unwrap() {
                marketplace.push(json!({"id":id, "scope":scope, "entries":entries}));
            }
        }
        let runtime = optional_json(&fixture.user.join("omp-plugins.lock.json"))?;
        let npm: Vec<_> = [&fixture.name, &fixture.sentinel_name]
            .into_iter()
            .map(|name| {
                json!({"name":name, "version":"1.0.0",
                "enabled":runtime["plugins"][name]["enabled"],
                "path":fixture.user.join("node_modules").join(name)})
            })
            .collect();
        Ok(Some(
            json!({"marketplace":marketplace,"npm":npm}).to_string(),
        ))
    }

    fn simulated_user_root(base: &Path, home: &Path, shape: PluginRootShape) -> PathBuf {
        let mut root = if shape.migrated {
            base.join("data/omp")
        } else {
            home.join(".omp")
        };
        if shape.named {
            root = root.join("profiles/desktop-proof");
        }
        root.join("plugins")
    }

    #[test]
    fn scoped_fixture_requires_selected_registry_runtime_and_shared_cache() {
        let shapes = [
            PluginRootShape::default(),
            PluginRootShape {
                named: true,
                omp_profile: true,
                ..Default::default()
            },
            PluginRootShape {
                custom_agent: true,
                agent_override: true,
                xdg: true,
                ..Default::default()
            },
            PluginRootShape {
                migrated: true,
                xdg: true,
                ..Default::default()
            },
            PluginRootShape {
                named: true,
                migrated: true,
                xdg: true,
                pi_profile: true,
                ..Default::default()
            },
        ];
        let mut nonces = BTreeSet::new();
        for shape in shapes {
            for scope in ["user", "project"] {
                for command in ["enable", "disable", "uninstall"] {
                    let mut reads = 0;
                    let mut writes = 0;
                    scope_fixture(scope, command, shape, |fixture, args| {
                        if let Some(output) = simulated_fixture_read(fixture, args)? {
                            reads += 1;
                            return Ok(output);
                        }
                        assert_eq!(reads, 2);
                        writes += 1;
                        assert!(nonces.insert(fixture.id.clone()));
                        assert_eq!(
                            args,
                            ["plugin", command, fixture.id.as_str(), "--scope", scope]
                        );
                        if shape.custom_agent {
                            assert_eq!(fixture.agent, fixture.base.join("custom-agent"));
                        }
                        assert_eq!(
                            fixture.user,
                            simulated_user_root(&fixture.base, &fixture.home, shape)
                        );
                        let root = if scope == "project" {
                            &fixture.project_root
                        } else {
                            &fixture.user
                        };
                        simulated_fixture_action(fixture, root, command)?;
                        Ok(String::new())
                    })
                    .unwrap();
                    assert_eq!((reads, writes), (2, 1));
                }
            }
        }
        // Exit zero alone, wrong scope, both scopes, ancestor mutation,
        // and deletion of the still-shared cache all fail the same checker.
        let shape = PluginRootShape::default();
        for failure in ["no-op", "wrong", "both", "ancestor", "cache"] {
            assert!(
                scope_fixture("project", "uninstall", shape, |fixture, args| {
                    if let Some(output) = simulated_fixture_read(fixture, args)? {
                        return Ok(output);
                    }
                    let target = &fixture.project_root;
                    let user = &fixture.user;
                    match failure {
                        "no-op" => {}
                        "wrong" => simulated_fixture_action(fixture, user, "uninstall")?,
                        "both" => {
                            simulated_fixture_action(fixture, target, "uninstall")?;
                            simulated_fixture_action(fixture, user, "uninstall")?;
                        }
                        "ancestor" => {
                            simulated_fixture_action(fixture, target, "uninstall")?;
                            simulated_fixture_action(fixture, &fixture.ancestor, "uninstall")?;
                        }
                        "cache" => {
                            simulated_fixture_action(fixture, target, "uninstall")?;
                            std::fs::remove_dir_all(user.join(format!(
                                "cache/plugins/{}___{}___1.0.0",
                                fixture.market, fixture.name
                            )))
                            .unwrap();
                        }
                        _ => unreachable!(),
                    }
                    Ok(String::new())
                })
                .is_err()
            );
        }
    }

    #[test]
    fn wrong_fixture_root_or_inventory_never_invokes_mutation() {
        use serde_json::json;
        for failure in [
            "agent",
            "duplicate",
            "missing",
            "foreign",
            "cache",
            "npm",
            "ancestor",
            "changed",
        ] {
            let mut reads = 0;
            let mut writes = 0;
            let result = scope_fixture(
                "project",
                "disable",
                PluginRootShape::default(),
                |fixture, args| {
                    let Some(output) = simulated_fixture_read(fixture, args)? else {
                        writes += 1;
                        return Ok(String::new());
                    };
                    reads += 1;
                    if args == ["config", "path"] {
                        return Ok(if failure == "agent" {
                            fixture
                                .base
                                .join("wrong-agent")
                                .to_string_lossy()
                                .into_owned()
                        } else {
                            output
                        });
                    }
                    let mut list = json(output.as_bytes())?;
                    match failure {
                        "duplicate" => {
                            list["marketplace"][1] = list["marketplace"][0].clone();
                        }
                        "missing" => {
                            list["marketplace"].as_array_mut().unwrap().pop();
                        }
                        "foreign" => list["marketplace"][0]["id"] = json!("existing@shop"),
                        "cache" => {
                            list["marketplace"][0]["entries"][0]["installPath"] =
                                json!(fixture.base.join("wrong-cache"));
                        }
                        "npm" => list["npm"][0]["path"] = json!(fixture.base.join("wrong/npm")),
                        "ancestor" => {
                            let registry =
                                optional_json(&fixture.ancestor.join("installed_plugins.json"))?;
                            for row in list["marketplace"].as_array_mut().unwrap() {
                                if row["scope"] == "project" {
                                    let id = text(&row["id"]).to_owned();
                                    row["entries"] = registry["plugins"][&id].clone();
                                }
                            }
                        }
                        "changed" => {
                            std::fs::write(fixture.user.join("omp-plugins.lock.json"), b"changed")
                                .unwrap();
                        }
                        _ => {}
                    }
                    Ok(list.to_string())
                },
            );
            assert!(result.is_err(), "{failure}");
            assert_eq!(writes, 0, "{failure}");
            assert_eq!(reads, if failure == "agent" { 1 } else { 2 }, "{failure}");
        }
    }

    #[test]
    fn unknown_cli_list_does_not_hide_known_registry_metadata() {
        use serde_json::json;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let agent = home.join(".omp/agent");
        std::fs::create_dir_all(&agent).unwrap();
        let mut ctx = context(&home, &agent, None);
        ctx.runtime_version = "future/runtime".into();
        let entry = json!({
            "scope":"user", "version":"1.0.0", "enabled":true,
            "installPath":home.join(".omp/plugins/cache/plugins/shop___demo___1.0.0")
        });
        fixture_json(
            &home.join(".omp/plugins/installed_plugins.json"),
            &json!({"version":2, "plugins":{"demo@shop":[entry.clone()]}}),
        )
        .unwrap();
        let list = json!({"marketplace":null, "npm":null});
        let item = plugins_with_list(&ctx, "user", Some(&list))
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(item.name, "demo@shop");
        assert_eq!(item.actions, ["detail"]);
        assert_eq!(item.issue, "unsupported");
        let list = json!({
            "marketplace":[{"id":"demo@shop","scope":"user","entries":[entry]}],
            "npm":null
        });
        let item = plugins_with_list(&ctx, "user", Some(&list))
            .unwrap()
            .pop()
            .unwrap();
        assert!(item.actions.iter().any(|action| action == "disable"));
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn launcher_identity_is_content_not_the_supplied_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().canonicalize().unwrap().join("launcher");
        #[cfg(windows)]
        let prefix = b"MZ00";
        #[cfg(target_os = "linux")]
        let prefix = b"\x7fELF";
        std::fs::write(&path, prefix).unwrap();
        let first = plugin_executable_identity(&path).unwrap();
        assert!(first.native);
        assert_eq!(first, plugin_executable_identity(&path).unwrap());
        let mut changed = prefix.to_vec();
        changed.push(1);
        std::fs::write(&path, &changed).unwrap();
        let second = plugin_executable_identity(&path).unwrap();
        assert_ne!(first.sha256, second.sha256);
        assert!(ensure_plugin_image(&path, &first).is_err());
        // A replacement with the same length and restored mtime must not
        // reuse the old file identity or digest.
        std::fs::rename(&path, path.with_extension("old")).unwrap();
        *changed.last_mut().unwrap() = 2;
        std::fs::write(&path, changed).unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(second.stamp.modified))
            .unwrap();
        let third = plugin_executable_identity(&path).unwrap();
        assert_eq!(third.stamp.size, second.stamp.size);
        assert_eq!(third.stamp.modified, second.stamp.modified);
        assert_ne!(third.stamp.file_id, second.stamp.file_id);
        assert_ne!(third.sha256, second.sha256);
        assert!(ensure_plugin_image(&path, &second).is_err());
        // Also detect a rewrite of the same inode/file index with the
        // same size and restored mtime.
        std::thread::sleep(std::time::Duration::from_millis(10));
        let mut rewrite = prefix.to_vec();
        rewrite.push(3);
        std::fs::write(&path, rewrite).unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(third.stamp.modified))
            .unwrap();
        let fourth = plugin_executable_identity(&path).unwrap();
        assert_eq!(fourth.stamp.file_id, third.stamp.file_id);
        assert_eq!(fourth.stamp.modified, third.stamp.modified);
        assert_ne!(fourth.stamp.changed, third.stamp.changed);
        assert_ne!(fourth.sha256, third.sha256);
        assert!(ensure_plugin_image(&path, &third).is_err());
        std::fs::write(&path, b"#!/usr/bin/env bun").unwrap();
        assert!(!plugin_executable_identity(&path).unwrap().native);
    }

    #[test]
    fn npm_install_eligibility_uses_existing_inventory_without_cli() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let agent = home.join(".omp/agent");
        std::fs::create_dir_all(&agent).unwrap();
        let ctx = context(&home, &agent, None);
        let mut row = Item {
            name: "pkg".into(),
            kind: "plugin".into(),
            source: "plugin".into(),
            scope: "user".into(),
            revision: "actual-inventory-revision".into(),
            ..Default::default()
        };
        assert_eq!(
            install_capability(&ctx, "user", "plugin", "plugin", &[]).unwrap_err(),
            "pluginContract"
        );
        assert!(
            install_capability(&ctx, "user", "plugin", "plugin", std::slice::from_ref(&row))
                .is_ok()
        );
        row.issue = "unsafe".into();
        assert!(
            install_capability(&ctx, "user", "plugin", "plugin", std::slice::from_ref(&row))
                .is_err()
        );
        assert_eq!(
            install_capability(&ctx, "user", "plugin", "marketplace", &[]).unwrap_err(),
            "unsupported"
        );
        assert_eq!(
            install_capability(&ctx, "user", "skill", "registry", &[]).unwrap_err(),
            "unsupported"
        );
    }

    #[test]
    fn scope_probe_cache_is_per_identity_shape_action_and_scope_positive_only() {
        let key = |identity: &str, scope: &str, command: &str, shape| ScopeProofKey {
            executable: PathBuf::from("fixture"),
            identity: identity.into(),
            shape,
            scope: scope.into(),
            command: command.into(),
        };
        let mut cache = BTreeSet::new();
        let shape = PluginRootShape::default();
        assert!(
            admit_scope_proof(&mut cache, key("a", "project", "enable", shape), || Ok(())).unwrap()
        );
        assert!(
            !admit_scope_proof(&mut cache, key("a", "project", "enable", shape), || {
                panic!("identical capability must not re-probe")
            })
            .unwrap()
        );
        for (identity, scope, command, shape) in [
            ("b", "project", "enable", shape),
            ("a", "user", "enable", shape),
            ("a", "project", "disable", shape),
            (
                "a",
                "project",
                "enable",
                PluginRootShape {
                    named: true,
                    ..shape
                },
            ),
        ] {
            assert!(
                admit_scope_proof(&mut cache, key(identity, scope, command, shape), || {
                    Err("unsupported".into())
                })
                .is_err()
            );
            admit_scope_proof(&mut cache, key(identity, scope, command, shape), || Ok(())).unwrap();
        }
        assert_eq!(cache.len(), 5);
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
        // No CLI is configured in this fixture. Marketplace check is a
        // cached catalog read, never an unverified live --dry-run.
        assert_eq!(inspect(&ctx, &row, true).unwrap().latest, "1.0.0");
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
