//! Package discovery is offline. Only explicit mutations run a package manager, in a
//! fresh directory. The old launcher stays usable until the MCP config is committed.
use super::{
    checked_dir, fetch, mcp, read_limited, safe_name, write_atomic, Context, Item, Request,
};
use crate::omp_command::run_extension_command;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    env, fs,
    path::{Component, Path, PathBuf},
    process::Command,
};

const STORE: &str = "mcp-packages";
const LIMIT: u64 = 512 * 1024;

#[derive(Serialize, Deserialize)]
struct Package {
    source: String,
    id: String,
    version: String,
    // Name of the selected console script / npm bin, if known.
    bin: String,
    module: String,
    // For a direct Node invocation, retain the script relative to the package.
    script: PathBuf,
}

impl Package {
    fn new(source: &str, id: &str, version: &str) -> Option<Self> {
        let part = |s: &str| safe_name(s) && s.as_bytes()[0].is_ascii_alphanumeric();
        let valid = match source {
            "npm" => {
                part(id)
                    || id
                        .strip_prefix('@')
                        .and_then(|s| s.split_once('/'))
                        .is_some_and(|(a, b)| part(a) && part(b))
            }
            "pypi" => part(id) && id.as_bytes().last()?.is_ascii_alphanumeric(),
            _ => false,
        };
        if !valid || (!version.is_empty() && !exact(source, version)) {
            return None;
        }
        Some(Self {
            source: source.into(),
            id: id.into(),
            version: version.into(),
            bin: String::new(),
            module: String::new(),
            script: PathBuf::new(),
        })
    }

    fn resolve(&self, target: &str) -> Result<String, String> {
        if !target.is_empty() && !exact(&self.source, target) {
            return Err("invalid".into());
        }
        let npm = self.source == "npm";
        let url = if npm {
            let tag = if target.is_empty() { "latest" } else { target };
            format!(
                "https://registry.npmjs.org/{}/{tag}",
                self.id.replace('/', "%2f")
            )
        } else if target.is_empty() {
            format!("https://pypi.org/pypi/{}/json", self.id)
        } else {
            format!("https://pypi.org/pypi/{}/{target}/json", self.id)
        };
        let doc: Value =
            serde_json::from_slice(&fetch(&url, 8 * 1024 * 1024)?).map_err(|_| "invalid")?;
        let info = if npm { &doc } else { &doc["info"] };
        let name = info["name"].as_str().ok_or("invalid")?;
        let version = info["version"].as_str().ok_or("invalid")?;
        if !(if npm {
            name == self.id
        } else {
            normalize(name) == normalize(&self.id)
        }) || !exact(&self.source, version)
            || (!target.is_empty() && target != version)
        {
            return Err("invalid".into());
        }
        Ok(version.into())
    }
}

fn exact(source: &str, v: &str) -> bool {
    if v.len() > 96 {
        return false;
    }
    if source == "npm" {
        return semver::Version::parse(v).is_ok();
    }
    // Canonical public PEP 440 versions. The release endpoint also has to agree.
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let mut rest = v;
    if let Some((epoch, value)) = rest.split_once('!') {
        if !digits(epoch) {
            return false;
        }
        rest = value;
    }
    for suffix in [".dev", ".post", "rc", "a", "b"] {
        if let Some((value, n)) = rest.split_once(suffix) {
            if !digits(n) {
                return false;
            }
            rest = value;
        }
    }
    rest.split('.').all(digits)
}

fn normalize(name: &str) -> String {
    name.split(['.', '-', '_'])
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .to_ascii_lowercase()
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    owner: String,
    package: Package,
    command: String,
    prefix: Vec<String>,
}

fn receipt(ctx: &Context, v: &Value) -> Option<Receipt> {
    let command = v["command"].as_str()?;
    let args = v["args"].as_array()?;
    let root = ctx.data.join(STORE);
    let entry = [Some(command), v["args"][0].as_str()]
        .into_iter()
        .flatten()
        .find_map(|s| Path::new(s).strip_prefix(&root).ok())?;
    let Component::Normal(folder) = entry.components().next()? else {
        return None;
    };
    let dir = root.join(folder);
    if !super::validate_path(&root, true).ok()? || !super::validate_path(&dir, true).ok()? {
        return None;
    }
    let rec = read_receipt(&dir)?;
    if rec.command != command
        || rec.prefix.len() > args.len()
        || !rec
            .prefix
            .iter()
            .zip(args)
            .all(|(p, a)| a.as_str() == Some(p.as_str()))
    {
        return None;
    }
    Some(rec)
}

