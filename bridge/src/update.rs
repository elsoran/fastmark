//! Checks GitHub for newer Fastmark releases and runs verified install scripts.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::env;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use time::OffsetDateTime;

pub const SIGNER: &str = "fastmark-release";
pub const ALLOWED_SIGNERS: &str = "allowed_signers";
pub const CHANNEL_FILE: &str = "update-channel";
pub const CHECK_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Release {
    pub version: String,
    pub url: String,
}

fn repo() -> String {
    env::var("FASTMARK_REPO")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "elsoran/fastmark".to_owned())
}

pub fn api_url() -> String {
    env::var("FASTMARK_UPDATE_URL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("https://api.github.com/repos/{}/releases/latest", repo()))
}

pub fn releases_url() -> String {
    env::var("FASTMARK_RELEASES_URL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            format!(
                "https://api.github.com/repos/{}/releases?per_page=30",
                repo()
            )
        })
}

pub fn download_base(version: &str) -> String {
    if let Ok(b) = env::var("FASTMARK_RELEASE_BASE")
        && !b.is_empty()
    {
        return b.trim_end_matches('/').to_owned();
    }
    format!("https://github.com/{}/releases/download/v{version}", repo())
}

pub fn disabled(current: &str) -> bool {
    env::var("FASTMARK_NO_UPDATE_CHECK").as_deref() == Ok("1") || parse_version(current).is_none()
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Version {
    nums: [u64; 3],
    pre: Vec<String>,
}

fn parse_version(raw: &str) -> Option<Version> {
    let v = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let (core, pre_part) = match v.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (v, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let nums = [
        parts[0].parse().ok()?,
        parts[1].parse().ok()?,
        parts[2].parse().ok()?,
    ];
    let pre = match pre_part {
        Some(p) => {
            let ids: Vec<String> = p.split('.').map(ToOwned::to_owned).collect();
            if ids.iter().any(String::is_empty) {
                return None;
            }
            ids
        }
        None => Vec::new(),
    };
    Some(Version { nums, pre })
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        if let ord @ (Ordering::Less | Ordering::Greater) = self.nums.cmp(&other.nums) {
            return ord;
        }
        match (self.pre.is_empty(), other.pre.is_empty()) {
            (true, true) => return Ordering::Equal,
            (true, false) => return Ordering::Greater,
            (false, true) => return Ordering::Less,
            (false, false) => {}
        }
        for (x, y) in self.pre.iter().zip(other.pre.iter()) {
            if x == y {
                continue;
            }
            return match (x.parse::<u64>(), y.parse::<u64>()) {
                (Ok(xn), Ok(yn)) => xn.cmp(&yn),
                (Ok(_), Err(_)) => Ordering::Less,
                (Err(_), Ok(_)) => Ordering::Greater,
                (Err(_), Err(_)) => x.cmp(y),
            };
        }
        self.pre.len().cmp(&other.pre.len())
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

pub fn is_prerelease(v: &str) -> bool {
    parse_version(v).is_some_and(|p| !p.pre.is_empty())
}

pub fn newer(current: &str, candidate: &str) -> bool {
    match (parse_version(current), parse_version(candidate)) {
        (Some(a), Some(b)) => a < b,
        _ => false,
    }
}

pub fn prerelease(home: &Path, current: &str) -> bool {
    if let Ok(raw) = fs::read_to_string(home.join(CHANNEL_FILE)) {
        return raw.trim() == "prerelease";
    }
    is_prerelease(current)
}

pub fn set_prerelease(home: &Path, on: bool) -> Result<(), String> {
    fs::create_dir_all(home).map_err(|e| e.to_string())?;
    let val = if on { "prerelease\n" } else { "stable\n" };
    fs::write(home.join(CHANNEL_FILE), val).map_err(|e| e.to_string())
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    draft: bool,
}

async fn get_json<T: for<'de> Deserialize<'de>>(
    client: &reqwest::Client,
    url: &str,
) -> Result<T, String> {
    let resp = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "fastmark")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("release check: {}", resp.status()));
    }
    resp.json::<T>().await.map_err(|e| e.to_string())
}

