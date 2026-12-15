//! Runs a Cloudflare quick tunnel (`cloudflared`) for the session, probes its
//! reachability without poisoning the OS DNS cache, and restarts with backoff.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::UdpSocket;
use tokio::process::Command;
use tokio::sync::watch;

/// Extracts a `https://<label>.trycloudflare.com` quick-tunnel URL from a line.
pub fn find_quick_url(line: &str) -> Option<String> {
    let mut rest = line;
    while let Some(pos) = rest.find("https://") {
        let cand = &rest[pos..];
        let after = &cand["https://".len()..];
        let end = after
            .find(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.'))
            .unwrap_or(after.len());
        let host = &after[..end];
        if let Some(sub) = host.strip_suffix(".trycloudflare.com")
            && !sub.is_empty()
            && sub
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Some(format!("https://{host}"));
        }
        rest = &cand["https://".len()..];
    }
    None
}

/// Matches a `localhost.run` SSH tunnel URL (`https://<id>.lhr.life` or `*.app.lhr.life`).
pub fn find_lhr_url(line: &str) -> Option<String> {
    let mut rest = line;
    while let Some(pos) = rest.find("https://") {
        let cand = &rest[pos..];
        let after = &cand["https://".len()..];
        let end = after
            .find(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.'))
            .unwrap_or(after.len());
        let host = &after[..end];
        if let Some(sub) = host.strip_suffix(".lhr.life")
            && !sub.is_empty()
            && !sub.starts_with('.')
            && !sub.ends_with('.')
            && sub
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
        {
            return Some(format!("https://{host}"));
        }
        rest = &cand["https://".len()..];
    }
    None
}

/// Extracts any public tunnel HTTPS URL from a custom command's output, skipping
/// common documentation/marketing domains.
pub fn find_custom_url(line: &str) -> Option<String> {
    if let Some(u) = find_quick_url(line).or_else(|| find_lhr_url(line)) {
        return Some(u);
    }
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

/// Matches either a Cloudflare quick-tunnel URL or a loopback URL (test stub only).
pub fn find_stub_url(line: &str) -> Option<String> {
    if let Some(u) = find_quick_url(line) {
        return Some(u);
    }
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
}

pub type ProbeFn =
    Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync>;
pub type MatcherFn = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum TunnelKind {
    /// Default Cloudflare anonymous quick tunnel (`cloudflared tunnel --url ...`).
    #[default]
    CloudflareQuick,
    /// Built-in OpenSSH reverse tunnel via `nokey@localhost.run` (zero install, zero 429).
    SshLocalhostRun,
    /// User-supplied shell command template (`{port}`, `{target}`) with optional fixed HTTPS URL.
    Custom { command: String, fixed_url: String },
}

pub struct Manager {
    pub binary: String,
    pub target: String,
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
    pub fn new(binary: String, target: String) -> Self {
        Self {
            binary,
            target,
            kind: TunnelKind::CloudflareQuick,
            matcher: Arc::new(find_quick_url),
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
        match &kind {
            TunnelKind::CloudflareQuick => {}
            TunnelKind::SshLocalhostRun => {
                self.matcher = Arc::new(find_lhr_url);
            }
            TunnelKind::Custom { .. } => {
                self.matcher = Arc::new(find_custom_url);
            }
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

    /// Runs the tunnel supervisor until `stop` becomes `true` or consecutive
    /// quick failures reach `max_failures`.
    pub async fn run(&self, mut stop: watch::Receiver<bool>) {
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
            if msg.contains("429") && backoff < Duration::from_secs(60) {
                backoff = Duration::from_secs(60);
            }
            if failures >= self.max_failures {
                self.set(TunnelState {
                    url: String::new(),
                    up: false,
                    err: format!(
                        "gave up after {failures} tries ({msg}); end the session and start a new one to try again"
                    ),
                });
                return;
            }
            self.set(TunnelState {
                url: String::new(),
                up: false,
                err: msg,
            });
            tokio::select! {
                _ = tokio::time::sleep(backoff) => {}
                _ = stop.changed() => {}
            }
            backoff = (backoff * 2).min(self.max_backoff);
        }
        self.set(TunnelState::default());
    }

    fn target_port(&self) -> &str {
        self.target.rsplit(':').next().unwrap_or("80")
    }

    fn build_command(&self) -> Command {
        match &self.kind {
            TunnelKind::CloudflareQuick => {
                let mut cmd = Command::new(&self.binary);
                cmd.args([
                    "tunnel",
                    "--no-autoupdate",
                    "--protocol",
                    "http2",
                    "--url",
                    &self.target,
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::piped());
                cmd
            }
            TunnelKind::SshLocalhostRun => {
                let null_hosts = if cfg!(windows) { "NUL" } else { "/dev/null" };
                let forward = format!("80:127.0.0.1:{}", self.target_port());
                let mut cmd = Command::new("ssh");
                cmd.args([
                    "-o",
                    "StrictHostKeyChecking=no",
                    "-o",
                    &format!("UserKnownHostsFile={null_hosts}"),
                    "-o",
                    "ServerAliveInterval=30",
                    "-o",
                    "ServerAliveCountMax=3",
                    "-o",
                    "ExitOnForwardFailure=yes",
                    "-T",
                    "-R",
                    &forward,
                    "nokey@localhost.run",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
                cmd
            }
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
        }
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
        let (ready_tx, mut ready_rx) = tokio::sync::oneshot::channel::<()>();
        let url_tx = Arc::new(Mutex::new(Some(url_tx)));
        let ready_tx = Arc::new(Mutex::new(Some(ready_tx)));
        let last_err = Arc::new(Mutex::new(String::new()));

        let spawn_reader = |pipe: Option<Box<dyn tokio::io::AsyncRead + Unpin + Send>>| {
            let Some(pipe) = pipe else { return };
            let utx = url_tx.clone();
            let rtx = ready_tx.clone();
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
                    if line.contains("Registered tunnel connection")
                        && let Some(sender) = rtx.lock().unwrap().take()
                    {
                        let _ = sender.send(());
                    }
                    if line.contains("429")
                        || line.contains(" ERR ")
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
            if detail.contains("429") {
                return "Cloudflare rate-limited quick tunnels (429). Use local link or SSH tunnel instead.".to_owned();
            }
            if !detail.is_empty() {
                return format!("tunnel exited: {detail}");
            }
            format!("tunnel exited before printing a URL: {status:?}")
        };

        let deadline = tokio::time::sleep(self.start_timeout);
        tokio::pin!(deadline);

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
                _ = &mut deadline => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return Some(format!("tunnel printed no URL within {:?}", self.start_timeout));
                }
                _ = stop.changed() => {
                    if *stop.borrow() {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        return None;
                    }
                    return Some("stopped".to_owned());
                }
            }
        };

        // Wait for cloudflared to register its edge connection before probing DNS,
        // so we don't race Cloudflare's DNS propagation on fresh quick tunnels.
        if url.ends_with(".trycloudflare.com") {
            let reg_cap = tokio::time::sleep(Duration::from_secs(10));
            tokio::pin!(reg_cap);
            tokio::select! {
                _ = &mut ready_rx => {}
                _ = &mut reg_cap => {}
                status = child.wait() => {
                    return Some(format_exit(status));
                }
                _ = &mut deadline => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return Some(format!("tunnel {url} timed out waiting for edge registration"));
                }
                _ = stop.changed() => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return None;
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                _ = stop.changed() => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return None;
                }
            }
        }

        if let Some(probe) = &self.probe {
            loop {
                let probe_fut = tokio::time::timeout(Duration::from_secs(5), probe(url.clone()));
                let probe_res = tokio::select! {
                    r = probe_fut => r,
                    status = child.wait() => {
                        return Some(format!("cloudflared exited: {status:?}"));
                    }
                    _ = &mut deadline => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        return Some(format!("tunnel {url} not reachable: timed out"));
                    }
                    _ = stop.changed() => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        return None;
                    }
                };
                match probe_res {
                    Ok(Ok(())) => break,
                    Ok(Err(e)) => {
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(750)) => {}
                            status = child.wait() => {
                                return Some(format!("cloudflared exited: {status:?}"));
                            }
                            _ = &mut deadline => {
                                let _ = child.kill().await;
                                let _ = child.wait().await;
                                return Some(format!("tunnel {url} not reachable: {e}"));
                            }
                            _ = stop.changed() => {
                                let _ = child.kill().await;
                                let _ = child.wait().await;
                                return None;
                            }
                        }
                    }
                    Err(_) => {
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(750)) => {}
                            _ = &mut deadline => {
                                let _ = child.kill().await;
                                let _ = child.wait().await;
                                return Some(format!("tunnel {url} not reachable: probe timeout"));
                            }
                            _ = stop.changed() => {
                                let _ = child.kill().await;
                                let _ = child.wait().await;
                                return None;
                            }
                        }
                    }
                }
            }
        }

        self.set(TunnelState {
            url,
            up: true,
            err: String::new(),
        });

        tokio::select! {
            status = child.wait() => Some(format!("cloudflared exited: {status:?}")),
            _ = stop.changed() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                None
            }
        }
    }
}

