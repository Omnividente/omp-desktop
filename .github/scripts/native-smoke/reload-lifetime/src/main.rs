// Test-only transport, using the same vendored portable-pty as Desktop and
// the ownership/drop pattern of src-tauri/tests/conpty_smoke.rs.
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::{
    io::{BufRead, Read, Write},
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let executable = args.next().ok_or("missing fixture executable")?;
    let mut command = CommandBuilder::new(executable);
    command.args(args);
    command.cwd(std::env::current_dir()?);
    // The parent constructs the entire child environment from an allowlist.
    command.env_clear();
    for (key, value) in std::env::vars_os() {
        command.env(key, value);
    }
    let pair = native_pty_system().openpty(PtySize {
        rows: 36,
        cols: 120,
        pixel_width: 0,
        pixel_height: 0,
    })?;
    let mut reader = pair.master.try_clone_reader()?;
    let mut writer = pair.master.take_writer()?;
    let mut child = pair.slave.spawn_command(command)?;
    drop(pair.slave);
    let pid = child.process_id().ok_or("missing fixture pid")?;
    println!("pid:{pid}");
    std::io::stdout().flush()?;
    let output_bytes = Arc::new(AtomicUsize::new(0));
    let bytes = output_bytes.clone();
    let (reader_tx, reader_rx) = mpsc::sync_channel(1);
    let reader_thread = thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let total = bytes.fetch_add(n, Ordering::Relaxed) + n;
                    if total > 16 * 1024 * 1024 {
                        let _ = reader_tx.send(false);
                        return;
                    }
                }
                // A Unix PTY may close via EIO; owned exit and positive output
                // remain mandatory, so this is not by itself a success.
                Err(_) => break,
            }
        }
        let _ = reader_tx.send(true);
    });
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            if tx.send(line).is_err() {
                return;
            }
        }
    });
    let deadline = Instant::now() + Duration::from_secs(150);
    let mut issued = 0;
    let mut typed = false;
    let mut failed = false;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            failed = true;
            child.kill()?;
            break child.wait()?;
        }
        match rx.recv_timeout(Duration::from_millis(25)) {
            Ok(Ok(line)) => {
                let input: &[u8] = match (line.as_str(), issued, typed) {
                    ("type-reload", 0, false) => b"/reload",
                    ("enter", 1, true) => b"\r",
                    ("type-reload-keep", 2, false) => b"/reload keep",
                    ("enter", 3, true) => b"\r",
                    ("stop", _, _) => {
                        failed = true;
                        child.kill()?;
                        break child.wait()?;
                    }
                    _ => {
                        failed = true;
                        child.kill()?;
                        break child.wait()?;
                    }
                };
                if writer.write_all(input).and_then(|_| writer.flush()).is_err() {
                    failed = true;
                    child.kill()?;
                    break child.wait()?;
                }
                typed = !typed;
                issued += 1;
                println!("input:{issued}");
                std::io::stdout().flush()?;
            }
            Ok(Err(_)) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                failed = true;
                child.kill()?;
                break child.wait()?;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => (),
        }
    };
    drop(writer);
    drop(pair.master);
    let drained = reader_rx.recv_timeout(Duration::from_secs(10)).unwrap_or(false);
    if drained {
        reader_thread.join().map_err(|_| "reader panic")?;
    }
    let n = output_bytes.load(Ordering::Relaxed);
    println!("exit:{}:{issued}:{n}:{drained}", status.success());
    if failed || !status.success() || !drained || n == 0 || issued != 4 {
        return Err("isolated PTY witness failed".into());
    }
    Ok(())
}
