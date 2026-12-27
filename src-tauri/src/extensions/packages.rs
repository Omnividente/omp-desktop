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

fn referenced(ctx: &Context, store: &Path) -> Result<Vec<PathBuf>, String> {
    let mut result = Vec::new();
    for scope in ["user", "project"] {
        if scope == "project" && ctx.project.is_none() {
            continue;
        }
        for item in mcp::list(ctx, scope)? {
            let config = mcp::raw_checked(ctx, &item)?;
            for value in std::iter::once(&config["command"])
                .chain(config["args"].as_array().into_iter().flatten())
            {
                if let Some(path) = value
                    .as_str()
                    .map(Path::new)
                    .filter(|p| p.starts_with(store))
                {
                    result.push(path.to_path_buf());
                }
            }
        }
    }
    Ok(result)
}

// Collect only verifiable Desktop releases of this exact server. A successful
// switch replaces its one rollback snapshot with the previous launcher.
fn prune(store: &Path, owner: &str, current: &Path, protected: &[PathBuf]) {
    let Ok(dirs) = fs::read_dir(store) else {
        return;
    };
    for entry in dirs.flatten() {
        let dir = entry.path();
        if dir == current || protected.iter().any(|path| path.starts_with(&dir)) {
            continue;
        }
        if !super::validate_path(&dir, true).unwrap_or(false) {
            continue;
        }
        let Some(old) = read_receipt(&dir) else {
            continue;
        };
        let prefix = format!("{}-{}-", old.package.source, old.package.version);
        if old.owner == owner && entry.file_name().to_string_lossy().starts_with(&prefix) {
            let _ = fs::remove_dir_all(dir);
        }
    }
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
        .filter(|p| local(p) && !ctx.project.as_ref().is_some_and(|root| p.starts_with(root)))
        .collect()
}

fn installer_paths(ctx: &Context) -> Vec<PathBuf> {
    let mut list = paths(ctx);
    if let Some(root) = ctx.project.as_ref() {
        let Ok(project) = fs::canonicalize(root) else {
            return Vec::new();
        };
        list.retain(|p| fs::canonicalize(p).is_ok_and(|dir| !dir.starts_with(&project)));
    }
    list
}

fn local(path: &Path) -> bool {
    let s = path.to_string_lossy();
    path.is_absolute()
        && !s.starts_with("//")
        && !s.starts_with(r"\\")
        && !path.components().any(|c| matches!(c, Component::ParentDir))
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
}

impl Installer<'_> {
    fn command(&self, exe: &Path) -> Result<Command, String> {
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
        let node = binary(&self.dirs, "node").ok_or("missing")?;
        #[cfg(windows)]
        let mut cmd = {
            // No cmd.exe or .cmd expansion, including when a prefix contains spaces.
            let cli = self
                .dirs
                .iter()
                .map(|p| p.join("node_modules/npm/bin/npm-cli.js"))
                .find(|p| p.is_file())
                .ok_or("missing")?;
            let mut cmd = self.command(&node)?;
            cmd.arg(cli);
            cmd
        };
        #[cfg(not(windows))]
        let mut cmd = self.command(&binary(&self.dirs, "npm").ok_or("missing")?)?;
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
        let mut install = if let Some(uv) = binary(&self.dirs, "uv") {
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
            let base = binary(&self.dirs, "python3")
                .or_else(|| binary(&self.dirs, "python"))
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
        dirs: installer_paths(ctx),
    };
    let receipt = if pkg.source == "npm" {
        installer.npm(pkg)?
    } else {
        installer.python(pkg)?
    };
    let protected = referenced(ctx, &store);
    switch_launcher(&mut config, skip, &receipt)?;
    write_atomic(
        &release.path().join("receipt.json"),
        &serde_json::to_vec(&receipt).map_err(|_| "invalid")?,
    )?;
    if !managed(ctx, &config) {
        return Err("unsafe".into());
    }
    let result = mcp::switch(ctx, r, item, config)?;
    let current = release.keep();
    if let Ok(protected) = protected {
        prune(&store, &owner, &current, &protected);
    }
    Ok(result)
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
    fn prune_only_unreferenced_releases_from_the_same_slot() {
        let tmp = tempfile::tempdir().unwrap();
        let release = |suffix: &str, owner: &str| {
            let dir = tmp.path().join(format!("pypi-1.0-{suffix}"));
            fs::create_dir(&dir).unwrap();
            let rec = Receipt {
                owner: owner.into(),
                package: Package::new("pypi", "tool", "1.0").unwrap(),
                command: dir.join("venv/bin/tool").to_str().unwrap().into(),
                prefix: vec![],
            };
            fs::write(dir.join("receipt.json"), serde_json::to_vec(&rec).unwrap()).unwrap();
            dir
        };
        let old = release("old", "a");
        let rollback = release("previous", "a");
        let other = release("other", "b");
        let current = release("current", "a");
        let unknown = tmp.path().join("pypi-1.0-unknown");
        fs::create_dir(&unknown).unwrap();
        prune(tmp.path(), "a", &current, &[rollback.join("venv/bin/tool")]);
        assert!(!old.exists());
        for path in [current, rollback, other, unknown] {
            assert!(path.is_dir());
        }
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
