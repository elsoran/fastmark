//! Local stand-in for `cloudflared` in end-to-end tests: prints the local target
//! as the "public" URL (accepted only when `FASTMARK_TUNNEL_STUB=1`) and runs
//! until terminated.

use std::env;
use std::fs;
use std::io::Write;
use std::process;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = env::args().collect();
    let mut target = String::new();
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--url" && i + 1 < args.len() {
            target = args[i + 1].clone();
            i += 2;
            continue;
        }
        if args[i] == "--version" {
            println!("cloudflared version stub");
            return;
        }
        i += 1;
    }
    if let Ok(pf) = env::var("TUNNELSTUB_PIDFILE")
        && !pf.is_empty()
    {
        let _ = fs::write(pf, process::id().to_string());
    }
    let _ = writeln!(std::io::stderr(), "INF |  {target}  |");
    let _ = std::io::stderr().flush();

    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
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
