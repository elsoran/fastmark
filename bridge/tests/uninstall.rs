//! End-to-end integration test verifying `fastmark uninstall --yes` leaves zero
//! trace of the binary, data directory, or browser registrations on Linux,
//! macOS, and Windows.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

const TEST_EXT_ID: &str = "blcknldghciojbeecjpdpllheeghleoi,jdpnnhjkimhlapdjoeddhbfkjefcdnog";

#[cfg(windows)]
const WIN_REG_KEYS: &[&str] = &[
    r"Software\Google\Chrome\NativeMessagingHosts\dev.fastmark.bridge",
    r"Software\Chromium\NativeMessagingHosts\dev.fastmark.bridge",
    r"Software\Microsoft\Edge\NativeMessagingHosts\dev.fastmark.bridge",
    r"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\dev.fastmark.bridge",
    r"Software\Vivaldi\NativeMessagingHosts\dev.fastmark.bridge",
];

/// Restores any pre-existing developer HKCU registrations on Windows when the test finishes.
#[cfg(windows)]
struct RegGuard(Vec<(&'static str, Option<String>)>);

#[cfg(windows)]
impl RegGuard {
    fn snapshot() -> Self {
        use winreg::RegKey;
        use winreg::enums::HKEY_CURRENT_USER;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let saved = WIN_REG_KEYS
            .iter()
            .map(|&k| {
                let val = hkcu
                    .open_subkey(k)
                    .ok()
                    .and_then(|sk| sk.get_value::<String, _>("").ok());
                (k, val)
            })
            .collect();
        Self(saved)
    }

    fn any_present() -> Vec<&'static str> {
        use winreg::RegKey;
        use winreg::enums::HKEY_CURRENT_USER;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        WIN_REG_KEYS
            .iter()
            .copied()
            .filter(|&k| hkcu.open_subkey(k).is_ok())
            .collect()
    }
}

#[cfg(windows)]
impl Drop for RegGuard {
    fn drop(&mut self) {
        use winreg::RegKey;
        use winreg::enums::HKEY_CURRENT_USER;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        for (k, val) in &self.0 {
            if let Some(v) = val {
                if let Ok((sk, _)) = hkcu.create_subkey(k) {
                    let _ = sk.set_value("", v);
                }
            } else {
                let _ = hkcu.delete_subkey_all(k);
            }
        }
    }
}

fn setup_fake_browser(home: &Path, local_app_data: &Path) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        let ud = home.join("Library/Application Support/Google/Chrome");
        fs::create_dir_all(&ud).unwrap();
        Some(ud.join("NativeMessagingHosts/dev.fastmark.bridge.json"))
    } else if cfg!(windows) {
        let ud = local_app_data.join(r"Google\Chrome\User Data");
        fs::create_dir_all(&ud).unwrap();
        None
    } else {
        let ud = home.join(".config/google-chrome");
        fs::create_dir_all(&ud).unwrap();
        Some(ud.join("NativeMessagingHosts/dev.fastmark.bridge.json"))
    }
}

#[test]
fn uninstall_leaves_no_trace_of_binary_data_or_registrations() {
    #[cfg(windows)]
    let _reg_guard = RegGuard::snapshot();

    let sandbox = tempfile::tempdir().unwrap();
    let fake_home = sandbox.path().join("home");
    let fake_local = sandbox.path().join("localappdata");
    let fm_home = fake_local.join("Fastmark");
    let bin_dir = fm_home.join("bin");
    fs::create_dir_all(&bin_dir).unwrap();
    fs::create_dir_all(&fake_home).unwrap();

    let unix_manifest = setup_fake_browser(&fake_home, &fake_local);

    // Copy the real compiled fastmark binary into the sandboxed install dir and populate
    // every artifact fastmark creates during normal use.
    let exe_name = if cfg!(windows) {
        "fastmark.exe"
    } else {
        "fastmark"
    };
    let installed_bin = bin_dir.join(exe_name);
    fs::copy(env!("CARGO_BIN_EXE_fastmark"), &installed_bin).unwrap();
    fs::write(
        bin_dir.join("allowed_signers"),
        b"fastmark-release ssh-ed25519 AAAA\n",
    )
    .unwrap();
    fs::create_dir_all(fm_home.join("items")).unwrap();
    fs::write(fm_home.join("items/01JF8Q7Z3K4M5N6P7Q8R9S0T1V.json"), b"{}").unwrap();
    fs::create_dir_all(fm_home.join("blobs")).unwrap();
    fs::write(
        fm_home.join("blobs/01JF8Q7Z3K4M5N6P7Q8R9S0T1V-crop.png"),
        b"\x89PNG\r\n\x1a\n",
    )
    .unwrap();
    fs::create_dir_all(fm_home.join("extension")).unwrap();
    fs::write(fm_home.join("extension/manifest.json"), b"{}").unwrap();
    fs::create_dir_all(fm_home.join("run")).unwrap();
    fs::write(fm_home.join("run/session.json"), b"{}").unwrap();
    fs::create_dir_all(fm_home.join("opentunnel/fastmark")).unwrap();
    fs::write(fm_home.join("opentunnel/fastmark/token"), b"stub").unwrap();
    fs::write(fm_home.join("opentunnel/fastmark/private-key.pem"), b"stub").unwrap();

    // 1. Register native messaging host for the sandboxed browser.
    let install_out = Command::new(&installed_bin)
        .args(["install", "--extension-id", TEST_EXT_ID])
        .env("HOME", &fake_home)
        .env("USERPROFILE", &fake_home)
        .env("LOCALAPPDATA", &fake_local)
        .env("FASTMARK_HOME", &fm_home)
        .output()
        .unwrap();
    assert!(
        matches!(install_out.status.code(), Some(0 | 4)),
        "install failed: {:?}",
        install_out
    );

    if let Some(ref mf) = unix_manifest {
        assert!(
            mf.is_file(),
            "expected browser manifest at {}",
            mf.display()
        );
    }
    #[cfg(windows)]
    {
        assert!(
            bin_dir.join("dev.fastmark.bridge.json").is_file(),
            "expected native messaging manifest in bin dir"
        );
        assert!(
            !RegGuard::any_present().is_empty(),
            "expected Windows HKCU registration after install"
        );
    }

    // 2. Run `fastmark uninstall --yes` from INSIDE the bin directory being deleted.
    let uninst_out = Command::new(&installed_bin)
        .args(["uninstall", "--yes"])
        .current_dir(&bin_dir)
        .env("HOME", &fake_home)
        .env("USERPROFILE", &fake_home)
        .env("LOCALAPPDATA", &fake_local)
        .env("FASTMARK_HOME", &fm_home)
        .output()
        .unwrap();
    assert!(
        uninst_out.status.success(),
        "uninstall failed: {:?}",
        uninst_out
    );

    // 3. On Windows, the detached cmd.exe cleanup finishes right after fastmark.exe exits.
    let deadline = Instant::now() + Duration::from_secs(8);
    while fm_home.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(150));
    }

    assert!(
        !fm_home.exists(),
        "FASTMARK_HOME still exists after uninstall: {}",
        fm_home.display()
    );
    assert!(
        !installed_bin.exists(),
        "fastmark binary still exists after uninstall: {}",
        installed_bin.display()
    );
    if let Some(ref mf) = unix_manifest {
        assert!(
            !mf.exists(),
            "browser native messaging manifest still exists: {}",
            mf.display()
        );
    }
    #[cfg(windows)]
    {
        let remaining = RegGuard::any_present();
        assert!(
            remaining.is_empty(),
            "Windows HKCU registry keys still present after uninstall: {remaining:?}"
        );
    }
}
