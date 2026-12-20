fn main() {
    // credits.txt is include_str!'d by main.rs; an updated credits file must
    // re-link the binary even when no Rust source changed.
    println!("cargo:rerun-if-changed=credits.txt");
    tauri_build::build()
}
