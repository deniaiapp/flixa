//! `flixa-sandbox`: runs a command that can read what the user can read, but write and
//! delete only where it was allowed to.
//!
//! ```text
//! flixa-sandbox grant  [--write <dir>...] [--hide <path>...]
//! flixa-sandbox revoke [--write <dir>...] [--hide <path>...]
//! flixa-sandbox run    [--write <dir>...] [--hide <path>...] [--cwd <dir>]
//!                       [--network allow|local|deny] -- <command line>
//! flixa-sandbox net-install [--user-sid <sid>]     (administrator)
//! flixa-sandbox net-uninstall                      (administrator)
//! flixa-sandbox net-status  [--user-sid <sid>]
//! ```
//!
//! How: the command runs with a copy of the user's own token at *low integrity*. Windows
//! refuses a process every kind of change (write, delete, rename, permissions) to anything
//! of a higher integrity level than its own, whatever the permissions say, and everything
//! the user owns is at medium unless it is labelled otherwise: the profile, the other
//! projects, `HKEY_CURRENT_USER`. `grant` labels the folders the command may change as
//! low, with a label their content inherits, so those and nothing else can be changed.
//! `revoke` takes the label off again.
//!
//! Reading is restricted only where it is asked to be: `grant --hide` labels a folder (and
//! what is in it, now and later) or a file as medium with "no read up", so that nothing
//! below medium reads it either. That is for the user's secrets: keys, tokens, browser
//! profiles. Everything else the user can read, the command can read.
//!
//! The command and everything it starts are in a job that ends with this process. No
//! administrator rights are needed to run a command.
//!
//! The network is restricted with `--network local` (this machine's own addresses only)
//! or `--network deny` (nothing), once an administrator has installed the filters that
//! do it (`net-install`, see `net`). Without them such a command does not run.
//!
//! Everything after ` -- ` is the command line, passed on as it is (no quoting is redone).

#![cfg(windows)]

mod net;

use net::Network;

use std::ffi::{OsStr, OsString};
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::process::exit;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_SUCCESS, HANDLE, WAIT_FAILED,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
    ConvertStringSidToSidW, GetNamedSecurityInfoW, SetNamedSecurityInfoW, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    CheckTokenMembership, CreateRestrictedToken, EqualSid, GetAce, GetSecurityDescriptorSacl,
    GetTokenInformation, InitializeAcl, SetTokenInformation, TokenIntegrityLevel, TokenUser, ACL,
    ACL_REVISION, LABEL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SID_AND_ATTRIBUTES,
    SYSTEM_MANDATORY_LABEL_ACE, TOKEN_ADJUST_DEFAULT, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::System::Console::{
    GetStdHandle, SetConsoleCtrlHandler, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::Environment::GetCommandLineW;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    CreateProcessAsUserW, GetCurrentProcess, GetExitCodeProcess, OpenProcessToken, ResumeThread,
    TerminateProcess, WaitForSingleObject, CREATE_SUSPENDED, INFINITE, PROCESS_INFORMATION,
    STARTF_USESTDHANDLES, STARTUPINFOW,
};

/// The exit code for a failure of the sandbox itself, as distinct from the command's own.
const EXIT_SANDBOX_FAILURE: i32 = 125;
const EXIT_USAGE: i32 = 64;
/// `net-status`: the filters are not (all) there.
const EXIT_NOT_INSTALLED: i32 = 3;

/// The low integrity level, as a SID.
const LOW_INTEGRITY_SID: &str = "S-1-16-4096";
/// The medium integrity level, as a SID: the user's own.
const MEDIUM_INTEGRITY_SID: &str = "S-1-16-8192";
const SYSTEM_MANDATORY_LABEL_NO_WRITE_UP: u32 = 0x1;
const SYSTEM_MANDATORY_LABEL_NO_READ_UP: u32 = 0x2;
const SE_GROUP_INTEGRITY: u32 = 0x20;
const SYSTEM_MANDATORY_LABEL_ACE_TYPE: u8 = 0x11;
const OBJECT_INHERIT_ACE: u8 = 0x1;
const CONTAINER_INHERIT_ACE: u8 = 0x2;
const INHERIT_ONLY_ACE: u8 = 0x8;

pub(crate) fn fail(what: &str, code: u32) -> ! {
    eprintln!("flixa-sandbox: {what} (Windows error {code})");
    exit(EXIT_SANDBOX_FAILURE);
}