pub async fn latest(client: &reqwest::Client, pre: bool) -> Result<Release, String> {
    if !pre {
        let body: GhRelease = get_json(client, &api_url()).await?;
        let v = body
            .tag_name
            .strip_prefix('v')
            .unwrap_or(&body.tag_name)
            .to_owned();
        if parse_version(&v).is_none() {
            return Err(format!("release check: unexpected tag {:?}", body.tag_name));
        }
        return Ok(Release {
            version: v,
            url: body.html_url,
        });
    }

    let list: Vec<GhRelease> = get_json(client, &releases_url()).await?;
    let mut best: Option<Release> = None;
    for r in list {
        let v = r
            .tag_name
            .strip_prefix('v')
            .unwrap_or(&r.tag_name)
            .to_owned();
        if r.draft || parse_version(&v).is_none() {
            continue;
        }
        if best.as_ref().is_none_or(|b| newer(&b.version, &v)) {
            best = Some(Release {
                version: v,
                url: r.html_url,
            });
        }
    }
    best.ok_or_else(|| "release check: no releases found".to_owned())
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cache {
    checked_at_unix: i64,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    latest: Option<Release>,
}

pub async fn check(
    client: &reqwest::Client,
    home: &Path,
    current: &str,
    now: OffsetDateTime,
) -> Option<Release> {
    if disabled(current) {
        return None;
    }
    let path = home.join("update.json");
    let pre = prerelease(home, current);
    let now_s = now.unix_timestamp();

    let cached = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Cache>(&raw).ok())
        .filter(|c| {
            c.prerelease == pre
                && now_s >= c.checked_at_unix
                && (now_s - c.checked_at_unix) < CHECK_EVERY.as_secs() as i64
        });

    let rel = match cached {
        Some(c) => c.latest,
        None => {
            let fetched = latest(client, pre).await.ok()?;
            let cc = Cache {
                checked_at_unix: now_s,
                prerelease: pre,
                latest: Some(fetched.clone()),
            };
            if let Ok(raw) = serde_json::to_vec(&cc) {
                let _ = fs::create_dir_all(home);
                let _ = fs::write(&path, raw);
            }
            Some(fetched)
        }
    };

    rel.filter(|r| newer(current, &r.version))
}

pub fn script_name() -> &'static str {
    if cfg!(windows) {
        "install.ps1"
    } else {
        "install.sh"
    }
}

async fn fetch(
    client: &reqwest::Client,
    base: &str,
    name: &str,
    dir: &Path,
) -> Result<PathBuf, String> {
    let out = dir.join(name);
    if base.starts_with("http://") || base.starts_with("https://") {
        let url = format!("{base}/{name}");
        let resp = client
            .get(&url)
            .header("User-Agent", "fastmark")
            .send()
            .await
            .map_err(|e| format!("download {name}: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("download {name}: {}", resp.status()));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("download {name}: {e}"))?;
        if bytes.len() > (10 << 20) {
            return Err(format!("download {name}: file too large"));
        }
        fs::write(&out, &bytes).map_err(|e| e.to_string())?;
    } else {
        let local_base = base.strip_prefix("file://").unwrap_or(base);
        let src = Path::new(local_base).join(name);
        fs::copy(&src, &out).map_err(|e| format!("download {name}: {e}"))?;
    }
    Ok(out)
}

pub fn verify(
    allowed: &Path,
    sums: &Path,
    sig: &Path,
    name: &str,
    file: &Path,
) -> Result<(), String> {
    if !allowed.is_file() {
        return Err(format!(
            "no release key at {}: run the install script once to update",
            allowed.display()
        ));
    }
    let stdin = File::open(sums).map_err(|e| e.to_string())?;
    let status = Command::new("ssh-keygen")
        .args([
            "-Y",
            "verify",
            "-f",
            &allowed.to_string_lossy(),
            "-I",
            SIGNER,
            "-n",
            "file",
            "-s",
            &sig.to_string_lossy(),
        ])
        .stdin(Stdio::from(stdin))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| {
            "ssh-keygen (OpenSSH) is required to verify the release signature".to_owned()
        })?;
    if !status.success() {
        return Err("release signature check failed".to_owned());
    }

    let want = sum_for(sums, name)?;
    let raw = fs::read(file).map_err(|e| e.to_string())?;
    let got = hex::encode(Sha256::digest(&raw));
    if got != want {
        return Err(format!("checksum mismatch for {name}"));
    }
    Ok(())
}

fn sum_for(sums: &Path, name: &str) -> Result<String, String> {
    let text = fs::read_to_string(sums).map_err(|e| e.to_string())?;
    for line in text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() == 2 && parts[1].trim_start_matches('*') == name {
            return Ok(parts[0].to_ascii_lowercase());
        }
    }
    Err(format!("no checksum for {name}"))
}

