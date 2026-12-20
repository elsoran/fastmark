//! Fastmark CLI and native messaging host entry point.

use crate::host::{self, Config, Runtime, State};
use crate::install::{self, Env};
use crate::tunnel;
use crate::update;
use serde::Deserialize;
use std::env;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;
use time::OffsetDateTime;
use tokio::sync::watch;

pub fn home_dir() -> PathBuf {
    if let Ok(h) = env::var("FASTMARK_HOME")
        && !h.is_empty()
    {
        return PathBuf::from(h);
    }
    if cfg!(windows) {
        return PathBuf::from(env::var("LOCALAPPDATA").unwrap_or_default()).join("Fastmark");
    }
    install::user_home_dir()
        .unwrap_or_default()
        .join(".fastmark")
}

fn exe_suffix() -> &'static str {
    if cfg!(windows) { ".exe" } else { "" }
}

fn self_exe() -> PathBuf {
    let p = env::current_exe().unwrap_or_else(|_| PathBuf::from("fastmark"));
    let p = fs::canonicalize(&p).unwrap_or(p);
    #[cfg(windows)]
    {
        if let Some(s) = p.to_str()
            && let Some(stripped) = s.strip_prefix(r"\\?\")
        {
            return PathBuf::from(stripped);
        }
    }
    p
}

fn tunnel_stub_bin() -> String {
    if let Ok(p) = env::var("FASTMARK_TUNNEL_STUB_BIN")
        && !p.trim().is_empty()
    {
        return p;
    }
    self_exe()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!("tunnelstub{}", exe_suffix()))
        .to_string_lossy()
        .into_owned()
}

fn extension_ids() -> Vec<String> {
    let raw = env::var("FASTMARK_EXTENSION_ID")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| crate::DEFAULT_EXTENSION_ID.to_owned());
    raw.split(',')
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect()
}

pub async fn main_async(args: Vec<String>) -> i32 {
    crate::install_tls_provider();
    if let Some(first) = args.first()
        && first.starts_with("chrome-extension://")
    {
        return run_host(first.clone()).await;
    }
    let Some(cmd) = args.first().map(String::as_str) else {
        print_usage(&mut io::stdout());
        return 0;
    };
    match cmd {
        "status" => status(&args[1..]).await,
        "quit" => quit().await,
        "doctor" => doctor().await,
        "install" => install_cmd(&args[1..]),
        "uninstall" => uninstall_cmd(&args[1..]).await,
        "update" => update_cmd(&args[1..]).await,
        "version" | "--version" | "-v" => {
            println!("fastmark {}", crate::VERSION);
            0
        }
        "help" | "--help" | "-h" => {
            print_usage(&mut io::stdout());
            0
        }
        other => {
            eprintln!("unknown command {other:?}\n");
            print_usage(&mut io::stderr());
            2
        }
    }
}

fn print_usage(w: &mut impl Write) {
    let _ = write!(
        w,
        "fastmark: the Fastmark bridge. The browser extension starts it; you rarely need to.\n\
\n\
  fastmark status [--json] [--out FILE]  show the current review session\n\
  fastmark quit        end the current review session\n\
  fastmark doctor      check the installation\n\
  fastmark update      install the latest release (--prerelease / --stable)\n\
  fastmark uninstall   remove the app, its data and browser registrations\n\
  fastmark version\n"
    );
}

async fn run_host(origin: String) -> i32 {
    let allowed: Vec<String> = extension_ids()
        .into_iter()
        .map(|id| install::origin(&id))
        .collect();
    let home = home_dir();
    let mut cfg = Config {
        home: home.clone(),
        tunnel_stub_bin: None,
        allowed_origins: allowed,
        origin,
        version: crate::VERSION.to_owned(),
        self_path: Some(self_exe()),
        ..Default::default()
    };

    let home_for_upd = home.clone();
    cfg.check_update = Some(Arc::new(move |extension_version: String| {
        let home = home_for_upd.clone();
        Box::pin(async move {
            cleanup_old();
            if update::disabled(crate::VERSION) {
                return None;
            }
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .build()
                .ok()?;
            if let Some(rel) =
                update::check(&client, &home, crate::VERSION, OffsetDateTime::now_utc()).await
            {
                return Some(rel);
            }
            if extension_version.is_empty() || extension_version == crate::VERSION {
                return None;
            }
            update::check(
                &client,
                &home,
                &extension_version,
                OffsetDateTime::now_utc(),
            )
            .await
        })
    }));

    if env::var("FASTMARK_TUNNEL_STUB").as_deref() == Ok("1") {
        cfg.tunnel_stub_bin = Some(tunnel_stub_bin());
        cfg.probe_override = Some(Arc::new(|_| Box::pin(async { Ok(()) })));
    }

    let update_bin = self_exe();
    cfg.trigger_update = Some(Arc::new(move || spawn_detached_update(&update_bin)));
    let (stop_tx, stop_rx) = watch::channel(false);
    tokio::spawn(async move {
        wait_signal().await;
        let _ = stop_tx.send(true);
    });

    match host::run(cfg, io::stdin(), io::stdout(), stop_rx).await {
        Ok(reason) => {
            eprintln!("fastmark: session ended ({reason})");
            0
        }
        Err(e) => {
            eprintln!("fastmark: bridge stopped: {e}");
            1
        }
    }
}