fn last_error(what: &str) -> ! {
    fail(what, unsafe { GetLastError() })
}

fn usage(problem: &str) -> ! {
    eprintln!("flixa-sandbox: {problem}");
    eprintln!("usage: flixa-sandbox grant [--write <dir>...] [--hide <path>...]");
    eprintln!("       flixa-sandbox revoke [--write <dir>...] [--hide <path>...]");
    eprintln!(
        "       flixa-sandbox run [--write <dir>...] [--hide <path>...] [--cwd <dir>] [--network allow|local|deny] -- <command line>"
    );
    eprintln!("       flixa-sandbox net-install [--user-sid <sid>]");
    eprintln!("       flixa-sandbox net-uninstall");
    eprintln!("       flixa-sandbox net-status [--user-sid <sid>]");
    exit(EXIT_USAGE);
}

pub(crate) fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain(Some(0)).collect()
}

struct Options {
    command: String,
    write: Vec<OsString>,
    /// Folders and files a sandboxed command may not read.
    hide: Vec<OsString>,
    cwd: Option<OsString>,
    /// `run`: what the command may reach on the network.
    network: Network,
    /// `net-install`, `net-status`: the account whose sandboxed commands the filters are
    /// for. The account this runs as when unset.
    user_sid: Option<String>,
}

fn parse_options() -> Options {
    let mut args = std::env::args_os().skip(1);
    let command = args.next().and_then(|arg| arg.into_string().ok());
    let command = match command.as_deref() {
        Some("grant" | "revoke" | "run" | "net-install" | "net-uninstall" | "net-status") => {
            command.unwrap_or_default()
        }
        _ => usage(
            "the first argument must be 'grant', 'revoke', 'run', 'net-install', 'net-uninstall' or 'net-status'",
        ),
    };
    let mut options = Options {
        command,
        write: Vec::new(),
        hide: Vec::new(),
        cwd: None,
        network: Network::Allow,
        user_sid: None,
    };
    while let Some(arg) = args.next() {
        let mut value = |name: &str| {
            args.next()
                .unwrap_or_else(|| usage(&format!("{name} needs a value")))
        };
        match arg.to_str() {
            Some("--write") => options.write.push(value("--write")),
            Some("--hide") => options.hide.push(value("--hide")),
            Some("--cwd") => options.cwd = Some(value("--cwd")),
            Some("--network") => {
                let text = value("--network");
                options.network = text
                    .to_str()
                    .and_then(Network::parse)
                    .unwrap_or_else(|| usage("--network must be 'allow', 'local' or 'deny'"));
            }
            Some("--user-sid") => {
                let text = value("--user-sid");
                options.user_sid = Some(
                    text.into_string()
                        .ok()
                        .filter(|sid| sid.starts_with("S-1-"))
                        .unwrap_or_else(|| usage("--user-sid must be a SID (S-1-...)")),
                );
            }
            // What follows is the command line, read raw (see `child_command_line`).
            Some("--") => break,
            _ => usage(&format!("unknown option {}", arg.to_string_lossy())),
        }
    }
    options
}

/// What follows the first ` -- ` of this process's own command line, as it was typed.
/// Taken raw because the command's quoting is the caller's, for the program it names.
fn child_command_line() -> Vec<u16> {
    let raw = unsafe {
        let start = GetCommandLineW();
        let mut length = 0;
        while *start.add(length) != 0 {
            length += 1;
        }
        std::slice::from_raw_parts(start, length)
    };
    let (space, dash, quote) = (b' ' as u16, b'-' as u16, b'"' as u16);
    let mut quoted = false;
    let mut index = 0;
    while index < raw.len() {
        if raw[index] == quote {
            quoted = !quoted;
        } else if !quoted && raw[index..].starts_with(&[space, dash, dash, space]) {
            let rest = &raw[index + 4..];
            let first = rest
                .iter()
                .position(|&unit| unit != space)
                .unwrap_or(rest.len());
            if first == rest.len() {
                break;
            }
            return rest[first..].iter().copied().chain(Some(0)).collect();
        }
        index += 1;
    }
    usage("run needs a command line after ' -- '");
}