/// Checks the new public quick-tunnel URL without touching the OS DNS cache
/// or poisoning recursive resolvers' negative (NXDOMAIN) caches: queries
/// `trycloudflare.com`'s authoritative nameserver directly first, and connects
/// to that IP with TLS SNI set to the tunnel host.
pub async fn dns_safe_probe(base: &str, secret: &str, probe_token: &str) -> Result<(), String> {
    let host = base
        .strip_prefix("https://")
        .ok_or_else(|| format!("unexpected tunnel url {base}"))?;
    let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(4));
    if host.ends_with(".trycloudflare.com") {
        let ip = resolve_without_poisoning(host).await?;
        builder = builder.resolve(host, SocketAddr::new(ip, 443));
    } else if let Ok(ip) = resolve_without_poisoning(host).await {
        builder = builder.resolve(host, SocketAddr::new(ip, 443));
    }
    let client = builder.build().map_err(|e| format!("client: {e}"))?;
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

enum DnsErr {
    /// Server replied, but the record is not published yet (e.g. NXDOMAIN).
    NoRecord,
    /// Network or UDP timeout (e.g. outbound UDP/53 blocked by firewall).
    Unreachable,
}

/// Authoritative NS anycast IP for `trycloudflare.com` (`kevin.ns.cloudflare.com`).
/// Authoritative nameservers never negatively cache NXDOMAIN, avoiding the 60s
/// SOA negative-cache trap on recursive resolvers like `1.1.1.1`.
const TRYCF_NS_FALLBACK: IpAddr = IpAddr::V4(Ipv4Addr::new(108, 162, 193, 191));
static TRYCF_NS_IP: OnceLock<IpAddr> = OnceLock::new();

