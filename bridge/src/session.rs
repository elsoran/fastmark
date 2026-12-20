//! Review session: secret, settings, agent wait event feed, and idle timer.

use crate::item::{self, Item, Message, Resolution, Status};
use crate::store::{Filter, Store, StoreError};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;
use tokio::sync::watch;

/// Caps how long claimed/needs_input items pause the idle timer.
pub const MAX_PAUSE_IDLE: Duration = Duration::from_secs(2 * 60 * 60);

/// Bounds for the reviewer-configurable idle timeout.
pub const IDLE_MIN_MINUTES: i32 = 2;
pub const IDLE_MAX_MINUTES: i32 = 480;

/// Retained event history. Wait cursors keep long-polls correct, but the log
/// must not grow for the whole session.
pub const MAX_EVENTS: usize = 512;

/// Settings the extension syncs to the bridge (ARCHITECTURE.md: Settings).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub idle_minutes: i32,
    pub allow_questions: bool,
    pub local_only: bool,
    pub retention_days: i32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tunnel_mode: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tunnel_command: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tunnel_url: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            idle_minutes: 60,
            allow_questions: true,
            local_only: false,
            retention_days: 30,
            tunnel_mode: String::new(),
            tunnel_command: String::new(),
            tunnel_url: String::new(),
        }
    }
}

impl Settings {
    pub fn clamp(mut self) -> Self {
        self.idle_minutes = self.idle_minutes.clamp(IDLE_MIN_MINUTES, IDLE_MAX_MINUTES);
        if self.retention_days < 1 {
            self.retention_days = 30;
        }
        // OpenTunnel is the managed default; legacy "cloudflare"/"ssh" values
        // migrate to it. Custom is the only other mode.
        self.tunnel_mode = match self.tunnel_mode.trim() {
            "custom" => "custom".to_owned(),
            _ => String::new(),
        };
        self.tunnel_command = self.tunnel_command.trim().to_owned();
        self.tunnel_url = self.tunnel_url.trim().trim_end_matches('/').to_owned();
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub seq: i64,
    pub kind: &'static str, // "item" or "reply"
    pub item: String,
    pub body: String,
    /// For replies: the question this reply answered, if any.
    pub question: String,
}

#[derive(Debug)]
pub enum SessionError {
    Closed,
    NoQuestions,
    Invalid,
    Store(StoreError),
}

impl fmt::Display for SessionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => write!(f, "item is not open"),
            Self::NoQuestions => write!(f, "the reviewer turned questions off"),
            Self::Invalid => write!(f, "invalid request"),
            Self::Store(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for SessionError {}

impl From<StoreError> for SessionError {
    fn from(e: StoreError) -> Self {
        Self::Store(e)
    }
}

pub type ItemNotifyFn = Arc<dyn Fn(&Item) + Send + Sync>;
pub type ConnectedFn = Arc<dyn Fn() + Send + Sync>;

struct Inner {
    settings: Settings,
    events: Vec<Event>,
    seq: i64,
    cursor: i64,
    connected: bool,
    site_secrets: BTreeMap<String, String>,
    site_cursors: BTreeMap<String, i64>,
    site_connected: BTreeSet<String>,
    last_activity: Instant,
    was_busy: bool,
    notify_item: Option<ItemNotifyFn>,
    agent_connected: Option<ConnectedFn>,
}

pub struct Session {
    pub store: Arc<Store>,
    pub secret: String,
    inner: Mutex<Inner>,
    seq_tx: watch::Sender<i64>,
}

/// Generates 32 cryptographically random bytes encoded as base64url without padding.
pub fn new_secret() -> String {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).expect("CSPRNG failure");
    URL_SAFE_NO_PAD.encode(b)
}

impl Session {
    pub fn new(store: Arc<Store>, secret: String) -> Self {
        let (seq_tx, _) = watch::channel(0i64);
        Self {
            store,
            secret,
            inner: Mutex::new(Inner {
                settings: Settings::default(),
                events: Vec::new(),
                seq: 0,
                cursor: 0,
                connected: false,
                site_secrets: BTreeMap::new(),
                site_cursors: BTreeMap::new(),
                site_connected: BTreeSet::new(),
                last_activity: Instant::now(),
                was_busy: false,
                notify_item: None,
                agent_connected: None,
            }),
            seq_tx,
        }
    }

    pub fn set_notify(&self, f: Arc<dyn Fn(&Item) + Send + Sync>) {
        self.inner.lock().unwrap().notify_item = Some(f);
    }

