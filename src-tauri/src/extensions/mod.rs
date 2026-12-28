//! Desktop owns update preferences, not OMP's plugin or skill registries.
mod mcp;
mod native;
mod packages;
mod runtime_contract;
mod skills;
mod state;

use crate::{omp_command, settings, terminal::TerminalState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    ffi::OsStr,
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    process::Command,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager};

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Item {
    pub kind: String,
    pub name: String,
    pub scope: String,
    pub source: String,
    pub version: String,
    pub latest: String,
    pub description: String,
    pub author: String,
    pub detail: String,
    pub enabled: bool,
    pub modified: bool,
    pub actions: Vec<String>,
    pub tools: Vec<String>,
    pub policy: String,
    pub issue: String,
    pub revision: String,
}

#[derive(Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Request {
    pub op: String,
    pub kind: String,
    pub name: String,
    pub scope: String,
    pub source: String,
    pub value: String,
    pub revision: String,
    pub version: String,
    pub project: Option<String>,
    pub policy: String,
}

#[derive(Serialize)]
struct Warning {
    kind: &'static str,
    scope: String,
    status: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallCapability {
    kind: &'static str,
    scope: String,
    source: &'static str,
    op: &'static str,
    allowed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

const INSTALL_KINDS: [(&str, &str); 7] = [
    ("mcp", "manual"),
    ("mcp", "npm"),
    ("mcp", "pypi"),
    ("plugin", "plugin"),
    ("plugin", "marketplace"),
    ("skill", "registry"),
    ("plugin", "registry"),
];

fn install_capabilities(
    ctx: &Context,
    scope: &str,
    response: &mut Response,
    unavailable: Option<&str>,
) {
    for (kind, source) in INSTALL_KINDS {
        let result = if let Some(reason) = unavailable {
            Err(reason.into())
        } else if kind == "mcp" {
            mcp::install_capability(ctx, scope)
        } else {
            native::install_capability(ctx, scope, kind, source, &response.items)
        };
        response.capabilities.push(InstallCapability {
            kind,
            scope: scope.into(),
            source,
            op: "install",
            allowed: result.is_ok(),
            reason: result.err(),
        });
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    warnings: Vec<Warning>,
    items: Vec<Item>,
    history: Vec<state::Event>,
    checked_at: u64,
    capabilities: Vec<InstallCapability>,
    #[serde(skip_serializing_if = "Option::is_none")]
    capability_authority: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    capability_generation: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    runtime_version: Option<String>,
}

#[derive(Clone)]
pub(super) struct Context {
    pub agent: PathBuf,
    pub agent_raw: PathBuf,
    #[cfg(test)]
    pub runtime_version: String,
    #[cfg(not(test))]
    pub runtime_pinned: bool,
    #[cfg(not(test))]
    pub project_dotenv_blocked: bool,
    #[cfg(not(test))]
    pub profile_dotenv_blocked: bool,
    pub project: Option<PathBuf>,
    pub project_raw: Option<PathBuf>,
    pub data: PathBuf,
    pub executable: String,
    pub env: HashMap<String, String>,
}

const PROJECT_TRUST_ENV: &str = "OMP_UNTRUSTED_PROJECT";

const PATH_ENV: &[&str] = &[
    "PI_CODING_AGENT_DIR",
    "OMP_AGENT_DIR",
    "PI_CONFIG_DIR",
    "OMP_PROFILE",
    "PI_PROFILE",
    "HOME",
    "USERPROFILE",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "PI_NATIVES_DIR",
    "PATH",
    "APPDATA",
    "LOCALAPPDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "NODE_ENV",
];
fn normalize_path_env(env: &mut HashMap<String, String>) -> Result<(), String> {
    if cfg!(windows) {
        for &key in PATH_ENV {
            let aliases: Vec<_> = env
                .keys()
                .filter(|k| k.eq_ignore_ascii_case(key))
                .cloned()
                .collect();
            let mut selected = None;
            for alias in aliases {
                if let Some(value) = env.remove(&alias) {
                    if selected.as_ref().is_some_and(|old| old != &value) {
                        return Err("invalid".into());
                    }
                    selected = Some(value);
                }
            }
            if let Some(value) = selected {
                env.insert(key.into(), value);
            }
        }
    }
    Ok(())
}

fn is_project_trust_key(key: &str) -> bool {
    key == PROJECT_TRUST_ENV || (cfg!(windows) && key.eq_ignore_ascii_case(PROJECT_TRUST_ENV))
}

// Trust withdrawn by OMP 19.8.15 is inherited; a saved environment override
// must not restore it. Canonicalize only this one flag, not other settings.
fn preserve_project_distrust(env: &mut HashMap<String, String>, inherited: Option<&OsStr>) {
    let withdrawn = inherited == Some(OsStr::new("1"))
        || env
            .iter()
            .any(|(key, value)| is_project_trust_key(key) && value == "1");
    env.retain(|key, _| !is_project_trust_key(key));
    if withdrawn {
        env.insert(PROJECT_TRUST_ENV.into(), "1".into());
    }
}

impl Context {
    fn ensure_project_trusted(&self) -> Result<(), String> {
        if self.env.get(PROJECT_TRUST_ENV).is_some_and(|v| v == "1") {
            return Err("untrustedProject".into());
        }
        Ok(())
    }

    pub fn root(&self, scope: &str) -> Result<PathBuf, String> {
        match scope {
            "user" => Ok(self.agent.clone()),
            "project" => {
                self.ensure_project_trusted()?;
                let root = self.project.as_ref().ok_or("missing")?.join(".omp");
                validate_path(&root, true)?;
                Ok(root)
            }
            _ => Err("invalid".into()),
        }
    }

    pub fn cli_dir(&self, scope: &str) -> Result<&Path, String> {
        match scope {
            "user" => Ok(&self.data),
            "project" => {
                self.ensure_project_trusted()?;
                Ok(self.project.as_ref().ok_or("missing")?)
            }
            _ => Err("invalid".into()),
        }
    }

    pub fn cli(&self, scope: &str, args: &[&str], write: bool) -> Result<String, String> {
        let mut command = Command::new(&self.executable);
        command
            .args(args)
            .current_dir(self.cli_dir(scope)?)
            .envs(&self.env);
        omp_command::run_extension_command(command, write)
    }
}

fn digest(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(hex, "{byte:02x}").expect("writing to String cannot fail");
    }
    hex
}

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 160
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        && !matches!(
            name.split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_uppercase()
                .as_str(),
            "CON"
                | "AUX"
                | "NUL"
                | "PRN"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        )
}

fn validate_path(path: &Path, directory: bool) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(info) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if info.file_attributes() & 0x400 != 0 {
                    return Err("unsafe".into());
                }
            }
            if (directory && info.is_dir()) || (!directory && info.is_file()) {
                Ok(true)
            } else {
                Err("unsafe".into())
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("permission".into()),
    }
}

