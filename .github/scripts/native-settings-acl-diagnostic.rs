// Standalone x64 Win32 ABI declarations for the unchanged product extraction.
// This diagnostic neither builds the app nor links a Rust dependency crate.
#![allow(non_snake_case, non_camel_case_types, non_upper_case_globals, dead_code)]
#[cfg(not(all(windows, target_arch = "x86_64")))]
compile_error!("This diagnostic requires x64 Windows");
use std::{fs, io, path::{Path, PathBuf}};

mod windows_sys {
    pub mod Win32 {
        pub mod Foundation {
            use std::ffi::c_void;
            pub type HANDLE = *mut c_void;
            pub const ERROR_SUCCESS: u32 = 0;
            #[link(name = "kernel32")]
            extern "system" {
                pub fn CloseHandle(handle: HANDLE) -> i32;
                pub fn LocalFree(memory: *mut c_void) -> *mut c_void;
            }
        }
        pub mod Security {
            use std::ffi::c_void;
            use super::Foundation::HANDLE;
            pub type PSID = *mut c_void;
            pub type PSECURITY_DESCRIPTOR = *mut c_void;
            pub const TokenUser: i32 = 1;
            pub const TOKEN_QUERY: u32 = 0x0008;
            pub const SECURITY_MAX_SID_SIZE: u32 = 68;
            pub const WinLocalSystemSid: i32 = 22;
            pub const WinBuiltinAdministratorsSid: i32 = 26;
            pub const DACL_SECURITY_INFORMATION: u32 = 0x00000004;
            pub const PROTECTED_DACL_SECURITY_INFORMATION: u32 = 0x80000000;
            pub const SUB_CONTAINERS_AND_OBJECTS_INHERIT: u32 = 3;
            pub const SE_DACL_PROTECTED: u16 = 0x1000;
            pub const AclSizeInformation: i32 = 2;
            #[repr(C)]
            pub struct SID_AND_ATTRIBUTES { pub Sid: PSID, pub Attributes: u32 }
            #[repr(C)]
            pub struct TOKEN_USER { pub User: SID_AND_ATTRIBUTES }
            #[repr(C)]
            pub struct ACL { pub AclRevision: u8, pub Sbz1: u8, pub AclSize: u16, pub AceCount: u16, pub Sbz2: u16 }
            #[repr(C)]
            pub struct ACE_HEADER { pub AceType: u8, pub AceFlags: u8, pub AceSize: u16 }
            #[repr(C)]
            pub struct ACCESS_ALLOWED_ACE { pub Header: ACE_HEADER, pub Mask: u32, pub SidStart: u32 }
            #[repr(C)]
            #[derive(Default)]
            pub struct ACL_SIZE_INFORMATION { pub AceCount: u32, pub AclBytesInUse: u32, pub AclBytesFree: u32 }
            #[link(name = "advapi32")]
            extern "system" {
                pub fn GetTokenInformation(token: HANDLE, class: i32, information: *mut c_void, length: u32, returned: *mut u32) -> i32;
                pub fn CreateWellKnownSid(kind: i32, domain: PSID, sid: PSID, size: *mut u32) -> i32;
                pub fn EqualSid(left: PSID, right: PSID) -> i32;
                pub fn GetSecurityDescriptorControl(descriptor: PSECURITY_DESCRIPTOR, control: *mut u16, revision: *mut u32) -> i32;
                pub fn GetAclInformation(acl: *const ACL, information: *mut c_void, length: u32, class: i32) -> i32;
                pub fn GetAce(acl: *const ACL, index: u32, ace: *mut *mut c_void) -> i32;
            }
            pub mod Authorization {
                use super::{ACL, PSID, PSECURITY_DESCRIPTOR};
                pub const SET_ACCESS: i32 = 2;
                pub const NO_MULTIPLE_TRUSTEE: i32 = 0;
                pub const TRUSTEE_IS_SID: i32 = 0;
                pub const TRUSTEE_IS_USER: i32 = 1;
                pub const TRUSTEE_IS_WELL_KNOWN_GROUP: i32 = 5;
                pub const SE_FILE_OBJECT: i32 = 1;
                #[repr(C)]
                pub struct TRUSTEE_W {
                    pub pMultipleTrustee: *mut TRUSTEE_W,
                    pub MultipleTrusteeOperation: i32,
                    pub TrusteeForm: i32,
                    pub TrusteeType: i32,
                    pub ptstrName: *mut u16,
                }
                #[repr(C)]
                pub struct EXPLICIT_ACCESS_W {
                    pub grfAccessPermissions: u32,
                    pub grfAccessMode: i32,
                    pub grfInheritance: u32,
                    pub Trustee: TRUSTEE_W,
                }
                #[link(name = "advapi32")]
                extern "system" {
                    pub fn SetEntriesInAclW(count: u32, entries: *const EXPLICIT_ACCESS_W, old_acl: *const ACL, new_acl: *mut *mut ACL) -> u32;
                    pub fn SetNamedSecurityInfoW(path: *const u16, kind: i32, information: u32, owner: PSID, group: PSID, dacl: *const ACL, sacl: *const ACL) -> u32;
                    pub fn GetNamedSecurityInfoW(path: *const u16, kind: i32, information: u32, owner: *mut PSID, group: *mut PSID, dacl: *mut *mut ACL, sacl: *mut *mut ACL, descriptor: *mut PSECURITY_DESCRIPTOR) -> u32;
                }
            }
        }
        pub mod System {
            pub mod Threading {
                use super::super::Foundation::HANDLE;
                #[link(name = "kernel32")]
                extern "system" { pub fn GetCurrentProcess() -> HANDLE; }
                #[link(name = "advapi32")]
                extern "system" { pub fn OpenProcessToken(process: HANDLE, access: u32, token: *mut HANDLE) -> i32; }
            }
        }
        pub mod Storage {
            pub mod FileSystem { pub const FILE_ALL_ACCESS: u32 = 0x001f01ff; }
        }
    }
}