    pub fn set_agent_connected(&self, f: Arc<dyn Fn() + Send + Sync>) {
        self.inner.lock().unwrap().agent_connected = Some(f);
    }

    pub fn settings(&self) -> Settings {
        self.inner.lock().unwrap().settings.clone()
    }

    pub fn set_settings(&self, v: Settings) {
        self.inner.lock().unwrap().settings = v.clamp();
    }

    /// Records reviewer activity for the idle timer.
    pub fn activity(&self) {
        self.inner.lock().unwrap().last_activity = Instant::now();
    }

    /// Sets `last_activity` explicitly (for deterministic tests).
    pub fn set_last_activity(&self, at: Instant) {
        self.inner.lock().unwrap().last_activity = at;
    }

    fn is_busy(&self) -> bool {
        self.store
            .list(&Filter {
                site: None,
                statuses: vec![Status::Claimed, Status::NeedsInput],
            })
            .map(|items| !items.is_empty())
            .unwrap_or(false)
    }

    fn note_busy_start(&self) {
        self.inner.lock().unwrap().was_busy = true;
    }

    /// Reports whether the session has been idle too long.
    /// While any item is claimed or needs input, the idle limit extends by
    /// `MAX_PAUSE_IDLE` (2 hours) from last reviewer activity.
    pub fn idle_expired(&self, now: Instant) -> bool {
        let busy = self.is_busy();

        let mut inner = self.inner.lock().unwrap();
        let limit = Duration::from_secs(inner.settings.idle_minutes as u64 * 60);
        let elapsed = now.saturating_duration_since(inner.last_activity);
        if busy {
            inner.was_busy = true;
            return elapsed >= limit + MAX_PAUSE_IDLE;
        }
        if inner.was_busy {
            inner.was_busy = false;
            if elapsed < limit + MAX_PAUSE_IDLE {
                inner.last_activity = now;
                return false;
            }
        }
        elapsed >= limit
    }

    fn publish(&self, kind: &'static str, id: &str, body: &str, question: &str) {
        let seq = {
            let mut inner = self.inner.lock().unwrap();
            inner.seq += 1;
            let seq = inner.seq;
            inner.events.push(Event {
                seq,
                kind,
                item: id.to_owned(),
                body: body.to_owned(),
                question: question.to_owned(),
            });
            if inner.events.len() > MAX_EVENTS {
                let excess = inner.events.len() - MAX_EVENTS;
                inner.events.drain(..excess);
            }
            seq
        };
        let _ = self.seq_tx.send(seq);
    }

    /// Returns the unique secret for a site origin, minting one if needed.
    pub fn secret_for_site(&self, site: &str) -> String {
        let key = site.trim();
        let mut inner = self.inner.lock().unwrap();
        if let Some(s) = inner.site_secrets.get(key) {
            return s.clone();
        }
        let secret = new_secret();
        inner.site_secrets.insert(key.to_owned(), secret.clone());
        inner.site_cursors.entry(key.to_owned()).or_insert(0);
        secret
    }

    /// Replaces a site's secret without disturbing the tunnel or other sites.
    pub fn rotate_site(&self, site: &str) -> String {
        let key = site.trim();
        let mut inner = self.inner.lock().unwrap();
        let secret = new_secret();
        inner.site_secrets.insert(key.to_owned(), secret.clone());
        inner.site_connected.remove(key);
        inner.site_cursors.entry(key.to_owned()).or_insert(0);
        secret
    }

    /// Matches a candidate path secret against the root secret or a per-site secret.
    /// Returns `Some(None)` for the root secret, `Some(Some(site))` for a site-scoped secret,
    /// or `None` if no secret matches.
    pub fn resolve_secret(&self, candidate: &[u8]) -> Option<Option<String>> {
        let root = self.secret.as_bytes();
        let matched_root = candidate.len() == root.len() && bool::from(candidate.ct_eq(root));
        let inner = self.inner.lock().unwrap();
        let mut matched_site: Option<String> = None;
        for (site, secret) in &inner.site_secrets {
            let expected = secret.as_bytes();
            if candidate.len() == expected.len() && bool::from(candidate.ct_eq(expected)) {
                matched_site = Some(site.clone());
            }
        }
        if matched_site.is_some() {
            return Some(matched_site);
        }
        if matched_root {
            return Some(None);
        }
        None
    }