fn read_receipt(dir: &Path) -> Option<Receipt> {
    let rec: Receipt =
        serde_json::from_slice(&read_limited(&dir.join("receipt.json"), 32768).ok()?).ok()?;
    let command = &rec.command;
    let pkg = &rec.package;
    Package::new(&pkg.source, &pkg.id, &pkg.version)?;
    let bound = if pkg.source == "npm" {
        rec.prefix.len() == 1
            && Path::new(&rec.prefix[0])
                == dir.join("app/node_modules").join(&pkg.id).join(&pkg.script)
    } else if pkg.module.is_empty() {
        rec.prefix.is_empty() && Path::new(command).starts_with(dir.join("venv"))
    } else {
        rec.prefix == ["-I", "-m", pkg.module.as_str()]
            && Path::new(command).starts_with(dir.join("venv"))
    };
    bound.then_some(rec)
}

// A configured launcher is not the lifetime of an MCP server. An already
// running session (including an external OMP process) may still import files
// from any older release. Once a switch is attempted, retain the verified
// directory even on an uncertain error: an on-disk config could already refer
// to it. Only a staging failure before this point is cleaned by TempDir.
fn commit_release<T>(
    release: tempfile::TempDir,
    switch: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _ = release.keep();
    switch()
}

pub(super) fn managed(ctx: &Context, v: &Value) -> bool {
    receipt(ctx, v).is_some()
}

fn paths(ctx: &Context) -> Vec<PathBuf> {
    let path = ctx
        .env
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
        .map(|(_, v)| v.into())
        .or_else(|| env::var_os("PATH"))
        .unwrap_or_default();
    env::split_paths(&path)
        .filter(|p| {
            local(p)
                && !ctx
                    .project
                    .as_ref()
                    .is_some_and(|root| under_project(p, root))
                && !ctx
                    .project_raw
                    .as_ref()
                    .is_some_and(|root| under_project(p, root))
                // With untrusted selection, the raw path is an exclude-only
                // boundary; exclude aliases before offline package discovery too.
                && (ctx.project.is_some()
                    || ctx.project_raw.is_none()
                    || trusted_path(ctx, p).is_some())
        })
        .collect()
}

fn local(path: &Path) -> bool {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        // canonicalize returns verbatim drive paths on Windows. Reject
        // network shares and device namespaces, not the local drive prefix.
        matches!(
            path.components().next(),
            Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        )
    }
    #[cfg(not(windows))]
    {
        !path.to_string_lossy().starts_with("//")
    }
}

