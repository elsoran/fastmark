//! Native messaging host registration across Chromium browsers and safe
//! in-place unpacking of the release extension zip.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use zip::ZipArchive;

pub const HOST_NAME: &str = "dev.fastmark.bridge";

const MAX_FILES: usize = 2000;
const MAX_FILE_BYTES: u64 = 20 << 20;
const MAX_ZIP_BYTES: u64 = 100 << 20;

#[derive(Debug, Clone)]
pub struct Browser {
    pub name: &'static str,
    pub user_data: PathBuf,
    pub manifest_dir: Option<PathBuf>,
    pub reg_key: Option<String>,
}

impl Browser {
    pub fn installed(&self) -> bool {
        self.user_data.is_dir()
    }

    pub fn manifest_path(&self, bin_dir: &Path) -> PathBuf {
        if self.reg_key.is_some() {
            bin_dir.join(format!("{HOST_NAME}.json"))
        } else {
            self.manifest_dir
                .as_deref()
                .unwrap_or(bin_dir)
                .join(format!("{HOST_NAME}.json"))
        }
    }
}

#[derive(Debug, Clone)]
pub struct Env {
    pub os: &'static str,
    pub home: PathBuf,
    pub local_app_data: PathBuf,
}

impl Env {
    pub fn default_env() -> Self {
        let os = if cfg!(target_os = "macos") {
            "darwin"
        } else if cfg!(windows) {
            "windows"
        } else {
            "linux"
        };
        let home = user_home_dir().unwrap_or_default();
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_default();
        Self {
            os,
            home,
            local_app_data,
        }
    }
}

pub fn user_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

pub fn browsers(e: &Env) -> Vec<Browser> {
    match e.os {
        "darwin" => {
            let as_dir = e.home.join("Library").join("Application Support");
            [
                ("Chrome", "Google/Chrome"),
                ("Chrome Beta", "Google/Chrome Beta"),
                ("Chromium", "Chromium"),
                ("Edge", "Microsoft Edge"),
                ("Brave", "BraveSoftware/Brave-Browser"),
                ("Vivaldi", "Vivaldi"),
                ("Arc", "Arc/User Data"),
            ]
            .into_iter()
            .map(|(name, rel)| {
                let ud = as_dir.join(rel);
                Browser {
                    name,
                    manifest_dir: Some(ud.join("NativeMessagingHosts")),
                    user_data: ud,
                    reg_key: None,
                }
            })
            .collect()
        }
        "windows" => [
            (
                "Chrome",
                r"Google\Chrome\User Data",
                r"Software\Google\Chrome",
            ),
            ("Chromium", r"Chromium\User Data", r"Software\Chromium"),
            (
                "Edge",
                r"Microsoft\Edge\User Data",
                r"Software\Microsoft\Edge",
            ),
            (
                "Brave",
                r"BraveSoftware\Brave-Browser\User Data",
                r"Software\BraveSoftware\Brave-Browser",
            ),
            ("Vivaldi", r"Vivaldi\User Data", r"Software\Vivaldi"),
        ]
        .into_iter()
        .map(|(name, data, reg)| Browser {
            name,
            user_data: e.local_app_data.join(data),
            manifest_dir: None,
            reg_key: Some(format!(r"{reg}\NativeMessagingHosts\{HOST_NAME}")),
        })
        .collect(),
        _ => {
            let cfg = e.home.join(".config");
            [
                ("Chrome", "google-chrome"),
                ("Chrome Beta", "google-chrome-beta"),
                ("Chromium", "chromium"),
                ("Edge", "microsoft-edge"),
                ("Brave", "BraveSoftware/Brave-Browser"),
                ("Vivaldi", "vivaldi"),
            ]
            .into_iter()
            .map(|(name, rel)| {
                let ud = cfg.join(rel);
                Browser {
                    name,
                    manifest_dir: Some(ud.join("NativeMessagingHosts")),
                    user_data: ud,
                    reg_key: None,
                }
            })
            .collect()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub name: String,
    pub description: String,
    pub path: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub allowed_origins: Vec<String>,
}

pub fn origin(id: &str) -> String {
    format!("chrome-extension://{id}/")
}

/// Checks the 32-letter `a`–`p` form Chrome uses for extension IDs.
pub fn valid_extension_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b))
}