async fn wait_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).expect("SIGTERM");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

fn read_runtime() -> Option<Runtime> {
    host::read_runtime(&home_dir())
}

async fn control(method: reqwest::Method, path: &str) -> Result<reqwest::Response, ()> {
    let rt = read_runtime().ok_or(())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| ())?;
    let url = format!("http://127.0.0.1:{}{path}", rt.control_port);
    client
        .request(method, url)
        .header("Authorization", format!("Bearer {}", rt.token))
        .send()
        .await
        .map_err(|_| ())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusReply {
    state: State,
    open_items: usize,
    pid: u32,
}

fn no_session_text(json_mode: bool) -> &'static str {
    if json_mode {
        "{\"active\":false}"
    } else {
        "No review session is running. Open the Fastmark extension to start one."
    }
}

/// Prints to stdout, or writes the same text to `--out <file>`.
fn emit_text(out: &Option<PathBuf>, text: &str) -> i32 {
    match out {
        Some(p) => match fs::write(p, text) {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("writing {}: {e}", p.display());
                1
            }
        },
        None => {
            println!("{text}");
            0
        }
    }
}

fn status_no_session(out: &Option<PathBuf>, json_mode: bool) -> i32 {
    emit_text(out, no_session_text(json_mode));
    1
}

async fn status(args: &[String]) -> i32 {
    let mut json_mode = false;
    let mut out: Option<PathBuf> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--json" => json_mode = true,
            "--out" if i + 1 < args.len() => {
                out = Some(PathBuf::from(&args[i + 1]));
                i += 1;
            }
            s if s.starts_with("--out=") => out = Some(PathBuf::from(&s["--out=".len()..])),
            other => {
                eprintln!("unknown status flag {other:?}");
                return 2;
            }
        }
        i += 1;
    }
    let Ok(resp) = control(reqwest::Method::GET, "/status").await else {
        return status_no_session(&out, json_mode);
    };
    if !resp.status().is_success() {
        return status_no_session(&out, json_mode);
    }
    if json_mode {
        let Ok(raw) = resp.text().await else {
            return status_no_session(&out, true);
        };
        return emit_text(&out, raw.trim_end());
    }
    let Ok(st) = resp.json::<StatusReply>().await else {
        return status_no_session(&out, false);
    };
    let mut text = String::new();
    use std::fmt::Write as _;
    if st.state.started {
        let _ = writeln!(text, "Session running (pid {})", st.pid);
    } else {
        let _ = writeln!(
            text,
            "Bridge running (pid {}) - no review session started",
            st.pid
        );
    }
    if !st.state.link.is_empty() {
        let _ = writeln!(text, "Link:   {}", st.state.link);
    }
    let _ = writeln!(text, "Tunnel: {}", st.state.tunnel);
    if !st.state.tunnel_error.is_empty() {
        let _ = writeln!(text, "        {}", st.state.tunnel_error);
    }
    if st.state.started {
        let _ = writeln!(
            text,
            "Agent:  {}",
            if st.state.agent_connected {
                "connected"
            } else {
                "not connected yet"
            }
        );
    }
    let _ = write!(text, "Open items: {}", st.open_items);
    emit_text(&out, &text)
}

async fn quit_running() -> bool {
    matches!(
        control(reqwest::Method::POST, "/quit").await,
        Ok(resp) if resp.status().is_success()
    )
}

async fn quit() -> i32 {
    if !quit_running().await {
        println!("No review session is running.");
        return 0;
    }
    println!("Session ended. The link no longer works.");
    0
}

fn print_check(ok: bool, label: &str, detail: &str) -> bool {
    let mark = if ok { "ok  " } else { "FAIL" };
    if detail.is_empty() {
        println!("[{mark}] {label}");
    } else {
        println!("[{mark}] {label}: {detail}");
    }
    ok
}

