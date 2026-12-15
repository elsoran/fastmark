//! Chrome native messaging framing: UTF-8 JSON preceded by a 32-bit length
//! in native byte order.

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::fmt;
use std::io::{self, Read, Write};
use std::sync::Mutex;

/// Largest message Chrome sends to a host (64 MiB).
pub const MAX_INCOMING: usize = 64 << 20;
/// Largest message a host may send to Chrome (1 MiB).
/// Chrome disconnects the host if a message is larger.
pub const MAX_OUTGOING: usize = 1 << 20;
/// Protocol envelope version.
pub const VERSION: i32 = 1;

#[derive(Debug)]
pub enum NmError {
    Eof,
    TooLarge(usize),
    BadVersion(i32),
    BadJson(serde_json::Error),
    Io(io::Error),
}

impl fmt::Display for NmError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Eof => write!(f, "nm: EOF"),
            Self::TooLarge(n) => write!(f, "nm: message too large: {n} bytes"),
            Self::BadVersion(v) => write!(f, "nm: unsupported envelope version {v}"),
            Self::BadJson(e) => write!(f, "nm: bad json: {e}"),
            Self::Io(e) => write!(f, "nm: io error: {e}"),
        }
    }
}

impl std::error::Error for NmError {}

impl From<io::Error> for NmError {
    fn from(e: io::Error) -> Self {
        if e.kind() == io::ErrorKind::UnexpectedEof {
            Self::Eof
        } else {
            Self::Io(e)
        }
    }
}

/// Envelope is the protocol wrapper for every message in both directions.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub v: i32,
    #[serde(rename = "type")]
    pub msg_type: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<Box<RawValue>>,
}

/// Reads length-prefixed native messaging frames.
pub struct Reader<R> {
    inner: R,
}

impl<R: Read> Reader<R> {
    pub fn new(inner: R) -> Self {
        Self { inner }
    }

    /// Reads one raw JSON frame. Returns `NmError::Eof` when the stream closes cleanly.
    pub fn read_raw(&mut self) -> Result<Vec<u8>, NmError> {
        let mut hdr = [0u8; 4];
        match self.inner.read_exact(&mut hdr) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Err(NmError::Eof),
            Err(e) => return Err(NmError::Io(e)),
        }
        let n = u32::from_ne_bytes(hdr) as usize;
        if n > MAX_INCOMING {
            return Err(NmError::TooLarge(n));
        }
        let mut buf = vec![0u8; n];
        match self.inner.read_exact(&mut buf) {
            Ok(()) => Ok(buf),
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => Err(NmError::Eof),
            Err(e) => Err(NmError::Io(e)),
        }
    }

    /// Reads and decodes the next protocol envelope.
    pub fn read(&mut self) -> Result<Envelope, NmError> {
        let raw = self.read_raw()?;
        let env: Envelope = serde_json::from_slice(&raw).map_err(NmError::BadJson)?;
        if env.v != VERSION {
            return Err(NmError::BadVersion(env.v));
        }
        Ok(env)
    }
}

/// Writes length-prefixed native messaging frames; safe for concurrent use.
pub struct Writer<W> {
    inner: Mutex<W>,
}

impl<W: Write> Writer<W> {
    pub fn new(inner: W) -> Self {
        Self {
            inner: Mutex::new(inner),
        }
    }

    /// Writes one framed message, refusing anything over `MAX_OUTGOING`.
    pub fn write_raw(&self, bytes: &[u8]) -> Result<(), NmError> {
        if bytes.len() > MAX_OUTGOING {
            return Err(NmError::TooLarge(bytes.len()));
        }
        let hdr = (bytes.len() as u32).to_ne_bytes();
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.write_all(&hdr)?;
        guard.write_all(bytes)?;
        guard.flush()?;
        Ok(())
    }

    /// Marshals `payload` into a protocol envelope and writes it.
    pub fn send<T: Serialize>(
        &self,
        msg_type: &str,
        id: &str,
        payload: Option<&T>,
    ) -> Result<(), NmError> {
        let raw = match payload {
            Some(p) => Some(serde_json::value::to_raw_value(p).map_err(NmError::BadJson)?),
            None => None,
        };
        let env = Envelope {
            v: VERSION,
            msg_type: msg_type.to_owned(),
            id: id.to_owned(),
            payload: raw,
        };
        let bytes = serde_json::to_vec(&env).map_err(NmError::BadJson)?;
        self.write_raw(&bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn round_trip_and_limits() {
        let mut buf = Vec::new();
        {
            let w = Writer::new(&mut buf);
            w.send("hello", "r1", Some(&serde_json::json!({"ok": true})))
                .unwrap();
        }
        let mut r = Reader::new(Cursor::new(buf));
        let env = r.read().unwrap();
        assert_eq!(env.v, 1);
        assert_eq!(env.msg_type, "hello");
        assert_eq!(env.id, "r1");
        assert!(matches!(r.read(), Err(NmError::Eof)));
    }

    #[test]
    fn rejects_outgoing_over_limit() {
        let w = Writer::new(Vec::new());
        let big = vec![b'a'; MAX_OUTGOING + 1];
        assert!(matches!(w.write_raw(&big), Err(NmError::TooLarge(_))));
    }

    #[test]
    fn rejects_bad_version() {
        let body = br#"{"v":2,"type":"hello"}"#;
        let mut framed = (body.len() as u32).to_ne_bytes().to_vec();
        framed.extend_from_slice(body);
        let mut r = Reader::new(Cursor::new(framed));
        assert!(matches!(r.read(), Err(NmError::BadVersion(2))));
    }
}