fn under_project(path: &Path, project: &Path) -> bool {
    if path.starts_with(project) {
        return true;
    }
    #[cfg(windows)]
    {
        // Include ordinary/verbatim spellings of the raw exclude-only
        // directory as well as case-insensitive canonical components.
        let path = crate::sessions::normalize_windows_verbatim_path(path.to_path_buf());
        let project = crate::sessions::normalize_windows_verbatim_path(project.to_path_buf());
        let mut path = path.components();
        project.components().all(|component| {
            path.next().is_some_and(|other| {
                component.as_os_str().to_string_lossy().to_lowercase()
                    == other.as_os_str().to_string_lossy().to_lowercase()
            })
        })
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn trusted_path(ctx: &Context, path: &Path) -> Option<PathBuf> {
    if !local(path) {
        return None;
    }
    let project = if let Some(original) = ctx.project.as_deref().or(ctx.project_raw.as_deref()) {
        // Do not access a network/nonlocal project or execute an external
        // launcher if the selected project's alias boundary cannot be proved.
        if !local(original)
            || under_project(path, original)
            || ctx
                .project_raw
                .as_deref()
                .is_some_and(|raw| under_project(path, raw))
        {
            return None;
        }
        let project = fs::canonicalize(original).ok()?;
        if !local(&project) || under_project(path, &project) {
            return None;
        }
        Some(project)
    } else {
        None
    };
    let canonical = fs::canonicalize(path).ok()?;
    if !local(&canonical)
        || project
            .as_ref()
            .is_some_and(|project| under_project(&canonical, project))
    {
        return None;
    }
    Some(canonical)
}

pub(super) fn trusted_search_paths(ctx: &Context) -> Vec<PathBuf> {
    paths(ctx)
        .into_iter()
        .filter_map(|path| trusted_path(ctx, &path).filter(|p| p.is_dir()))
        .collect()
}

pub(super) fn trusted_file(ctx: &Context, path: &Path) -> bool {
    trusted_path(ctx, path).is_some_and(|p| p.is_file())
}

// Only the receipt-bound prefix is launcher metadata. Additional arguments
// are opaque and could contain a destination and credentials.
pub(super) fn managed_prefix_only(ctx: &Context, config: &Value) -> bool {
    receipt(ctx, config).is_some_and(|rec| {
        config["args"]
            .as_array()
            .is_some_and(|args| args.len() == rec.prefix.len())
    })
}

pub(super) fn managed_probe_launcher(ctx: &Context, config: &Value) -> bool {
    let Some(rec) = receipt(ctx, config) else {
        return false;
    };
    trusted_file(ctx, Path::new(&rec.command))
        && (rec.package.source != "npm"
            || rec
                .prefix
                .first()
                .is_some_and(|p| trusted_file(ctx, Path::new(p))))
}

fn binary(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    let file = format!("{name}{}", env::consts::EXE_SUFFIX);
    dirs.iter().map(|p| p.join(&file)).find(|p| p.is_file())
}

fn manifest(path: &Path) -> Option<Value> {
    serde_json::from_slice(&read_limited(&path.join("package.json"), LIMIT).ok()?).ok()
}

fn node_package(path: &Path) -> Option<Package> {
    if !local(path) || !path.is_file() {
        return None;
    }
    for dir in path.ancestors().skip(1).take(16) {
        let parent = dir.parent()?;
        let root = if parent.file_name()?.to_str()?.starts_with('@') {
            parent.parent()?
        } else {
            parent
        };
        if root.file_name()?.to_str()? != "node_modules" {
            continue;
        }
        let info = manifest(dir)?;
        let id = dir.strip_prefix(root).ok()?.to_str()?.replace('\\', "/");
        if info["name"] != id {
            return None;
        }
        let mut pkg = Package::new("npm", &id, info["version"].as_str()?)?;
        pkg.script = path.strip_prefix(dir).ok()?.into();
        if let Some(bins) = info["bin"].as_object() {
            if let Some((name, _)) = bins
                .iter()
                .find(|(_, s)| s.as_str().is_some_and(|s| dir.join(s) == path))
            {
                pkg.bin = name.clone();
            }
        }
        return Some(pkg);
    }
    None
}

fn sites(prefix: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![
        prefix.join("Lib/site-packages"),
        prefix.join("site-packages"),
    ];
    for base in [prefix.join("lib"), prefix.join("lib64")] {
        for entry in fs::read_dir(base).into_iter().flatten().take(256).flatten() {
            if entry.file_name().to_string_lossy().starts_with("python3") {
                dirs.push(entry.path().join("site-packages"));
                dirs.push(entry.path().join("dist-packages"));
            }
        }
    }
    dirs
}

fn text(path: &Path) -> Option<String> {
    String::from_utf8(read_limited(path, LIMIT).ok()?).ok()
}

fn scripts(dir: &Path) -> Vec<String> {
    let mut section = false;
    let mut result = Vec::new();
    if let Some(file) = text(&dir.join("entry_points.txt")) {
        for line in file.lines().map(str::trim) {
            if line.starts_with('[') {
                section = line == "[console_scripts]";
            } else if section {
                if let Some((name, _)) = line.split_once('=') {
                    if safe_name(name.trim()) {
                        result.push(name.trim().into())
                    }
                }
            }
        }
    }
    result
}

fn metadata(dir: &Path) -> Option<Package> {
    let file = text(&dir.join("METADATA"))?;
    let field = |key: &str| {
        file.lines()
            .take_while(|line| !line.is_empty())
            .find_map(|line| line.strip_prefix(key))
    };
    Package::new("pypi", field("Name: ")?, field("Version: ")?)
}

fn python_package(prefix: &Path, bin: &str, module: &str, id: &str) -> Option<Package> {
    let module_path = module.replace('.', "/");
    for site in sites(prefix) {
        for entry in fs::read_dir(site)
            .into_iter()
            .flatten()
            .take(4096)
            .flatten()
        {
            let name = entry.file_name();
            let Some(name) = name.to_str().and_then(|s| s.strip_suffix(".dist-info")) else {
                continue;
            };
            let dir = entry.path();
            if !id.is_empty()
                && !name
                    .rsplit_once('-')
                    .is_some_and(|(n, _)| normalize(n) == normalize(id))
            {
                continue;
            }
            if !module.is_empty() {
                // A matching distribution or namespace alone cannot run `python -m`.
                let record = text(&dir.join("RECORD"));
                let runnable = record.is_some_and(|files| {
                    files.lines().any(|line| {
                        let Some((path, _)) = line.split_once(',') else {
                            return false;
                        };
                        matches!(
                            path.strip_prefix(&module_path),
                            Some(".py" | "/__main__.py")
                        ) && dir.parent().is_some_and(|site| site.join(path).is_file())
                    })
                });
                if !runnable {
                    continue;
                }
            } else if id.is_empty() && !scripts(&dir).iter().any(|s| s == bin) {
                continue;
            }
            let mut pkg = metadata(&dir)?;
            if !id.is_empty() && normalize(&pkg.id) != normalize(id) {
                return None;
            }
            pkg.module = module.into();
            if module.is_empty() {
                let names = scripts(&dir);
                pkg.bin = select(&names, bin, &pkg.id)?.into();
            }
            return Some(pkg);
        }
    }
    None
}

fn select<'a>(names: &'a [String], bin: &str, id: &str) -> Option<&'a str> {
    if !bin.is_empty() {
        return names.iter().find(|s| s.as_str() == bin).map(String::as_str);
    }
    if let [only] = names {
        return Some(only);
    }
    let short = id.rsplit('/').next()?;
    names
        .iter()
        .find(|s| s.as_str() == short)
        .map(String::as_str)
}

