//! Runs a Cloudflare quick tunnel (`cloudflared`) for the session, probes its
//! reachability without poisoning the OS DNS cache, and restarts with backoff.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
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

pub struct Manager {
    pub binary: String,
    pub target: String,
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
            matcher: Arc::new(find_quick_url),
            probe: None,
            on_change: None,
            start_timeout: Duration::from_secs(60),
            min_backoff: Duration::from_secs(2),
            max_backoff: Duration::from_secs(2 * 60),
            max_failures: 8,
            state: Mutex::new(TunnelState::default()),
        }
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

    async fn once(&self, mut stop: watch::Receiver<bool>) -> Option<String> {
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
        .stderr(Stdio::piped())
        .kill_on_drop(true);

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
            Err(e) => return Some(format!("start cloudflared: {e}")),
        };

        let stderr = match child.stderr.take() {
            Some(s) => s,
            None => return Some("missing stderr pipe".to_owned()),
        };

        let (url_tx, mut url_rx) = tokio::sync::oneshot::channel::<String>();
        let matcher = self.matcher.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr).lines();
            let mut tx = Some(url_tx);
            while let Ok(Some(line)) = reader.next_line().await {
                if let Some(u) = matcher(&line)
                    && let Some(sender) = tx.take()
                {
                    let _ = sender.send(u);
                }
            }
        });

        let deadline = tokio::time::sleep(self.start_timeout);
        tokio::pin!(deadline);

        let url = tokio::select! {
            res = &mut url_rx => match res {
                Ok(u) => u,
                Err(_) => {
                    let status = child.wait().await;
                    return Some(format!("cloudflared exited before printing a URL: {status:?}"));
                }
            },
            status = child.wait() => {
                return Some(format!("cloudflared exited before printing a URL: {status:?}"));
            }
            _ = &mut deadline => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Some(format!("cloudflared printed no URL within {:?}", self.start_timeout));
            }
            _ = stop.changed() => {
                if *stop.borrow() {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return None;
                }
                return Some("stopped".to_owned());
            }
        };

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
                            _ = tokio::time::sleep(Duration::from_millis(350)) => {}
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
                            _ = tokio::time::sleep(Duration::from_millis(350)) => {}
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

/// Checks the new public quick-tunnel URL without touching the OS DNS cache:
/// resolves via UDP directly to `1.1.1.1:53` (IPv4 first, then IPv6) and
/// connects to that IP with TLS SNI set to the tunnel host.
pub async fn dns_safe_probe(base: &str, secret: &str, probe_token: &str) -> Result<(), String> {
    let host = base
        .strip_prefix("https://")
        .ok_or_else(|| format!("unexpected tunnel url {base}"))?;
    let ip = resolve_via_1111(host).await?;
    let addr = SocketAddr::new(ip, 443);
    let client = reqwest::Client::builder()
        .resolve(host, addr)
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| format!("client: {e}"))?;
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

/// Resolves a quick-tunnel host without touching the OS DNS cache: races
/// direct UDP to 1.1.1.1:53 with Cloudflare DoH over HTTPS/443 (works even on
/// networks that block outbound UDP/53).
async fn resolve_via_1111(host: &str) -> Result<IpAddr, String> {
    let udp = dns_query_1111(host, 1);
    let doh = doh_query_1111(host);
    tokio::pin!(udp);
    tokio::pin!(doh);
    tokio::select! {
        r = &mut udp => match r {
            Ok(ip) => Ok(ip),
            Err(_) => doh.await,
        },
        r = &mut doh => match r {
            Ok(ip) => Ok(ip),
            Err(_) => udp.await,
        },
    }
}

async fn doh_query_1111(host: &str) -> Result<IpAddr, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("https://1.1.1.1/dns-query?name={host}&type=A");
    let resp: serde_json::Value = client
        .get(&url)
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

async fn dns_query_1111(host: &str, qtype: u16) -> Result<IpAddr, String> {
    let mut txid = [0u8; 2];
    let _ = getrandom::fill(&mut txid);
    let mut pkt = Vec::with_capacity(64);
    pkt.extend_from_slice(&[
        txid[0], txid[1], 0x01, 0x00, // flags: standard query, RD=1
        0x00, 0x01, // QDCOUNT=1
        0x00, 0x00, // ANCOUNT=0
        0x00, 0x00, // NSCOUNT=0
        0x00, 0x00, // ARCOUNT=0
    ]);
    for label in host.split('.') {
        if label.is_empty() || label.len() > 63 {
            return Err("bad hostname".into());
        }
        pkt.push(label.len() as u8);
        pkt.extend_from_slice(label.as_bytes());
    }
    pkt.push(0);
    pkt.extend_from_slice(&qtype.to_be_bytes());
    pkt.extend_from_slice(&1u16.to_be_bytes()); // QCLASS=IN

    let sock = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| e.to_string())?;
    sock.send_to(&pkt, "1.1.1.1:53")
        .await
        .map_err(|e| e.to_string())?;

    let mut buf = [0u8; 512];
    let (n, _) = tokio::time::timeout(Duration::from_millis(1500), sock.recv_from(&mut buf))
        .await
        .map_err(|_| "dns timeout".to_string())?
        .map_err(|e| e.to_string())?;
    parse_dns_answer(&buf[..n], txid, qtype).ok_or_else(|| "no dns answer".to_string())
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
            find_stub_url("INF |  http://127.0.0.1:4321  |"),
            Some("http://127.0.0.1:4321".into())
        );
    }
}
