//! Tunnel supervisors for a session: an embedded OpenTunnel link (the managed
//! default) and user-supplied Custom commands, plus the public readiness probe.

use opentunnel::{
    Client, ClientOptions, Route, Routes, State as OpenTunnelState, Status as OpenTunnelStatus,
    Storage, Tunnel as OpenTunnel,
};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, watch};

/// Profile name OpenTunnel uses inside Fastmark's private storage directory.
pub const OPEN_TUNNEL_PROFILE: &str = "fastmark";

/// Extracts any public HTTPS tunnel URL from a custom command's output, skipping
/// common documentation/marketing domains. Cloudflare quick tunnels, localhost.run
/// and other user-run tunnels are all valid Custom targets.
pub fn find_custom_url(line: &str) -> Option<String> {
    let mut rest = line;
    while let Some(pos) = rest.find("https://") {
        let cand = &rest[pos..];
        let after = &cand["https://".len()..];
        let end = after
            .find(|c: char| {
                !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.' || c == ':')
            })
            .unwrap_or(after.len());
        let host = after[..end].trim_end_matches('.');
        let blocked = host.is_empty()
            || !host.contains('.')
            || host == "cloudflare.com"
            || host.ends_with(".cloudflare.com")
            || host == "localhost.run"
            || host.ends_with(".localhost.run")
            || host == "github.com"
            || host.ends_with(".github.com");
        if !blocked {
            return Some(format!("https://{host}"));
        }
        rest = &cand["https://".len()..];
    }
    None
}

