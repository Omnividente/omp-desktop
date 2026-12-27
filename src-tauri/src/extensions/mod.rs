//! Desktop owns update preferences, not OMP's plugin or skill registries.
mod mcp;
mod native;
mod packages;
mod skills;
mod state;

use crate::{omp_command, settings, terminal::TerminalState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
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

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    warnings: Vec<Warning>,
    items: Vec<Item>,
    history: Vec<state::Event>,
    checked_at: u64,
}

pub(super) struct Context {
    pub agent: PathBuf,
    pub agent_raw: PathBuf,
    pub runtime_version: String,
    pub project: Option<PathBuf>,
    pub project_raw: Option<PathBuf>,
    pub data: PathBuf,
    pub executable: String,
    pub env: HashMap<String, String>,
}

impl Context {
    pub fn root(&self, scope: &str) -> Result<PathBuf, String> {
        match scope {
            "user" => Ok(self.agent.clone()),
            "project" => {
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
            "project" => Ok(self.project.as_ref().ok_or("missing")?),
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
    let runtime = settings::resolve_omp(app, &snapshot);
    let runtime_version = runtime.version.clone().ok_or("unavailable")?;
    let project = req
        .project
        .as_deref()
        .map(|p| crate::registered_instruction_root(&snapshot, p, &crate::path_key(p)))
        .transpose()
        .map_err(|_| "missing")?;
    // Keep the registered request spelling for exact OMP lock identity;
    // project itself remains the verified canonical directory.
    let project_raw = req.project.as_deref().map(PathBuf::from);
    let mut env = snapshot.provider_env;
    let agent_raw = omp_command::resolve_omp_agent_directory(&runtime.executable, &env)
        .map_err(|_| "unavailable")?;
    let agent = agent_raw.canonicalize().map_err(|_| "missing")?;
    // Do not explicitly copy Desktop's saved provider credentials into
    // package commands. Keep directory/profile keys used by the same OMP
    // resolver above; dropping them would select a different plugin registry.
    // The child process still inherits its launcher environment.
    env.retain(|key, _| {
        matches!(
            key.as_str(),
            "PI_CODING_AGENT_DIR"
                | "OMP_AGENT_DIR"
                | "PI_CONFIG_DIR"
                | "OMP_PROFILE"
                | "PI_PROFILE"
                | "HOME"
                | "USERPROFILE"
                | "XDG_DATA_HOME"
                | "XDG_STATE_HOME"
                | "XDG_CACHE_HOME"
                | "PATH"
        )
    });
    let mut response = Response::default();
    let scopes: &[&str] =
        if matches!(req.op.as_str(), "list" | "background" | "history") && project.is_some() {
            &["user", "project"]
        } else {
            &[req.scope.as_str()]
        };
    for &scope in scopes {
        let mut ctx = Context {
            agent: agent.clone(),
            agent_raw: agent_raw.clone(),
            runtime_version: runtime_version.clone(),
            project: project.clone(),
            project_raw: project_raw.clone(),
            data: base.clone(),
            executable: runtime.executable.clone(),
            env: env.clone(),
        };
        let root = match ctx.root(scope) {
            Ok(root) => root,
            Err(status) if scope == "project" && req.op == "list" => {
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
        ctx.data.push(digest(root.as_os_str().as_encoded_bytes()));
        if req.op == "background" && !ctx.data.join("state.json").exists() {
            continue;
        }
        fs::create_dir_all(&base).map_err(|_| "permission")?;
        checked_dir(&base, &ctx.data)?;
        if req.op == "catalog" {
            response.items = if req.kind == "mcp" {
                mcp::catalog(&req.value)?
            } else {
                native::catalog(&ctx, &req)?
            };
            return Ok(response);
        }
        let mut state = state::State::load(&ctx)?;
        let has_terminals = || app.state::<TerminalState>().has_live_terminals();
        state.handle(&ctx, scope, &req, &mut response, has_terminals)?;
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