    /// Snapshot of all minted `(site, secret, agent_connected)` entries.
    pub fn site_entries(&self) -> Vec<(String, String, bool)> {
        let inner = self.inner.lock().unwrap();
        inner
            .site_secrets
            .iter()
            .map(|(site, secret)| {
                let connected = inner.site_connected.contains(site);
                (site.clone(), secret.clone(), connected)
            })
            .collect()
    }

    /// Whether an agent has read the index (drives the panel's Connected pill).
    pub fn agent_connected(&self) -> bool {
        self.inner.lock().unwrap().connected
    }

    /// Records that the agent read the index for an optional site scope.
    pub fn mark_index_read_site(&self, site: Option<&str>) {
        let cb = {
            let mut inner = self.inner.lock().unwrap();
            let seq = inner.seq;
            let mut changed = !inner.connected;
            inner.connected = true;
            if let Some(s) = site {
                inner.site_cursors.insert(s.to_owned(), seq);
                if inner.site_connected.insert(s.to_owned()) {
                    changed = true;
                }
            } else {
                inner.cursor = seq;
            }
            if changed {
                inner.agent_connected.clone()
            } else {
                None
            }
        };
        if let Some(cb) = cb {
            cb();
        }
    }

    /// Waits for events past `since` (or the session cursor when `since < 0`)
    /// until an event arrives, `timeout` expires, or `cancel` resolves.
    pub async fn wait_since(
        &self,
        timeout: Duration,
        cancel: watch::Receiver<bool>,
        since: i64,
    ) -> (Vec<Event>, i64) {
        self.wait_since_site(timeout, cancel, since, None).await
    }

    /// Site-scoped variant of `wait_since` with independent per-site cursors.
    pub async fn wait_since_site(
        &self,
        timeout: Duration,
        mut cancel: watch::Receiver<bool>,
        since: i64,
        site: Option<&str>,
    ) -> (Vec<Event>, i64) {
        let mut rx = self.seq_tx.subscribe();
        let deadline = tokio::time::sleep(timeout);
        tokio::pin!(deadline);

        let mut scan_from = if since >= 0 {
            since
        } else {
            let inner = self.inner.lock().unwrap();
            match site {
                Some(s) => inner.site_cursors.get(s).copied().unwrap_or(0),
                None => inner.cursor,
            }
        };

        loop {
            let (raw, seq) = {
                let mut inner = self.inner.lock().unwrap();
                let raw: Vec<Event> = inner
                    .events
                    .iter()
                    .filter(|e| e.seq > scan_from)
                    .cloned()
                    .collect();
                let seq = inner.seq;
                scan_from = seq;
                if !raw.is_empty() {
                    if let Some(s) = site {
                        let cur = inner.site_cursors.entry(s.to_owned()).or_insert(0);
                        if seq > *cur {
                            *cur = seq;
                        }
                    } else if seq > inner.cursor {
                        inner.cursor = seq;
                    }
                }
                // Mark the current watch value as seen while holding the lock.
                let _ = *rx.borrow_and_update();
                (raw, seq)
            };
            let out: Vec<Event> = raw
                .into_iter()
                .filter(|e| {
                    self.store
                        .get(&e.item)
                        .map(|it| it.status.is_visible() && site.is_none_or(|s| it.site == s))
                        .unwrap_or(false)
                })
                .collect();
            if !out.is_empty() {
                return (out, seq);
            }

            if timeout.is_zero() || *cancel.borrow() {
                return (Vec::new(), seq);
            }

            tokio::select! {
                changed = rx.changed() => {
                    if changed.is_err() {
                        return (Vec::new(), seq);
                    }
                }
                _ = &mut deadline => {
                    let seq = self.inner.lock().unwrap().seq;
                    return (Vec::new(), seq);
                }
                _ = cancel.changed() => {
                    if *cancel.borrow() {
                        let seq = self.inner.lock().unwrap().seq;
                        return (Vec::new(), seq);
                    }
                }
            }
        }
    }

    // --- reviewer side (from the extension) ---

    pub fn send(&self, ids: &[String]) -> Result<Vec<Item>, SessionError> {
        let mut out = Vec::new();
        for id in ids {
            match self.store.update::<SessionError, _>(id, |it| {
                if !matches!(it.status, Status::Draft | Status::Sent) {
                    return Err(SessionError::Closed);
                }
                it.status = Status::Sent;
                Ok(())
            }) {
                Ok(it) => {
                    self.publish("item", id, "", "");
                    out.push(it);
                }
                Err(SessionError::Closed) => continue,
                Err(e) => return Err(e),
            }
        }
        Ok(out)
    }

