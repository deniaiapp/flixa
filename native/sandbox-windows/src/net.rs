//! Keeping sandboxed commands off the network, with filters in the Windows Filtering
//! Platform (WFP). Installing and removing the filters needs administrator rights;
//! running a sandboxed command, and asking whether the filters are there, does not.
//!
//! A sandboxed command runs as the user, so a filter cannot tell it by its account. It
//! tells it by groups instead. WFP matches a connection's token against a security
//! descriptor with an access check, and the sandbox's token can have groups that every
//! token of a signed-in user holds, and no file's permissions name, switched to
//! deny-only: an entry that allows such a group no longer lets the token through.
//!
//! - `NETWORK_MARKER_SID` ("This Organization"): off in a command that may not reach the
//!   network (`--network local` and `--network deny`);
//! - `LOOPBACK_MARKER_SID` ("LOCAL"): off as well in a command that may not reach this
//!   machine either (`--network deny`).
//!
//! Three filters at each layer (connecting and accepting, IPv4 and IPv6), the first that
//! matches deciding:
//!
//!   1. permit, for tokens that hold the network marker: everything that is not
//!      sandboxed, and commands run with `--network allow`, as before;
//!   2. permit loopback, for tokens that hold the loopback marker: `--network local`;
//!   3. block, for tokens of the user: what is left of those is the sandbox.
//!
//! Tokens of other accounts (services among them) match the first or none. Block filters
//! are per user; the other two are shared by all users of the machine.
//!
//! A filter cannot use the integrity level: the filter engine refuses a descriptor with
//! an integrity label (`ERROR_NOT_SUPPORTED`), which was tried first.
//!
//! The filters are persistent: they stay, across restarts, until `net-uninstall`.

use std::ffi::OsStr;
use std::mem::zeroed;
use std::ptr::{null, null_mut};

use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{GetLastError, LocalFree, ERROR_SUCCESS, HANDLE};
use windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::{
    FwpmEngineClose0, FwpmEngineOpen0, FwpmFilterAdd0, FwpmFilterCreateEnumHandle0,
    FwpmFilterDeleteByKey0, FwpmFilterDestroyEnumHandle0, FwpmFilterEnum0, FwpmFilterGetByKey0,
    FwpmFreeMemory0, FwpmProviderAdd0, FwpmProviderDeleteByKey0, FwpmSubLayerAdd0,
    FwpmSubLayerDeleteByKey0, FwpmTransactionAbort0, FwpmTransactionBegin0, FwpmTransactionCommit0,
    FWPM_ACTRL_ENUM, FWPM_ACTRL_READ, FWPM_CONDITION_ALE_USER_ID, FWPM_CONDITION_FLAGS,
    FWPM_FILTER0, FWPM_FILTER_CONDITION0, FWPM_FILTER_ENUM_TEMPLATE0, FWPM_FILTER_FLAG_PERSISTENT,
    FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4, FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6, FWPM_PROVIDER0,
    FWPM_PROVIDER_FLAG_PERSISTENT, FWPM_SUBLAYER0, FWPM_SUBLAYER_FLAG_PERSISTENT, FWP_ACTION_BLOCK,
    FWP_ACTION_PERMIT, FWP_BYTE_BLOB, FWP_CONDITION_FLAG_IS_LOOPBACK, FWP_FILTER_ENUM_OVERLAPPING,
    FWP_MATCH_EQUAL, FWP_MATCH_FLAGS_ALL_SET, FWP_SECURITY_DESCRIPTOR_TYPE, FWP_UINT32, FWP_UINT8,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::PSECURITY_DESCRIPTOR;
use windows_sys::Win32::Storage::FileSystem::READ_CONTROL;
use windows_sys::Win32::System::Rpc::RPC_C_AUTHN_WINNT;

use crate::{fail, wide};

/// Held, enabled, by every token of a signed-in user; off in a sandbox kept off the
/// network.
pub(crate) const NETWORK_MARKER_SID: &str = "S-1-5-15";
/// Held, enabled, by every token of a signed-in user; off in a sandbox kept off this
/// machine's own addresses too.
pub(crate) const LOOPBACK_MARKER_SID: &str = "S-1-2-0";

// Fixed keys, so that installing twice changes nothing and the filters can be found
// again. A new shape of the filters takes new keys.
const PROVIDER_KEY: GUID = GUID::from_u128(0x6f1c3a52_8d47_4b0e_9a36_2c5e7d91b4e1);
const SUBLAYER_KEY: GUID = GUID::from_u128(0x6f1c3a52_8d47_4b0e_9a36_2c5e7d91b4f0);
/// Shared filters: this plus the layer's index (permit) or the index plus 0x10 (loopback).
const SHARED_FILTER_BASE: u128 = 0x6f1c3a52_8d47_4b0e_9a36_2c5e7d91c000;

const PERMIT_WEIGHT: u8 = 15;
const LOOPBACK_WEIGHT: u8 = 14;
const BLOCK_WEIGHT: u8 = 13;

const LAYERS: [GUID; 4] = [
    FWPM_LAYER_ALE_AUTH_CONNECT_V4,
    FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
];

const FWP_E_FILTER_NOT_FOUND: u32 = 0x8032_0003;
const FWP_E_PROVIDER_NOT_FOUND: u32 = 0x8032_0005;
const FWP_E_SUBLAYER_NOT_FOUND: u32 = 0x8032_0007;
const FWP_E_ALREADY_EXISTS: u32 = 0x8032_0009;
const ERROR_ACCESS_DENIED: u32 = 5;

/// What `run --network` lets a command reach.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Network {
    /// Everything, as an unsandboxed command.
    Allow,
    /// This machine's own addresses only (a dev server, a database).
    Local,
    /// Nothing.
    Deny,
}

