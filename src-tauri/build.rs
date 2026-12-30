fn main() {
    let source_dir = sqlite3mc_src::source_dir();
    let source_file = source_dir.join(sqlite3mc_src::SOURCE_FILE);

    let mut build = cc::Build::new();
    build
        .file(&source_file)
        .include(&source_dir)
        .define("SQLITE_ENABLE_FTS5", None)
        .define("SQLITE_ENABLE_COLUMN_METADATA", None)
        .define("SQLITE_ENABLE_MATH_FUNCTIONS", None)
        .define("SQLITE_TEMP_STORE", "3")
        .define("SQLITE_THREADSAFE", "1")
        .define("SQLITE_USE_URI", "1")
        .define("SQLITE_DEFAULT_FOREIGN_KEYS", "0")
        .warnings(false);

    build.compile("sqlite3mc");

    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed={}", source_file.display());

    tauri_build::build()
}
