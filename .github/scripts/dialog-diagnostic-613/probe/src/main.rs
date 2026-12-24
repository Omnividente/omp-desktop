use raw_window_handle::{DisplayHandle, HandleError, HasDisplayHandle, HasWindowHandle, RawDisplayHandle, RawWindowHandle, WindowHandle};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
use std::{future::Future, io::{self, BufRead, Write}, pin::pin, sync::{Arc, mpsc}, task::{Context, Poll, Wake, Waker}, thread, time::{Duration, Instant}};

const PARENT: &str = "OMP 613 diagnostic parent";
const TITLE: &str = "Recover session ownership";
const DESCRIPTION: &str = "No active OS lock exists, but previous owner metadata remains (owner unknown). Move the metadata to a private quarantine and resume the session?";

struct ParentHandle { window: RawWindowHandle, display: RawDisplayHandle }
impl HasWindowHandle for ParentHandle {
    fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
        Ok(unsafe { WindowHandle::borrow_raw(self.window) })
    }
}
impl HasDisplayHandle for ParentHandle {
    fn display_handle(&self) -> Result<DisplayHandle<'_>, HandleError> {
        Ok(unsafe { DisplayHandle::borrow_raw(self.display) })
    }
}

struct WakeThread(thread::Thread);
impl Wake for WakeThread {
    fn wake(self: Arc<Self>) { self.0.unpark(); }
    fn wake_by_ref(self: &Arc<Self>) { self.0.unpark(); }
}
fn block_on<F: Future>(f: F) -> F::Output {
    let waker = Waker::from(Arc::new(WakeThread(thread::current())));
    let mut cx = Context::from_waker(&waker);
    let mut f = pin!(f);
    loop { match f.as_mut().poll(&mut cx) {
        Poll::Ready(value) => return value,
        Poll::Pending => thread::park(),
    } }
}
fn emit(s: &str) { println!("{s}"); io::stdout().flush().expect("receipt-flush"); }
fn wait_with_pump<T>(rx: &mpsc::Receiver<T>, limit: Duration, pump: impl Fn()) -> Option<T> {
    let start = Instant::now();
    loop {
        pump();
        match rx.try_recv() {
            Ok(value) => return Some(value),
            Err(mpsc::TryRecvError::Disconnected) => return None,
            Err(mpsc::TryRecvError::Empty) => (),
        }
        if start.elapsed() >= limit { return None; }
        thread::sleep(Duration::from_millis(8));
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use raw_window_handle::{XlibDisplayHandle, XlibWindowHandle};
    use std::{ffi::c_void, os::raw::{c_int,c_ulong}, ptr::{null_mut,NonNull}};
    #[link(name = "gdk-3")]
    extern "C" {
        fn gdk_x11_window_get_xid(window: *mut c_void) -> c_ulong;
        fn gdk_x11_display_get_xdisplay(display: *mut c_void) -> *mut c_void;
    }
    #[link(name = "X11")]
    extern "C" { fn XDefaultScreen(display: *mut c_void) -> c_int; }
    pub struct Owner { pub handle: ParentHandle, widget: *mut gtk_sys::GtkWidget }
    impl Owner {
        pub fn new() -> Result<Self, &'static str> {
            unsafe {
                if gtk_sys::gtk_init_check(null_mut(),null_mut()) != 1 { return Err("gtk-init"); }
                let widget = gtk_sys::gtk_window_new(gtk_sys::GTK_WINDOW_TOPLEVEL);
                if widget.is_null() { return Err("gtk-parent"); }
                let title = std::ffi::CString::new(PARENT).unwrap();
                gtk_sys::gtk_window_set_title(widget.cast(),title.as_ptr());
                gtk_sys::gtk_window_set_default_size(widget.cast(),400,200);
                gtk_sys::gtk_widget_show_all(widget);
                gtk_sys::gtk_window_present(widget.cast());
                if gtk_sys::gtk_widget_get_realized(widget) == 0 {return Err("gtk-realized");}
                let gdk = gtk_sys::gtk_widget_get_window(widget);
                if gdk.is_null() {return Err("gtk-gdk-window");}
                let display = gtk_sys::gtk_widget_get_display(widget);
                if display.is_null() {return Err("gtk-display");}
                let xdisplay = NonNull::new(gdk_x11_display_get_xdisplay(display.cast())).ok_or("gtk-xdisplay")?;
                let xid = gdk_x11_window_get_xid(gdk.cast());
                if xid == 0 {return Err("gtk-xid");}
                let screen = XDefaultScreen(xdisplay.as_ptr());
                let handle = ParentHandle {
                    window: RawWindowHandle::Xlib(XlibWindowHandle::new(xid)),
                    display: RawDisplayHandle::Xlib(XlibDisplayHandle::new(Some(xdisplay),screen)),
                };
                emit(&format!("GTK:{}.{}.{}",gtk_sys::gtk_get_major_version(),gtk_sys::gtk_get_minor_version(),gtk_sys::gtk_get_micro_version()));
                Ok(Self {handle,widget})
            }
        }
        pub fn pump(&self) { unsafe { for _ in 0..64 { if gtk_sys::gtk_events_pending()==0 {break;} gtk_sys::gtk_main_iteration_do(0); } } }
    }
    impl Drop for Owner {fn drop(&mut self){unsafe {gtk_sys::gtk_widget_destroy(self.widget);}}}
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use raw_window_handle::{Win32WindowHandle, WindowsDisplayHandle};
    use std::{mem::zeroed, num::NonZeroIsize, ptr::null_mut};
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        System::{Com::{CoInitializeEx,CoUninitialize,COINIT_APARTMENTTHREADED},LibraryLoader::{GetModuleHandleW,GetProcAddress}},
        UI::WindowsAndMessaging::*,
    };
    fn wide(x:&str)->Vec<u16>{x.encode_utf16().chain(Some(0)).collect()}
    unsafe extern "system" fn wndproc(h:HWND,msg:u32,w:WPARAM,l:LPARAM)->LRESULT{DefWindowProcW(h,msg,w,l)}
    pub struct Owner{pub handle:ParentHandle,hwnd:HWND}
    impl Owner {
        pub fn new()->Result<Self,&'static str>{
            unsafe {
                if CoInitializeEx(null_mut(),COINIT_APARTMENTTHREADED as u32)<0{return Err("win-com-init");}
                let instance=GetModuleHandleW(null_mut());
                if instance.is_null(){return Err("win-module");}
                // Verify actual already-loaded comctl32, not a loaded replacement.
                // The exact Tauri manifest and rfd common-controls-v6 link must
                // resolve the actual TaskDialogIndirect implementation.
                #[repr(C)] struct DllVersion { cb_size:u32, major:u32, minor:u32, build:u32, platform:u32 }
                let comctl=GetModuleHandleW(wide("comctl32.dll").as_ptr());
                if comctl.is_null()||GetProcAddress(comctl,b"TaskDialogIndirect\0".as_ptr()).is_none(){return Err("win-comctl-taskdialog");}
                let version=GetProcAddress(comctl,b"DllGetVersion\0".as_ptr()).ok_or("win-comctl-version")?;
                let version:unsafe extern "system" fn(*mut DllVersion)->i32=std::mem::transmute(version);
                let mut info=DllVersion{cb_size:std::mem::size_of::<DllVersion>() as u32,major:0,minor:0,build:0,platform:0};
                if version(&mut info)!=0||info.major!=6{return Err("win-comctl-v6");}
                emit("COMCTL:6");
                let class=wide("OMP613OwnedParent");let title=wide(PARENT);
                let mut wc:WNDCLASSW=zeroed();wc.lpfnWndProc=Some(wndproc);wc.hInstance=instance;wc.lpszClassName=class.as_ptr();
                if RegisterClassW(&wc)==0{return Err("win-class");}
                let hwnd=CreateWindowExW(0,class.as_ptr(),title.as_ptr(),WS_OVERLAPPEDWINDOW|WS_VISIBLE,100,100,400,200,null_mut(),null_mut(),instance,null_mut());
                if hwnd.is_null(){return Err("win-parent");}
                ShowWindow(hwnd,SW_SHOW);
                SetForegroundWindow(hwnd);
                let mut raw=Win32WindowHandle::new(NonZeroIsize::new(hwnd as isize).ok_or("win-hwnd")?);
                raw.hinstance=NonZeroIsize::new(instance as isize);
                Ok(Self{handle:ParentHandle{window:RawWindowHandle::Win32(raw),display:RawDisplayHandle::Windows(WindowsDisplayHandle::new())},hwnd})
            }
        }
        pub fn pump(&self){unsafe{let mut msg:MSG=zeroed();for _ in 0..64 {if PeekMessageW(&mut msg,null_mut(),0,0,PM_REMOVE)==0 {break;} TranslateMessage(&msg);DispatchMessageW(&msg);}}}
    }
    impl Drop for Owner {fn drop(&mut self){unsafe{DestroyWindow(self.hwnd);CoUninitialize();}}}
}