// Number of launcher arguments to replace; all subsequent values remain opaque.
fn discover(ctx: &Context, v: &Value) -> Option<(Package, usize, bool)> {
    if let Some(rec) = receipt(ctx, v) {
        return Some((rec.package, rec.prefix.len(), false));
    }
    if let Some((source, id, version)) = mcp::package(v) {
        let skip = 1 + usize::from(matches!(v["args"][0].as_str(), Some("-y" | "--yes")));
        return Some((
            Package::new(source, id, if version == "latest" { "" } else { version })?,
            skip,
            false,
        ));
    }
    let command = v["command"].as_str()?;
    let path = Path::new(command);
    let name = path.file_name()?.to_str()?;
    let name = name
        .strip_suffix(".exe")
        .or_else(|| name.strip_suffix(".cmd"))
        .unwrap_or(name);
    if !safe_name(name) || !(local(path) || path.components().count() == 1) {
        return None;
    }
    let arg = |i: usize| v["args"][i].as_str();
    if matches!(name, "node" | "nodejs") {
        return Some((node_package(Path::new(arg(0)?))?, 1, true));
    }
    if matches!(name, "uvx" | "npx" | "bunx") {
        let uv = name == "uvx";
        let i = usize::from(!uv && matches!(arg(0), Some("--yes" | "-y")));
        let explicit = if uv {
            arg(i) == Some("--from")
        } else {
            matches!(arg(i), Some("-p" | "--package"))
        };
        let launcher = json!({"command":name,"args":[arg(i+usize::from(explicit))?]});
        let (source, id, version) = mcp::package(&launcher)?;
        let mut pkg = Package::new(source, id, if version == "latest" { "" } else { version })?;
        if explicit {
            pkg.bin = arg(i + 2)?.into();
            if !safe_name(&pkg.bin) {
                return None;
            }
        }
        return Some((pkg, i + if explicit { 3 } else { 1 }, true));
    }
    let exe = if local(path) {
        path.to_path_buf()
    } else {
        let dirs = paths(ctx);
        let exe = binary(&dirs, name);
        #[cfg(windows)]
        let exe = exe.or_else(|| {
            dirs.iter()
                .map(|p| p.join(format!("{name}.cmd")))
                .find(|p| p.is_file())
        });
        exe?
    };
    #[cfg(windows)]
    if exe.extension().is_some_and(|x| x == "cmd") {
        let shim = text(&exe)?.replace('\\', "/");
        let target = shim.split_once("/node_modules/")?.1.split('"').next()?;
        return Some((
            node_package(&exe.parent()?.join("node_modules").join(target))?,
            0,
            true,
        ));
    }
    let python = name == "python" || name == "python3" || name.starts_with("python3.");
    let mut real = exe.clone();
    if !python {
        if let Ok(target) = fs::canonicalize(&exe) {
            real = target;
        }
        if let Some(pkg) = node_package(&real) {
            return Some((pkg, 0, true));
        }
    }
    let parent = real.parent()?;
    let prefix = if parent
        .file_name()?
        .to_str()?
        .eq_ignore_ascii_case("scripts")
        || parent.ends_with("bin")
    {
        parent.parent()?
    } else {
        parent
    };
    let module = if python {
        if arg(0)? != "-m" || !arg(1)?.split('.').all(safe_name) {
            return None;
        }
        arg(1)?
    } else {
        ""
    };
    Some((
        python_package(prefix, name, module, "")?,
        if python { 2 } else { 0 },
        true,
    ))
}

pub(super) fn enrich(ctx: &Context, item: &mut Item, config: &Value) {
    let Some((pkg, _, unmanaged)) = discover(ctx, config) else {
        return;
    };
    item.source = pkg.source;
    item.description = pkg.id;
    item.version = pkg.version;
    if unmanaged {
        item.issue = "unmanaged".into()
    }
    for action in ["check", "update"] {
        if (action == "check" || item.issue.is_empty() || unmanaged)
            && !item.actions.iter().any(|a| a == action)
        {
            item.actions.push(action.into())
        }
    }
}

struct Installer<'a> {
    owner: &'a str,
    root: &'a Path,
    home: &'a Path,
    dirs: Vec<PathBuf>,
    ctx: &'a Context,
}

