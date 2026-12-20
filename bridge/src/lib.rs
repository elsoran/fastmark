pub mod agentapi;
pub mod cli;
pub mod host;
pub mod install;
pub mod item;
pub mod markdown;
pub mod mcp;
pub mod nm;
pub mod session;
pub mod store;
pub mod tunnel;
pub mod update;

pub const VERSION: &str = env!("FASTMARK_BUILD_VERSION");
pub const DEFAULT_EXTENSION_ID: &str = env!("FASTMARK_DEFAULT_EXTENSION_ID");

/// Installs the ring crypto provider once for reqwest/rustls (shared with opentunnel).
pub fn install_tls_provider() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        // Opentunnel selects ring too; keep reqwest on the same provider.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}