/// A SID from its string form. The memory is kept for the life of the process.
fn sid(text: &str) -> PSID {
    let mut sid: PSID = null_mut();
    if unsafe { ConvertStringSidToSidW(wide(OsStr::new(text)).as_ptr(), &mut sid) } == 0 {
        last_error(&format!("cannot make the SID {text}"));
    }
    sid
}

/// A label `grant` sets.
#[derive(Clone, Copy)]
enum Label {
    /// Low, refusing writes from below (nothing is below low): what a sandboxed command
    /// may change.
    Writable,
    /// Medium, refusing reads and writes from below: what a sandboxed command may not
    /// even read.
    Hidden,
}

impl Label {
    fn level(self) -> &'static str {
        match self {
            Label::Writable => LOW_INTEGRITY_SID,
            Label::Hidden => MEDIUM_INTEGRITY_SID,
        }
    }

    fn policy(self) -> u32 {
        match self {
            Label::Writable => SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
            Label::Hidden => SYSTEM_MANDATORY_LABEL_NO_WRITE_UP | SYSTEM_MANDATORY_LABEL_NO_READ_UP,
        }
    }

    /// A folder's label is inherited by what is in it, now and later; a file has its own.
    fn sddl(self, folder: bool) -> &'static str {
        match (self, folder) {
            (Label::Writable, _) => "S:(ML;OICI;NW;;;LW)",
            (Label::Hidden, true) => "S:(ML;OICI;NRNW;;;ME)",
            (Label::Hidden, false) => "S:(ML;;NRNW;;;ME)",
        }
    }

    fn what(self) -> &'static str {
        match self {
            Label::Writable => "writable",
            Label::Hidden => "hidden",
        }
    }
}

/// True when the object itself (not by inheritance alone) has the label, for what is in
/// it too when it is a folder.
unsafe fn has_label(sacl: *const ACL, kind: Label, folder: bool) -> bool {
    if sacl.is_null() {
        return false;
    }
    let level = sid(kind.level());
    for index in 0..u32::from((*sacl).AceCount) {
        let mut ace: *mut core::ffi::c_void = null_mut();
        if GetAce(sacl, index, &mut ace) == 0 {
            continue;
        }
        let label = ace.cast::<SYSTEM_MANDATORY_LABEL_ACE>();
        let header = (*label).Header;
        let inherits = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
        if header.AceType == SYSTEM_MANDATORY_LABEL_ACE_TYPE
            && header.AceFlags & INHERIT_ONLY_ACE == 0
            && (!folder || header.AceFlags & inherits == inherits)
            && (*label).Mask & kind.policy() == kind.policy()
            && EqualSid(std::ptr::addr_of_mut!((*label).SidStart).cast(), level) != 0
        {
            return true;
        }
    }
    false
}

/// Label the folder and everything in it, now and later (or the file), as `kind`. Done
/// once: what has the label is left alone, since setting it again walks all of a large
/// tree.
fn grant(path: &OsStr, kind: Label) {
    let name = wide(path);
    let folder = std::fs::metadata(path).is_ok_and(|found| found.is_dir());
    let mut current: *mut ACL = null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
    let found = unsafe {
        GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            LABEL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            null_mut(),
            &mut current,
            &mut descriptor,
        )
    };
    if found != ERROR_SUCCESS {
        fail(
            &format!(
                "cannot read the integrity label of {}",
                path.to_string_lossy()
            ),
            found,
        );
    }
    let labelled = unsafe { has_label(current, kind, folder) };
    unsafe { LocalFree(descriptor) };
    if labelled {
        return;
    }

    let mut label: PSECURITY_DESCRIPTOR = null_mut();
    let mut sacl: *mut ACL = null_mut();
    let (mut present, mut defaulted) = (0, 0);
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(OsStr::new(kind.sddl(folder))).as_ptr(),
            SDDL_REVISION_1,
            &mut label,
            null_mut(),
        ) == 0
            || GetSecurityDescriptorSacl(label, &mut present, &mut sacl, &mut defaulted) == 0
        {
            last_error("cannot build the integrity label");
        }
    }
    let written = unsafe {
        SetNamedSecurityInfoW(
            name.as_ptr().cast_mut(),
            SE_FILE_OBJECT,
            LABEL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            null(),
            sacl,
        )
    };
    unsafe { LocalFree(label) };
    if written != ERROR_SUCCESS {
        fail(
            &format!("cannot label {} as {}", path.to_string_lossy(), kind.what()),
            written,
        );
    }
}