fn run()->Result<(), &'static str>{
    if std::env::args_os().count()!=1{return Err("argument");}
    let owner=platform::Owner::new()?;
    emit("parent-ready");
    let (tx,rx)=mpsc::channel();
    thread::spawn(move || {
        let mut stdin=io::stdin().lock();
        for token in ["show\n","finish\n"] {
            let mut line=String::new();
            let ok=stdin.read_line(&mut line).is_ok()&&line==token;
            if tx.send(ok).is_err()||!ok {break;}
        }
    });
    if wait_with_pump(&rx,Duration::from_secs(20),||owner.pump())!=Some(true){return Err("show-gate");}
    // Exact plugin desktop path: create actual rfd async future on the native
    // main thread with its actual parent, then block on it in a worker.
    let dialog=AsyncMessageDialog::new().set_title(TITLE).set_description(DESCRIPTION).set_level(MessageLevel::Warning).set_buttons(MessageButtons::OkCancel).set_parent(&owner.handle).show();
    let (result_tx,result_rx)=mpsc::channel();
    thread::spawn(move || { let result=block_on(dialog); let _=result_tx.send(result); });
    emit("dialog-scheduled");
    let result=wait_with_pump(&result_rx,Duration::from_secs(90),||owner.pump()).ok_or("dialog-future-pending")?;
    match result {
        MessageDialogResult::Cancel=>emit("result-cancel"),
        MessageDialogResult::Ok=>emit("result-ok"),
        _=>emit("result-other"),
    }
    // Leave the actual owner alive briefly for external focus/closure proof.
    if wait_with_pump(&rx,Duration::from_secs(15),||owner.pump())!=Some(true){return Err("finish-gate");}
    emit("owner-finished");
    Ok(())
}
fn main(){if let Err(code)=run(){emit(&format!("failed-{code}"));std::process::exit(1);}}