/// Matches a loopback URL printed by the test-only local stub.
pub fn find_stub_url(line: &str) -> Option<String> {
    let mut rest = line;
    while let Some(pos) = rest.find("http://127.0.0.1:") {
        let cand = &rest[pos..];
        let after = &cand["http://127.0.0.1:".len()..];
        let digits = after
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(after.len());
        if digits > 0 {
            return Some(format!("http://127.0.0.1:{}", &after[..digits]));
        }
        rest = &cand["http://127.0.0.1:".len()..];
    }
    None
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TunnelState {
    pub url: String,
    pub up: bool,
    pub err: String,
    /// One-time OpenTunnel identity/certificate setup is in progress.
    pub provisioning: bool,
    /// A tunnel attempt is starting but has not attached yet.
    pub starting: bool,
}

pub type ProbeFn =
    Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync>;
pub type MatcherFn = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum TunnelKind {
    /// Embedded OpenTunnel client with a persistent per-install identity.
    #[default]
    OpenTunnel,
    /// User-supplied shell command template (`{port}`, `{target}`) with optional fixed HTTPS URL.
    Custom { command: String, fixed_url: String },
    /// Test-only local stand-in (`FASTMARK_TUNNEL_STUB=1`); never selectable from settings.
    Stub,
}

pub struct Manager {
    /// Executable for Custom/Stub tunnels. Unused by OpenTunnel.
    pub binary: String,
    /// Local target URL (`http://127.0.0.1:<port>`).
    pub target: String,
    /// Directory holding the persistent OpenTunnel profile.
    pub open_tunnel_home: PathBuf,
    pub kind: TunnelKind,
    pub matcher: MatcherFn,
    pub probe: Option<ProbeFn>,
    pub on_change: Option<Arc<dyn Fn(TunnelState) + Send + Sync>>,
    pub start_timeout: Duration,
    pub min_backoff: Duration,
    pub max_backoff: Duration,
    pub max_failures: usize,
    state: Mutex<TunnelState>,
}

impl Manager {
    pub fn new(binary: String, target: String, open_tunnel_home: PathBuf) -> Self {
        Self {
            binary,
            target,
            open_tunnel_home,
            kind: TunnelKind::OpenTunnel,
            matcher: Arc::new(find_custom_url),
            probe: None,
            on_change: None,
            start_timeout: Duration::from_secs(90),
            min_backoff: Duration::from_secs(2),
            max_backoff: Duration::from_secs(2 * 60),
            max_failures: 8,
            state: Mutex::new(TunnelState::default()),
        }
    }

    pub fn with_kind(mut self, kind: TunnelKind) -> Self {
        if matches!(kind, TunnelKind::Stub) {
            self.matcher = Arc::new(find_stub_url);
        }
        self.kind = kind;
        self
    }

    fn set(&self, s: TunnelState) {
        *self.state.lock().unwrap() = s.clone();
        if let Some(cb) = &self.on_change {
            cb(s);
        }
    }

    pub fn state(&self) -> TunnelState {
        self.state.lock().unwrap().clone()
    }

    /// Runs the selected tunnel until stopped. OpenTunnel manages its own
    /// reconnect loop; Custom/Stub children are restarted with backoff.
    pub async fn run(&self, stop: watch::Receiver<bool>) {
        match &self.kind {
            TunnelKind::OpenTunnel => self.run_open_tunnel(stop).await,
            TunnelKind::Custom { .. } | TunnelKind::Stub => self.run_child(stop).await,
        }
    }

    fn fail(&self, message: String) {
        self.set(TunnelState {
            err: message,
            ..Default::default()
        });
    }

    /// A failure the supervisor will not retry. The "gave up: " marker tells
    /// the Side Panel to show it as a failed link rather than "Reconnecting…".
    fn fail_terminal(&self, message: String) {
        self.fail(format!("gave up: {message}"));
    }

    async fn run_open_tunnel(&self, mut stop: watch::Receiver<bool>) {
        let client = open_tunnel_client(&self.open_tunnel_home);
        let target = self
            .target
            .strip_prefix("http://")
            .unwrap_or(&self.target)
            .trim_end_matches('/')
            .to_owned();
        let mut backoff = self.min_backoff;
        let mut repairs = 0u8;

        loop {
            if *stop.borrow() {
                return;
            }

            let existing = match client.get(OPEN_TUNNEL_PROFILE) {
                Ok(identity) => identity,
                Err(e) => {
                    self.fail_terminal(format!(
                        "OpenTunnel identity at {} is unreadable: {e}",
                        self.open_tunnel_home.display()
                    ));
                    return;
                }
            };

            // A stored identity is the fast path: connect immediately. The
            // upstream client refreshes renewed certificates in the background,
            // so later sessions do not wait for an API round-trip or issuance.
            let identity = match existing {
                Some(identity) => identity,
                None => match self.ensure_identity(&client, &mut stop).await {
                    Setup::Ready(identity) => identity,
                    Setup::Stopped => return,
                    Setup::Failed(e) => {
                        self.fail_terminal(format!(
                            "OpenTunnel setup failed: {e}. Use Local or Custom, or try again."
                        ));
                        return;
                    }
                },
            };

            if !valid_hostname(&identity.hostname) {
                self.fail_terminal(
                    "OpenTunnel identity has an invalid hostname; refusing to publish it"
                        .to_owned(),
                );
                return;
            }

            let route = match random_route() {
                Ok(route) => route,
                Err(e) => {
                    self.fail_terminal(format!("OpenTunnel route: {e}"));
                    return;
                }
            };
            let mut routes = Routes::new();
            routes.insert(route.clone(), Route::new(target.clone()));
            let tunnel = match client.connect(OPEN_TUNNEL_PROFILE, routes) {
                Ok(tunnel) => tunnel,
                Err(e) => {
                    self.fail_terminal(format!("OpenTunnel could not start: {e}"));
                    return;
                }
            };
            let url = format!("https://{route}.{}", identity.hostname);
            let started = Instant::now();
            let end = self.monitor(tunnel, url, &mut stop).await;
            match end {
                End::Stopped => return,
                End::Retry => {
                    if started.elapsed() > Duration::from_secs(60) {
                        backoff = self.min_backoff;
                    }
                    if wait_or_stop(&mut stop, backoff).await {
                        return;
                    }
                    backoff = (backoff * 2).min(self.max_backoff);
                }
                End::Fatal(error) => {
                    if error.contains("cert_not_ready") && repairs < 3 {
                        repairs += 1;
                        eprintln!(
                            "fastmark: OpenTunnel certificate not ready; refreshing identity"
                        );
                        match self.ensure_identity(&client, &mut stop).await {
                            Setup::Ready(_) => {
                                backoff = self.min_backoff;
                                continue;
                            }
                            Setup::Stopped => return,
                            Setup::Failed(e) => {
                                self.fail_terminal(format!(
                                    "OpenTunnel certificate setup failed: {e}"
                                ));
                                return;
                            }
                        }
                    }
                    if error.contains("bad_token") && repairs < 3 {
                        repairs += 1;
                        eprintln!(
                            "fastmark: OpenTunnel rejected the stored identity; creating a new one"
                        );
                        let _ = client.storage().remove(OPEN_TUNNEL_PROFILE);
                        match self.ensure_identity(&client, &mut stop).await {
                            Setup::Ready(_) => {
                                backoff = self.min_backoff;
                                continue;
                            }
                            Setup::Stopped => return,
                            Setup::Failed(e) => {
                                self.fail_terminal(format!("OpenTunnel setup failed: {e}"));
                                return;
                            }
                        }
                    }
                    let detail = if error.is_empty() {
                        "OpenTunnel stopped".to_owned()
                    } else {
                        format!("OpenTunnel stopped: {error}")
                    };
                    self.fail_terminal(format!(
                        "{detail}. Switch to Local or Custom, or try again in a new session."
                    ));
                    return;
                }
            }
        }
    }

    /// Ensures a stored OpenTunnel identity, showing the one-time provisioning
    /// state while creation or certificate issuance runs. Dropping this future
    /// on stop is safe: the upstream client saves a pending identity first and
    /// resumes it on the next attempt.
    async fn ensure_identity(&self, client: &Client, stop: &mut watch::Receiver<bool>) -> Setup {
        if *stop.borrow() {
            return Setup::Stopped;
        }
        self.set(TunnelState {
            provisioning: true,
            ..Default::default()
        });
        let ensure = client.ensure(OPEN_TUNNEL_PROFILE);
        tokio::pin!(ensure);
        let result = tokio::select! {
            res = &mut ensure => res,
            _ = stop.changed() => return Setup::Stopped,
        };
        match result {
            Ok(identity) => {
                self.set(TunnelState {
                    starting: true,
                    ..Default::default()
                });
                Setup::Ready(identity)
            }
            Err(e) => Setup::Failed(e.to_string()),
        }
    }

    /// Keeps the link published only while OpenTunnel is attached and the
    /// Fastmark probe succeeds. Reconnects are handled by the upstream client.
    async fn monitor(
        &self,
        tunnel: OpenTunnel,
        url: String,
        stop: &mut watch::Receiver<bool>,
    ) -> End {
        let mut status = tunnel.status_watch();
        let (probe_tx, mut probe_rx) = mpsc::unbounded_channel::<(u64, Result<(), String>)>();
        let mut mon = Monitor {
            generation: 0,
            attached: false,
            probe_task: None,
            probe_tx,
        };
        let probe = self.probe.clone();
        let timeout = self.start_timeout;

        let initial = { status.borrow_and_update().clone() };
        let fatal = initial.last_error.clone().unwrap_or_default();
        if !self.handle_status(&initial, &mut mon, &url, &probe, timeout) {
            mon.abort_probe();
            let _ = tunnel.close().await;
            return End::Fatal(fatal);
        }

        loop {
            tokio::select! {
                _ = stop.changed() => {
                    if *stop.borrow() {
                        mon.abort_probe();
                        let _ = tunnel.close().await;
                        return End::Stopped;
                    }
                }
                changed = status.changed() => {
                    if changed.is_err() {
                        mon.abort_probe();
                        let _ = tunnel.close().await;
                        return End::Fatal("tunnel closed unexpectedly".to_owned());
                    }
                    let st = { status.borrow_and_update().clone() };
                    let fatal = st.last_error.clone().unwrap_or_default();
                    let keep_going = self.handle_status(&st, &mut mon, &url, &probe, timeout);
                    if !keep_going {
                        mon.abort_probe();
                        let _ = tunnel.close().await;
                        return End::Fatal(fatal);
                    }
                }
                Some((generation, result)) = probe_rx.recv() => {
                    if generation == mon.generation && mon.attached {
                        match result {
                            Ok(()) => {
                                self.set(TunnelState {
                                    url: url.clone(),
                                    up: true,
                                    ..Default::default()
                                });
                            }
                            Err(e) => {
                                self.fail(format!("OpenTunnel link not reachable: {e}"));
                                mon.abort_probe();
                                let _ = tunnel.close().await;
                                return End::Retry;
                            }
                        }
                    }
                }
            }
        }
    }

    /// Applies one upstream status update. Returns false when the tunnel
    /// stopped and cannot continue on its own.
    fn handle_status(
        &self,
        st: &OpenTunnelStatus,
        mon: &mut Monitor,
        url: &str,
        probe: &Option<ProbeFn>,
        timeout: Duration,
    ) -> bool {
        match st.state {
            OpenTunnelState::Connected => {
                if mon.attached {
                    return true;
                }
                mon.abort_probe();
                mon.attached = true;
                let generation = mon.generation;
                match probe {
                    Some(probe) => {
                        let probe = probe.clone();
                        let url = url.to_owned();
                        let tx = mon.probe_tx.clone();
                        mon.probe_task = Some(tokio::spawn(async move {
                            run_probe(probe, url, timeout, generation, tx).await;
                        }));
                    }
                    None => {
                        let _ = mon.probe_tx.send((generation, Ok(())));
                    }
                }
                true
            }
            OpenTunnelState::Reconnecting => {
                mon.lose();
                self.fail(
                    st.last_error
                        .clone()
                        .unwrap_or_else(|| "connection lost; reconnecting".to_owned()),
                );
                true
            }
            OpenTunnelState::Stopped => {
                mon.lose();
                false
            }
            OpenTunnelState::WaitingRoutes | OpenTunnelState::Connecting => true,
        }
    }

    fn target_port(&self) -> &str {
        self.target.rsplit(':').next().unwrap_or("80")
    }

    fn build_command(&self) -> Command {
        match &self.kind {
            TunnelKind::Custom { command, .. } => {
                let expanded = command
                    .replace("{target}", &self.target)
                    .replace("{port}", self.target_port());
                let mut cmd = if cfg!(windows) {
                    let mut c = Command::new("cmd");
                    c.args(["/C", &expanded]);
                    c
                } else {
                    let mut c = Command::new("sh");
                    c.args(["-c", &expanded]);
                    c
                };
                cmd.stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                cmd
            }
            TunnelKind::Stub => {
                let mut cmd = Command::new(&self.binary);
                cmd.args(["--url", &self.target])
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                cmd
            }
            TunnelKind::OpenTunnel => unreachable!("OpenTunnel is not a child process"),
        }
    }

    async fn run_child(&self, mut stop: watch::Receiver<bool>) {
        let mut backoff = self.min_backoff;
        let mut failures = 0usize;

        while !*stop.borrow() {
            let started = Instant::now();
            let err = self.once(stop.clone()).await;
            if *stop.borrow() {
                break;
            }
            if started.elapsed() > Duration::from_secs(60) {
                backoff = self.min_backoff;
                failures = 0;
            }
            failures += 1;
            let msg = err.unwrap_or_else(|| "tunnel stopped".to_owned());
            if failures >= self.max_failures {
                self.set(TunnelState {
                    url: String::new(),
                    up: false,
                    err: format!(
                        "gave up after {failures} tries ({msg}); end the session and start a new one to try again"
                    ),
                    ..Default::default()
                });
                return;
            }
            self.set(TunnelState {
                url: String::new(),
                up: false,
                err: msg,
                ..Default::default()
            });
            tokio::select! {
                _ = tokio::time::sleep(backoff) => {}
                _ = stop.changed() => {}
            }
            backoff = (backoff * 2).min(self.max_backoff);
        }
        self.set(TunnelState::default());
    }

    async fn once(&self, mut stop: watch::Receiver<bool>) -> Option<String> {
        let mut cmd = self.build_command();
        cmd.kill_on_drop(true);

        #[cfg(target_os = "linux")]
        unsafe {
            cmd.pre_exec(|| {
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
                Ok(())
            });
        }

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return Some(format!("start tunnel: {e}")),
        };

        #[cfg(windows)]
        win_job::attach(&child);

        let fixed_url = match &self.kind {
            TunnelKind::Custom { fixed_url, .. } if !fixed_url.is_empty() => {
                Some(fixed_url.clone())
            }
            _ => None,
        };

        let (url_tx, mut url_rx) = tokio::sync::oneshot::channel::<String>();
        let url_tx = Arc::new(Mutex::new(Some(url_tx)));
        let last_err = Arc::new(Mutex::new(String::new()));

        let spawn_reader = |pipe: Option<Box<dyn tokio::io::AsyncRead + Unpin + Send>>| {
            let Some(pipe) = pipe else { return };
            let utx = url_tx.clone();
            let err_ref = last_err.clone();
            let matcher = self.matcher.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(pipe).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if let Some(u) = matcher(&line)
                        && let Some(sender) = utx.lock().unwrap().take()
                    {
                        let _ = sender.send(u);
                    }
                    if line.contains(" ERR ")
                        || line.contains("provisioning failed")
                        || line.contains("Permission denied")
                        || line.contains("Connection refused")
                    {
                        *err_ref.lock().unwrap() = line;
                    }
                }
            });
        };

        spawn_reader(
            child
                .stderr
                .take()
                .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        );
        spawn_reader(
            child
                .stdout
                .take()
                .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        );

        let format_exit = |status: std::io::Result<std::process::ExitStatus>| -> String {
            let detail = last_err.lock().unwrap().clone();
            if !detail.is_empty() {
                return format!("tunnel exited: {detail}");
            }
            format!("tunnel exited before printing a URL: {status:?}")
        };

        let deadline = tokio::time::Instant::now() + self.start_timeout;

        let url = if let Some(u) = fixed_url {
            u
        } else {
            tokio::select! {
                res = &mut url_rx => match res {
                    Ok(u) => u,
                    Err(_) => {
                        let status = child.wait().await;
                        return Some(format_exit(status));
                    }
                },
                status = child.wait() => {
                    return Some(format_exit(status));
                }
                _ = tokio::time::sleep_until(deadline) => {
                    stop_child(&mut child).await;
                    return Some(format!("tunnel printed no URL within {:?}", self.start_timeout));
                }
                _ = stop.changed() => {
                    if *stop.borrow() {
                        stop_child(&mut child).await;
                        return None;
                    }
                    return Some("stopped".to_owned());
                }
            }
        };

        if let Some(probe) = &self.probe {
            enum ProbeEvent {
                Ready,
                Failed(String),
                Exited(std::io::Result<std::process::ExitStatus>),
                Deadline,
                Stopped,
            }
            loop {
                if *stop.borrow() {
                    stop_child(&mut child).await;
                    return None;
                }
                let probe_fut = tokio::time::timeout(Duration::from_secs(5), probe(url.clone()));
                let ev = tokio::select! {
                    r = probe_fut => match r {
                        Ok(Ok(())) => ProbeEvent::Ready,
                        Ok(Err(e)) => ProbeEvent::Failed(e),
                        Err(_) => ProbeEvent::Failed("probe timeout".to_owned()),
                    },
                    status = child.wait() => ProbeEvent::Exited(status),
                    _ = tokio::time::sleep_until(deadline) => ProbeEvent::Deadline,
                    _ = stop.changed() => ProbeEvent::Stopped,
                };
                match ev {
                    ProbeEvent::Ready => break,
                    ProbeEvent::Exited(status) => {
                        return Some(format!("tunnel exited: {status:?}"));
                    }
                    ProbeEvent::Deadline => {
                        stop_child(&mut child).await;
                        return Some(format!("tunnel {url} not reachable: timed out"));
                    }
                    ProbeEvent::Stopped => {
                        if *stop.borrow() {
                            stop_child(&mut child).await;
                            return None;
                        }
                        return Some("stopped".to_owned());
                    }
                    ProbeEvent::Failed(err) => {
                        let next = tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(750)) => None,
                            status = child.wait() => Some(ProbeEvent::Exited(status)),
                            _ = tokio::time::sleep_until(deadline) => Some(ProbeEvent::Deadline),
                            _ = stop.changed() => Some(ProbeEvent::Stopped),
                        };
                        match next {
                            None => {}
                            Some(ProbeEvent::Exited(status)) => {
                                return Some(format!("tunnel exited: {status:?}"));
                            }
                            Some(ProbeEvent::Deadline) => {
                                stop_child(&mut child).await;
                                return Some(format!("tunnel {url} not reachable: {err}"));
                            }
                            Some(ProbeEvent::Stopped) => {
                                if *stop.borrow() {
                                    stop_child(&mut child).await;
                                    return None;
                                }
                                return Some("stopped".to_owned());
                            }
                            Some(ProbeEvent::Ready | ProbeEvent::Failed(_)) => {}
                        }
                    }
                }
            }
        }

        self.set(TunnelState {
            url,
            up: true,
            ..Default::default()
        });

        tokio::select! {
            status = child.wait() => Some(format!("tunnel exited: {status:?}")),
            _ = stop.changed() => {
                if *stop.borrow() {
                    stop_child(&mut child).await;
                    None
                } else {
                    Some("stopped".to_owned())
                }
            }
        }
    }
}