/// Take the label off the folder (or file) and what inherited it: they are the user's as
/// before, which a sandboxed command can read but not change.
fn revoke(path: &OsStr) {
    let name = wide(path);
    // A label list with nothing in it: the folder has no label of its own again.
    let mut empty = [0u64; 2];
    let sacl = empty.as_mut_ptr().cast::<ACL>();
    if unsafe { InitializeAcl(sacl, size_of::<[u64; 2]>() as u32, ACL_REVISION) } == 0 {
        last_error("cannot build an empty label");
    }
    let written = unsafe {
        SetNamedSecurityInfoW(
            name.as_ptr().cast_mut(),
            SE_FILE_OBJECT,
            LABEL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            null(),
            sacl,
        )
    };
    if written != ERROR_SUCCESS {
        fail(
            &format!("cannot take the label off {}", path.to_string_lossy()),
            written,
        );
    }
}

/// Whether this process's token holds the group, enabled.
fn holds_enabled(group: &str) -> bool {
    let mut member = 0;
    unsafe { CheckTokenMembership(null_mut(), sid(group), &mut member) != 0 && member != 0 }
}

/// The SID of the account this process runs as, in its string form.
fn current_user_sid() -> String {
    unsafe {
        let mut own: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut own) == 0 {
            last_error("cannot open the user's token");
        }
        let mut needed = 0u32;
        GetTokenInformation(own, TokenUser, null_mut(), 0, &mut needed);
        // u64 elements: the structure holds a pointer and must be aligned for it.
        let mut buffer = vec![0u64; (needed as usize).div_ceil(8).max(1)];
        if GetTokenInformation(
            own,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            needed,
            &mut needed,
        ) == 0
        {
            last_error("cannot read the user's token");
        }
        CloseHandle(own);
        let user = (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut text: *mut u16 = null_mut();
        if ConvertSidToStringSidW(user, &mut text) == 0 {
            last_error("cannot write the user's SID");
        }
        let mut length = 0;
        while *text.add(length) != 0 {
            length += 1;
        }
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
        LocalFree(text.cast());
        sid
    }
}

/// The token the command runs with: the user's own, at low integrity, with the groups
/// that tell the network filters what it may reach switched to deny-only (see `net`).
/// Neither group is named by a file's permissions, so this changes nothing for files.
unsafe fn low_integrity_token(low: PSID, network: Network) -> HANDLE {
    let mut own: HANDLE = null_mut();
    let access = TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT;
    if OpenProcessToken(GetCurrentProcess(), access, &mut own) == 0 {
        last_error("cannot open the user's token");
    }
    let disabled: Vec<SID_AND_ATTRIBUTES> = network
        .markers_off()
        .iter()
        .map(|group| SID_AND_ATTRIBUTES {
            Sid: sid(group),
            Attributes: 0,
        })
        .collect();
    let mut token: HANDLE = null_mut();
    if CreateRestrictedToken(
        own,
        0,
        disabled.len() as u32,
        disabled.as_ptr(),
        0,
        null(),
        0,
        null(),
        &mut token,
    ) == 0
    {
        last_error("cannot copy the user's token");
    }
    CloseHandle(own);
    let label = TOKEN_MANDATORY_LABEL {
        Label: SID_AND_ATTRIBUTES {
            Sid: low,
            Attributes: SE_GROUP_INTEGRITY,
        },
    };
    let size = size_of::<TOKEN_MANDATORY_LABEL>() as u32;
    if SetTokenInformation(
        token,
        TokenIntegrityLevel,
        std::ptr::addr_of!(label).cast(),
        size,
    ) == 0
    {
        last_error("cannot lower the token's integrity level");
    }
    token
}