async fn doctor() -> i32 {
    let mut good = true;
    let bin = self_exe();
    println!("fastmark {} at {}", crate::VERSION, bin.display());

    let home = home_dir();
    let ot_home = home.join("opentunnel");
    match tunnel::stored_identity(&ot_home) {
        Ok(Some(identity)) => {
            good &= print_check(
                true,
                "OpenTunnel identity",
                &format!(
                    "{} (certificate expires {})",
                    identity.hostname, identity.certificate_expiry
                ),
            );
        }
        Ok(None) => {
            print_check(
                true,
                "OpenTunnel identity",
                "not set up yet (created once on the first remote session)",
            );
        }
        Err(e) => {
            good &= print_check(
                false,
                "OpenTunnel identity",
                &format!("unreadable at {} ({e})", ot_home.display()),
            );
        }
    }
    let dir_err = fs::create_dir_all(&home)
        .and_then(|()| tempfile::NamedTempFile::new_in(&home).map(|_| ()))
        .err();
    good &= print_check(
        dir_err.is_none(),
        &format!("data directory {}", home.display()),
        &dir_err.map(|e| e.to_string()).unwrap_or_default(),
    );

    let checks = install::inspect_all(&Env::default_env(), &bin, crate::DEFAULT_EXTENSION_ID);
    if checks.is_empty() {
        good &= print_check(false, "browsers", "no supported browser found");
    }
    let mut any_ext = false;
    for c in &checks {
        good &= print_check(
            c.ok,
            &format!("{} registration", c.browser.name),
            &c.problem,
        );
        if install::has_extension(&c.browser, crate::DEFAULT_EXTENSION_ID) {
            any_ext = true;
        }
    }
    print_check(
        any_ext,
        "extension installed in a browser profile",
        if any_ext {
            ""
        } else {
            "not found (unpacked extensions are not detected)"
        },
    );

    if matches!(
        control(reqwest::Method::GET, "/status").await,
        Ok(resp) if resp.status().is_success()
    ) {
        print_check(true, "session", "running (see fastmark status)");
    } else {
        print_check(true, "session", "none running");
    }

    if !good {
        println!("\nSome checks failed. Reinstalling the app usually fixes registration problems.");
        return 1;
    }
    0
}

fn install_cmd(args: &[String]) -> i32 {
    let mut ext_id = crate::DEFAULT_EXTENSION_ID.to_owned();
    let mut zip_path: Option<PathBuf> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--extension-id" | "-extension-id" if i + 1 < args.len() => {
                ext_id = args[i + 1].clone();
                i += 2;
            }
            s if s.starts_with("--extension-id=") => {
                ext_id = s["--extension-id=".len()..].to_owned();
                i += 1;
            }
            "--extension-zip" | "-extension-zip" if i + 1 < args.len() => {
                zip_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            s if s.starts_with("--extension-zip=") => {
                zip_path = Some(PathBuf::from(&s["--extension-zip=".len()..]));
                i += 1;
            }
            other => {
                eprintln!("unknown install option {other:?}");
                return 2;
            }
        }
    }

    if let Some(zp) = zip_path {
        let dir = install::extension_dir(&home_dir());
        if let Err(e) = install::unpack_extension(&zp, &dir) {
            eprintln!("unpacking the extension: {e}");
            return 1;
        }
        println!("Extension unpacked to {}", dir.display());
    }

    let results = match install::install_all(&Env::default_env(), &self_exe(), &ext_id) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{e}");
            return 1;
        }
    };
    if results.is_empty() {
        println!("No supported browser found (Chrome, Edge, Brave, Chromium, Vivaldi, Arc).");
        return 3;
    }
    let mut failed = false;
    let mut found = false;
    for r in results {
        if let Some(err) = r.err {
            failed = true;
            println!("{}: could not register ({err})", r.browser.name);
        } else {
            println!("{}: registered", r.browser.name);
            found |= r.has_extension;
        }
    }
    if failed {
        return 1;
    }
    if !found {
        // Exit code 4 tells the install script to open the store page.
        return 4;
    }
    0
}

async fn uninstall_cmd(args: &[String]) -> i32 {
    let yes = args.first().is_some_and(|a| a == "--yes" || a == "-y");
    let home = home_dir();
    if !yes {
        print!(
            "This removes the Fastmark app, its browser registrations and all saved items in {}.\nContinue? [y/N] ",
            home.display()
        );
        let _ = io::stdout().flush();
        let mut line = String::new();
        let _ = io::stdin().lock().read_line(&mut line);
        let a = line.trim().to_ascii_lowercase();
        if a != "y" && a != "yes" {
            println!("Cancelled.");
            return 1;
        }
    }
    if quit_running().await {
        tokio::time::sleep(Duration::from_millis(1000)).await;
    }
    let bin = self_exe();
    let bin_dir = bin.parent().unwrap_or_else(|| Path::new("."));
    for err in install::uninstall_all(&Env::default_env(), bin_dir) {
        eprintln!("warning: {err}");
    }
    if let Err(e) = remove_all(&home) {
        eprintln!("warning: {e}");
    }
    println!(
        "Fastmark app removed. Remove the browser extension from the browser's extensions page."
    );
    0
}

