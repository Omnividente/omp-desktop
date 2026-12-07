use std::sync::{Mutex, MutexGuard};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CloseRequest {
    Allow,
    Confirm,
    Wait,
    AlreadyHandled,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    #[default]
    Open,
    Confirming,
    WaitingNotice,
    Closing,
}

#[derive(Default)]
struct State {
    phase: Phase,
    terminal_operations: usize,
}

#[derive(Default)]
pub(crate) struct WindowCloseGate(Mutex<State>);

pub(crate) struct TerminalOperation<'a>(&'a WindowCloseGate);

impl WindowCloseGate {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn terminal_operation(&self) -> Result<TerminalOperation<'_>, String> {
        let mut state = self.lock();
        if state.phase != Phase::Open {
            return Err("Дождитесь решения о закрытии окна OMP Desktop".to_owned());
        }
        state.terminal_operations += 1;
        Ok(TerminalOperation(self))
    }

    pub(crate) fn request(&self, has_live_terminal: impl FnOnce() -> bool) -> CloseRequest {
        let mut state = self.lock();
        if state.phase != Phase::Open {
            return CloseRequest::AlreadyHandled;
        }
        if state.terminal_operations > 0 {
            state.phase = Phase::WaitingNotice;
            return CloseRequest::Wait;
        }
        // Keep admission closed while reading the registry and until the user's decision.
        if has_live_terminal() {
            state.phase = Phase::Confirming;
            CloseRequest::Confirm
        } else {
            state.phase = Phase::Closing;
            CloseRequest::Allow
        }
    }

    pub(crate) fn resolve(&self, close: bool) -> bool {
        let mut state = self.lock();
        match state.phase {
            Phase::Confirming if close => {
                state.phase = Phase::Closing;
                true
            }
            Phase::Confirming | Phase::WaitingNotice => {
                state.phase = Phase::Open;
                false
            }
            Phase::Open | Phase::Closing => false,
        }
    }

    pub(crate) fn close_failed(&self) {
        let mut state = self.lock();
        if state.phase == Phase::Closing {
            state.phase = Phase::Open;
        }
    }
}

impl Drop for TerminalOperation<'_> {
    fn drop(&mut self) {
        self.0.lock().terminal_operations -= 1;
    }
}

struct CloseCopy {
    title: &'static str,
    warning: &'static str,
    waiting: &'static str,
    keep: &'static str,
    close: &'static str,
    cancel: &'static str,
}

fn dialog_copy(language: &str) -> CloseCopy {
    match language {
        "ru" => CloseCopy {
            title: "Закрыть OMP Desktop?",
            warning: "В открытых терминалах ещё работают процессы. При закрытии они остановятся, а неотправленный ввод может потеряться.",
            waiting: "Терминал запускается или переключается. Дождитесь окончания операции и закройте окно снова.",
            keep: "Оставить открытым",
            close: "Закрыть и остановить",
            cancel: "Отмена",
        },
        "zh" => CloseCopy {
            title: "关闭 OMP Desktop？",
            warning: "仍有进程在终端中运行。关闭窗口会停止这些进程，未发送的输入可能丢失。",
            waiting: "终端正在启动或切换。请等待操作完成后再关闭窗口。",
            keep: "保持打开",
            close: "关闭并停止",
            cancel: "取消",
        },
        _ => CloseCopy {
            title: "Close OMP Desktop?",
            warning: "Processes are still running in open terminals. Closing will stop them, and unsent input may be lost.",
            waiting: "A terminal is starting or switching. Wait for the operation to finish, then close the window again.",
            keep: "Keep open",
            close: "Close and stop",
            cancel: "Cancel",
        },
    }
}

pub(crate) fn handle_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    use crate::{settings::SettingsState, terminal::TerminalState};
    use tauri::Manager;
    use tauri_plugin_dialog::{
        DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
    };

    let tauri::WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.label() != "main" {
        return;
    }
    let app = window.app_handle();
    let terminal = app.state::<TerminalState>();
    let action = terminal
        .close_gate
        .request(|| terminal.has_live_terminals());
    if action == CloseRequest::Allow {
        // Leave the normal close path intact when there is no protected work.
        return;
    }
    api.prevent_close();
    if action == CloseRequest::AlreadyHandled {
        return;
    }
    let copy = dialog_copy(&app.state::<SettingsState>().committed_language());
    let window = window.clone();
    if action == CloseRequest::Wait {
        app.dialog()
            .message(copy.waiting)
            .title(copy.title)
            .parent(&window)
            .show_with_result(move |_| {
                window
                    .app_handle()
                    .state::<TerminalState>()
                    .close_gate
                    .resolve(false);
            });
        return;
    }
    // The safe action goes first. Only the explicit stop label is an approval;
    // Escape, closing the dialog, or a button fallback never stops terminals.
    app.dialog()
        .message(copy.warning)
        .title(copy.title)
        .kind(MessageDialogKind::Warning)
        .parent(&window)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            copy.keep.to_owned(),
            copy.close.to_owned(),
            copy.cancel.to_owned(),
        ))
        .show_with_result(move |result| {
            let stop = result == MessageDialogResult::Custom(copy.close.to_owned());
            let app = window.app_handle();
            let terminal = app.state::<TerminalState>();
            if terminal.close_gate.resolve(stop) {
                if let Err(error) = window.destroy() {
                    terminal.close_gate.close_failed();
                    crate::diagnostics::warn("window close", &error.to_string());
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{CloseRequest, WindowCloseGate};

    #[test]
    fn idle_close_admits_no_new_terminal_operation() {
        let gate = WindowCloseGate::default();
        assert_eq!(gate.request(|| false), CloseRequest::Allow);
        assert!(gate.terminal_operation().is_err());
        assert_eq!(
            gate.request(|| panic!("must not recheck")),
            CloseRequest::AlreadyHandled
        );
    }

    #[test]
    fn pending_spawn_cannot_be_approved_through_a_wait_notice() {
        let gate = WindowCloseGate::default();
        let launch = gate.terminal_operation().unwrap();
        assert_eq!(
            gate.request(|| panic!("pending launch wins")),
            CloseRequest::Wait
        );
        assert!(gate.terminal_operation().is_err());
        drop(launch);
        assert!(!gate.resolve(true));
        assert_eq!(gate.request(|| true), CloseRequest::Confirm);
    }

    #[test]
    fn cancelling_protects_live_work_and_reopens_admission() {
        let gate = WindowCloseGate::default();
        assert_eq!(gate.request(|| true), CloseRequest::Confirm);
        assert_eq!(gate.request(|| false), CloseRequest::AlreadyHandled);
        assert!(gate.terminal_operation().is_err());
        assert!(!gate.resolve(false));
        assert!(gate.terminal_operation().is_ok());
        assert_eq!(gate.request(|| true), CloseRequest::Confirm);
        assert!(gate.resolve(true));
        assert!(!gate.resolve(true));
        assert!(gate.terminal_operation().is_err());
        gate.close_failed();
        assert!(gate.terminal_operation().is_ok());
    }
}