/// Splits a comma-separated list of Chrome extension IDs, validating each one.
pub fn parse_extension_ids(raw: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for part in raw.split(',') {
        let id = part.trim();
        if id.is_empty() {
            continue;
        }
        if !valid_extension_id(id) {
            return Err(format!("invalid extension id {id:?}"));
        }
        if !out.iter().any(|x| x == id) {
            out.push(id.to_owned());
        }
    }
    if out.is_empty() {
        return Err(format!("invalid extension id {raw:?}"));
    }
    Ok(out)
}

pub fn new_manifest(binary: &Path, extension_ids: &[String]) -> Manifest {
    Manifest {
        name: HOST_NAME.to_owned(),
        description: "Fastmark bridge".to_owned(),
        path: binary.to_string_lossy().into_owned(),
        kind: "stdio".to_owned(),
        allowed_origins: extension_ids.iter().map(|id| origin(id)).collect(),
    }
}

pub struct InstallResult {
    pub browser: Browser,
    pub path: PathBuf,
    pub has_extension: bool,
    pub err: Option<String>,
}

pub fn install_all(
    e: &Env,
    binary: &Path,
    extension_id: &str,
) -> Result<Vec<InstallResult>, String> {
    let ids = parse_extension_ids(extension_id)?;
    let mut data =
        serde_json::to_vec_pretty(&new_manifest(binary, &ids)).map_err(|err| err.to_string())?;
    data.push(b'\n');

    let bin_dir = binary.parent().unwrap_or_else(|| Path::new("."));
    let mut out = Vec::new();
    for b in browsers(e) {
        if !b.installed() {
            continue;
        }
        let path = b.manifest_path(bin_dir);
        let has_extension = has_extension(&b, extension_id);
        let err = (|| -> Result<(), String> {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::write(&path, &data).map_err(|e| e.to_string())?;
            if let Some(rk) = &b.reg_key {
                set_registry(rk, &path.to_string_lossy())?;
            }
            Ok(())
        })()
        .err();
        out.push(InstallResult {
            browser: b,
            path,
            has_extension,
            err,
        });
    }
    Ok(out)
}

pub fn uninstall_all(e: &Env, bin_dir: &Path) -> Vec<String> {
    let mut errs = Vec::new();
    for b in browsers(e) {
        if let Some(rk) = &b.reg_key {
            if let Err(err) = delete_registry(rk) {
                errs.push(err);
            }
            continue;
        }
        let p = b.manifest_path(bin_dir);
        if let Err(err) = fs::remove_file(&p)
            && err.kind() != io::ErrorKind::NotFound
        {
            errs.push(err.to_string());
        }
    }
    errs
}

pub fn has_extension(b: &Browser, raw_ids: &str) -> bool {
    let Ok(ids) = parse_extension_ids(raw_ids) else {
        return false;
    };
    let Ok(entries) = fs::read_dir(&b.user_data) else {
        return false;
    };
    for en in entries.flatten() {
        let name = en.file_name();
        let name = name.to_string_lossy();
        if !en.path().is_dir() || !(name == "Default" || name.starts_with("Profile ")) {
            continue;
        }
        let ext_dir = b.user_data.join(&*name).join("Extensions");
        if ids.iter().any(|id| ext_dir.join(id).is_dir()) {
            return true;
        }
    }
    false
}

pub struct Check {
    pub browser: Browser,
    pub path: PathBuf,
    pub ok: bool,
    pub problem: String,
}