fn checked_dir(root: &Path, dir: &Path) -> Result<(), String> {
    let relative = dir.strip_prefix(root).map_err(|_| "unsafe")?;
    let mut at = root.to_path_buf();
    let create = |path: &Path| -> Result<(), String> {
        if !validate_path(path, true)? {
            fs::create_dir(path).map_err(|_| "permission")?;
        }
        Ok(())
    };
    create(&at)?;
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return Err("unsafe".into());
        };
        at.push(name);
        create(&at)?;
    }
    Ok(())
}

fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    if !validate_path(path, false)? {
        return Err("missing".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| "permission")?
        .take(limit.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|_| "failed")?;
    if bytes.len() as u64 > limit {
        return Err("invalid".into());
    }
    Ok(bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("unsafe")?;
    if !parent.exists() {
        fs::create_dir_all(parent).map_err(|_| "permission")?;
    }
    validate_path(parent, true)?;
    validate_path(path, false)?;
    crate::sessions::atomic_write_file(path, bytes).map_err(|_| "permission".into())
}

fn fetch(url: &str, limit: usize) -> Result<Vec<u8>, String> {
    static CLIENT: LazyLock<Result<reqwest::Client, reqwest::Error>> = LazyLock::new(|| {
        crate::desktop_updater::ensure_tls_provider();
        reqwest::Client::builder()
            .user_agent(concat!("OMP-Desktop/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(18))
            .redirect(reqwest::redirect::Policy::none())
            .build()
    });
    let url = url::Url::parse(url).map_err(|_| "invalid")?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(
            url.host_str(),
            Some(
                "api.github.com"
                    | "raw.githubusercontent.com"
                    | "registry.modelcontextprotocol.io"
                    | "registry.npmjs.org"
                    | "pypi.org"
                    | "skills.omp.sh"
            )
        )
    {
        return Err("unsafe".into());
    }
    tauri::async_runtime::block_on(async {
        let mut response = CLIENT
            .as_ref()
            .map_err(|_| "network")?
            .get(url)
            .send()
            .await
            .map_err(|_| "network")?;
        if response.status().as_u16() == 404 {
            return Err("missing".into());
        }
        if !response.status().is_success()
            || response
                .content_length()
                .is_some_and(|len| len > limit as u64)
        {
            return Err("network".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
            if bytes.len() + chunk.len() > limit {
                return Err("invalid".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    })
}

fn inventory(
    ctx: &Context,
    scope: &str,
    kind: &str,
    out: &mut Response,
) -> Result<Vec<Item>, String> {
    let mut rows = Vec::new();
    ctx.root(scope)?;
    // A broken registry or older CLI must not hide independent installations.
    let mut collect = |category: &'static str, result: Result<Vec<Item>, String>| {
        match result {
            Ok(items) => rows.extend(items),
            Err(status) if kind.is_empty() => out.warnings.push(Warning {
                kind: category,
                scope: scope.into(),
                status,
            }),
            Err(status) => return Err(status),
        }
        Ok(())
    };
    if kind.is_empty() || kind == "mcp" {
        collect("mcp", mcp::list(ctx, scope))?;
    }
    if kind.is_empty() || kind == "skill" {
        collect("skill", skills::list(ctx, scope))?;
        collect("skill", native::skills(ctx, scope))?;
    }
    if kind.is_empty() || kind == "plugin" {
        collect("plugin", native::plugins(ctx, scope))?;
    }
    for item in &mut rows {
        if item.revision.is_empty() {
            item.revision = digest(&serde_json::to_vec(&item).map_err(|_| "failed")?);
        }
    }
    Ok(rows)
}

fn perform(ctx: &Context, req: &Request, item: Option<&Item>) -> Result<Item, String> {
    let source = item.map_or(req.source.as_str(), |i| i.source.as_str());
    match req.kind.as_str() {
        "skill" if source == "registry" => native::act(ctx, req, item),
        "plugin" => native::act(ctx, req, item),
        "skill" => skills::act(ctx, req, item),
        "mcp"
            if matches!(req.op.as_str(), "check" | "update")
                || (req.op == "install" && matches!(source, "npm" | "pypi")) =>
        {
            packages::act(ctx, req, item)
        }
        "mcp" => mcp::act(ctx, req, item),
        _ => Err("invalid".into()),
    }
}

fn execute(app: &AppHandle, mut req: Request) -> Result<Response, String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.try_lock().map_err(|_| "busy")?;
    if req.scope.is_empty() {
        req.scope = "user".into();
    }
    if req.name.len() > 512
        || req.name.chars().any(char::is_control)
        || req.value.len() > 128 * 1024
        || req.source.len() > 2048
        || req.version.len() > 256
    {
        return Err("invalid".into());
    }
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "unavailable")?
        .join("extensions");
    if req.op == "background" && !base.exists() {
        return Ok(Response::default());
    }
    let snapshot = settings::settings_snapshot(app, &app.state()).map_err(|_| "unavailable")?;
    execute_request(
        &req,
        &base,
        snapshot.provider_env.clone(),
        std::env::var_os(PROJECT_TRUST_ENV).as_deref(),
        |p| crate::registered_instruction_root(&snapshot, p, &crate::path_key(p)),
        |env, project, raw| {
            settings::resolve_extension_runtime(
                app,
                &snapshot,
                env,
                req.op == "list",
                |candidate| {
                    let pin_ctx = Context {
                        agent: PathBuf::new(),
                        agent_raw: PathBuf::new(),
                        #[cfg(test)]
                        runtime_version: String::new(),
                        #[cfg(not(test))]
                        runtime_pinned: false,
                        #[cfg(not(test))]
                        project_dotenv_blocked: false,
                        #[cfg(not(test))]
                        profile_dotenv_blocked: false,
                        project: project.map(Path::to_path_buf),
                        project_raw: raw.map(Path::to_path_buf),
                        data: base.clone(),
                        executable: candidate.into(),
                        env: env.clone(),
                    };
                    let path = runtime_contract::resolve_program(&pin_ctx, candidate)?;
                    #[cfg(windows)]
                    let path = crate::sessions::normalize_windows_verbatim_path(path);
                    path.to_str()
                        .map(str::to_owned)
                        .ok_or("lockContract".into())
                },
            )
            .map_err(|_| "unavailable".into())
        },
        (
            || app.state::<TerminalState>().has_live_terminals(),
            |ctx: &Context| mcp::start_contract(ctx, app.clone()),
        ),
    )
}

// Shared request entry point: resolution is injected so tests exercise the
// same admission, scope loop and adapters without a real profile or CLI.
fn execute_request<Start>(
    req: &Request,
    base: &Path,
    mut env: HashMap<String, String>,
    inherited_trust: Option<&OsStr>,
    resolve_project: impl FnOnce(&str) -> Result<PathBuf, String>,
    resolve_runtime: impl FnOnce(
        &HashMap<String, String>,
        Option<&Path>,
        Option<&Path>,
    ) -> Result<(String, String, PathBuf, bool), String>,
    host: (impl Fn() -> bool, Start),
) -> Result<Response, String>
where
    Start: FnMut(&Context) -> Option<(String, u64)>,
{
    let (has_terminals, mut start_contract) = host;
    preserve_project_distrust(&mut env, inherited_trust);
    normalize_path_env(&mut env)?;
    let untrusted = env.get(PROJECT_TRUST_ENV).is_some_and(|v| v == "1");
    let grouped = matches!(req.op.as_str(), "list" | "background" | "history");
    if untrusted && req.scope == "project" && !grouped {
        return Err("untrustedProject".into());
    }
    // A withdrawn project is not resolved/registered, even if its raw path
    // is missing. Keep only the selected spelling for launcher exclusions.
    let project_raw = req.project.as_deref().map(PathBuf::from);
    let project = if untrusted {
        None
    } else {
        req.project
            .as_deref()
            .map(resolve_project)
            .transpose()
            .map_err(|_| "missing")?
    };
    // Config-path resolution needs only these directory/profile/launcher keys;
    // alternate candidates never receive saved model/provider credentials.
    env.retain(|key, _| PATH_ENV.contains(&key.as_str()) || key == PROJECT_TRUST_ENV);
    let (executable, _runtime_version, agent_raw, _runtime_pinned) =
        resolve_runtime(&env, project.as_deref(), project_raw.as_deref())?;
    let agent = agent_raw.canonicalize().map_err(|_| "missing")?;
    let mut response = Response::default();
    if req.op == "list" && !_runtime_version.is_empty() {
        response.runtime_version = Some(_runtime_version.clone());
    }
    let scopes: &[&str] = if grouped && req.project.is_some() {
        &["user", "project"]
    } else {
        &[req.scope.as_str()]
    };
    for &scope in scopes {
        let mut ctx = Context {
            agent: agent.clone(),
            agent_raw: agent_raw.clone(),
            #[cfg(test)]
            runtime_version: _runtime_version.clone(),
            #[cfg(not(test))]
            runtime_pinned: _runtime_pinned,
            #[cfg(not(test))]
            project_dotenv_blocked: false,
            #[cfg(not(test))]
            profile_dotenv_blocked: false,
            project: project.clone(),
            project_raw: project_raw.clone(),
            data: base.to_path_buf(),
            executable: executable.clone(),
            env: env.clone(),
        };
        let root = match ctx.root(scope) {
            Ok(root) => root,
            Err(status)
                if scope == "project"
                    && (req.op == "list"
                        || (status == "untrustedProject"
                            && matches!(req.op.as_str(), "background" | "history"))) =>
            {
                if req.op == "list" {
                    install_capabilities(&ctx, scope, &mut response, Some(&status));
                }
                for kind in ["skill", "mcp", "plugin"] {
                    response.warnings.push(Warning {
                        kind,
                        scope: scope.into(),
                        status: status.clone(),
                    });
                }
                continue;
            }
            Err(status) => return Err(status),
        };
        #[cfg(not(test))]
        {
            ctx.profile_dotenv_blocked = mcp::profile_dotenv_ambiguous(&ctx);
        }
        #[cfg(not(test))]
        if scope == "project" {
            ctx.project_dotenv_blocked = mcp::project_dotenv_ambiguous(&ctx);
        }
        ctx.data.push(digest(root.as_os_str().as_encoded_bytes()));
        if req.op == "background" && !ctx.data.join("state.json").exists() {
            continue;
        }
        fs::create_dir_all(base).map_err(|_| "permission")?;
        checked_dir(base, &ctx.data)?;
        if req.op == "list"
            || req.kind == "mcp"
                && matches!(
                    req.op.as_str(),
                    "install"
                        | "configure"
                        | "enable"
                        | "disable"
                        | "remove"
                        | "update"
                        | "rollback"
                )
        {
            if let Some((authority, generation)) = start_contract(&ctx) {
                if req.op == "list" {
                    // A completion between scopes must still invalidate pending user rows.
                    // Never bind an earlier inventory to a different launcher.
                    match &response.capability_authority {
                        Some(first) if first != &authority => return Err("busy".into()),
                        Some(_) => (),
                        None => {
                            response.capability_authority = Some(authority);
                            response.capability_generation = Some(generation);
                        }
                    }
                }
            }
        }
        if req.op == "catalog" {
            response.items = if req.kind == "mcp" {
                mcp::catalog(&req.value)?
            } else {
                native::catalog(&ctx, req)?
            };
            return Ok(response);
        }
        let mut state = state::State::load(&ctx)?;
        state.handle(&ctx, scope, req, &mut response, &has_terminals)?;
        if req.op == "list" {
            install_capabilities(&ctx, scope, &mut response, None);
        }
    }
    response
        .history
        .sort_by_key(|event| std::cmp::Reverse(event.time));
    Ok(response)
}

#[tauri::command]
pub(crate) async fn extension_request(
    app: AppHandle,
    request: Request,
) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || execute(&app, request))
        .await
        .map_err(|_| "failed".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_distrust_cannot_be_overridden_by_saved_environment() {
        for (inherited, configured, expected) in [
            (Some("1"), Some("0"), true),
            (Some("1"), None, true),
            (Some("0"), Some("1"), true),
            (None, Some("1"), true),
            (None, Some("0"), false),
            (None, None, false),
        ] {
            let mut env = HashMap::from([("HOME".into(), "fixture".into())]);
            if let Some(value) = configured {
                env.insert(PROJECT_TRUST_ENV.into(), value.into());
            }
            preserve_project_distrust(&mut env, inherited.map(OsStr::new));
            assert_eq!(
                env.get(PROJECT_TRUST_ENV).map(String::as_str),
                expected.then_some("1")
            );
            assert_eq!(env.get("HOME").map(String::as_str), Some("fixture"));
        }
        if cfg!(windows) {
            let mut env = HashMap::from([
                (PROJECT_TRUST_ENV.into(), "0".into()),
                ("omp_untrusted_project".into(), "1".into()),
            ]);
            preserve_project_distrust(&mut env, None);
            assert_eq!(env, HashMap::from([(PROJECT_TRUST_ENV.into(), "1".into())]));
        }
    }

    #[test]
    fn grouped_list_does_not_consume_a_completion_between_scopes() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().canonicalize().unwrap();
        let agent = base.join("agent");
        let project = base.join("project");
        fs::create_dir_all(&agent).unwrap();
        fs::create_dir_all(project.join(".omp")).unwrap();
        let req = Request {
            op: "list".into(),
            project: Some(project.to_string_lossy().into_owned()),
            ..Default::default()
        };
        let list = |second: &str| {
            let mut snapshots = [("first", 0), (second, 1)].into_iter();
            execute_request(
                &req,
                &base.join("data"),
                HashMap::new(),
                None,
                |_| Ok(project.clone()),
                |_, _, _| Ok((String::new(), String::new(), agent.clone(), false)),
                (
                    || false,
                    |_: &Context| snapshots.next().map(|(id, n)| (id.into(), n)),
                ),
            )
        };
        let response = list("first").unwrap();
        for scope in ["user", "project"] {
            assert!(response
                .capabilities
                .iter()
                .any(|c| c.scope == scope && c.kind == "mcp"));
        }
        assert_eq!(response.capability_authority.as_deref(), Some("first"));
        assert_eq!(response.capability_generation, Some(0));
        assert_eq!(list("replacement").err().as_deref(), Some("busy"));
    }

    #[test]
    fn request_with_missing_untrusted_selection_preserves_user_scope() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap();
        let agent = home.join("custom/agent");
        let project = home.join("missing-project");
        let data = home.join("data");
        fs::create_dir_all(&agent).unwrap();
        let mcp_path = agent.join("mcp.json");
        let original =
            br#"{"mcpServers":{"demo":{"type":"http","url":"https://example.org/mcp"}}}"#;
        fs::write(&mcp_path, original).unwrap();
        let user_data = data.join(digest(
            agent.canonicalize().unwrap().as_os_str().as_encoded_bytes(),
        ));
        fs::create_dir_all(&user_data).unwrap();
        fs::write(
            user_data.join("state.json"),
            r#"{"entries":{},"history":[{"time":1,"op":"check","name":"demo","scope":"user","status":"ok"}]}"#,
        )
        .unwrap();
        let env = HashMap::from([
            ("HOME".into(), home.to_string_lossy().into_owned()),
            ("USERPROFILE".into(), home.to_string_lossy().into_owned()),
            (
                "PI_CODING_AGENT_DIR".into(),
                agent.to_string_lossy().into_owned(),
            ),
            ("XDG_DATA_HOME".into(), String::new()),
            ("OMP_PROFILE".into(), "default".into()),
            ("PI_PROFILE".into(), "default".into()),
            ("PI_CONFIG_DIR".into(), ".omp".into()),
            (PROJECT_TRUST_ENV.into(), "0".into()),
        ]);
        let request = |op: &str, scope: &str, revision: &str| Request {
            op: op.into(),
            kind: if op == "list" || op == "history" {
                String::new()
            } else {
                "mcp".into()
            },
            scope: scope.into(),
            name: "demo".into(),
            revision: revision.into(),
            project: Some(project.to_string_lossy().into_owned()),
            ..Default::default()
        };
        let run = |op: &Request| {
            execute_request(
                op,
                &data,
                env.clone(),
                Some(OsStr::new("1")),
                |_| panic!("untrusted selection must never be resolved"),
                |effective, _, _| {
                    assert_eq!(
                        effective.get(PROJECT_TRUST_ENV).map(String::as_str),
                        Some("1")
                    );
                    // No executable exists: this fixture uses only on-disk user data.
                    Ok((String::new(), "omp/19.8.15".into(), agent.clone(), false))
                },
                (|| false, |_: &Context| None),
            )
        };
        let list = run(&request("list", "user", "")).unwrap();
        assert_eq!(list.runtime_version.as_deref(), Some("omp/19.8.15"));
        let row = list.items.iter().find(|r| r.name == "demo").unwrap();
        assert_eq!(row.scope, "user");
        assert!(list.items.iter().all(|r| r.scope == "user"));
        assert_eq!(
            list.warnings
                .iter()
                .filter(|w| w.scope == "project" && w.status == "untrustedProject")
                .count(),
            3
        );
        assert_eq!(list.history.len(), 1);
        let history = run(&request("history", "user", "")).unwrap();
        assert_eq!(history.history.len(), 1);
        assert_eq!(
            history
                .warnings
                .iter()
                .filter(|w| w.status == "untrustedProject")
                .count(),
            3
        );
        let detail = run(&request("detail", "user", &row.revision)).unwrap();
        assert_eq!(detail.items.len(), 1);
        assert_eq!(detail.items[0].scope, "user");
        assert!(!detail.items[0].detail.is_empty());
        for op in ["detail", "probe", "disable", "install", "catalog"] {
            let result = execute_request(
                &request(op, "project", &row.revision),
                &data,
                env.clone(),
                Some(OsStr::new("1")),
                |_| panic!("project resolution was attempted"),
                |_, _, _| panic!("runtime/config path was resolved for a denied project action"),
                (|| false, |_: &Context| None),
            );
            assert_eq!(result.err().as_deref(), Some("untrustedProject"));
        }
        assert_eq!(fs::read(mcp_path).unwrap(), original.to_vec());
        assert!(!project.exists());
        assert_eq!(fs::read_dir(&data).unwrap().count(), 1);
    }

    #[test]
    fn explicit_distrust_blocks_project_inventory_and_operations_only() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().canonicalize().unwrap();
        let agent = base.join("agent");
        let project = base.join("project");
        fs::create_dir_all(&agent).unwrap();
        fs::create_dir_all(project.join(".omp")).unwrap();
        let file = project.join(".omp/mcp.json");
        let bytes = br#"{"mcpServers":{"demo":{"type":"http","url":"https://example.org/mcp"}}}"#;
        fs::write(&file, bytes).unwrap();
        let mut ctx = Context {
            agent: agent.clone(),
            agent_raw: agent.clone(),
            runtime_version: "omp/19.8.15".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: base.join("data"),
            executable: String::new(),
            env: HashMap::new(),
        };
        // Trusted baseline, using the same installed row.
        let row = mcp::list(&ctx, "project").unwrap().pop().unwrap();
        assert_eq!(row.name, "demo");
        ctx.env.insert(PROJECT_TRUST_ENV.into(), "1".into());
        assert_eq!(ctx.root("user").unwrap(), agent);
        assert!(ctx.cli_dir("user").is_ok());
        assert_eq!(ctx.root("project").unwrap_err(), "untrustedProject");
        assert_eq!(ctx.cli_dir("project").unwrap_err(), "untrustedProject");
        let mut out = Response::default();
        assert_eq!(
            inventory(&ctx, "project", "", &mut out).err().as_deref(),
            Some("untrustedProject")
        );
        assert!(out.items.is_empty());
        let req = Request {
            op: "disable".into(),
            kind: "mcp".into(),
            name: row.name.clone(),
            scope: "project".into(),
            revision: row.revision.clone(),
            ..Default::default()
        };
        assert_eq!(
            mcp::act(&ctx, &req, Some(&row)).err().as_deref(),
            Some("untrustedProject")
        );
        assert_eq!(fs::read(&file).unwrap(), bytes.to_vec());
        assert!(!ctx.data.exists());
        assert!(!project.join(".omp/mcp.json.lock").exists());
    }

    #[test]
    fn broken_project_registry_does_not_hide_skills_or_modify_user_files() {
        let temp = tempfile::tempdir().unwrap();
        let ctx = Context {
            agent: temp.path().join("agent"),
            agent_raw: temp.path().join("agent"),
            runtime_version: "omp/19.8.14".into(),
            project: Some(temp.path().join("project")),
            project_raw: Some(temp.path().join("project")),
            data: temp.path().join("data"),
            executable: String::new(),
            env: HashMap::new(),
        };
        let project = ctx.root("project").unwrap();
        for root in [&project, &ctx.agent] {
            let skill = root.join("skills/demo");
            fs::create_dir_all(&skill).unwrap();
            fs::write(
                skill.join("SKILL.md"),
                "---\nname: demo\ndescription: Example\n---\nHello",
            )
            .unwrap();
        }
        fs::write(project.join("mcp.json"), "{").unwrap();
        let mut state = state::State::load(&ctx).unwrap();
        let mut out = Response::default();
        let mut req = Request {
            op: "list".into(),
            scope: "project".into(),
            ..Default::default()
        };
        state
            .handle(&ctx, "project", &req, &mut out, || false)
            .unwrap();
        assert_eq!(out.warnings[0].kind, "mcp");
        let row = out.items.pop().unwrap();
        assert_eq!(row.name, "demo");
        req.kind = row.kind;
        req.name = row.name;
        req.revision = row.revision;
        req.op = "disable".into();
        state
            .handle(&ctx, "project", &req, &mut out, || false)
            .unwrap();
        assert!(project.join("skills-disabled/demo/SKILL.md").is_file());
        assert!(ctx.agent.join("skills/demo/SKILL.md").is_file());
        let mut reloaded = state::State::load(&ctx).unwrap();
        assert_eq!(
            reloaded.handle(&ctx, "project", &req, &mut out, || false),
            Err("conflict".into())
        );
        assert_eq!(fs::read_to_string(project.join("mcp.json")).unwrap(), "{");
    }
}
