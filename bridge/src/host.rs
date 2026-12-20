//! Native messaging host runtime: one process is one review session.

use crate::agentapi::Server;
use crate::item::{self, Item, Status};
use crate::nm::{Envelope, NmError, Reader, Writer};
use crate::session::{Session, Settings, new_secret};
use crate::store::{Filter, OPEN_STATUSES, Store};
use crate::tunnel::{self, Manager, ProbeFn, TunnelKind, TunnelState};
use crate::update::Release;
use axum::Router;
use axum::extract::State as AxumState;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::future::Future;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch};

/// Grace period letting waiting agents receive 410 before closing the tunnel.
pub const END_GRACE: Duration = Duration::from_millis(750);

pub type UpdateCheckFn =
    Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Option<Release>> + Send>> + Send + Sync>;
pub type TriggerUpdateFn = Arc<dyn Fn() -> Result<(), String> + Send + Sync>;

pub struct Config {
    pub home: PathBuf,
    /// Test-only local stub executable (`FASTMARK_TUNNEL_STUB=1`).
    pub tunnel_stub_bin: Option<String>,
    pub allowed_origins: Vec<String>,
    pub origin: String,
    pub version: String,
    pub probe_override: Option<ProbeFn>,
    pub idle_tick: Duration,
    pub check_update: Option<UpdateCheckFn>,
    pub trigger_update: Option<TriggerUpdateFn>,
    /// On-disk bridge executable, watched for changes while running.
    pub self_path: Option<PathBuf>,
    pub end_grace: Duration,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            home: PathBuf::new(),
            tunnel_stub_bin: None,
            allowed_origins: Vec::new(),
            origin: String::new(),
            version: crate::VERSION.to_owned(),
            probe_override: None,
            idle_tick: Duration::from_secs(15),
            check_update: None,
            trigger_update: None,
            self_path: None,
            end_grace: END_GRACE,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SiteSession {
    pub link: String,
    pub prompt: String,
    pub agent_connected: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct State {
    pub session_id: String,
    pub started: bool,
    pub link: String,
    pub prompt: String,
    pub tunnel: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tunnel_error: String,
    pub local_only: bool,
    pub agent_connected: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dead_links: Vec<String>,
    pub ended: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub update: Option<Release>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub bridge_update: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sites: BTreeMap<String, SiteSession>,
}

pub fn prompt(link: &str) -> String {
    format!(
        "Connect to my Fastmark review session: {link} Read it with curl, follow the instructions there, and wait for my feedback."
    )
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HelloPayload {
    #[serde(default)]
    pub version: String,
    /// Legacy field from older extensions; local file drift is detected extension-side now.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub build_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<Settings>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub check: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileMeta {
    len: u64,
    modified: Option<std::time::SystemTime>,
}

fn file_meta(path: &Path) -> Option<FileMeta> {
    let m = fs::metadata(path).ok()?;
    Some(FileMeta {
        len: m.len(),
        modified: m.modified().ok(),
    })
}

fn check_bridge_update<W: Write + Send + 'static>(
    sh: &SharedHost<W>,
    self_path: Option<&Path>,
    initial_meta: Option<&FileMeta>,
) {
    let bridge_update = match (self_path, initial_meta) {
        (Some(path), Some(initial)) => file_meta(path).is_some_and(|current| current != *initial),
        _ => false,
    };
    if bridge_update != sh.state.lock().unwrap().bridge_update {
        sh.set_state(|s| s.bridge_update = bridge_update);
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeletePayload {
    #[serde(default)]
    pub id: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SendPayload {
    #[serde(default)]
    pub ids: Vec<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BlobPayload {
    pub name: String,
    pub data: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ThreadPayload {
    pub id: String,
    pub body: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeepalivePayload {
    #[serde(default)]
    pub active: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SitePayload {
    #[serde(default)]
    pub site: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TunnelSwitchPayload {
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub url: String,
}

enum TunnelAction {
    SwitchLocal,
    SwitchTunnel(TunnelKind),
}

fn tunnel_kind_from(s: &Settings) -> TunnelKind {
    match s.tunnel_mode.as_str() {
        "custom" if !s.tunnel_command.is_empty() => TunnelKind::Custom {
            command: s.tunnel_command.clone(),
            fixed_url: s.tunnel_url.clone(),
        },
        _ => TunnelKind::OpenTunnel,
    }
}

/// A site key must be exactly the http(s) origin the extension reports.
fn valid_site(site: &str) -> bool {
    match url::Url::parse(site) {
        Ok(u) => matches!(u.scheme(), "http" | "https") && u.origin().ascii_serialization() == site,
        Err(_) => false,
    }
}

fn is_false(v: &bool) -> bool {
    !*v
}

/// Moves the active root and per-site links into `dead_links` before replacing or clearing them.
fn retire_links(s: &mut State) {
    let old = std::mem::take(&mut s.link);
    push_dead_link(s, old);
    let site_links: Vec<String> = s.sites.values().map(|ss| ss.link.clone()).collect();
    for link in site_links {
        push_dead_link(s, link);
    }
}

/// Cap on retired-link history: it only feeds "link changed" notices, so the
/// newest entries are all that matter and it must not grow for a whole session.
const MAX_DEAD_LINKS: usize = 20;

fn push_dead_link(s: &mut State, link: String) {
    if link.is_empty() {
        return;
    }
    s.dead_links.push(link);
    let excess = s.dead_links.len().saturating_sub(MAX_DEAD_LINKS);
    if excess > 0 {
        s.dead_links.drain(..excess);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub pid: u32,
    pub control_port: u16,
    pub token: String,
    pub started_at: String,
}

pub fn runtime_path(home: &Path) -> PathBuf {
    home.join("run").join("session.json")
}

/// Reads the runtime record of a running bridge, if one was written.
pub fn read_runtime(home: &Path) -> Option<Runtime> {
    let raw = fs::read(runtime_path(home)).ok()?;
    serde_json::from_slice(&raw).ok()
}

/// One bridge per data directory. Held for the life of the host process so the
/// flat-file store and `run/session.json` always have a single writer.
pub struct InstanceLock {
    path: PathBuf,
}

impl Drop for InstanceLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// Whether another bridge still answers on this data directory's control
/// endpoint, used to tell a live instance from a stale lock file.
async fn bridge_alive(home: &Path) -> bool {
    let Some(rt) = read_runtime(home) else {
        return false;
    };
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(750))
        .build()
    else {
        return false;
    };
    client
        .get(format!("http://127.0.0.1:{}/status", rt.control_port))
        .header("Authorization", format!("Bearer {}", rt.token))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

async fn acquire_instance_lock(home: &Path) -> Result<InstanceLock, String> {
    let dir = home.join("run");
    fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    crate::store::set_dir_private(&dir);
    let path = dir.join("bridge.lock");
    for _ in 0..2 {
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                let _ = f.write_all(std::process::id().to_string().as_bytes());
                return Ok(InstanceLock { path });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if bridge_alive(home).await {
                    return Err(
                        "another Fastmark bridge is already running for this data directory"
                            .to_owned(),
                    );
                }
                // Stale lock from a crash: the recorded bridge no longer answers.
                let _ = fs::remove_file(&path);
            }
            Err(e) => return Err(format!("lock {}: {e}", path.display())),
        }
    }
    Err("could not acquire the Fastmark bridge lock".to_owned())
}

pub fn rand_hex(nbytes: usize) -> String {
    let mut b = vec![0u8; nbytes];
    getrandom::fill(&mut b).expect("CSPRNG failure");
    hex::encode(b)
}

/// Verifies the caller's origin against the allowed extension origins using constant-time comparison.
pub fn check_origin(origin: &str, allowed: &[String]) -> Result<(), String> {
    let ob = origin.as_bytes();
    for a in allowed {
        let ab = a.as_bytes();
        if ob.len() == ab.len() && bool::from(ob.ct_eq(ab)) {
            return Ok(());
        }
    }
    Err("caller is not the Fastmark extension".to_owned())
}

struct SharedHost<W: Write + Send + 'static> {
    writer: Writer<W>,
    state: Mutex<State>,
    tunnel_base: Mutex<String>,
    update: Mutex<Option<Release>>,
    trigger_update: Option<TriggerUpdateFn>,
    store: Arc<Store>,
    end_tx: mpsc::UnboundedSender<String>,
}

impl<W: Write + Send + 'static> SharedHost<W> {
    fn send<T: Serialize>(&self, msg_type: &str, id: &str, payload: &T) {
        if let Err(e) = self.writer.send(msg_type, id, Some(payload)) {
            eprintln!("fastmark: send {msg_type} failed: {e}");
        }
    }

    fn site_map_with(&self, sess: &Session, base: &str) -> BTreeMap<String, SiteSession> {
        let mut out = BTreeMap::new();
        for (site, secret, agent_connected) in sess.site_entries() {
            let (link, p) = if base.is_empty() {
                (String::new(), String::new())
            } else {
                let l = format!("{base}/s/{secret}/");
                let pr = prompt(&l);
                (l, pr)
            };
            out.insert(
                site,
                SiteSession {
                    link,
                    prompt: p,
                    agent_connected,
                },
            );
        }
        out
    }

    /// Site links are exposed only after the reviewer explicitly starts a session.
    fn site_map(&self, sess: &Session) -> BTreeMap<String, SiteSession> {
        if !self.state.lock().unwrap().started {
            return BTreeMap::new();
        }
        let base = self.tunnel_base.lock().unwrap().clone();
        self.site_map_with(sess, &base)
    }

    fn sync_sites(&self, sess: &Session) {
        let sites = self.site_map(sess);
        self.set_state(|s| s.sites = sites);
    }

    fn set_state(&self, f: impl FnOnce(&mut State)) {
        let snapshot = {
            let mut st = self.state.lock().unwrap();
            f(&mut st);
            st.update = self.update.lock().unwrap().clone();
            st.clone()
        };
        self.send("session.state", "", &snapshot);
    }

    fn reply_ok<T: Serialize>(&self, env: &Envelope, payload: &T) {
        self.send(&env.msg_type, &env.id, payload);
    }

    fn reply_err(&self, env: &Envelope, msg: &str) {
        self.send(&env.msg_type, &env.id, &serde_json::json!({ "error": msg }));
    }
}

pub async fn run<R, W>(
    cfg: Config,
    input: R,
    output: W,
    mut shutdown: watch::Receiver<bool>,
) -> Result<String, String>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    crate::install_tls_provider();
    check_origin(&cfg.origin, &cfg.allowed_origins)?;

    let store = Arc::new(Store::open(&cfg.home).map_err(|e| e.to_string())?);
    let mut reader = Reader::new(input);

    // Wait for initial `hello` on a blocking thread so async cancellation stays responsive.
    let first_res = tokio::task::spawn_blocking(move || {
        let env = reader.read();
        (reader, env)
    })
    .await
    .map_err(|e| format!("reader join: {e}"))?;
    let (mut reader, first) = first_res;
    let first = first.map_err(|e| format!("waiting for hello: {e}"))?;
    if first.msg_type != "hello" {
        return Err(format!("first message was {:?}, not hello", first.msg_type));
    }

    let hello: HelloPayload = first
        .payload
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw.get()).ok())
        .unwrap_or_default();
    let extension_version = hello.version.clone();
    let initial_bridge_meta = cfg.self_path.as_deref().and_then(file_meta);
    let local_self_path = cfg.self_path.clone();

    let writer = Writer::new(output);
    if hello.check {
        let _ = writer.send(
            "hello",
            &first.id,
            Some(&serde_json::json!({ "ok": true, "version": cfg.version })),
        );
        return Ok("check".to_owned());
    }

    // One bridge per data directory: the store and run/session.json need a single writer.
    let _instance = acquire_instance_lock(&cfg.home).await?;

    let settings = hello.settings.unwrap_or_default().clamp();
    let retention = Duration::from_secs(settings.retention_days as u64 * 24 * 60 * 60);
    if let Ok(n) = store.purge(retention)
        && n > 0
    {
        eprintln!("fastmark: purged {n} old items");
    }

    let (end_tx, mut end_rx) = mpsc::unbounded_channel::<String>();
    let shared = Arc::new(SharedHost {
        writer,
        state: Mutex::new(State::default()),
        tunnel_base: Mutex::new(String::new()),
        update: Mutex::new(None),
        trigger_update: cfg.trigger_update,
        store: store.clone(),
        end_tx: end_tx.clone(),
    });

    check_bridge_update(
        &shared,
        local_self_path.as_deref(),
        initial_bridge_meta.as_ref(),
    );

    let sess = Arc::new(Session::new(store.clone(), new_secret()));
    sess.set_settings(settings.clone());
    // Pre-mint unique secrets for every site that already has open/unresolved items.
    if let Ok(existing) = store.list(&Filter::default()) {
        for it in &existing {
            if it.status != Status::Accepted && !it.site.is_empty() {
                sess.secret_for_site(&it.site);
            }
        }
    }
    {
        let sh = shared.clone();
        sess.set_notify(Arc::new(move |it: &Item| {
            sh.send("item.update", "", it);
        }));
    }
    {
        let sh = shared.clone();
        let sess_ref = sess.clone();
        sess.set_agent_connected(Arc::new(move || {
            let sites = sh.site_map(&sess_ref);
            sh.set_state(|s| {
                s.agent_connected = true;
                s.sites = sites;
            });
        }));
    }

    let probe_token = rand_hex(16);
    let api = Server::new(sess.clone(), probe_token.clone());

    let api_ln = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let api_port = api_ln.local_addr().map_err(|e| e.to_string())?.port();
    let (srv_stop_tx, mut srv_stop_rx) = watch::channel(false);
    let api_router = api.clone().router();
    let api_handle = tokio::spawn(async move {
        let _ = axum::serve(api_ln, api_router)
            .with_graceful_shutdown(async move {
                let _ = srv_stop_rx.changed().await;
            })
            .await;
    });

    let local_base = format!("http://127.0.0.1:{api_port}");
    let local_link = format!("{local_base}/s/{}/", sess.secret);

    // Control endpoint for CLI (`fastmark status`, `fastmark quit`).
    let ctl_token = rand_hex(32);
    let ctl_ln = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let ctl_port = ctl_ln.local_addr().map_err(|e| e.to_string())?.port();
    let (ctl_stop_tx, mut ctl_stop_rx) = watch::channel(false);
    let ctl_router = control_router(
        shared.clone(),
        sess.clone(),
        local_base.clone(),
        ctl_token.clone(),
    );
    let ctl_handle = tokio::spawn(async move {
        let _ = axum::serve(ctl_ln, ctl_router)
            .with_graceful_shutdown(async move {
                let _ = ctl_stop_rx.changed().await;
            })
            .await;
    });

    let rt = Runtime {
        pid: std::process::id(),
        control_port: ctl_port,
        token: ctl_token,
        started_at: item::now_utc(),
    };
    write_runtime(&cfg.home, &rt).map_err(|e| e.to_string())?;

    let session_id = rand_hex(8);
    shared.send(
        "hello",
        &first.id,
        &serde_json::json!({ "ok": true, "version": cfg.version, "sessionId": session_id }),
    );

    let (tunnel_act_tx, mut tunnel_act_rx) = mpsc::unbounded_channel::<TunnelAction>();
    let mut tunnel_stop: Option<watch::Sender<bool>> = None;
    let mut tunnel_handle: Option<tokio::task::JoinHandle<()>> = None;

    let spawn_tunnel =
        |kind: TunnelKind,
         tunnel_stop: &mut Option<watch::Sender<bool>>,
         tunnel_handle: &mut Option<tokio::task::JoinHandle<()>>| {
            if let Some(prev) = tunnel_stop.take() {
                let _ = prev.send(true);
            }
            shared.tunnel_base.lock().unwrap().clear();
            let sites = shared.site_map(&sess);
            shared.set_state(|s| {
                retire_links(s);
                s.session_id = session_id.clone();
                s.prompt.clear();
                s.local_only = false;
                s.tunnel = "starting".to_owned();
                s.tunnel_error.clear();
                s.sites = sites;
            });
            let (stop_tx, stop_rx) = watch::channel(false);
            // Test-only seam: dev/e2e replace every tunnel with the local stub
            // so they never need network access or an OpenTunnel identity.
            let (kind, binary) = match &cfg.tunnel_stub_bin {
                Some(stub) => (TunnelKind::Stub, stub.clone()),
                None => (kind, String::new()),
            };
            let open_tunnel_home = cfg.home.join("opentunnel");
            let mut mgr =
                Manager::new(binary, local_base.clone(), open_tunnel_home).with_kind(kind);
            let secret = sess.secret.clone();
            let ptok = probe_token.clone();
            mgr.probe = Some(cfg.probe_override.clone().unwrap_or_else(|| {
                Arc::new(move |base: String| {
                    let secret = secret.clone();
                    let ptok = ptok.clone();
                    Box::pin(async move { tunnel::probe_link(&base, &secret, &ptok).await })
                })
            }));
            let sh = shared.clone();
            let sess_ref = sess.clone();
            let stop_check = stop_rx.clone();
            let secret_for_cb = sess.secret.clone();
            mgr.on_change = Some(Arc::new(move |ts: TunnelState| {
                if *stop_check.borrow() {
                    return;
                }
                match &ts {
                    TunnelState::Up { url } => {
                        *sh.tunnel_base.lock().unwrap() = url.clone();
                        let sites = sh.site_map(&sess_ref);
                        let link = format!("{url}/s/{secret_for_cb}/");
                        sh.set_state(|s| {
                            s.tunnel = "up".to_owned();
                            s.tunnel_error.clear();
                            if s.started {
                                s.link = link.clone();
                                s.prompt = prompt(&link);
                                s.sites = sites;
                            } else {
                                s.link.clear();
                                s.prompt.clear();
                                s.sites.clear();
                            }
                        });
                    }
                    TunnelState::Provisioning
                    | TunnelState::Starting
                    | TunnelState::Down { .. } => {
                        sh.tunnel_base.lock().unwrap().clear();
                        let sites = sh.site_map(&sess_ref);
                        let (phase, err) = match &ts {
                            TunnelState::Provisioning => ("provisioning", ""),
                            TunnelState::Starting => ("starting", ""),
                            TunnelState::Down { err } => ("down", err.as_str()),
                            TunnelState::Up { .. } => unreachable!(),
                        };
                        sh.set_state(|s| {
                            retire_links(s);
                            s.prompt.clear();
                            s.tunnel = phase.to_owned();
                            s.tunnel_error = err.to_owned();
                            s.sites = sites;
                        });
                    }
                }
            }));
            *tunnel_stop = Some(stop_tx);
            *tunnel_handle = Some(tokio::spawn(async move {
                mgr.run(stop_rx).await;
            }));
        };

    let switch_local = |tunnel_stop: &mut Option<watch::Sender<bool>>| {
        if let Some(prev) = tunnel_stop.take() {
            let _ = prev.send(true);
        }
        *shared.tunnel_base.lock().unwrap() = local_base.clone();
        let sites = shared.site_map(&sess);
        shared.set_state(|s| {
            if s.tunnel != "off" || s.link != local_link {
                retire_links(s);
            }
            s.session_id = session_id.clone();
            s.tunnel = "off".to_owned();
            s.tunnel_error.clear();
            s.local_only = true;
            if s.started {
                s.link = local_link.clone();
                s.prompt = prompt(&local_link);
                s.sites = sites;
            } else {
                s.link.clear();
                s.prompt.clear();
                s.sites.clear();
            }
        });
    };

    if settings.local_only {
        switch_local(&mut tunnel_stop);
    } else {
        spawn_tunnel(
            tunnel_kind_from(&settings),
            &mut tunnel_stop,
            &mut tunnel_handle,
        );
    }

    if let Some(check_fn) = cfg.check_update {
        let sh = shared.clone();
        let ext_version = extension_version.clone();
        tokio::spawn(async move {
            if let Some(rel) = check_fn(ext_version).await {
                *sh.update.lock().unwrap() = Some(rel);
                sh.set_state(|_| {});
            }
        });
    }

    // Push existing non-accepted items to the extension panel.
    if let Ok(items) = store.list(&Filter::default()) {
        for it in items {
            if it.status != Status::Accepted {
                shared.send("item.update", "", &it);
            }
        }
    }

    // Blocking stdin reader loop feeding messages into the main loop.
    let (msg_tx, mut msg_rx) = mpsc::unbounded_channel::<Result<Envelope, NmError>>();
    std::thread::spawn(move || {
        loop {
            match reader.read() {
                Ok(env) => {
                    if msg_tx.send(Ok(env)).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = msg_tx.send(Err(e));
                    break;
                }
            }
        }
    });

    let mut tick = tokio::time::interval(cfg.idle_tick);
    tick.tick().await; // consume immediate first tick
    let mut local_tick = tokio::time::interval(Duration::from_secs(2));
    local_tick.tick().await;

    let reason = loop {
        tokio::select! {
            _ = local_tick.tick() => {
                check_bridge_update(
                    &shared,
                    local_self_path.as_deref(),
                    initial_bridge_meta.as_ref(),
                );
            }
            maybe = msg_rx.recv() => match maybe {
                Some(Ok(env)) => handle_message(&shared, &sess, &store, &tunnel_act_tx, &env),
                Some(Err(NmError::BadVersion(_) | NmError::TooLarge(_))) => {
                    break "protocol error".to_owned();
                }
                Some(Err(_)) | None => break "browser closed".to_owned(),
            },
            Some(act) = tunnel_act_rx.recv() => match act {
                TunnelAction::SwitchLocal => switch_local(&mut tunnel_stop),
                TunnelAction::SwitchTunnel(kind) => {
                    spawn_tunnel(kind, &mut tunnel_stop, &mut tunnel_handle);
                }
            },
            _ = tick.tick() => {
                if sess.idle_expired(Instant::now()) {
                    break "idle".to_owned();
                }
            }
            Some(r) = end_rx.recv() => break r,
            res = shutdown.changed() => {
                if res.is_err() || *shutdown.borrow() {
                    break "stopped".to_owned();
                }
            }
        }
    };

    eprintln!("fastmark: session ending ({reason})");
    // Tell agents first (waiting long-polls get 410 through the tunnel), then close it.
    api.close();
    if tunnel_stop.is_some() && !cfg.end_grace.is_zero() {
        tokio::select! {
            _ = tokio::time::sleep(cfg.end_grace) => {}
            _ = shutdown.changed() => {}
        }
    }
    if let Some(tx) = tunnel_stop.take() {
        let _ = tx.send(true);
    }
    if let Some(h) = tunnel_handle.take() {
        let _ = h.await;
    }

    if reason != "browser closed" {
        shared.tunnel_base.lock().unwrap().clear();
        shared.set_state(|s| {
            retire_links(s);
            s.sites.clear();
            s.prompt.clear();
            s.ended = true;
            s.reason = reason.clone();
            s.tunnel = "off".to_owned();
        });
    }

    let _ = srv_stop_tx.send(true);
    let _ = ctl_stop_tx.send(true);
    let _ = api_handle.await;
    let _ = ctl_handle.await;
    let _ = fs::remove_file(runtime_path(&cfg.home));

    Ok(reason)
}

fn handle_message<W: Write + Send + 'static>(
    sh: &SharedHost<W>,
    sess: &Session,
    store: &Store,
    tunnel_tx: &mpsc::UnboundedSender<TunnelAction>,
    env: &Envelope,
) {
    let raw = env.payload.as_deref().map(|r| r.get()).unwrap_or("{}");
    match env.msg_type.as_str() {
        "app.update" => {
            sess.activity();
            let Some(f) = &sh.trigger_update else {
                sh.reply_err(env, "updates are not supported in this build");
                return;
            };
            match f() {
                Ok(()) => sh.reply_ok(env, &serde_json::json!({ "ok": true })),
                Err(e) => sh.reply_err(env, &e),
            }
        }
        "session.start" => {
            sess.activity();
            let p: SitePayload = serde_json::from_str(raw).unwrap_or_default();
            let site = p.site.trim();
            if site.is_empty() {
                sh.reply_err(env, "site is required");
                return;
            }
            if !valid_site(site) {
                sh.reply_err(env, "site must be an http(s) origin");
                return;
            }
            sess.secret_for_site(site);
            let base = sh.tunnel_base.lock().unwrap().clone();
            let (link, pr, sites) = if base.is_empty() {
                (String::new(), String::new(), BTreeMap::new())
            } else {
                let link = format!("{base}/s/{}/", sess.secret);
                let pr = prompt(&link);
                let sites = sh.site_map_with(sess, &base);
                (link, pr, sites)
            };
            let entry = sites.get(site).cloned().unwrap_or_default();
            sh.set_state(|s| {
                s.started = true;
                s.link = link;
                s.prompt = pr;
                s.sites = sites;
            });
            sh.reply_ok(env, &serde_json::json!({ "ok": true, "site": entry }));
        }
        "session.local" => {
            sess.activity();
            let _ = tunnel_tx.send(TunnelAction::SwitchLocal);
            sh.reply_ok(env, &serde_json::json!({ "ok": true }));
        }
        "session.tunnel" => {
            sess.activity();
            let p: TunnelSwitchPayload = serde_json::from_str(raw).unwrap_or_default();
            let kind = match p.mode.trim() {
                "opentunnel" | "cloudflare" | "ssh" => TunnelKind::OpenTunnel,
                "custom" if !p.command.trim().is_empty() => TunnelKind::Custom {
                    command: p.command.trim().to_owned(),
                    fixed_url: p.url.trim().trim_end_matches('/').to_owned(),
                },
                _ => tunnel_kind_from(&sess.settings()),
            };
            let _ = tunnel_tx.send(TunnelAction::SwitchTunnel(kind));
            sh.reply_ok(env, &serde_json::json!({ "ok": true }));
        }
        "keepalive" => {
            if let Ok(p) = serde_json::from_str::<KeepalivePayload>(raw)
                && p.active
            {
                sess.activity();
            }
            sh.reply_ok(env, &serde_json::json!({ "ok": true }));
        }
        "settings.sync" => match serde_json::from_str::<Settings>(raw) {
            Ok(s) => {
                sess.set_settings(s);
                sh.reply_ok(env, &serde_json::json!({ "ok": true }));
            }
            Err(e) => sh.reply_err(env, &e.to_string()),
        },
        "item.upsert" => {
            sess.activity();
            match serde_json::from_str::<Item>(raw) {
                Ok(it) => match sess.upsert(it) {
                    Ok(saved) => {
                        if !saved.site.is_empty() {
                            let needs_site = {
                                let st = sh.state.lock().unwrap();
                                st.started && !st.sites.contains_key(&saved.site)
                            };
                            if needs_site {
                                sh.sync_sites(sess);
                            }
                        }
                        sh.reply_ok(env, &serde_json::json!({ "ok": true, "item": saved }))
                    }
                    Err(e) => sh.reply_err(env, &e.to_string()),
                },
                Err(e) => sh.reply_err(env, &e.to_string()),
            }
        }
        "site.link" => {
            sess.activity();
            let p: SitePayload = serde_json::from_str(raw).unwrap_or_default();
            let site = p.site.trim();
            if site.is_empty() {
                sh.reply_err(env, "site is required");
                return;
            }
            if !valid_site(site) {
                sh.reply_err(env, "site must be an http(s) origin");
                return;
            }
            if !sh.state.lock().unwrap().started {
                sh.reply_err(env, "start a session on a site first");
                return;
            }
            sess.secret_for_site(site);
            let sites = sh.site_map(sess);
            let entry = sites.get(site).cloned().unwrap_or_default();
            sh.set_state(|s| s.sites = sites);
            sh.reply_ok(env, &serde_json::json!({ "ok": true, "site": entry }));
        }
        "site.rotate" => {
            sess.activity();
            let p: SitePayload = serde_json::from_str(raw).unwrap_or_default();
            let site = p.site.trim();
            if site.is_empty() {
                sh.reply_err(env, "site is required");
                return;
            }
            if !valid_site(site) {
                sh.reply_err(env, "site must be an http(s) origin");
                return;
            }
            if !sh.state.lock().unwrap().started {
                sh.reply_err(env, "start a session on a site first");
                return;
            }
            let old_link = sh
                .state
                .lock()
                .unwrap()
                .sites
                .get(site)
                .map(|ss| ss.link.clone())
                .unwrap_or_default();
            sess.rotate_site(site);
            let sites = sh.site_map(sess);
            let entry = sites.get(site).cloned().unwrap_or_default();
            sh.set_state(|s| {
                push_dead_link(s, old_link);
                s.sites = sites;
            });
            sh.reply_ok(env, &serde_json::json!({ "ok": true, "site": entry }));
        }
        "item.delete" => {
            sess.activity();
            let p: DeletePayload = serde_json::from_str(raw).unwrap_or_default();
            match sess.delete(&p.id) {
                Ok(deleted) => {
                    sh.reply_ok(env, &serde_json::json!({ "ok": true, "deleted": deleted }))
                }
                Err(e) => sh.reply_err(env, &e.to_string()),
            }
        }
        "item.send" => {
            sess.activity();
            let p: SendPayload = serde_json::from_str(raw).unwrap_or_default();
            match sess.send(&p.ids) {
                Ok(items) => {
                    let mut ids = Vec::with_capacity(items.len());
                    for it in items {
                        ids.push(it.id.clone());
                        sh.send("item.update", "", &it);
                    }
                    sh.reply_ok(env, &serde_json::json!({ "ok": true, "sent": ids }));
                }
                Err(e) => sh.reply_err(env, &e.to_string()),
            }
        }
        "blob.put" => {
            sess.activity();
            match serde_json::from_str::<BlobPayload>(raw) {
                Ok(p) => match STANDARD.decode(p.data.as_bytes()) {
                    Ok(bytes) => match store.put_blob(&p.name, &bytes) {
                        Ok(()) => sh.reply_ok(env, &serde_json::json!({ "ok": true })),
                        Err(e) => sh.reply_err(env, &e.to_string()),
                    },
                    Err(e) => sh.reply_err(env, &e.to_string()),
                },
                Err(e) => sh.reply_err(env, &e.to_string()),
            }
        }
        "thread.append" => {
            sess.activity();
            let p: ThreadPayload = match serde_json::from_str(raw) {
                Ok(p) => p,
                Err(e) => {
                    sh.reply_err(env, &e.to_string());
                    return;
                }
            };
            match sess.reply(&p.id, &p.body) {
                Ok(it) => {
                    sh.send("item.update", "", &it);
                    sh.reply_ok(env, &serde_json::json!({ "ok": true }));
                }
                Err(e) => sh.reply_err(env, &e.to_string()),
            }
        }
        other => sh.reply_err(env, &format!("unknown message type {other:?}")),
    }
}

struct ControlState<W: Write + Send + 'static> {
    shared: Arc<SharedHost<W>>,
    sess: Arc<Session>,
    local_base: String,
    token: String,
}

fn control_router<W: Write + Send + 'static>(
    shared: Arc<SharedHost<W>>,
    sess: Arc<Session>,
    local_base: String,
    token: String,
) -> Router {
    let st = Arc::new(ControlState {
        shared,
        sess,
        local_base,
        token,
    });
    Router::new()
        .route("/status", get(ctl_status::<W>))
        .route("/quit", post(ctl_quit::<W>))
        .with_state(st)
}

fn check_ctl_auth(headers: &HeaderMap, expected_token: &str) -> bool {
    if headers.contains_key(header::ORIGIN) {
        return false;
    }
    let want = format!("Bearer {expected_token}");
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|got| {
            let a = got.as_bytes();
            let b = want.as_bytes();
            a.len() == b.len() && bool::from(a.ct_eq(b))
        })
}