impl Network {
    pub fn parse(text: &str) -> Option<Network> {
        match text {
            "allow" => Some(Network::Allow),
            "local" => Some(Network::Local),
            "deny" => Some(Network::Deny),
            _ => None,
        }
    }

    /// The groups the command's token holds as deny-only for this setting.
    pub fn markers_off(self) -> &'static [&'static str] {
        match self {
            Network::Allow => &[],
            Network::Local => &[NETWORK_MARKER_SID],
            Network::Deny => &[NETWORK_MARKER_SID, LOOPBACK_MARKER_SID],
        }
    }
}

fn shared_key(kind: u128, layer: usize) -> GUID {
    GUID::from_u128(SHARED_FILTER_BASE + kind + layer as u128)
}

/// The key of a user's block filter at a layer: from the user's SID, so that it is found
/// again without a list of who has one.
fn block_key(user_sid: &str, layer: usize) -> GUID {
    // FNV-1a, 128 bits: stable, and no collision between two accounts of one machine.
    let mut hash: u128 = 0x6c62272e_07bb0142_62b82175_6295c58d;
    for byte in user_sid.to_ascii_uppercase().bytes() {
        hash ^= u128::from(byte);
        hash = hash.wrapping_mul(0x00000000_01000000_00000000_0000013b);
    }
    GUID::from_u128(hash ^ layer as u128)
}

/// A security descriptor, freed when it goes.
struct Descriptor {
    pointer: PSECURITY_DESCRIPTOR,
    size: u32,
}

impl Descriptor {
    /// One that lets through the tokens in which `sid` is enabled: a filter's condition.
    /// `CC` is the right WFP asks for to match a filter.
    fn allowing(sid: &str) -> Descriptor {
        Descriptor::from_sddl(&format!("O:SYG:SYD:(A;;CC;;;{sid})"))
    }

    /// The permissions of the filters themselves: administrators and the system manage
    /// them, and every signed-in account may read them, which is how `run` and
    /// `net-status` find out, without administrator rights, that they are there. (By
    /// default only administrators may.)
    fn of_filters() -> Descriptor {
        Descriptor::from_sddl(&format!(
            "O:BAG:BAD:(A;;GA;;;BA)(A;;GA;;;SY)(A;;{:#x};;;AU)",
            READ_CONTROL | FWPM_ACTRL_READ | FWPM_ACTRL_ENUM
        ))
    }