async fn stop_child(child: &mut tokio::process::Child) {
    let _ = child.kill().await;
    let _ = child.wait().await;
}

enum Setup {
    Ready(opentunnel::Identity),
    Stopped,
    Failed(String),
}

enum End {
    Stopped,
    Retry,
    Fatal(String),
}

struct Monitor {
    generation: u64,
    attached: bool,
    probe_task: Option<tokio::task::JoinHandle<()>>,
    probe_tx: mpsc::UnboundedSender<(u64, Result<(), String>)>,
}

impl Monitor {
    fn abort_probe(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        if let Some(task) = self.probe_task.take() {
            task.abort();
        }
    }

    fn lose(&mut self) {
        self.attached = false;
        self.abort_probe();
    }
}

/// Reads the stored OpenTunnel identity for diagnostics (`fastmark doctor`)
/// without making any network request.
pub fn stored_identity(home: &Path) -> Result<Option<opentunnel::Identity>, String> {
    open_tunnel_client(home)
        .get(OPEN_TUNNEL_PROFILE)
        .map_err(|e| e.to_string())
}

fn open_tunnel_client(home: &Path) -> Client {
    let api = std::env::var("OPENTUNNEL_API")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .and_then(|v| v.parse::<url::Url>().ok());
    Client::new(ClientOptions {
        api,
        storage: Some(Storage::at(home)),
        ca_cert: None,
    })
}

