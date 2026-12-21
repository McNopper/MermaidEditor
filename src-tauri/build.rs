fn main() {
    // credits.txt is include_str!'d by main.rs; an updated credits file must
    // re-link the binary even when no Rust source changed.
    println!("cargo:rerun-if-changed=credits.txt");
    // The frontend bundle is embedded by `tauri::generate_context!()` at
    // compile time. rustc tracks the files it embeds, so a changed file
    // re-links; watching the directory makes that explicit for a bundle
    // that is rebuilt under a new (content-hashed) name too - the gate's
    // `cargo build --release` then always embeds the dist built before it.
    println!("cargo:rerun-if-changed=../dist");
    tauri_build::build()
}