pub fn inspect_all(e: &Env, binary: &Path, extension_id: &str) -> Vec<Check> {
    let want_origins: Vec<String> = parse_extension_ids(extension_id)
        .unwrap_or_default()
        .into_iter()
        .map(|id| origin(&id))
        .collect();
    let bin_dir = binary.parent().unwrap_or_else(|| Path::new("."));
    let mut out = Vec::new();
    for b in browsers(e) {
        if !b.installed() {
            continue;
        }
        let path = b.manifest_path(bin_dir);
        if let Some(rk) = &b.reg_key {
            match get_registry(rk) {
                Ok(val) if same_path(Path::new(&val), &path) => {}
                _ => {
                    out.push(Check {
                        browser: b,
                        path,
                        ok: false,
                        problem: "registry key missing or points elsewhere".to_owned(),
                    });
                    continue;
                }
            }
        }
        let (ok, problem) = match fs::read(&path) {
            Err(_) => (false, "manifest missing".to_owned()),
            Ok(raw) => match serde_json::from_slice::<Manifest>(&raw) {
                Err(_) => (false, "manifest is not valid JSON".to_owned()),
                Ok(m) if m.name != HOST_NAME || m.kind != "stdio" => {
                    (false, "manifest has the wrong name or type".to_owned())
                }
                Ok(m) if !same_path(Path::new(&m.path), binary) => {
                    (false, format!("manifest points to {}", m.path))
                }
                Ok(m) if !want_origins.iter().all(|o| m.allowed_origins.contains(o)) => {
                    (false, "manifest allows the wrong extension".to_owned())
                }
                Ok(_) => (true, String::new()),
            },
        };
        out.push(Check {
            browser: b,
            path,
            ok,
            problem,
        });
    }
    out
}

fn same_path(a: &Path, b: &Path) -> bool {
    let ca = fs::canonicalize(a).unwrap_or_else(|_| a.to_path_buf());
    let cb = fs::canonicalize(b).unwrap_or_else(|_| b.to_path_buf());
    #[cfg(windows)]
    {
        ca.to_string_lossy()
            .eq_ignore_ascii_case(&cb.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        ca == cb
    }
}

/// Directory where the installer unpacks the extension in place.
pub fn extension_dir(home: &Path) -> PathBuf {
    home.join("extension")
}

/// Unpacks an extension zip into `dir` in place: overwrites existing files and
/// prunes files removed in the new version, keeping `dir` intact for Reload.
pub fn unpack_extension(zip_path: &Path, dir: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
    if archive.len() > MAX_FILES {
        return Err(format!("too many files in {}", zip_path.display()));
    }

    let mut has_manifest = false;
    let mut keep = HashSet::new();
    let mut total: u64 = 0;

    for i in 0..archive.len() {
        let f = archive.by_index(i).map_err(|e| e.to_string())?;
        let raw = f.name().map_err(|e| e.to_string())?.into_owned();
        let name = clean_zip_name(&raw)?;
        if f.is_dir() {
            continue;
        }
        if f.is_symlink() {
            return Err(format!("unexpected entry {:?}", raw));
        }
        let sz = f.size();
        total = total.saturating_add(sz);
        if sz > MAX_FILE_BYTES || total > MAX_ZIP_BYTES {
            return Err(format!("{:?} is too large", raw));
        }
        if name == "manifest.json" {
            has_manifest = true;
        }
        keep.insert(name);
    }

    if !has_manifest {
        return Err("not an extension: no manifest.json at the top of the zip".to_owned());
    }

    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut f = archive.by_index(i).map_err(|e| e.to_string())?;
        if f.is_dir() {
            continue;
        }
        let raw = f.name().map_err(|e| e.to_string())?.into_owned();
        let name = clean_zip_name(&raw)?;
        let dst = dir.join(&name);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = dst.with_file_name(format!(
            "{}.new",
            dst.file_name().unwrap_or_default().to_string_lossy()
        ));
        let mut buf = Vec::new();
        (&mut f)
            .take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        if buf.len() as u64 > MAX_FILE_BYTES {
            return Err(format!("{:?} is too large", raw));
        }
        fs::write(&tmp, &buf).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &dst).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            e.to_string()
        })?;
    }

    prune(dir, dir, &keep).map_err(|e| e.to_string())
}