    fn from_sddl(sddl: &str) -> Descriptor {
        let mut pointer: PSECURITY_DESCRIPTOR = null_mut();
        let mut size = 0u32;
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(OsStr::new(&sddl)).as_ptr(),
                SDDL_REVISION_1,
                &mut pointer,
                &mut size,
            )
        } == 0
        {
            fail(&format!("cannot build the descriptor {sddl}"), unsafe {
                GetLastError()
            });
        }
        Descriptor { pointer, size }
    }
}

impl Drop for Descriptor {
    fn drop(&mut self) {
        unsafe { LocalFree(self.pointer) };
    }
}

/// An open filter engine, closed (and an unfinished transaction dropped) when it goes.
struct Engine(HANDLE);

impl Engine {
    /// The Windows error when this account may not open the engine.
    fn open() -> Result<Engine, u32> {
        let mut engine: HANDLE = null_mut();
        let opened =
            unsafe { FwpmEngineOpen0(null(), RPC_C_AUTHN_WINNT, null(), null(), &mut engine) };
        if opened == ERROR_SUCCESS {
            Ok(Engine(engine))
        } else {
            Err(opened)
        }
    }

    fn open_for_change() -> Engine {
        Engine::open().unwrap_or_else(|code| {
            fail(
                "cannot open the filter engine (administrator rights are needed)",
                code,
            )
        })
    }

    fn has_filter(&self, key: &GUID) -> Result<bool, u32> {
        let mut filter: *mut FWPM_FILTER0 = null_mut();
        let found = unsafe { FwpmFilterGetByKey0(self.0, key, &mut filter) };
        if found == ERROR_SUCCESS {
            unsafe { FwpmFreeMemory0(std::ptr::addr_of_mut!(filter).cast()) };
            Ok(true)
        } else if found == FWP_E_FILTER_NOT_FOUND {
            Ok(false)
        } else {
            Err(found)
        }
    }

    fn begin(&self) {
        let begun = unsafe { FwpmTransactionBegin0(self.0, 0) };
        if begun == ERROR_ACCESS_DENIED {
            fail(
                "cannot change the filters (administrator rights are needed)",
                begun,
            );
        }
        if begun != ERROR_SUCCESS {
            fail("cannot begin the filter transaction", begun);
        }
    }

    fn commit(&self) {
        let committed = unsafe { FwpmTransactionCommit0(self.0) };
        if committed != ERROR_SUCCESS {
            unsafe { FwpmTransactionAbort0(self.0) };
            fail("cannot commit the filters", committed);
        }
    }

    fn delete_filter(&self, key: &GUID) {
        let deleted = unsafe { FwpmFilterDeleteByKey0(self.0, key) };
        if deleted != ERROR_SUCCESS && deleted != FWP_E_FILTER_NOT_FOUND {
            fail("cannot remove a filter", deleted);
        }
    }

    /// The keys of every filter the sandbox's provider has, at every layer it uses.
    fn own_filters(&self) -> Vec<GUID> {
        let mut keys = Vec::new();
        for layer in LAYERS {
            let mut provider = PROVIDER_KEY;
            let mut template: FWPM_FILTER_ENUM_TEMPLATE0 = unsafe { zeroed() };
            template.providerKey = &mut provider;
            template.layerKey = layer;
            template.enumType = FWP_FILTER_ENUM_OVERLAPPING;
            template.actionMask = u32::MAX;
            let mut handle: HANDLE = null_mut();
            let created = unsafe { FwpmFilterCreateEnumHandle0(self.0, &template, &mut handle) };
            if created != ERROR_SUCCESS {
                fail("cannot list the filters", created);
            }
            loop {
                let mut entries: *mut *mut FWPM_FILTER0 = null_mut();
                let mut count = 0u32;
                let listed =
                    unsafe { FwpmFilterEnum0(self.0, handle, 64, &mut entries, &mut count) };
                if listed != ERROR_SUCCESS {
                    fail("cannot list the filters", listed);
                }
                for index in 0..count as usize {
                    keys.push(unsafe { (**entries.add(index)).filterKey });
                }
                if !entries.is_null() {
                    unsafe { FwpmFreeMemory0(std::ptr::addr_of_mut!(entries).cast()) };
                }
                if count < 64 {
                    break;
                }
            }
            unsafe { FwpmFilterDestroyEnumHandle0(self.0, handle) };
        }
        keys
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        unsafe { FwpmEngineClose0(self.0) };
    }
}

