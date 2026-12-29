// Offline synthetic CLI only. No inference, provider client, credentials,
// network, terminal session, writes to OMP config, or arbitrary path reads.
use std::{env, fs, io::{self, Write}, path::{Path, PathBuf}, process, time::{SystemTime, UNIX_EPOCH}};

fn fail() -> ! { process::exit(76) }

fn owned_file(root: &Path, name: &str) -> PathBuf {
    let path = root.join(name);
    let meta = fs::symlink_metadata(&path).unwrap_or_else(|_| fail());
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 1024 * 1024
        || path.canonicalize().unwrap_or_else(|_| fail()).parent() != Some(root) { fail() }
    path
}

#[cfg(target_os = "linux")]
fn receipt_identity() -> String {
    // Only the fixture's own kernel start identity, never another process's argv.
    let stat = fs::read_to_string("/proc/self/stat").unwrap_or_else(|_| fail());
    let (_, fields) = stat.rsplit_once(") ").unwrap_or_else(|| fail());
    let start = fields.split_whitespace().nth(19).unwrap_or_else(|| fail());
    if start.is_empty() || !start.bytes().all(|b| b.is_ascii_digit()) { fail() }
    format!("-{start}")
}
#[cfg(not(target_os = "linux"))]
fn receipt_identity() -> String { String::new() }

fn fixture_version(root: &Path) -> String {
    let v = fs::read_to_string(owned_file(root, "version.txt")).unwrap_or_else(|_| fail());
    if !matches!(v.as_str(), "19.8.15\n" | "19.8.16\n") { fail() }
    v
}

fn receipt(root: &Path, code: &str) {
    let calls = root.join("calls");
    if calls.canonicalize().unwrap_or_else(|_| fail()).parent() != Some(root) { fail() }
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_else(|_| fail()).as_nanos();
    let mut log = fs::OpenOptions::new().create_new(true).write(true)
        .open(calls.join(format!("{}-{nonce}{}.txt", process::id(), receipt_identity()))).unwrap_or_else(|_| fail());
    writeln!(log, "{code}").unwrap_or_else(|_| fail());
}

fn output(root: &Path, code: &str, file: &str) {
    let bytes = fs::read(owned_file(root, file)).unwrap_or_else(|_| fail());
    receipt(root, code);
    io::stdout().write_all(&bytes).unwrap_or_else(|_| fail());
}

fn main() {
    let root = PathBuf::from(env::var_os("NATIVE_CREDIT_FIXTURE").unwrap_or_else(|| fail()))
        .canonicalize().unwrap_or_else(|_| fail());
    if !root.parent().and_then(Path::file_name).and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with("native-credit-")) { fail() }
    if env::var_os("TERM_SESSION_ID").is_some() { receipt(&root, "unexpected-pty"); fail() }
    let argv: Vec<String> = env::args().skip(1).collect();
    let args: Vec<&str> = argv.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["--version"] | ["-v"] => {
            let v = fixture_version(&root);
            receipt(&root, "version"); print!("{v}");
        }
        // Desktop performs this exact read automatically when runtime is ready.
        // No real registry access, installation, or update is performed.
        ["update", "--check"] => {
            let v = fixture_version(&root);
            receipt(&root, "update-check");
            print!("Current version: {}\nAlready up to date\n", v.trim_end());
        }
        ["config", "list", "--json"] => output(&root, "config-json", "config.json"),
        ["config", "list"] => output(&root, "config-text", "config.txt"),
        ["models", "refresh", "--json", "--kind", "all"] => output(&root, "models-refresh", "models.json"),
        ["models", "--json", "--kind", "all"] => output(&root, "models", "models.json"),
        ["usage", "--json"] => output(&root, "usage", "usage.json"),
        ["config", "path"] => {
            let agent = root.join("agent").canonicalize().unwrap_or_else(|_| fail());
            if agent.parent() != Some(root.as_path()) || !agent.is_dir() { fail() }
            receipt(&root, "config-path"); println!("{}", agent.display());
        }
        ["agents", "unpack", "--dir", target, "--json"] => {
            // Desktop creates its own empty temporary export directory.
            // No writes: report an empty synthetic bundled agent catalog.
            let temp = root.join("tmp").canonicalize().unwrap_or_else(|_| fail());
            let target = Path::new(target).canonicalize().unwrap_or_else(|_| fail());
            if temp.parent() != Some(root.as_path()) || target.parent() != Some(temp.as_path())
                || !target.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("omp-desktop-agents-"))
                || !target.is_dir() { fail() }
            receipt(&root, "agents-unpack"); println!("{{}}");
        }
        _ => {
            let code = match args.first().copied() {
                Some("update") => "unexpected-update",
                Some("config") => "unexpected-config",
                Some("models") => "unexpected-models",
                Some("usage") => "unexpected-usage",
                Some("agents") => "unexpected-agents",
                _ => "unexpected-other",
            };
            receipt(&root, code); fail()
        }
    }
}