/// The OpenTunnel API returns `<id>.opentunnel.xyz`, but the hostname is read
/// from local storage at publish time, so validate it before building a link.
fn valid_hostname(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host.contains('.')
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

fn random_route() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(hex::encode(bytes))
}

async fn wait_or_stop(stop: &mut watch::Receiver<bool>, delay: Duration) -> bool {
    if *stop.borrow() {
        return true;
    }
    tokio::select! {
        _ = tokio::time::sleep(delay) => *stop.borrow(),
        _ = stop.changed() => *stop.borrow(),
    }
}

async fn run_probe(
    probe: ProbeFn,
    url: String,
    timeout: Duration,
    generation: u64,
    tx: mpsc::UnboundedSender<(u64, Result<(), String>)>,
) {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let last_err = match tokio::time::timeout(Duration::from_secs(5), probe(url.clone())).await
        {
            Ok(Ok(())) => {
                let _ = tx.send((generation, Ok(())));
                return;
            }
            Ok(Err(e)) => e,
            Err(_) => "probe timed out".to_owned(),
        };
        if tokio::time::Instant::now() >= deadline {
            let _ = tx.send((generation, Err(last_err)));
            return;
        }
        tokio::time::sleep(Duration::from_millis(750)).await;
    }
}

/// Checks the public link end-to-end through the tunnel. The OpenTunnel
/// hostname is persistent (wildcard DNS is already live), so a normal trusted
/// HTTPS request is enough; the probe header keeps this read from counting as
/// "Agent connected".
static PROBE_CLIENT: LazyLock<Result<reqwest::Client, String>> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| format!("client: {e}"))
});