    pub fn upsert(&self, incoming: Item) -> Result<Item, SessionError> {
        let prev = self.store.get(&incoming.id).ok();
        let saved = self.store.upsert(incoming)?;
        if !saved.site.is_empty() {
            self.secret_for_site(&saved.site);
        }
        let changed = prev.is_none_or(|p| p.status != saved.status);
        if changed && matches!(saved.status, Status::Sent | Status::Reopened) {
            self.publish("item", &saved.id, "", "");
        }
        Ok(saved)
    }

    pub fn delete(&self, id: &str) -> Result<bool, SessionError> {
        Ok(self.store.delete_item(id)?)
    }

    pub fn reply(&self, id: &str, body: &str) -> Result<Item, SessionError> {
        let body = clean(body, 4000);
        if body.is_empty() {
            return Err(SessionError::Invalid);
        }
        let body_clone = body.clone();
        let it = self.store.update::<SessionError, _>(id, move |it| {
            if !it.status.is_visible() {
                return Err(SessionError::Invalid);
            }
            it.thread.push(Message {
                author: "reviewer".into(),
                agent: String::new(),
                body: body_clone,
                kind: String::new(),
                choices: Vec::new(),
                at: item::now_utc(),
            });
            if it.status == Status::NeedsInput {
                it.status = Status::Claimed;
            }
            Ok(())
        })?;
        let question = it
            .thread
            .iter()
            .rev()
            .skip(1)
            .find(|m| m.author == "agent" && m.kind == "question")
            .map(|m| m.body.clone())
            .unwrap_or_default();
        self.publish("reply", id, &body, &question);
        Ok(it)
    }

    // --- agent side ---

    fn agent_update<F>(&self, id: &str, f: F) -> Result<Item, SessionError>
    where
        F: FnOnce(&mut Item) -> Result<(), SessionError>,
    {
        let it = self.store.update::<SessionError, _>(id, |it| {
            if !it.status.is_visible() {
                return Err(SessionError::Store(StoreError::NotFound));
            }
            f(it)
        })?;
        let cb = self.inner.lock().unwrap().notify_item.clone();
        if let Some(cb) = cb {
            cb(&it);
        }
        Ok(it)
    }

    pub fn claim(&self, id: &str) -> Result<Item, SessionError> {
        let it = self.agent_update(id, |it| {
            if !it.status.is_open() {
                return Err(SessionError::Closed);
            }
            if it.status != Status::NeedsInput {
                it.status = Status::Claimed;
            }
            Ok(())
        })?;
        self.note_busy_start();
        Ok(it)
    }

    pub fn ask(
        &self,
        id: &str,
        question: &str,
        choices: &[String],
        agent: &str,
    ) -> Result<Item, SessionError> {
        if !self.settings().allow_questions {
            return Err(SessionError::NoQuestions);
        }
        let question = clean(question, 2000);
        if question.is_empty() || choices.len() > 4 {
            return Err(SessionError::Invalid);
        }
        let cs: Vec<String> = choices
            .iter()
            .map(|c| clean(c, 200))
            .filter(|c| !c.is_empty())
            .collect();
        let agent = clean(agent, 60);
        let it = self.agent_update(id, move |it| {
            if !it.status.is_open() {
                return Err(SessionError::Closed);
            }
            it.thread.push(Message {
                author: "agent".into(),
                agent,
                body: question,
                kind: "question".into(),
                choices: cs,
                at: item::now_utc(),
            });
            it.status = Status::NeedsInput;
            Ok(())
        })?;
        self.note_busy_start();
        Ok(it)
    }

