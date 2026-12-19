fn main() {
    println!("cargo:rerun-if-env-changed=FASTMARK_VERSION");
    println!("cargo:rerun-if-env-changed=FASTMARK_EXTENSION_ID");
    let version = std::env::var("FASTMARK_VERSION").unwrap_or_else(|_| "dev".to_string());
    let ext_id = std::env::var("FASTMARK_EXTENSION_ID").unwrap_or_else(|_| {
        "blcknldghciojbeecjpdpllheeghleoi,aflgfjllgfpgcapimgbblemfebaifbfj,jdpnnhjkimhlapdjoeddhbfkjefcdnog".to_string()
    });
    println!("cargo:rustc-env=FASTMARK_BUILD_VERSION={version}");
    println!("cargo:rustc-env=FASTMARK_DEFAULT_EXTENSION_ID={ext_id}");
}