pub async fn probe_link(base: &str, secret: &str, probe_token: &str) -> Result<(), String> {
    let client = PROBE_CLIENT.as_ref().map_err(|e| e.clone())?;
    let url = format!("{base}/s/{secret}/");
    let resp = client
        .get(&url)
        .header(crate::agentapi::PROBE_HEADER, probe_token)
        .send()
        .await
        .map_err(|e| format!("probe: {e}"))?;
    if resp.status() != reqwest::StatusCode::OK {
        return Err(format!("probe status {}", resp.status().as_u16()));
    }
    Ok(())
}

/// Ensures child tunnel processes die immediately when `fastmark.exe` exits or
/// is terminated on Windows (matching `PR_SET_PDEATHSIG` on Linux).
#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::sync::OnceLock;

    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;

    #[repr(C)]
    struct BasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct ExtendedLimitInformation {
        basic_limit_information: BasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attrs: *mut c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            info_class: u32,
            info: *const c_void,
            info_len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    pub fn job_handle() -> Option<usize> {
        static JOB: OnceLock<usize> = OnceLock::new();
        let h = *JOB.get_or_init(|| unsafe {
            let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if job.is_null() {
                return 0;
            }
            let mut info: ExtendedLimitInformation = zeroed();
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&raw const info).cast(),
                size_of::<ExtendedLimitInformation>() as u32,
            );
            if ok == 0 {
                CloseHandle(job);
                return 0;
            }
            job as usize
        });
        (h != 0).then_some(h)
    }

    pub fn attach(child: &tokio::process::Child) {
        if let (Some(job), Some(handle)) = (job_handle(), child.raw_handle()) {
            unsafe {
                let _ = AssignProcessToJobObject(job as *mut c_void, handle.cast());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_matchers() {
        assert_eq!(
            find_custom_url("Forwarding https://abc-123.ngrok-free.app -> http://127.0.0.1:8080"),
            Some("https://abc-123.ngrok-free.app".into())
        );
        assert_eq!(
            find_custom_url("INF |  https://quiet-river-1234.trycloudflare.com  |"),
            Some("https://quiet-river-1234.trycloudflare.com".into())
        );
        assert_eq!(
            find_custom_url("See https://developers.cloudflare.com/cloudflare-one/"),
            None
        );
        assert_eq!(
            find_stub_url("INF |  http://127.0.0.1:4321  |"),
            Some("http://127.0.0.1:4321".into())
        );
    }

    #[test]
    fn hostname_validation_rejects_link_injection() {
        assert!(valid_hostname("vqte2h3sbgns.opentunnel.xyz"));
        assert!(!valid_hostname(""));
        assert!(!valid_hostname("localhost"));
        assert!(!valid_hostname("evil.example/path"));
        assert!(!valid_hostname("-bad.example"));
        assert!(!valid_hostname("UPPER.example"));
    }

    #[test]
    fn random_route_is_a_valid_dns_label() {
        let route = random_route().unwrap();
        assert_eq!(route.len(), 16);
        assert!(route.bytes().all(|b| b.is_ascii_hexdigit()));
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_object_initializes() {
        assert!(win_job::job_handle().is_some());
    }
}