async fn update_cmd(args: &[String]) -> i32 {
    let mut pre = false;
    let mut stable = false;
    for a in args {
        match a.as_str() {
            "--prerelease" | "-prerelease" => pre = true,
            "--stable" | "-stable" => stable = true,
            other => {
                eprintln!("unknown update option {other:?}");
                return 2;
            }
        }
    }
    let home = home_dir();
    if (pre || stable)
        && let Err(e) = update::set_prerelease(&home, pre && !stable)
    {
        eprintln!("{e}");
        return 1;
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Couldn't initialize HTTP client: {e}");
            return 1;
        }
    };
    cleanup_old();

    let rel = match update::latest(&client, update::prerelease(&home, crate::VERSION)).await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("Couldn't check for updates: {e}");
            return 1;
        }
    };
    if !update::newer(crate::VERSION, &rel.version) {
        println!("Fastmark {} is up to date.", crate::VERSION);
        return 0;
    }
    println!("Updating Fastmark {} to {}...", crate::VERSION, rel.version);
    let tmp = match tempfile::Builder::new()
        .prefix("fastmark-update-")
        .tempdir()
    {
        Ok(d) => d,
        Err(e) => {
            eprintln!("{e}");
            return 1;
        }
    };
    let base = update::download_base(&rel.version);
    let bin = self_exe();
    let allowed = bin
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(update::ALLOWED_SIGNERS);
    let script = match update::prepare(&client, &base, &allowed, tmp.path()).await {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Update stopped: {e}");
            return 1;
        }
    };
    if quit_running().await {
        tokio::time::sleep(Duration::from_millis(1000)).await;
    }
    let moved = move_aside_self(&bin);
    let status = update::install_command(&script, &base).status();
    match status {
        Ok(st) if st.success() => {}
        other => {
            if moved && !bin.exists() {
                let _ = fs::rename(old_path(&bin), &bin);
            }
            eprintln!("The install script failed: {other:?}");
            return 1;
        }
    }
    println!("Updated to {}.", rel.version);
    let ext_dir = install::extension_dir(&home);
    if ext_dir.join("manifest.json").is_file() {
        println!(
            "If you loaded the extension unpacked from {}, click Reload on Fastmark in your browser's extensions page.",
            ext_dir.display()
        );
    }
    0
}

fn old_path(bin: &Path) -> PathBuf {
    let mut os = bin.as_os_str().to_os_string();
    os.push(".old");
    PathBuf::from(os)
}

fn move_aside_self(bin: &Path) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let old = old_path(bin);
    let _ = fs::remove_file(&old);
    fs::rename(bin, &old).is_ok()
}

fn cleanup_old() {
    if cfg!(windows) {
        let _ = fs::remove_file(old_path(&self_exe()));
    }
}

fn spawn_detached_update(bin: &Path) -> Result<(), String> {
    use std::process::Stdio;
    let mut cmd = Command::new(bin);
    cmd.arg("update")
        .current_dir(env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NO_WINDOW);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("couldn't start updater: {e}"))
}

#[cfg(windows)]
fn remove_all(home: &Path) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    let home = fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
    let home = home
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .map(PathBuf::from)
        .unwrap_or(home);
    // Remove everything we can immediately (only the running exe and its parent dir stay locked).
    let _ = fs::remove_dir_all(&home);
    if !home.exists() {
        return Ok(());
    }
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // Pass the path via env var + raw_arg so cmd.exe never receives escaped \" quotes,
    // and run from %TEMP% so cmd.exe itself doesn't hold a directory handle on `home`.
    let mut cmd = Command::new("cmd");
    cmd.current_dir(env::temp_dir())
        .env("FASTMARK_RM_DIR", &home)
        .raw_arg(
            "/C ping -n 2 127.0.0.1 >NUL & rmdir /S /Q \"%FASTMARK_RM_DIR%\" & if exist \"%FASTMARK_RM_DIR%\" (ping -n 3 127.0.0.1 >NUL & rmdir /S /Q \"%FASTMARK_RM_DIR%\")",
        )
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(DETACHED_PROCESS | CREATE_NO_WINDOW);
    cmd.spawn()?;
    Ok(())
}

#[cfg(not(windows))]
fn remove_all(home: &Path) -> io::Result<()> {
    match fs::remove_dir_all(home) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}