impl Installer<'_> {
    fn binary(&self, name: &str) -> Option<PathBuf> {
        let file = format!("{name}{}", env::consts::EXE_SUFFIX);
        self.dirs
            .iter()
            .map(|p| p.join(&file))
            .find(|p| trusted_file(self.ctx, p))
    }

    fn command(&self, exe: &Path) -> Result<Command, String> {
        if !trusted_file(self.ctx, exe) {
            return Err("unsafe".into());
        }
        let mut cmd = Command::new(exe);
        cmd.env_clear()
            .current_dir(self.home)
            .env("PATH", env::join_paths(&self.dirs).map_err(|_| "unsafe")?)
            .env("HOME", self.home)
            .env("USERPROFILE", self.home)
            .env("TMPDIR", self.home)
            .env("TEMP", self.home)
            .env("TMP", self.home);
        #[cfg(windows)]
        for k in ["SystemRoot", "WINDIR", "PATHEXT"] {
            if let Some(value) = env::var_os(k) {
                cmd.env(k, value);
            }
        }
        Ok(cmd)
    }

    fn npm(&self, mut package: Package) -> Result<Receipt, String> {
        let node = self.binary("node").ok_or("missing")?;
        #[cfg(windows)]
        let mut cmd = {
            // No cmd.exe or .cmd expansion, including when a prefix contains spaces.
            let cli = self
                .dirs
                .iter()
                .map(|p| p.join("node_modules/npm/bin/npm-cli.js"))
                .find(|p| trusted_file(self.ctx, p))
                .ok_or("missing")?;
            let mut cmd = self.command(&node)?;
            cmd.arg(cli);
            cmd
        };
        #[cfg(not(windows))]
        let mut cmd = self.command(&self.binary("npm").ok_or("missing")?)?;
        let prefix = self.root.join("app");
        fs::create_dir(&prefix).map_err(|_| "permission")?;
        cmd.env("NPM_CONFIG_USERCONFIG", self.home.join("user.npmrc"))
            .env("NPM_CONFIG_GLOBALCONFIG", self.home.join("global.npmrc"))
            .env("NPM_CONFIG_CACHE", self.home.join("cache"))
            .env("NPM_CONFIG_GIT", self.home.join("no-git"))
            .args([
                "install",
                "--ignore-scripts",
                "--no-audit",
                "--no-fund",
                "--no-save",
                "--no-package-lock",
                "--registry=https://registry.npmjs.org/",
                "--prefix",
            ])
            .arg(&prefix)
            .arg(format!("{}@{}", package.id, package.version));
        run_extension_command(cmd, true)?;
        let dir = prefix.join("node_modules").join(&package.id);
        let info = manifest(&dir).ok_or("failed")?;
        if info["name"] != package.id || info["version"] != package.version {
            return Err("conflict".into());
        }
        let script = if package.bin.is_empty() && !package.script.as_os_str().is_empty() {
            package.script.clone()
        } else if let Some(s) = info["bin"].as_str() {
            if !package.bin.is_empty()
                && package.id.rsplit('/').next() != Some(package.bin.as_str())
            {
                return Err("unsupported".into());
            }
            PathBuf::from(s)
        } else {
            let bins = info["bin"].as_object().ok_or("unsupported")?;
            let names: Vec<_> = bins.keys().cloned().collect();
            package.bin = select(&names, &package.bin, &package.id)
                .ok_or("unsupported")?
                .into();
            PathBuf::from(bins[&package.bin].as_str().ok_or("unsupported")?)
        };
        if !script
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
        {
            return Err("unsafe".into());
        }
        let entry = dir.join(&script);
        if !super::validate_path(&entry, false)?
            || !fs::canonicalize(&entry)
                .map_err(|_| "missing")?
                .starts_with(fs::canonicalize(&dir).map_err(|_| "missing")?)
        {
            return Err("unsafe".into());
        }
        package.script = script;
        Ok(Receipt {
            owner: self.owner.into(),
            package,
            command: node.to_str().ok_or("invalid")?.into(),
            prefix: vec![entry.to_str().ok_or("invalid")?.into()],
        })
    }

    fn python(&self, package: Package) -> Result<Receipt, String> {
        let venv = self.root.join("venv");
        let bin = venv.join(if cfg!(windows) { "Scripts" } else { "bin" });
        let python = bin.join(format!("python{}", env::consts::EXE_SUFFIX));
        let mut install = if let Some(uv) = self.binary("uv") {
            let mut create = self.command(&uv)?;
            create
                .args(["venv", "--no-config", "--no-python-downloads", "--no-cache"])
                .arg(&venv);
            run_extension_command(create, true)?;
            let mut cmd = self.command(&uv)?;
            cmd.args([
                "pip",
                "install",
                "--no-config",
                "--no-python-downloads",
                "--no-cache",
                "--python",
            ])
            .arg(&python);
            cmd
        } else {
            let base = self
                .binary("python3")
                .or_else(|| self.binary("python"))
                .ok_or("missing")?;
            let mut create = self.command(&base)?;
            create.args(["-I", "-m", "venv"]).arg(&venv);
            run_extension_command(create, true)?;
            let mut cmd = self.command(&python)?;
            cmd.env(
                "PIP_CONFIG_FILE",
                if cfg!(windows) { "nul" } else { "/dev/null" },
            )
            .args([
                "-I",
                "-m",
                "pip",
                "--isolated",
                "--disable-pip-version-check",
                "--no-input",
                "--no-cache-dir",
                "install",
            ]);
            cmd
        };
        install
            .args([
                "--only-binary=:all:",
                "--index-url=https://pypi.org/simple/",
            ])
            .arg(format!("{}=={}", package.id, package.version));
        run_extension_command(install, true)?;
        let installed = python_package(&venv, &package.bin, &package.module, &package.id)
            .ok_or("unsupported")?;
        if installed.version != package.version {
            return Err("conflict".into());
        }
        let (entry, prefix) = if installed.module.is_empty() {
            (
                bin.join(format!("{}{}", installed.bin, env::consts::EXE_SUFFIX)),
                Vec::new(),
            )
        } else {
            (
                python,
                vec!["-I".into(), "-m".into(), installed.module.clone()],
            )
        };
        if !entry.is_file() {
            return Err("missing".into());
        }
        Ok(Receipt {
            owner: self.owner.into(),
            package: installed,
            command: entry.to_str().ok_or("invalid")?.into(),
            prefix,
        })
    }
}

