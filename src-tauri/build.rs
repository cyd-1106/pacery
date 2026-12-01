fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/macos_quick_entry.m");
        println!("cargo:rustc-link-lib=framework=Carbon");
        cc::Build::new()
            .file("src/macos_quick_entry.m")
            .flag("-fobjc-arc")
            .compile("pacery_macos_quick_entry");
    }
    tauri_build::build()
}