async fn trycf_ns_ip() -> IpAddr {
    if let Some(&ip) = TRYCF_NS_IP.get() {
        return ip;
    }
    if let Ok(ip) = discover_trycf_ns().await {
        let _ = TRYCF_NS_IP.set(ip);
        return ip;
    }
    TRYCF_NS_FALLBACK
}

async fn discover_trycf_ns() -> Result<IpAddr, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;
    let ns_resp: serde_json::Value = client
        .get("https://1.1.1.1/dns-query?name=trycloudflare.com&type=NS")
        .header("Accept", "application/dns-json")
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let ns_host = ns_resp
        .get("Answer")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter(|a| a.get("type").and_then(|v| v.as_u64()) == Some(2))
                .find_map(|a| a.get("data").and_then(|v| v.as_str()))
        })
        .map(|s| s.trim_end_matches('.'))
        .ok_or_else(|| "no NS".to_owned())?;
    doh_query(&format!("https://1.1.1.1/dns-query?name={ns_host}&type=A")).await
}

/// Resolves a quick-tunnel host without touching the OS DNS cache or poisoning
/// `1.1.1.1`'s 60s NXDOMAIN cache. Falls back to DoH only when outbound UDP/53
/// itself is unreachable (blocked by firewall).
async fn resolve_without_poisoning(host: &str) -> Result<IpAddr, String> {
    let ns = if host.ends_with(".trycloudflare.com") {
        SocketAddr::new(trycf_ns_ip().await, 53)
    } else {
        SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)), 53)
    };
    let rd = !host.ends_with(".trycloudflare.com");
    match dns_query_udp(ns, host, 1, rd).await {
        Ok(ip) => Ok(ip),
        // Authoritative NS confirmed the record is not live yet: do NOT touch
        // recursive resolvers (1.1.1.1 / 8.8.8.8) or we'd poison their 60s cache.
        Err(DnsErr::NoRecord) => Err("dns propagating".into()),
        // Outbound UDP/53 is blocked or timed out: use DoH over HTTPS/443.
        Err(DnsErr::Unreachable) => {
            if let Ok(ip) =
                doh_query(&format!("https://dns.google/resolve?name={host}&type=A")).await
            {
                return Ok(ip);
            }
            doh_query(&format!("https://1.1.1.1/dns-query?name={host}&type=A")).await
        }
    }
}

async fn doh_query(url: &str) -> Result<IpAddr, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;
    let resp: serde_json::Value = client
        .get(url)
        .header("Accept", "application/dns-json")
        .send()
        .await
        .map_err(|e| format!("doh: {e}"))?
        .json()
        .await
        .map_err(|e| format!("doh json: {e}"))?;
    if let Some(answers) = resp.get("Answer").and_then(|v| v.as_array()) {
        for a in answers {
            if a.get("type").and_then(|v| v.as_u64()) == Some(1)
                && let Some(data) = a.get("data").and_then(|v| v.as_str())
                && let Ok(ip) = data.parse::<IpAddr>()
            {
                return Ok(ip);
            }
        }
    }
    Err("doh: no answer".into())
}

