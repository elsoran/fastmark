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