fn switch_launcher(config: &mut Value, skip: usize, rec: &Receipt) -> Result<(), String> {
    if config.get("args").is_none() {
        config["args"] = json!([])
    }
    let args = config["args"].as_array_mut().ok_or("invalid")?;
    if skip > args.len() || !args.iter().all(Value::is_string) {
        return Err("invalid".into());
    }
    args.splice(..skip, rec.prefix.iter().cloned().map(Value::String));
    config["command"] = Value::String(rec.command.clone());
    Ok(())
}

pub(super) fn act(ctx: &Context, r: &Request, item: Option<&Item>) -> Result<Item, String> {
    let (mut pkg, mut config, skip) = match r.op.as_str() {
        "install" => {
            if item.is_some() {
                return Err("conflict".into());
            }
            mcp::check_installable(ctx, &r.scope, &r.name).map_err(mcp::install_preflight_error)?;
            (
                Package::new(&r.source, &r.value, "").ok_or("invalid")?,
                json!({}),
                0,
            )
        }
        "check" | "update" => {
            let old = item.ok_or("missing")?;
            let config = mcp::raw_checked(ctx, old)?;
            let (pkg, skip, _) = discover(ctx, &config).ok_or("unsupported")?;
            if pkg.id != old.description || pkg.source != old.source || pkg.version != old.version {
                return Err("modified".into());
            }
            if r.op == "check" {
                let mut out = old.clone();
                out.latest = pkg.resolve("")?;
                return Ok(out);
            }
            if !old.actions.iter().any(|a| a == "update") {
                return Err("unsupported".into());
            }
            (pkg, config, skip)
        }
        _ => return Err("unsupported".into()),
    };
    // Validate the request and perform read-only checks before acquiring any
    // sidecar or creating any staging data. The check branch already returned.
    let preflight = mcp::preflight_write(ctx, &r.scope);
    if r.op == "install" {
        preflight.map_err(mcp::install_preflight_error)?;
    } else {
        preflight?;
    }
    pkg.version = pkg.resolve(&r.version)?;
    let store = ctx.data.join(STORE);
    checked_dir(&ctx.data, &store)?;
    // Never rename a venv: console script launchers contain absolute interpreter paths.
    let release = tempfile::Builder::new()
        .prefix(&format!("{}-{}-", pkg.source, pkg.version))
        .tempdir_in(&store)
        .map_err(|_| "permission")?;
    let home = tempfile::tempdir_in(&store).map_err(|_| "permission")?;
    let owner = super::digest(
        format!("{}\0{}\0{}", r.scope, ctx.root(&r.scope)?.display(), r.name).as_bytes(),
    );
    let installer = Installer {
        owner: &owner,
        root: release.path(),
        home: home.path(),
        dirs: trusted_search_paths(ctx),
        ctx,
    };
    let receipt = if pkg.source == "npm" {
        installer.npm(pkg)?
    } else {
        installer.python(pkg)?
    };
    switch_launcher(&mut config, skip, &receipt)?;
    write_atomic(
        &release.path().join("receipt.json"),
        &serde_json::to_vec(&receipt).map_err(|_| "invalid")?,
    )?;
    if !managed(ctx, &config) {
        return Err("unsafe".into());
    }
    commit_release(release, || mcp::switch(ctx, r, item, config))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn package_inputs_are_not_specs_or_options() {
        for id in [
            "--prefix",
            "a@latest",
            "@org/../name",
            "file:foo",
            "../local",
            "git+ssh://host/repo",
        ] {
            assert!(Package::new("npm", id, "").is_none())
        }
        assert!(Package::new("pypi", "my-tool", "1.0rc1.post2").is_some());
        for v in ["1.*", "1.0 ; python_version", "1+path", "1.0@host", "1..1"] {
            assert!(!exact("pypi", v))
        }
    }

    #[test]
    fn direct_node_launcher_preserves_opaque_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("node_modules/@org/server");
        fs::create_dir_all(dir.join("dist")).unwrap();
        fs::write(
            dir.join("package.json"),
            r#"{"name":"@org/server","version":"1.0.0","bin":{"serve":"./dist/index.js"}}"#,
        )
        .unwrap();
        let entry = dir.join("dist/index.js");
        fs::write(&entry, "not executable").unwrap();
        let pkg = node_package(&entry).unwrap();
        assert_eq!(pkg.bin, "serve");
        let mut config = json!({"command":"node","args":[entry,"--key","$TOKEN"],"env":{"A":"value"},"enabled":false});
        let rec = Receipt {
            owner: "test".into(),
            package: pkg,
            command: "node".into(),
            prefix: vec!["new.js".into()],
        };
        switch_launcher(&mut config, 1, &rec).unwrap();
        assert_eq!(
            config,
            json!({"command":"node","args":["new.js","--key","$TOKEN"],"env":{"A":"value"},"enabled":false})
        );
    }

    #[test]
    fn successful_switches_do_not_remove_any_installed_release() {
        let store = tempfile::tempdir().unwrap();
        let mut current = None;
        let mut previous = None;
        let mut releases = Vec::new();
        for version in ["1.0", "2.0", "3.0"] {
            let release = tempfile::Builder::new()
                .prefix(version)
                .tempdir_in(store.path())
                .unwrap();
            let root = release.path().to_path_buf();
            fs::write(root.join("active-module"), version).unwrap();
            commit_release(release, || {
                previous = current.replace(root.clone());
                Ok(())
            })
            .unwrap();
            releases.push(root);
        }
        // Real sessions can still load V1 data after V3 commits; V2 remains
        // available for rollback. Neither dependency is represented by the
        // current config's V3 package path.
        assert_eq!(current.as_ref(), releases.get(2));
        assert_eq!(previous.as_ref(), releases.get(1));
        for (root, version) in releases.iter().zip(["1.0", "2.0", "3.0"]) {
            assert_eq!(
                fs::read_to_string(root.join("active-module")).unwrap(),
                version
            );
        }
        let failed = tempfile::tempdir_in(store.path()).unwrap();
        let failed_path = failed.path().to_path_buf();
        assert_eq!(
            commit_release::<()>(failed, || Err("permission".into())).unwrap_err(),
            "permission"
        );
        assert!(failed_path.is_dir());
        let unfinished = tempfile::tempdir_in(store.path()).unwrap();
        let unfinished_path = unfinished.path().to_path_buf();
        drop(unfinished);
        assert!(!unfinished_path.exists());
        assert!(releases.iter().all(|root| root.is_dir()));
    }

    #[test]
    fn launcher_checks_canonical_project_and_search_paths() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        let external = temp.path().join("external");
        fs::create_dir(&project).unwrap();
        fs::create_dir(&external).unwrap();
        let tool = format!("node{}", env::consts::EXE_SUFFIX);
        let inside = project.join(&tool);
        let outside = external.join(&tool);
        fs::write(&inside, "not executable").unwrap();
        fs::write(&outside, "not executable").unwrap();
        let mut ctx = Context {
            agent: temp.path().join("agent"),
            agent_raw: temp.path().join("agent"),
            runtime_version: "19.8.14".into(),
            project: Some(project.clone()),
            project_raw: Some(project.clone()),
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let mut search = vec![project.clone(), external.clone()];
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let directory_alias = temp.path().join("alias");
            symlink(&project, &directory_alias).unwrap();
            search.push(directory_alias.clone());
            assert!(!trusted_file(&ctx, &directory_alias.join(&tool)));
            let executable_alias = external.join("alias-node");
            symlink(&inside, &executable_alias).unwrap();
            assert!(!trusted_file(&ctx, &executable_alias));
            let outward_alias = project.join("outward-node");
            symlink(&outside, &outward_alias).unwrap();
            assert!(!trusted_file(&ctx, &outward_alias));
        }
        // The accepted Windows path returned by canonicalize has a verbatim
        // drive prefix; it must compare correctly with a normal project path.
        let canonical_inside = fs::canonicalize(&inside).unwrap();
        let canonical_outside = fs::canonicalize(&outside).unwrap();
        assert!(!trusted_file(&ctx, &inside));
        assert!(!trusted_file(&ctx, &canonical_inside));
        assert!(trusted_file(&ctx, &outside));
        assert!(trusted_file(&ctx, &canonical_outside));
        #[cfg(windows)]
        search.push(fs::canonicalize(&project).unwrap());
        ctx.env.insert(
            "PATH".into(),
            env::join_paths(search).unwrap().into_string().unwrap(),
        );
        assert_eq!(
            trusted_search_paths(&ctx),
            [fs::canonicalize(&external).unwrap()]
        );

        // An explicitly untrusted selection has no usable project context.
        // Its raw path still excludes both itself and canonical aliases.
        ctx.project = None;
        ctx.env
            .insert(super::super::PROJECT_TRUST_ENV.into(), "1".into());
        assert!(!trusted_file(&ctx, &inside));
        assert!(!trusted_file(&ctx, &canonical_inside));
        assert!(trusted_file(&ctx, &outside));
        assert_eq!(
            trusted_search_paths(&ctx),
            [fs::canonicalize(&external).unwrap()]
        );
        #[cfg(unix)]
        {
            assert!(!trusted_file(&ctx, &temp.path().join("alias").join(&tool)));
            assert!(!trusted_file(&ctx, &external.join("alias-node")));
            assert!(!trusted_file(&ctx, &project.join("outward-node")));
        }
        #[cfg(windows)]
        {
            // The raw temp directory can use a filesystem alias. Compare
            // ordinary and verbatim spellings of the same canonical root.
            let canonical = fs::canonicalize(&project).unwrap();
            let ordinary = crate::sessions::normalize_windows_verbatim_path(canonical);
            assert!(under_project(&canonical_inside, &ordinary));
        }

        // Missing raw project: user list/history still run, but executable
        // lookup has no verified exclude boundary and must refuse.
        ctx.project_raw = Some(temp.path().join("missing-project"));
        assert!(!trusted_file(&ctx, &outside));
        assert!(trusted_search_paths(&ctx).is_empty());
    }

    #[test]
    fn managed_probe_distinguishes_receipt_prefix_from_private_arguments() {
        let temp = tempfile::tempdir().unwrap();
        let ctx = Context {
            agent: temp.path().join("agent"),
            agent_raw: temp.path().join("agent"),
            runtime_version: "19.8.14".into(),
            project: None,
            project_raw: None,
            data: temp.path().join("data"),
            executable: String::new(),
            env: Default::default(),
        };
        let dir = ctx.data.join(STORE).join("npm-1.0.0-fixture");
        let mut package = Package::new("npm", "test-server", "1.0.0").unwrap();
        package.script = PathBuf::from("index.js");
        let script = dir.join("app/node_modules/test-server/index.js");
        fs::create_dir_all(script.parent().unwrap()).unwrap();
        fs::write(&script, "not executable").unwrap();
        let node = temp.path().join(format!("node{}", env::consts::EXE_SUFFIX));
        fs::write(&node, "not executable").unwrap();
        let receipt = Receipt {
            owner: "fixture".into(),
            package,
            command: node.to_str().unwrap().into(),
            prefix: vec![script.to_str().unwrap().into()],
        };
        fs::write(
            dir.join("receipt.json"),
            serde_json::to_vec(&receipt).unwrap(),
        )
        .unwrap();
        let mut config = json!({"command":node,"args":[script]});
        assert!(managed(&ctx, &config));
        assert!(managed_prefix_only(&ctx, &config));
        config["args"]
            .as_array_mut()
            .unwrap()
            .push(json!("private"));
        assert!(managed(&ctx, &config));
        assert!(!managed_prefix_only(&ctx, &config));
    }

    #[test]
    fn matching_distribution_cannot_replace_a_missing_python_module() {
        let tmp = tempfile::tempdir().unwrap();
        let site = tmp.path().join("lib/python3.12/site-packages");
        let dist = site.join("server-2.0.dist-info");
        fs::create_dir_all(&dist).unwrap();
        fs::create_dir_all(site.join("server/cli")).unwrap();
        fs::write(dist.join("METADATA"), "Name: server\nVersion: 2.0\n").unwrap();
        fs::write(
            dist.join("RECORD"),
            "server/__init__.py,,\nserver/cli/__main__.py,,\n",
        )
        .unwrap();
        let resolve = || python_package(tmp.path(), "", "server.cli", "server");
        assert!(resolve().is_none());
        fs::write(site.join("server/cli/__main__.py"), "").unwrap();
        assert_eq!(resolve().unwrap().module, "server.cli");
    }

    #[test]
    fn python_entrypoint_is_not_necessarily_the_distribution_name() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp
            .path()
            .join("lib/python3.12/site-packages/my_server-2.0.dist-info");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("METADATA"), "Name: my-server\nVersion: 2.0\n").unwrap();
        fs::write(
            dir.join("entry_points.txt"),
            "[console_scripts]\nserve = app:main\nother = app:other\n",
        )
        .unwrap();
        let pkg = python_package(tmp.path(), "serve", "", "").unwrap();
        assert_eq!(
            (pkg.id.as_str(), pkg.version.as_str()),
            ("my-server", "2.0")
        );
        assert!(python_package(tmp.path(), "", "", "my-server").is_none());
    }
}