/// Who a filter is for.
struct Condition {
    /// The tokens it matches.
    user: Descriptor,
    /// Only connections between this machine's own addresses.
    loopback_only: bool,
}

/// One of the sandbox's filters, at one layer.
struct Filter<'a> {
    key: GUID,
    name: String,
    action: u32,
    weight: u8,
    condition: &'a Condition,
}

/// Add the filter in place of the one with its key, if there is one.
unsafe fn add_filter(engine: &Engine, layer: GUID, spec: &Filter, permissions: &Descriptor) {
    let Filter {
        key,
        ref name,
        action,
        weight,
        condition,
    } = *spec;
    engine.delete_filter(&key);
    let mut blob = FWP_BYTE_BLOB {
        size: condition.user.size,
        data: condition.user.pointer.cast(),
    };
    let mut conditions: [FWPM_FILTER_CONDITION0; 2] = zeroed();
    conditions[0].fieldKey = FWPM_CONDITION_ALE_USER_ID;
    conditions[0].matchType = FWP_MATCH_EQUAL;
    conditions[0].conditionValue.r#type = FWP_SECURITY_DESCRIPTOR_TYPE;
    conditions[0].conditionValue.Anonymous.sd = &mut blob;
    conditions[1].fieldKey = FWPM_CONDITION_FLAGS;
    conditions[1].matchType = FWP_MATCH_FLAGS_ALL_SET;
    conditions[1].conditionValue.r#type = FWP_UINT32;
    conditions[1].conditionValue.Anonymous.uint32 = FWP_CONDITION_FLAG_IS_LOOPBACK;

    let mut display = wide(OsStr::new(name.as_str()));
    let mut provider = PROVIDER_KEY;
    let mut filter: FWPM_FILTER0 = zeroed();
    filter.filterKey = key;
    filter.displayData.name = display.as_mut_ptr();
    filter.flags = FWPM_FILTER_FLAG_PERSISTENT;
    filter.providerKey = &mut provider;
    filter.layerKey = layer;
    filter.subLayerKey = SUBLAYER_KEY;
    filter.weight.r#type = FWP_UINT8;
    filter.weight.Anonymous.uint8 = weight;
    filter.numFilterConditions = if condition.loopback_only { 2 } else { 1 };
    filter.filterCondition = conditions.as_mut_ptr();
    filter.action.r#type = action;
    let added = FwpmFilterAdd0(engine.0, &filter, permissions.pointer, null_mut());
    if added != ERROR_SUCCESS {
        fail(&format!("cannot add the filter '{name}'"), added);
    }
}