fn clean_zip_name(raw: &str) -> Result<String, String> {
    let norm = raw.replace('\\', "/");
    if norm.starts_with('/') || norm.contains(':') {
        return Err(format!("unsafe path {raw:?} in extension zip"));
    }
    let mut parts = Vec::new();
    for comp in Path::new(&norm).components() {
        match comp {
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
            Component::CurDir => {}
            _ => return Err(format!("unsafe path {raw:?} in extension zip")),
        }
    }
    if parts.is_empty() {
        return Ok(".".to_owned());
    }
    Ok(parts.join("/"))
}

fn prune(root: &Path, cur: &Path, keep: &HashSet<String>) -> io::Result<()> {
    for en in fs::read_dir(cur)? {
        let en = en?;
        let p = en.path();
        if p.is_dir() {
            prune(root, &p, keep)?;
            let _ = fs::remove_dir(&p);
        } else {
            let rel = p
                .strip_prefix(root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            if !keep.contains(&rel) {
                fs::remove_file(&p)?;
            }
        }
    }
    Ok(())
}

#[cfg(windows)]
fn set_registry(key: &str, value: &str) -> Result<(), String> {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (k, _) = hkcu.create_subkey(key).map_err(|e| e.to_string())?;
    k.set_value("", &value).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn get_registry(key: &str) -> Result<String, String> {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let k = hkcu.open_subkey(key).map_err(|e| e.to_string())?;
    k.get_value("").map_err(|e| e.to_string())
}

#[cfg(windows)]
fn delete_registry(key: &str) -> Result<(), String> {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    match hkcu.delete_subkey(key) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(not(windows))]
fn set_registry(_key: &str, _value: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
fn get_registry(_key: &str) -> Result<String, String> {
    Err("not windows".to_owned())
}

#[cfg(not(windows))]
fn delete_registry(_key: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    #[test]
    fn validates_extension_ids() {
        assert!(valid_extension_id("aflgfjllgfpgcapimgbblemfebaifbfj"));
        assert!(!valid_extension_id("short"));
        assert!(!valid_extension_id("zflgfjllgfpgcapimgbblemfebaifbfj"));
    }

    #[test]
    fn unpack_replaces_and_prunes_and_blocks_traversal() {
        let tmp = tempfile::tempdir().unwrap();
        let ext_dir = tmp.path().join("ext");

        // Build valid zip.
        let z1 = tmp.path().join("v1.zip");
        {
            let mut zw = zip::ZipWriter::new(File::create(&z1).unwrap());
            zw.start_file("manifest.json", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(br#"{"version":"1"}"#).unwrap();
            zw.start_file("old.js", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(b"old").unwrap();
            zw.finish().unwrap();
        }
        unpack_extension(&z1, &ext_dir).unwrap();
        assert!(ext_dir.join("old.js").is_file());

        // Second zip drops old.js.
        let z2 = tmp.path().join("v2.zip");
        {
            let mut zw = zip::ZipWriter::new(File::create(&z2).unwrap());
            zw.start_file("manifest.json", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(br#"{"version":"2"}"#).unwrap();
            zw.finish().unwrap();
        }
        unpack_extension(&z2, &ext_dir).unwrap();
        assert!(!ext_dir.join("old.js").exists());
        assert_eq!(
            fs::read_to_string(ext_dir.join("manifest.json")).unwrap(),
            r#"{"version":"2"}"#
        );

        // Traversal rejected.
        assert!(clean_zip_name("../evil.txt").is_err());
        assert!(clean_zip_name("/etc/passwd").is_err());
    }
}