// Fail at compile time if the actual target cannot use the declared SDK layouts.
const _: () = {
    use std::mem::{align_of, offset_of, size_of};
    use windows_sys::Win32::Security::{ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION, SID_AND_ATTRIBUTES, TOKEN_USER, Authorization::{TRUSTEE_W, EXPLICIT_ACCESS_W}};
    assert!(size_of::<usize>() == 8);
    assert!(size_of::<ACL>() == 8 && align_of::<ACL>() == 2 && offset_of!(ACL, AceCount) == 4);
    assert!(size_of::<SID_AND_ATTRIBUTES>() == 16 && align_of::<SID_AND_ATTRIBUTES>() == 8 && offset_of!(SID_AND_ATTRIBUTES, Attributes) == 8);
    assert!(size_of::<TOKEN_USER>() == 16 && offset_of!(TOKEN_USER, User) == 0);
    assert!(size_of::<ACE_HEADER>() == 4 && offset_of!(ACE_HEADER, AceSize) == 2);
    assert!(size_of::<ACCESS_ALLOWED_ACE>() == 12 && offset_of!(ACCESS_ALLOWED_ACE, Mask) == 4 && offset_of!(ACCESS_ALLOWED_ACE, SidStart) == 8);
    assert!(size_of::<ACL_SIZE_INFORMATION>() == 12 && offset_of!(ACL_SIZE_INFORMATION, AceCount) == 0);
    assert!(size_of::<TRUSTEE_W>() == 32 && align_of::<TRUSTEE_W>() == 8 && offset_of!(TRUSTEE_W, MultipleTrusteeOperation) == 8 && offset_of!(TRUSTEE_W, TrusteeForm) == 12 && offset_of!(TRUSTEE_W, TrusteeType) == 16 && offset_of!(TRUSTEE_W, ptstrName) == 24);
    assert!(size_of::<EXPLICIT_ACCESS_W>() == 48 && align_of::<EXPLICIT_ACCESS_W>() == 8 && offset_of!(EXPLICIT_ACCESS_W, grfAccessMode) == 4 && offset_of!(EXPLICIT_ACCESS_W, grfInheritance) == 8 && offset_of!(EXPLICIT_ACCESS_W, Trustee) == 16);
};

// Generated from the exact anchored Git blob, not a modified copy.
include!("product-hardening.rs");

#[test]
fn exact_private_file_hardening() {
    use windows_sys::Win32::Security::{EqualSid, WinLocalSystemSid, WinBuiltinAdministratorsSid};
    let root = PathBuf::from(std::env::var_os("OMP_ACL_DIAG_ROOT").expect("owned root"));
    let temp = PathBuf::from(std::env::var_os("RUNNER_TEMP").expect("runner temp"));
    let root = fs::canonicalize(root).unwrap_or_else(|_| panic!("root canonical"));
    let temp = fs::canonicalize(temp).unwrap_or_else(|_| panic!("temp canonical"));
    assert_eq!(root.parent(), Some(temp.as_path()), "root must be a direct child");
    assert!(root.file_name().and_then(|v| v.to_str()).is_some_and(|v| v.starts_with("omp-acl-diag-")), "root name");
    let path = root.join("settings.json");
    let md = fs::symlink_metadata(&path).unwrap_or_else(|_| panic!("settings metadata"));
    assert!(md.is_file() && !md.file_type().is_symlink(), "owned regular file");
    assert!(fs::canonicalize(&path).is_ok_and(|p| p == path), "settings canonical");
    assert!(md.len() > 0 && md.len() <= 4096, "settings size");
    let mut cu = Vec::new(); let mut sy = [0; 17]; let mut ad = [0; 17];
    let cu = current_process_user_sid(&mut cu).unwrap_or_else(|_| panic!("current user SID"));
    let sy = well_known_windows_sid(WinLocalSystemSid, &mut sy).unwrap_or_else(|_| panic!("system SID"));
    let ad = well_known_windows_sid(WinBuiltinAdministratorsSid, &mut ad).unwrap_or_else(|_| panic!("administrator SID"));
    assert!(unsafe { EqualSid(cu, sy) == 0 && EqualSid(cu, ad) == 0 && EqualSid(sy, ad) == 0 }, "three distinct trustees");
    let before = windows_private_acl_summary(&path).unwrap_or_else(|_| panic!("before ACL"));
    println!("\nACL_BEFORE={},{},{},{},{}", before.0, before.1, before.2, before.3, before.4);
    harden_private_file(&path).unwrap_or_else(|_| panic!("private hardening"));
    let after = windows_private_acl_summary(&path).unwrap_or_else(|_| panic!("after ACL"));
    println!("ACL_AFTER={},{},{},{},{}", after.0, after.1, after.2, after.3, after.4);
    assert_eq!(after, (true, 3, true, true, true), "protected three-entry private DACL");
}