/// Install the filters that keep the sandboxed commands of the user `user_sid` off the
/// network, and the shared ones if they are not there yet. Installing again replaces
/// them, so that it also repairs.
pub fn install(user_sid: &str) {
    let engine = Engine::open_for_change();
    engine.begin();
    unsafe {
        let mut name = wide(OsStr::new("Flixa sandbox"));
        let mut provider: FWPM_PROVIDER0 = zeroed();
        provider.providerKey = PROVIDER_KEY;
        provider.displayData.name = name.as_mut_ptr();
        provider.flags = FWPM_PROVIDER_FLAG_PERSISTENT;
        let added = FwpmProviderAdd0(engine.0, &provider, null_mut());
        if added != ERROR_SUCCESS && added != FWP_E_ALREADY_EXISTS {
            fail("cannot add the filter provider", added);
        }

        let mut provider_key = PROVIDER_KEY;
        let mut sublayer: FWPM_SUBLAYER0 = zeroed();
        sublayer.subLayerKey = SUBLAYER_KEY;
        sublayer.displayData.name = name.as_mut_ptr();
        sublayer.flags = FWPM_SUBLAYER_FLAG_PERSISTENT;
        sublayer.providerKey = &mut provider_key;
        sublayer.weight = 0x100;
        let added = FwpmSubLayerAdd0(engine.0, &sublayer, null_mut());
        if added != ERROR_SUCCESS && added != FWP_E_ALREADY_EXISTS {
            fail("cannot add the filter sublayer", added);
        }

        let unsandboxed = Condition {
            user: Descriptor::allowing(NETWORK_MARKER_SID),
            loopback_only: false,
        };
        let loopback = Condition {
            user: Descriptor::allowing(LOOPBACK_MARKER_SID),
            loopback_only: true,
        };
        let permissions = Descriptor::of_filters();
        let user = Condition {
            user: Descriptor::allowing(user_sid),
            loopback_only: false,
        };
        for (index, layer) in LAYERS.into_iter().enumerate() {
            let filters = [
                Filter {
                    key: shared_key(0, index),
                    name: "Flixa sandbox: everything that is not sandboxed, as before".to_owned(),
                    action: FWP_ACTION_PERMIT,
                    weight: PERMIT_WEIGHT,
                    condition: &unsandboxed,
                },
                Filter {
                    key: shared_key(0x10, index),
                    name: "Flixa sandbox: this machine, for sandboxed commands that may reach it"
                        .to_owned(),
                    action: FWP_ACTION_PERMIT,
                    weight: LOOPBACK_WEIGHT,
                    condition: &loopback,
                },
                Filter {
                    key: block_key(user_sid, index),
                    name: format!("Flixa sandbox: no network for sandboxed commands of {user_sid}"),
                    action: FWP_ACTION_BLOCK,
                    weight: BLOCK_WEIGHT,
                    condition: &user,
                },
            ];
            for filter in &filters {
                add_filter(&engine, layer, filter, &permissions);
            }
        }
    }
    engine.commit();
}

/// Remove every filter of the sandbox, of every user, and its provider and sublayer.
pub fn uninstall() {
    let engine = Engine::open_for_change();
    let keys = engine.own_filters();
    engine.begin();
    for key in &keys {
        engine.delete_filter(key);
    }
    unsafe {
        let deleted = FwpmSubLayerDeleteByKey0(engine.0, &SUBLAYER_KEY);
        if deleted != ERROR_SUCCESS && deleted != FWP_E_SUBLAYER_NOT_FOUND {
            fail("cannot remove the filter sublayer", deleted);
        }
        let deleted = FwpmProviderDeleteByKey0(engine.0, &PROVIDER_KEY);
        if deleted != ERROR_SUCCESS && deleted != FWP_E_PROVIDER_NOT_FOUND {
            fail("cannot remove the filter provider", deleted);
        }
    }
    engine.commit();
}

/// Whether the filters that `run --network local|deny` relies on are all there for the
/// user. An error when it cannot be told.
pub fn installed(user_sid: &str) -> Result<bool, String> {
    let engine = Engine::open()
        .map_err(|code| format!("cannot open the filter engine (Windows error {code})"))?;
    for index in 0..LAYERS.len() {
        for key in [
            shared_key(0, index),
            shared_key(0x10, index),
            block_key(user_sid, index),
        ] {
            match engine.has_filter(&key) {
                Ok(true) => {}
                Ok(false) => return Ok(false),
                Err(ERROR_ACCESS_DENIED) => {
                    return Err("this account may not read the network filters".to_owned())
                }
                Err(code) => {
                    return Err(format!(
                        "cannot read the network filters (Windows error {code})"
                    ))
                }
            }
        }
    }
    Ok(true)
}