pub async fn prepare(
    client: &reqwest::Client,
    base: &str,
    allowed: &Path,
    dir: &Path,
) -> Result<PathBuf, String> {
    let sums = fetch(client, base, "SHA256SUMS", dir).await?;
    let sig = fetch(client, base, "SHA256SUMS.sig", dir).await?;
    let script = fetch(client, base, script_name(), dir).await?;
    verify(allowed, &sums, &sig, script_name(), &script)?;
    Ok(script)
}

pub fn install_command(script: &Path, base: &str) -> Command {
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]);
        c.arg(script);
        c
    } else {
        let mut c = Command::new("sh");
        c.arg(script);
        c
    };
    cmd.env("FASTMARK_RELEASE_BASE", base)
        .env("FASTMARK_NO_OPEN", "1");
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    #[test]
    fn semver_ordering() {
        assert!(newer("0.1.1", "0.1.2-rc.1"));
        assert!(newer("0.1.2-rc.1", "0.1.2-rc.2"));
        assert!(newer("0.1.2-rc.2", "0.1.2"));
        assert!(newer("0.1.2", "1.0.0-rc.1"));
        assert!(newer("1.0.0-rc.1", "1.0.0"));
        assert!(!newer("1.0.0", "1.0.0-rc.1"));
        assert!(!newer("dev", "1.0.0"));
        assert!(is_prerelease("1.0.0-rc.1"));
        assert!(!is_prerelease("1.0.0"));
    }

    /// Builds a signed one-file release in `dir`: the platform install script
    /// plus SHA256SUMS and its signature. Returns (allowed_signers, script).
    /// Skips (None) when ssh-keygen is unavailable.
    fn signed_release(dir: &Path) -> Option<(PathBuf, PathBuf)> {
        let key = dir.join("key");
        let out = Command::new("ssh-keygen")
            .args(["-q", "-t", "ed25519", "-N", "", "-C", SIGNER, "-f"])
            .arg(&key)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let name = script_name();
        let script = dir.join(name);
        fs::write(&script, b"#!/bin/sh\necho fastmark\n").unwrap();
        let sums = dir.join("SHA256SUMS");
        let hash = hex::encode(Sha256::digest(fs::read(&script).unwrap()));
        fs::write(&sums, format!("{hash}  {name}\n")).unwrap();
        let out = Command::new("ssh-keygen")
            .args(["-q", "-Y", "sign", "-f"])
            .arg(&key)
            .args(["-n", "file"])
            .arg(&sums)
            .output()
            .unwrap();
        assert!(out.status.success());
        let pub_line = fs::read_to_string(dir.join("key.pub")).unwrap();
        let pub_key = pub_line
            .split_whitespace()
            .take(2)
            .collect::<Vec<_>>()
            .join(" ");
        let allowed = dir.join(ALLOWED_SIGNERS);
        fs::write(&allowed, format!("{SIGNER} {pub_key}\n")).unwrap();
        Some((allowed, script))
    }

    #[test]
    fn verifies_signed_checksums_and_rejects_tampering() {
        let dir = tempfile::tempdir().unwrap();
        let Some((allowed, script)) = signed_release(dir.path()) else {
            eprintln!("ssh-keygen not available; skipping");
            return;
        };
        let sums = dir.path().join("SHA256SUMS");
        let sig = dir.path().join("SHA256SUMS.sig");
        let name = script.file_name().unwrap().to_str().unwrap();
        assert!(verify(&allowed, &sums, &sig, name, &script).is_ok());

        fs::write(&script, b"tampered").unwrap();
        assert!(verify(&allowed, &sums, &sig, name, &script).is_err());

        // A missing trust anchor is an error, not a pass.
        assert!(verify(&dir.path().join("nope"), &sums, &sig, name, &script).is_err());
    }

    #[tokio::test]
    async fn prepare_verifies_a_local_release() {
        crate::install_tls_provider();
        let dir = tempfile::tempdir().unwrap();
        let Some((allowed, script)) = signed_release(dir.path()) else {
            eprintln!("ssh-keygen not available; skipping");
            return;
        };
        let out = tempfile::tempdir().unwrap();
        let client = reqwest::Client::new();
        let prepared = prepare(&client, dir.path().to_str().unwrap(), &allowed, out.path())
            .await
            .unwrap();
        assert_eq!(prepared.file_name(), script.file_name());
        assert!(prepared.is_file());

        // Tampering with the script after signing is rejected.
        fs::write(&script, b"#!/bin/sh\nrm -rf /\n").unwrap();
        assert!(
            prepare(&client, dir.path().to_str().unwrap(), &allowed, out.path())
                .await
                .is_err()
        );
    }
}