async fn ctl_status<W: Write + Send + 'static>(
    AxumState(ctl): AxumState<Arc<ControlState<W>>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !check_ctl_auth(&headers, &ctl.token) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let state = ctl.shared.state.lock().unwrap().clone();
    let open_list = ctl
        .shared
        .store
        .list(&Filter {
            site: None,
            statuses: OPEN_STATUSES.to_vec(),
        })
        .unwrap_or_default();
    let mut open_by_site: BTreeMap<String, usize> = BTreeMap::new();
    for it in &open_list {
        *open_by_site.entry(it.site.clone()).or_insert(0) += 1;
    }
    let sites: Vec<serde_json::Value> = if state.started {
        ctl.sess
            .site_entries()
            .into_iter()
            .map(|(origin, secret, agent_connected)| {
                let link = state
                    .sites
                    .get(&origin)
                    .map(|s| s.link.clone())
                    .unwrap_or_default();
                let open_items = open_by_site.get(&origin).copied().unwrap_or(0);
                serde_json::json!({
                    "origin": origin,
                    "localLink": format!("{}/s/{secret}/", ctl.local_base),
                    "link": link,
                    "openItems": open_items,
                    "agentConnected": agent_connected,
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    let body = serde_json::json!({
        "active": state.started,
        "state": state,
        "openItems": open_list.len(),
        "pid": std::process::id(),
        "localBaseUrl": ctl.local_base,
        "localLink": format!("{}/s/{}/", ctl.local_base, ctl.sess.secret),
        "allowQuestions": ctl.sess.settings().allow_questions,
        "sites": sites,
    });
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        body.to_string(),
    )
        .into_response()
}

async fn ctl_quit<W: Write + Send + 'static>(
    AxumState(ctl): AxumState<Arc<ControlState<W>>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !check_ctl_auth(&headers, &ctl.token) {
        return StatusCode::NOT_FOUND;
    }
    let _ = ctl.shared.end_tx.send("quit".to_owned());
    StatusCode::NO_CONTENT
}

fn write_runtime(home: &Path, rt: &Runtime) -> std::io::Result<()> {
    let dir = home.join("run");
    fs::create_dir_all(&dir)?;
    crate::store::set_dir_private(&dir);
    let raw = serde_json::to_vec(rt).unwrap_or_default();
    let path = runtime_path(home);
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, raw)?;
    crate::store::set_file_private(&tmp);
    fs::rename(&tmp, &path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// Checks every fixture in `../protocol/fixtures` decodes strictly into our
    /// Rust types and re-encodes to identical JSON.
    #[test]
    fn protocol_fixtures_round_trip() {
        let fixtures_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("protocol")
            .join("fixtures");
        let mut seen = HashSet::new();
        for dir in ["ext-to-bridge", "bridge-to-ext"] {
            let p = fixtures_root.join(dir);
            for entry in fs::read_dir(&p).expect("read fixtures dir") {
                let entry = entry.unwrap();
                let fname = entry.file_name().to_string_lossy().into_owned();
                let raw = fs::read_to_string(entry.path()).unwrap();
                let env: Envelope =
                    serde_json::from_str(&raw).unwrap_or_else(|e| panic!("{dir}/{fname}: {e}"));
                assert_eq!(env.v, crate::nm::VERSION, "{dir}/{fname}");
                seen.insert(env.msg_type.clone());
                let payload_str = env.payload.as_deref().expect("fixture payload").get();
                let key = format!("{dir}/{}", fname.trim_end_matches(".json"));
                let reencoded: serde_json::Value = match key.as_str() {
                    "ext-to-bridge/hello" | "ext-to-bridge/hello.check" => {
                        let v: HelloPayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/session.start" => {
                        let v: SitePayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/item.upsert" | "bridge-to-ext/item.update" => {
                        let v: Item = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        v.validate().unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/item.delete" => {
                        let v: DeletePayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/session.local" | "ext-to-bridge/app.update" => {
                        serde_json::from_str(payload_str).unwrap()
                    }
                    "ext-to-bridge/session.tunnel" => {
                        let v: TunnelSwitchPayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/site.link" | "ext-to-bridge/site.rotate" => {
                        let v: SitePayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/item.send" => {
                        let v: SendPayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/blob.put" => {
                        let v: BlobPayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/thread.append" => {
                        let v: ThreadPayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/settings.sync" => {
                        let v: Settings = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "ext-to-bridge/keepalive" => {
                        let v: KeepalivePayload = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "bridge-to-ext/session.state"
                    | "bridge-to-ext/session.state.provisioning"
                    | "bridge-to-ext/session.state.ended" => {
                        let v: State = serde_json::from_str(payload_str)
                            .unwrap_or_else(|e| panic!("{key}: {e}"));
                        serde_json::to_value(v).unwrap()
                    }
                    "bridge-to-ext/hello.reply" | "bridge-to-ext/error.reply" => {
                        serde_json::from_str(payload_str).unwrap()
                    }
                    _ => panic!("unhandled fixture {key}"),
                };
                let expected: serde_json::Value = serde_json::from_str(payload_str).unwrap();
                assert!(
                    json_eq(&reencoded, &expected),
                    "Rust re-encoding differs from fixture {key}\nleft:  {reencoded}\nright: {expected}"
                );
            }
        }
        for req in [
            "hello",
            "item.upsert",
            "item.delete",
            "item.send",
            "blob.put",
            "item.update",
            "thread.append",
            "session.start",
            "session.local",
            "session.tunnel",
            "session.state",
            "app.update",
            "settings.sync",
            "site.link",
            "site.rotate",
            "keepalive",
        ] {
            assert!(seen.contains(req), "missing fixture for {req}");
        }
    }

    fn json_eq(a: &serde_json::Value, b: &serde_json::Value) -> bool {
        use serde_json::Value::*;
        match (a, b) {
            (Number(x), Number(y)) => x.as_f64() == y.as_f64(),
            (Array(x), Array(y)) => {
                x.len() == y.len() && x.iter().zip(y).all(|(u, v)| json_eq(u, v))
            }
            (Object(x), Object(y)) => {
                x.len() == y.len()
                    && x.iter()
                        .all(|(k, v)| y.get(k).is_some_and(|w| json_eq(v, w)))
            }
            _ => a == b,
        }
    }

    #[test]
    fn connection_modes_select_opentunnel_or_custom() {
        let kind = |mode: &str, command: &str| {
            tunnel_kind_from(&Settings {
                tunnel_mode: mode.to_owned(),
                tunnel_command: command.to_owned(),
                tunnel_url: "https://fixed.example".to_owned(),
                ..Default::default()
            })
        };
        assert_eq!(kind("", ""), TunnelKind::OpenTunnel);
        assert_eq!(kind("opentunnel", ""), TunnelKind::OpenTunnel);
        assert_eq!(kind("cloudflare", ""), TunnelKind::OpenTunnel);
        assert_eq!(kind("ssh", ""), TunnelKind::OpenTunnel);
        assert_eq!(
            kind("custom", "tool --port {port}"),
            TunnelKind::Custom {
                command: "tool --port {port}".to_owned(),
                fixed_url: "https://fixed.example".to_owned(),
            }
        );
        // Custom without a command falls back to the managed tunnel.
        assert_eq!(kind("custom", ""), TunnelKind::OpenTunnel);
    }

    #[test]
    fn site_keys_must_be_origins() {
        assert!(valid_site("http://localhost:3000"));
        assert!(valid_site("https://staging.example.dev"));
        assert!(!valid_site(""));
        assert!(!valid_site("localhost:3000"));
        assert!(!valid_site("https://example.com/path"));
        assert!(!valid_site("file:///tmp/x"));
        assert!(!valid_site("javascript:alert(1)"));
    }

    #[test]
    fn origin_check_works() {
        let allowed = vec!["chrome-extension://blcknldghciojbeecjpdpllheeghleoi/".to_owned()];
        assert!(
            check_origin(
                "chrome-extension://blcknldghciojbeecjpdpllheeghleoi/",
                &allowed
            )
            .is_ok()
        );
        assert!(
            check_origin(
                "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/",
                &allowed
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn control_status_returns_local_discovery_json() {
        crate::install_tls_provider();
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(dir.path()).unwrap());
        let sess = Arc::new(Session::new(store.clone(), "root-secret".to_owned()));
        let site = "http://localhost:3000";
        let site_secret = sess.secret_for_site(site);

        let it = Item {
            id: "01ARZ3NDEKTSV4RRFFQ69G5FAV".to_owned(),
            site: site.to_owned(),
            url: format!("{site}/"),
            kind: "comment".to_owned(),
            status: Status::Sent,
            comment: "Fix spacing".to_owned(),
            created_at: item::now_utc(),
            updated_at: item::now_utc(),
            ..Default::default()
        };
        it.validate().unwrap();
        store.upsert(it).unwrap();

        let (end_tx, _end_rx) = mpsc::unbounded_channel();
        let shared = Arc::new(SharedHost {
            writer: Writer::new(Vec::<u8>::new()),
            state: Mutex::new(State::default()),
            tunnel_base: Mutex::new("https://example.trycloudflare.com".to_owned()),
            update: Mutex::new(None),
            trigger_update: None,
            store: store.clone(),
            end_tx,
        });
        shared.set_state(|s| s.started = true);
        shared.sync_sites(&sess);

        let router = control_router(
            shared,
            sess,
            "http://127.0.0.1:45678".to_owned(),
            "ctl-tok".to_owned(),
        );
        let ln = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = ln.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(ln, router).await;
        });

        let client = reqwest::Client::new();
        let resp = client
            .get(format!("http://{addr}/status"))
            .header(header::AUTHORIZATION, "Bearer ctl-tok")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let v: serde_json::Value = resp.json().await.unwrap();
        srv.abort();

        assert_eq!(v["active"], true);
        assert_eq!(v["openItems"], 1);
        assert_eq!(v["localBaseUrl"], "http://127.0.0.1:45678");
        assert_eq!(v["localLink"], "http://127.0.0.1:45678/s/root-secret/");
        assert_eq!(v["allowQuestions"], true);
        let sites = v["sites"].as_array().unwrap();
        assert_eq!(sites.len(), 1);
        assert_eq!(sites[0]["origin"], site);
        assert_eq!(
            sites[0]["localLink"],
            format!("http://127.0.0.1:45678/s/{site_secret}/")
        );
        assert_eq!(
            sites[0]["link"],
            format!("https://example.trycloudflare.com/s/{site_secret}/")
        );
        assert_eq!(sites[0]["openItems"], 1);
        assert_eq!(sites[0]["agentConnected"], false);
    }
}
