//! Review session: secret, settings, agent wait event feed, and idle timer.

use crate::item::{self, Item, Message, Resolution, Status};
use crate::store::{Filter, Store, StoreError};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::watch;

/// Caps how long claimed/needs_input items pause the idle timer.
pub const MAX_PAUSE_IDLE: Duration = Duration::from_secs(2 * 60 * 60);

/// Settings the extension syncs to the bridge (ARCHITECTURE.md: Settings).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub idle_minutes: i32,
    pub allow_questions: bool,
    pub local_only: bool,
    pub retention_days: i32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            idle_minutes: 10,
            allow_questions: true,
            local_only: false,
            retention_days: 30,
        }
    }
}

impl Settings {
    pub fn clamp(mut self) -> Self {
        self.idle_minutes = self.idle_minutes.clamp(2, 120);
        if self.retention_days < 1 {
            self.retention_days = 30;
        }
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub seq: i64,
    pub kind: &'static str, // "item" or "reply"
    pub item: String,
    pub body: String,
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
        self.inner.lock().unwrap().settings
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

    fn note_busy_maybe_end(&self) {
        if self.is_busy() {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if inner.was_busy {
            inner.was_busy = false;
            let now = Instant::now();
            let limit = Duration::from_secs(inner.settings.idle_minutes as u64 * 60);
            if now.saturating_duration_since(inner.last_activity) < limit + MAX_PAUSE_IDLE {
                inner.last_activity = inner.last_activity.max(now);
            }
        }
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

    fn publish(&self, kind: &'static str, id: &str, body: &str) {
        let seq = {
            let mut inner = self.inner.lock().unwrap();
            inner.seq += 1;
            let seq = inner.seq;
            inner.events.push(Event {
                seq,
                kind,
                item: id.to_owned(),
                body: body.to_owned(),
            });
            seq
        };
        let _ = self.seq_tx.send(seq);
    }

    /// Records that the agent read the index, advancing the cursor to now.
    pub fn mark_index_read(&self) {
        let cb = {
            let mut inner = self.inner.lock().unwrap();
            inner.cursor = inner.seq;
            let first = !inner.connected;
            inner.connected = true;
            if first {
                inner.agent_connected.clone()
            } else {
                None
            }
        };
        if let Some(cb) = cb {
            cb();
        }
    }

    pub fn connected(&self) -> bool {
        self.inner.lock().unwrap().connected
    }

    /// Waits for events past `since` (or the session cursor when `since < 0`)
    /// until an event arrives, `timeout` expires, or `cancel` resolves.
    pub async fn wait_since(
        &self,
        timeout: Duration,
        mut cancel: watch::Receiver<bool>,
        since: i64,
    ) -> (Vec<Event>, i64) {
        let mut rx = self.seq_tx.subscribe();
        let deadline = tokio::time::sleep(timeout);
        tokio::pin!(deadline);

        loop {
            let (raw, seq) = {
                let mut inner = self.inner.lock().unwrap();
                let from = if since < 0 { inner.cursor } else { since };
                let raw: Vec<Event> = inner
                    .events
                    .iter()
                    .filter(|e| e.seq > from)
                    .cloned()
                    .collect();
                let seq = inner.seq;
                if !raw.is_empty() {
                    if seq > inner.cursor {
                        inner.cursor = seq;
                    }
                } else {
                    // Mark the current watch value as seen while holding the lock.
                    let _ = *rx.borrow_and_update();
                }
                (raw, seq)
            };
            let out: Vec<Event> = raw
                .into_iter()
                .filter(|e| {
                    self.store
                        .get(&e.item)
                        .map(|it| it.status.is_visible())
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
                    self.publish("item", id, "");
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
        let changed = prev.is_none_or(|p| p.status != saved.status);
        if changed && matches!(saved.status, Status::Sent | Status::Reopened) {
            self.publish("item", &saved.id, "");
        }
        Ok(saved)
    }

    pub fn delete(&self, id: &str) -> Result<bool, SessionError> {
        let deleted = self.store.delete_item(id)?;
        if deleted {
            self.note_busy_maybe_end();
        }
        Ok(deleted)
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
        self.publish("reply", id, &body);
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
        self.note_busy_maybe_end();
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
    fn idle_timer_pauses_when_busy_up_to_two_hours() {
        let dir = tempfile::tempdir().unwrap();
        let st = Arc::new(Store::open(dir.path()).unwrap());
        let sess = Session::new(st, new_secret());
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
