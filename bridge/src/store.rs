//! Pure-Rust item and screenshot store: an in-memory `BTreeMap` backed by
//! crash-safe atomic JSON files (`items/<id>.json`) and PNG blobs (`blobs/<name>.png`).
//! Zero C dependencies, instant startup, sub-microsecond reads.

use crate::item::{self, Item, Status};
use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use time::OffsetDateTime;

/// Maximum screenshot size (16 MiB). Screenshots are PNG, long edge ≤ 1600 px.
pub const MAX_BLOB: usize = 16 << 20;

const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";

/// Statuses that agents work on.
pub const OPEN_STATUSES: &[Status] = &[
    Status::Sent,
    Status::Claimed,
    Status::NeedsInput,
    Status::Reopened,
];

#[derive(Debug)]
pub enum StoreError {
    NotFound,
    Transition(String),
    BadBlob,
    Validation(String),
    Json(serde_json::Error),
    Io(std::io::Error),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound => write!(f, "store: not found"),
            Self::Transition(msg) => write!(f, "store: status change not allowed{msg}"),
            Self::BadBlob => write!(f, "store: bad blob"),
            Self::Validation(msg) => write!(f, "{msg}"),
            Self::Json(e) => write!(f, "store: json: {e}"),
            Self::Io(e) => write!(f, "store: io: {e}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<serde_json::Error> for StoreError {
    fn from(e: serde_json::Error) -> Self {
        Self::Json(e)
    }
}

impl From<std::io::Error> for StoreError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

#[derive(Debug, Default, Clone)]
pub struct Filter {
    pub site: Option<String>,
    pub statuses: Vec<Status>,
}

pub struct Store {
    items: Mutex<BTreeMap<String, Item>>,
    blob_lock: Mutex<()>,
    dir: PathBuf,
    items_dir: PathBuf,
    blobs_dir: PathBuf,
}

impl Store {
    /// Opens (creating if needed) the data directory and loads persisted items.
    pub fn open(dir: impl AsRef<Path>) -> Result<Self, StoreError> {
        let dir = dir.as_ref().to_path_buf();
        let items_dir = dir.join("items");
        let blobs_dir = dir.join("blobs");
        fs::create_dir_all(&items_dir)?;
        fs::create_dir_all(&blobs_dir)?;
        set_dir_private(&dir);
        set_dir_private(&items_dir);
        set_dir_private(&blobs_dir);

        let mut map = BTreeMap::new();
        for entry in fs::read_dir(&items_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = fs::read(&path)
                && let Ok(it) = serde_json::from_slice::<Item>(&raw)
                && item::valid_id(&it.id)
            {
                map.insert(it.id.clone(), it);
            }
        }

        Ok(Self {
            items: Mutex::new(map),
            blob_lock: Mutex::new(()),
            dir,
            items_dir,
            blobs_dir,
        })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn write_item_file(&self, it: &Item) -> Result<(), StoreError> {
        let raw = serde_json::to_vec(it)?;
        let dst = self.items_dir.join(format!("{}.json", it.id));
        // Pid-scoped like blob writes, so two processes can never share (and clobber) a tmp file.
        let tmp = self
            .items_dir
            .join(format!("{}.json.{}.tmp", it.id, std::process::id()));
        fs::write(&tmp, &raw)?;
        set_file_private(&tmp);
        if let Err(e) = fs::rename(&tmp, &dst) {
            let _ = fs::remove_file(&tmp);
            return Err(e.into());
        }
        Ok(())
    }

    pub fn get(&self, id: &str) -> Result<Item, StoreError> {
        let guard = self.items.lock().unwrap_or_else(|e| e.into_inner());
        guard.get(id).cloned().ok_or(StoreError::NotFound)
    }

    /// Loads an item, applies `f`, stamps `updated_at`, and persists atomically.
    pub fn update<E, F>(&self, id: &str, f: F) -> Result<Item, E>
    where
        E: From<StoreError>,
        F: FnOnce(&mut Item) -> Result<(), E>,
    {
        let mut guard = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let mut it = guard.get(id).cloned().ok_or(StoreError::NotFound)?;
        f(&mut it)?;
        it.updated_at = item::now_utc();
        self.write_item_file(&it)?;
        guard.insert(it.id.clone(), it.clone());
        Ok(it)
    }

    /// Stores an item coming from the extension. The bridge owns thread and
    /// resolution; the reviewer may only perform allowed status transitions.
    pub fn upsert(&self, mut incoming: Item) -> Result<Item, StoreError> {
        incoming.validate().map_err(StoreError::Validation)?;
        let mut guard = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let now = item::now_utc();
        match guard.get(&incoming.id) {
            None => {
                if !matches!(incoming.status, Status::Draft | Status::Sent) {
                    return Err(StoreError::Transition(String::new()));
                }
                incoming.thread.clear();
                incoming.resolution = None;
                if incoming.created_at.is_empty() {
                    incoming.created_at = now.clone();
                }
            }
            Some(cur) => {
                if !reviewer_transition_allowed(cur.status, incoming.status) {
                    return Err(StoreError::Transition(format!(
                        ": {} → {}",
                        cur.status, incoming.status
                    )));
                }
                incoming.thread = cur.thread.clone();
                incoming.resolution = cur.resolution.clone();
                incoming.created_at = cur.created_at.clone();
            }
        }
        incoming.updated_at = now;
        self.write_item_file(&incoming)?;
        guard.insert(incoming.id.clone(), incoming.clone());
        Ok(incoming)
    }

    /// Lists matching items, oldest first (ULID `BTreeMap` order).
    pub fn list(&self, f: &Filter) -> Result<Vec<Item>, StoreError> {
        let guard = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let out = guard
            .values()
            .filter(|it| {
                if let Some(site) = &f.site
                    && !site.is_empty()
                    && it.site != *site
                {
                    return false;
                }
                f.statuses.is_empty() || f.statuses.contains(&it.status)
            })
            .cloned()
            .collect();
        Ok(out)
    }

    /// Stores a PNG screenshot under a validated blob name.
    pub fn put_blob(&self, name: &str, data: &[u8]) -> Result<(), StoreError> {
        if !item::valid_blob(name) || data.len() > MAX_BLOB || !data.starts_with(PNG_MAGIC) {
            return Err(StoreError::BadBlob);
        }
        let _guard = self.blob_lock.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = self
            .blobs_dir
            .join(format!("{name}.{}.tmp", std::process::id()));
        let dst = self.blobs_dir.join(name);
        fs::write(&tmp, data)?;
        set_file_private(&tmp);
        if let Err(e) = fs::rename(&tmp, &dst) {
            let _ = fs::remove_file(&tmp);
            return Err(e.into());
        }
        Ok(())
    }

    /// Returns the path of a stored blob, or `StoreError::NotFound`.
    pub fn blob_path(&self, name: &str) -> Result<PathBuf, StoreError> {
        if !item::valid_blob(name) {
            return Err(StoreError::NotFound);
        }
        let p = self.blobs_dir.join(name);
        if p.is_file() {
            Ok(p)
        } else {
            Err(StoreError::NotFound)
        }
    }

    /// Deletes any unresolved item (draft, sent, claimed, needs_input, reopened)
    /// and any blobs no longer referenced by remaining items.
    pub fn delete_item(&self, id: &str) -> Result<bool, StoreError> {
        if !item::valid_id(id) {
            return Err(StoreError::Validation("store: bad id".into()));
        }
        let mut guard = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let Some(it) = guard.get(id) else {
            return Ok(false);
        };
        if matches!(it.status, Status::Resolved | Status::Accepted) {
            return Err(StoreError::Transition(format!(
                ": cannot delete {} item",
                it.status
            )));
        }
        let removed = guard.remove(id).unwrap();
        let _ = fs::remove_file(self.items_dir.join(format!("{id}.json")));
        let live_blobs: std::collections::HashSet<&str> = guard
            .values()
            .flat_map(|other| other.screenshots.iter().map(|sc| sc.blob.as_str()))
            .collect();
        for sc in removed.screenshots {
            if item::valid_blob(&sc.blob) && !live_blobs.contains(sc.blob.as_str()) {
                let _ = fs::remove_file(self.blobs_dir.join(&sc.blob));
            }
        }
        Ok(true)
    }

    /// Deletes resolved/accepted items older than `retention` and their blobs.
    pub fn purge(&self, retention: Duration) -> Result<usize, StoreError> {
        let secs = retention.as_secs().min(i64::MAX as u64) as i64;
        let cutoff = item::format_utc(OffsetDateTime::now_utc() - time::Duration::seconds(secs));

        let mut guard = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let mut to_remove = Vec::new();
        let mut blobs = Vec::new();

        for (id, it) in guard.iter() {
            if matches!(it.status, Status::Resolved | Status::Accepted) && it.updated_at < cutoff {
                to_remove.push(id.clone());
                for sc in &it.screenshots {
                    blobs.push(sc.blob.clone());
                }
            }
        }

        for id in &to_remove {
            guard.remove(id);
            let _ = fs::remove_file(self.items_dir.join(format!("{id}.json")));
        }
        let live_blobs: std::collections::HashSet<&str> = guard
            .values()
            .flat_map(|it| it.screenshots.iter().map(|sc| sc.blob.as_str()))
            .collect();
        for b in blobs {
            if item::valid_blob(&b) && !live_blobs.contains(b.as_str()) {
                let _ = fs::remove_file(self.blobs_dir.join(b));
            }
        }
        // Sweep orphans left by failed saves or crashes: any blob no live item
        // references. Serialized against uploads with the blob lock.
        let _blob_guard = self.blob_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(entries) = fs::read_dir(&self.blobs_dir) {
            for entry in entries.flatten() {
                if !entry.path().is_file() {
                    continue;
                }
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if !live_blobs.contains(name.as_ref()) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        Ok(to_remove.len())
    }
}

fn reviewer_transition_allowed(from: Status, to: Status) -> bool {
    match from {
        Status::Draft => matches!(to, Status::Draft | Status::Sent),
        Status::Sent => matches!(to, Status::Sent | Status::Draft),
        Status::Claimed => to == Status::Claimed,
        Status::NeedsInput => to == Status::NeedsInput,
        Status::Resolved => matches!(to, Status::Resolved | Status::Accepted | Status::Reopened),
        Status::Reopened => to == Status::Reopened,
        Status::Accepted => matches!(to, Status::Accepted | Status::Reopened),
    }
}

#[cfg(unix)]
pub(crate) fn set_dir_private(p: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(p, fs::Permissions::from_mode(0o700));
}

#[cfg(not(unix))]
pub(crate) fn set_dir_private(_p: &Path) {}

#[cfg(unix)]
pub(crate) fn set_file_private(p: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(p, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
pub(crate) fn set_file_private(_p: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    const ID1: &str = "01JF8Q7Z3K4M5N6P7Q8R9S0T1V";

    fn sample(status: Status) -> Item {
        Item {
            id: ID1.into(),
            kind: "comment".into(),
            status,
            comment: "Check spacing".into(),
            site: "https://example.com".into(),
            url: "https://example.com/".into(),
            ..Default::default()
        }
    }

    #[test]
    fn upsert_persists_across_reopen_and_guards_status() {
        let dir = tempfile::tempdir().unwrap();
        {
            let st = Store::open(dir.path()).unwrap();
            assert!(matches!(
                st.upsert(sample(Status::Resolved)),
                Err(StoreError::Transition(_))
            ));
            let saved = st.upsert(sample(Status::Draft)).unwrap();
            assert_eq!(saved.status, Status::Draft);
            let sent = st.upsert(sample(Status::Sent)).unwrap();
            assert_eq!(sent.status, Status::Sent);
            assert!(matches!(
                st.upsert(sample(Status::Claimed)),
                Err(StoreError::Transition(_))
            ));
        }
        // Re-opening loads persisted items from disk.
        let st2 = Store::open(dir.path()).unwrap();
        let got = st2.get(ID1).unwrap();
        assert_eq!(got.status, Status::Sent);
        assert_eq!(got.comment, "Check spacing");
    }

    #[test]
    fn blobs_validate_png_magic_and_name() {
        let dir = tempfile::tempdir().unwrap();
        let st = Store::open(dir.path()).unwrap();
        let name = format!("{ID1}-crop.png");
        assert!(matches!(
            st.put_blob(&name, b"not png"),
            Err(StoreError::BadBlob)
        ));
        assert!(matches!(
            st.put_blob("../evil.png", b"\x89PNG\r\n\x1a\n"),
            Err(StoreError::BadBlob)
        ));
        st.put_blob(&name, b"\x89PNG\r\n\x1a\nok").unwrap();
        let p = st.blob_path(&name).unwrap();
        assert_eq!(fs::read(p).unwrap(), b"\x89PNG\r\n\x1a\nok");
    }

    #[test]
    fn purge_sweeps_orphan_blobs() {
        let dir = tempfile::tempdir().unwrap();
        let st = Store::open(dir.path()).unwrap();
        let orphan = format!("{ID1}-crop.png");
        st.put_blob(&orphan, b"\x89PNG\r\n\x1a\nok").unwrap();
        assert!(st.blob_path(&orphan).is_ok());
        st.purge(Duration::from_secs(60)).unwrap();
        assert!(matches!(st.blob_path(&orphan), Err(StoreError::NotFound)));
    }

    #[test]
    fn purge_removes_old_resolved_items_and_blobs() {
        let dir = tempfile::tempdir().unwrap();
        let st = Store::open(dir.path()).unwrap();
        let blob = format!("{ID1}-crop.png");
        st.put_blob(&blob, b"\x89PNG\r\n\x1a\nok").unwrap();
        let mut it = sample(Status::Sent);
        it.screenshots.push(item::Screenshot {
            role: "crop".into(),
            blob: blob.clone(),
            width: 10,
            height: 10,
        });
        st.upsert(it).unwrap();
        st.update::<StoreError, _>(ID1, |it| {
            it.status = Status::Resolved;
            Ok(())
        })
        .unwrap();
        // Force old updated_at on disk & reload.
        let mut old = st.get(ID1).unwrap();
        old.updated_at = "2020-01-01T00:00:00.000Z".into();
        fs::write(
            dir.path().join("items").join(format!("{ID1}.json")),
            serde_json::to_vec(&old).unwrap(),
        )
        .unwrap();
        let st2 = Store::open(dir.path()).unwrap();
        assert_eq!(st2.purge(Duration::from_secs(60)).unwrap(), 1);
        assert!(matches!(st2.get(ID1), Err(StoreError::NotFound)));
        assert!(matches!(st2.blob_path(&blob), Err(StoreError::NotFound)));
    }
}