async fn dns_query_udp(
    server: SocketAddr,
    host: &str,
    qtype: u16,
    recursion_desired: bool,
) -> Result<IpAddr, DnsErr> {
    let mut txid = [0u8; 2];
    let _ = getrandom::fill(&mut txid);
    let mut pkt = Vec::with_capacity(64);
    pkt.extend_from_slice(&[
        txid[0],
        txid[1],
        if recursion_desired { 0x01 } else { 0x00 },
        0x00,
        0x00,
        0x01, // QDCOUNT=1
        0x00,
        0x00, // ANCOUNT=0
        0x00,
        0x00, // NSCOUNT=0
        0x00,
        0x00, // ARCOUNT=0
    ]);
    for label in host.split('.') {
        if label.is_empty() || label.len() > 63 {
            return Err(DnsErr::Unreachable);
        }
        pkt.push(label.len() as u8);
        pkt.extend_from_slice(label.as_bytes());
    }
    pkt.push(0);
    pkt.extend_from_slice(&qtype.to_be_bytes());
    pkt.extend_from_slice(&1u16.to_be_bytes()); // QCLASS=IN

    let sock = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|_| DnsErr::Unreachable)?;
    sock.send_to(&pkt, server)
        .await
        .map_err(|_| DnsErr::Unreachable)?;

    let mut buf = [0u8; 512];
    let (n, _) = tokio::time::timeout(Duration::from_millis(1500), sock.recv_from(&mut buf))
        .await
        .map_err(|_| DnsErr::Unreachable)?
        .map_err(|_| DnsErr::Unreachable)?;
    parse_dns_answer(&buf[..n], txid, qtype).ok_or(DnsErr::NoRecord)
}

fn skip_dns_name(pkt: &[u8], mut off: usize) -> Option<usize> {
    loop {
        let len = *pkt.get(off)? as usize;
        if len == 0 {
            return Some(off + 1);
        }
        if len & 0xC0 == 0xC0 {
            return Some(off + 2);
        }
        off = off.checked_add(1 + len)?;
    }
}

fn parse_dns_answer(pkt: &[u8], txid: [u8; 2], want_type: u16) -> Option<IpAddr> {
    if pkt.len() < 12 || pkt[0] != txid[0] || pkt[1] != txid[1] {
        return None;
    }
    let qdcount = u16::from_be_bytes([pkt[4], pkt[5]]);
    let ancount = u16::from_be_bytes([pkt[6], pkt[7]]);
    let mut off = 12usize;
    for _ in 0..qdcount {
        off = skip_dns_name(pkt, off)?;
        off = off.checked_add(4)?;
    }
    for _ in 0..ancount {
        off = skip_dns_name(pkt, off)?;
        if off + 10 > pkt.len() {
            return None;
        }
        let rtype = u16::from_be_bytes([pkt[off], pkt[off + 1]]);
        let rdlen = u16::from_be_bytes([pkt[off + 8], pkt[off + 9]]) as usize;
        off += 10;
        if off + rdlen > pkt.len() {
            return None;
        }
        if rtype == want_type {
            if want_type == 1 && rdlen == 4 {
                return Some(IpAddr::V4(Ipv4Addr::new(
                    pkt[off],
                    pkt[off + 1],
                    pkt[off + 2],
                    pkt[off + 3],
                )));
            }
            if want_type == 28 && rdlen == 16 {
                let mut b = [0u8; 16];
                b.copy_from_slice(&pkt[off..off + 16]);
                return Some(IpAddr::V6(Ipv6Addr::from(b)));
            }
        }
        off += rdlen;
    }
    None
}

/// Ensures child `cloudflared.exe` processes die immediately when `fastmark.exe`
/// exits or is terminated on Windows (matching `PR_SET_PDEATHSIG` on Linux).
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
            find_quick_url("INF |  https://quiet-river-1234.trycloudflare.com  |"),
            Some("https://quiet-river-1234.trycloudflare.com".into())
        );
        assert_eq!(find_quick_url("INF | http://127.0.0.1:4321 |"), None);
        assert_eq!(
            find_lhr_url(
                "a0333cec26fa41.app.lhr.life tunneled with tls termination, https://a0333cec26fa41.app.lhr.life"
            ),
            Some("https://a0333cec26fa41.app.lhr.life".into())
        );
        assert_eq!(
            find_lhr_url("To set up custom domains go to https://admin.localhost.run/"),
            None
        );
        assert_eq!(
            find_custom_url("Forwarding https://abc-123.ngrok-free.app -> http://127.0.0.1:8080"),
            Some("https://abc-123.ngrok-free.app".into())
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

    #[cfg(windows)]
    #[test]
    fn windows_job_object_initializes() {
        assert!(win_job::job_handle().is_some());
    }
}
