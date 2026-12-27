// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(any(windows, target_os = "linux"))]
    if let Some(code) = omp_desktop_lib::contract_child::run_private_cli() {
        std::process::exit(code);
    }
    #[cfg(windows)]
    if let Some(code) = omp_desktop_lib::windows_terminal_input::run_private_cli() {
        std::process::exit(code);
    }
    omp_desktop_lib::run()
}