/// Run the command line with the low integrity token, in a job, and wait. Its exit code.
unsafe fn run(low: PSID, network: Network, mut command_line: Vec<u16>, cwd: Option<&OsStr>) -> u32 {
    let token = low_integrity_token(low, network);

    // The job ends, and everything in it, when this process does: however it ends.
    let job = CreateJobObjectW(null(), null());
    if job.is_null() {
        last_error("cannot make the job");
    }
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if SetInformationJobObject(
        job,
        JobObjectExtendedLimitInformation,
        std::ptr::addr_of!(limits).cast(),
        size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
    ) == 0
    {
        last_error("cannot set the job's limits");
    }

    let mut startup: STARTUPINFOW = zeroed();
    startup.cb = size_of::<STARTUPINFOW>() as u32;
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    let directory = cwd.map(wide);
    let mut process: PROCESS_INFORMATION = zeroed();
    // Suspended until it is in the job, so that nothing it starts can be outside of it.
    if CreateProcessAsUserW(
        token,
        null(),
        command_line.as_mut_ptr(),
        null(),
        null(),
        1,
        CREATE_SUSPENDED,
        null(),
        directory.as_ref().map_or(null(), |path| path.as_ptr()),
        &startup,
        &mut process,
    ) == 0
    {
        last_error("cannot start the command");
    }
    if AssignProcessToJobObject(job, process.hProcess) == 0 {
        let code = GetLastError();
        TerminateProcess(process.hProcess, 1);
        fail("cannot put the command in the job", code);
    }
    ResumeThread(process.hThread);
    CloseHandle(process.hThread);
    CloseHandle(token);

    // Ctrl+C is the command's to answer; this process goes when the command has.
    SetConsoleCtrlHandler(None, 1);
    let mut code = 1u32;
    if WaitForSingleObject(process.hProcess, INFINITE) == WAIT_FAILED
        || GetExitCodeProcess(process.hProcess, &mut code) == 0
    {
        last_error("cannot wait for the command");
    }
    code
}

fn main() {
    let options = parse_options();
    let user = || options.user_sid.clone().unwrap_or_else(current_user_sid);
    match options.command.as_str() {
        "net-install" => {
            let user = user();
            // The filters let through the tokens that hold the group enabled, and block
            // the rest of the account's: an account whose own programs lack it would be
            // cut off whole. Only this account's own token can be asked.
            if user == current_user_sid() && !holds_enabled(net::NETWORK_MARKER_SID) {
                eprintln!(
                    "flixa-sandbox: this account's token lacks the group {} (a service or batch logon?): the filters would keep all of its programs off the network, so they are not installed",
                    net::NETWORK_MARKER_SID
                );
                exit(EXIT_SANDBOX_FAILURE);
            }
            net::install(&user);
            println!("flixa-sandbox: network filters installed for {user}");
            return;
        }
        "net-uninstall" => {
            net::uninstall();
            println!("flixa-sandbox: network filters removed");
            return;
        }
        "net-status" => {
            let user = user();
            match net::installed(&user) {
                Ok(true) => println!("flixa-sandbox: network filters installed for {user}"),
                Ok(false) => {
                    println!("flixa-sandbox: network filters not installed for {user}");
                    exit(EXIT_NOT_INSTALLED);
                }
                Err(problem) => {
                    eprintln!("flixa-sandbox: {problem}");
                    exit(EXIT_SANDBOX_FAILURE);
                }
            }
            return;
        }
        _ => {}
    }
    if options.command != "run" && options.write.is_empty() && options.hide.is_empty() {
        usage("grant and revoke need a --write <dir> or a --hide <path>");
    }
    if options.command == "revoke" {
        for path in options.write.iter().chain(&options.hide) {
            revoke(path);
        }
        return;
    }
    for folder in &options.write {
        grant(folder, Label::Writable);
    }
    for path in &options.hide {
        grant(path, Label::Hidden);
    }
    let low = sid(LOW_INTEGRITY_SID);
    if options.command == "run" {
        let command_line = child_command_line();
        // Fail closed: without the filters a command that may not reach the network
        // would reach it all the same.
        if options.network != Network::Allow {
            match net::installed(&current_user_sid()) {
                Ok(true) => {}
                Ok(false) => {
                    eprintln!("flixa-sandbox: the network filters are not installed, so a command cannot be kept off the network; run 'flixa-sandbox net-install' as administrator");
                    exit(EXIT_SANDBOX_FAILURE);
                }
                Err(problem) => {
                    eprintln!(
                        "flixa-sandbox: {problem}, so a command cannot be kept off the network"
                    );
                    exit(EXIT_SANDBOX_FAILURE);
                }
            }
        }
        let code = unsafe { run(low, options.network, command_line, options.cwd.as_deref()) };
        // Windows exit codes are 32 bits wide; `exit` takes them as they are.
        exit(code as i32);
    }
}
