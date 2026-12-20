//! Exercises the tunnel supervisor's child-process lifecycle against the
//! local `tunnelstub` stand-in: it starts, reports the URL as up, stops
//! cleanly, and gives up after repeated spawn failures.

use fastmark::tunnel::{Manager, TunnelKind, TunnelState, find_stub_url};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch;

fn collect(mgr: &mut Manager) -> Arc<Mutex<Vec<TunnelState>>> {
    let states = Arc::new(Mutex::new(Vec::new()));
    let sink = states.clone();
    mgr.on_change = Some(Arc::new(move |s: TunnelState| sink.lock().unwrap().push(s)));
    states
}

fn stub_manager(home: &Path) -> Manager {
    let stub = env!("CARGO_BIN_EXE_tunnelstub").to_owned();
    let mut mgr = Manager::new(stub, "http://127.0.0.1:9".to_owned(), home.to_path_buf())
        .with_kind(TunnelKind::Stub);
    mgr.matcher = Arc::new(find_stub_url);
    mgr.start_timeout = Duration::from_secs(10);
    mgr.min_backoff = Duration::from_millis(10);
    mgr.max_backoff = Duration::from_millis(50);
    mgr
}

#[tokio::test]
async fn stub_tunnel_reaches_up_then_stops_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let mut mgr = stub_manager(dir.path());
    let states = collect(&mut mgr);
    let mgr = Arc::new(mgr);
    let (stop_tx, stop_rx) = watch::channel(false);
    let handle = {
        let mgr = mgr.clone();
        tokio::spawn(async move { mgr.run(stop_rx).await })
    };

    let up_url = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let url = states.lock().unwrap().iter().find_map(|s| match s {
                TunnelState::Up { url } => Some(url.clone()),
                _ => None,
            });
            if let Some(url) = url {
                return url;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("tunnel never reported up");
    assert!(up_url.starts_with("http://127.0.0.1:"), "{up_url}");

    stop_tx.send(true).unwrap();
    tokio::time::timeout(Duration::from_secs(10), handle)
        .await
        .expect("supervisor did not stop")
        .unwrap();
}

#[tokio::test]
async fn child_tunnel_gives_up_after_repeated_failures() {
    let dir = tempfile::tempdir().unwrap();
    let missing = dir
        .path()
        .join(if cfg!(windows) { "nope.exe" } else { "nope" });
    let mut mgr = Manager::new(
        missing.to_string_lossy().into_owned(),
        "http://127.0.0.1:9".to_owned(),
        dir.path().to_path_buf(),
    )
    .with_kind(TunnelKind::Stub);
    mgr.min_backoff = Duration::from_millis(5);
    mgr.max_backoff = Duration::from_millis(10);
    mgr.max_failures = 2;
    let states = collect(&mut mgr);
    let mgr = Arc::new(mgr);
    let (_stop_tx, stop_rx) = watch::channel(false);
    let handle = tokio::spawn(async move { mgr.run(stop_rx).await });

    tokio::time::timeout(Duration::from_secs(10), handle)
        .await
        .expect("supervisor did not give up")
        .unwrap();
    let gave_up = states
        .lock()
        .unwrap()
        .iter()
        .any(|s| matches!(s, TunnelState::Down { err } if err.starts_with("gave up")));
    assert!(gave_up, "expected a terminal 'gave up' state");
}