    pub fn resolve(
        &self,
        id: &str,
        summary: &str,
        files: &[String],
        commit: &str,
    ) -> Result<Item, SessionError> {
        let summary = clean(summary, 1000);
        if summary.is_empty() || files.len() > 50 {
            return Err(SessionError::Invalid);
        }
        let fs: Vec<String> = files
            .iter()
            .map(|f| clean(f, 300))
            .filter(|f| !f.is_empty())
            .collect();
        let commit = clean(commit, 64);
        let it = self.agent_update(id, move |it| {
            if !it.status.is_open() {
                return Err(SessionError::Closed);
            }
            it.status = Status::Resolved;
            it.resolution = Some(Resolution {
                summary,
                files: fs,
                commit,
                at: item::now_utc(),
            });
            Ok(())
        })?;
        Ok(it)
    }
}

/// Drops control characters except `\n` and `\t`, trims, and caps UTF-8 byte length.
pub fn clean(s: &str, max_bytes: usize) -> String {
    let raw: String = s
        .chars()
        .filter(|&c| c == '\n' || c == '\t' || (c >= ' ' && c != '\x7f'))
        .collect();
    let mut out = raw.trim().to_owned();
    if out.len() > max_bytes {
        let mut cut = max_bytes;
        while cut > 0 && !out.is_char_boundary(cut) {
            cut -= 1;
        }
        out.truncate(cut);
        let end = out.trim_end().len();
        out.truncate(end);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_is_32_bytes_base64url() {
        let s = new_secret();
        assert_eq!(s.len(), 43);
        assert_eq!(URL_SAFE_NO_PAD.decode(&s).unwrap().len(), 32);
    }

    #[test]
    fn tunnel_modes_migrate_to_opentunnel_or_custom() {
        let mode = |raw: &str| {
            Settings {
                tunnel_mode: raw.to_owned(),
                ..Default::default()
            }
            .clamp()
            .tunnel_mode
        };
        assert_eq!(mode("cloudflare"), "");
        assert_eq!(mode("ssh"), "");
        assert_eq!(mode("opentunnel"), "");
        assert_eq!(mode(""), "");
        assert_eq!(mode("custom"), "custom");
    }

    #[test]
    fn event_log_is_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let st = Arc::new(Store::open(dir.path()).unwrap());
        let sess = Session::new(st, new_secret());
        let id = "01JF8Q7Z3K4M5N6P7Q8R9S0T1V";
        for _ in 0..(MAX_EVENTS + 50) {
            sess.publish("item", id, "", "");
        }
        let inner = sess.inner.lock().unwrap();
        assert_eq!(inner.events.len(), MAX_EVENTS);
        assert_eq!(inner.events.last().unwrap().seq, inner.seq);
    }

    #[test]
    fn idle_timer_resumes_from_the_end_of_busy_work() {
        let dir = tempfile::tempdir().unwrap();
        let st = Arc::new(Store::open(dir.path()).unwrap());
        let sess = Session::new(st, new_secret());
        sess.set_settings(Settings {
            idle_minutes: 10,
            ..Default::default()
        });
        let t0 = Instant::now();
        sess.set_last_activity(t0);
        let id = "01JF8Q7Z3K4M5N6P7Q8R9S0T1V";
        sess.upsert(Item {
            id: id.into(),
            kind: "comment".into(),
            status: Status::Sent,
            comment: "hi".into(),
            ..Default::default()
        })
        .unwrap();
        sess.claim(id).unwrap();
        // Busy work pauses expiry.
        assert!(!sess.idle_expired(t0 + Duration::from_secs(60 * 60)));
        sess.resolve(id, "done", &[], "").unwrap();
        // The first check after busy work ends restarts the idle clock…
        assert!(!sess.idle_expired(t0 + Duration::from_secs(61 * 60)));
        // …so the session lives one full limit from then.
        assert!(!sess.idle_expired(t0 + Duration::from_secs(69 * 60)));
        assert!(sess.idle_expired(t0 + Duration::from_secs(72 * 60)));
    }

    #[test]
    fn idle_timer_pauses_when_busy_up_to_two_hours() {
        let dir = tempfile::tempdir().unwrap();
        let st = Arc::new(Store::open(dir.path()).unwrap());
        let sess = Session::new(st, new_secret());
        sess.set_settings(Settings {
            idle_minutes: 10,
            ..Default::default()
        });
        let t0 = Instant::now();
        sess.set_last_activity(t0);
        assert!(!sess.idle_expired(t0 + Duration::from_secs(9 * 60)));
        assert!(sess.idle_expired(t0 + Duration::from_secs(10 * 60)));

        // Claimed item pauses idle for up to 2h.
        let id = "01JF8Q7Z3K4M5N6P7Q8R9S0T1V";
        sess.upsert(Item {
            id: id.into(),
            kind: "comment".into(),
            status: Status::Sent,
            comment: "hi".into(),
            ..Default::default()
        })
        .unwrap();
        sess.claim(id).unwrap();
        assert!(!sess.idle_expired(t0 + Duration::from_secs(60 * 60)));
        assert!(sess.idle_expired(t0 + Duration::from_secs(130 * 60)));
    }
}
