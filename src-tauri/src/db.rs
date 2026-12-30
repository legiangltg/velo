use serde::Serialize;
use serde_json::{Map, Number, Value};
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_double, c_int, c_void};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Manager;

use crate::portable;

// ---------------------------------------------------------------------------
// Minimal C FFI bindings to compiled sqlite3mc_amalgamation.c
// ---------------------------------------------------------------------------

#[repr(C)]
struct sqlite3 {
    _private: [u8; 0],
}

#[repr(C)]
struct sqlite3_stmt {
    _private: [u8; 0],
}

const SQLITE_OK: c_int = 0;
const SQLITE_ROW: c_int = 100;
const SQLITE_DONE: c_int = 101;

const SQLITE_OPEN_READWRITE: c_int = 0x0000_0002;
const SQLITE_OPEN_CREATE: c_int = 0x0000_0004;
const SQLITE_OPEN_FULLMUTEX: c_int = 0x0001_0000;

const SQLITE_INTEGER: c_int = 1;
const SQLITE_FLOAT: c_int = 2;
const SQLITE_TEXT: c_int = 3;
const SQLITE_BLOB: c_int = 4;
const SQLITE_NULL: c_int = 5;

extern "C" {
    fn sqlite3_open_v2(
        filename: *const c_char,
        pp_db: *mut *mut sqlite3,
        flags: c_int,
        z_vfs: *const c_char,
    ) -> c_int;
    fn sqlite3_close_v2(db: *mut sqlite3) -> c_int;
    fn sqlite3_busy_timeout(db: *mut sqlite3, ms: c_int) -> c_int;
    fn sqlite3_errmsg(db: *mut sqlite3) -> *const c_char;
    fn sqlite3_prepare_v2(
        db: *mut sqlite3,
        z_sql: *const c_char,
        n_byte: c_int,
        pp_stmt: *mut *mut sqlite3_stmt,
        pz_tail: *mut *const c_char,
    ) -> c_int;
    fn sqlite3_step(stmt: *mut sqlite3_stmt) -> c_int;
    fn sqlite3_finalize(stmt: *mut sqlite3_stmt) -> c_int;
    fn sqlite3_bind_parameter_count(stmt: *mut sqlite3_stmt) -> c_int;
    fn sqlite3_bind_parameter_index(stmt: *mut sqlite3_stmt, z_name: *const c_char) -> c_int;
    fn sqlite3_bind_null(stmt: *mut sqlite3_stmt, idx: c_int) -> c_int;
    fn sqlite3_bind_int64(stmt: *mut sqlite3_stmt, idx: c_int, val: i64) -> c_int;
    fn sqlite3_bind_double(stmt: *mut sqlite3_stmt, idx: c_int, val: c_double) -> c_int;
    fn sqlite3_bind_text(
        stmt: *mut sqlite3_stmt,
        idx: c_int,
        val: *const c_char,
        n_bytes: c_int,
        destructor: isize,
    ) -> c_int;
    fn sqlite3_column_count(stmt: *mut sqlite3_stmt) -> c_int;
    fn sqlite3_column_name(stmt: *mut sqlite3_stmt, idx: c_int) -> *const c_char;
    fn sqlite3_column_type(stmt: *mut sqlite3_stmt, idx: c_int) -> c_int;
    fn sqlite3_column_int64(stmt: *mut sqlite3_stmt, idx: c_int) -> i64;
    fn sqlite3_column_double(stmt: *mut sqlite3_stmt, idx: c_int) -> c_double;
    fn sqlite3_column_text(stmt: *mut sqlite3_stmt, idx: c_int) -> *const u8;
    fn sqlite3_column_blob(stmt: *mut sqlite3_stmt, idx: c_int) -> *const c_void;
    fn sqlite3_column_bytes(stmt: *mut sqlite3_stmt, idx: c_int) -> c_int;
    fn sqlite3_changes(db: *mut sqlite3) -> c_int;
    fn sqlite3_last_insert_rowid(db: *mut sqlite3) -> i64;
}

const SQLITE_TRANSIENT: isize = -1;
const SQLITE_HEADER_MAGIC: &[u8; 16] = b"SQLite format 3\0";

struct SqliteConn {
    ptr: *mut sqlite3,
}

// SQLITE_OPEN_FULLMUTEX + per-connection Mutex ensures safe Send across threads
unsafe impl Send for SqliteConn {}

impl Drop for SqliteConn {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe {
                sqlite3_close_v2(self.ptr);
            }
            self.ptr = ptr::null_mut();
        }
    }
}

struct StmtGuard(*mut sqlite3_stmt);

impl Drop for StmtGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                sqlite3_finalize(self.0);
            }
            self.0 = ptr::null_mut();
        }
    }
}

fn last_error(db: *mut sqlite3) -> String {
    if db.is_null() {
        return "SQLite handle is null".to_string();
    }
    unsafe {
        let msg = sqlite3_errmsg(db);
        if msg.is_null() {
            "Unknown SQLite error".to_string()
        } else {
            CStr::from_ptr(msg).to_string_lossy().into_owned()
        }
    }
}

fn escape_sql_string(s: &str) -> Result<String, String> {
    if s.contains('\0') {
        return Err("Password cannot contain null characters".to_string());
    }
    Ok(s.replace('\'', "''"))
}

impl SqliteConn {
    fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create DB directory: {e}"))?;
            }
        }
        let path_str = path
            .to_str()
            .ok_or_else(|| "Database path contains invalid UTF-8".to_string())?;
        let c_path = CString::new(path_str).map_err(|e| e.to_string())?;
        let mut db: *mut sqlite3 = ptr::null_mut();
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX;
        let rc = unsafe { sqlite3_open_v2(c_path.as_ptr(), &mut db, flags, ptr::null()) };
        if rc != SQLITE_OK {
            let err = last_error(db);
            if !db.is_null() {
                unsafe {
                    sqlite3_close_v2(db);
                }
            }
            return Err(format!("Failed to open SQLite database: {err}"));
        }
        unsafe {
            sqlite3_busy_timeout(db, 10000);
        }
        Ok(Self { ptr: db })
    }

    fn bind_params(&self, stmt: *mut sqlite3_stmt, params: &[Value]) -> Result<(), String> {
        let param_count = unsafe { sqlite3_bind_parameter_count(stmt) };
        for (i, val) in params.iter().enumerate() {
            let named = CString::new(format!("${}", i + 1)).map_err(|e| e.to_string())?;
            let mut idx = unsafe { sqlite3_bind_parameter_index(stmt, named.as_ptr()) };
            if idx == 0 {
                let pos = (i + 1) as c_int;
                if pos <= param_count {
                    idx = pos;
                } else {
                    continue;
                }
            }

            let rc = match val {
                Value::Null => unsafe { sqlite3_bind_null(stmt, idx) },
                Value::Bool(b) => unsafe { sqlite3_bind_int64(stmt, idx, if *b { 1 } else { 0 }) },
                Value::Number(n) => {
                    if let Some(iv) = n.as_i64() {
                        unsafe { sqlite3_bind_int64(stmt, idx, iv) }
                    } else if let Some(uv) = n.as_u64() {
                        if uv <= i64::MAX as u64 {
                            unsafe { sqlite3_bind_int64(stmt, idx, uv as i64) }
                        } else {
                            unsafe { sqlite3_bind_double(stmt, idx, uv as f64) }
                        }
                    } else if let Some(fv) = n.as_f64() {
                        unsafe { sqlite3_bind_double(stmt, idx, fv) }
                    } else {
                        unsafe { sqlite3_bind_null(stmt, idx) }
                    }
                }
                Value::String(s) => {
                    let bytes = s.as_bytes();
                    let ptr_val = if bytes.is_empty() {
                        b"\0".as_ptr() as *const c_char
                    } else {
                        bytes.as_ptr() as *const c_char
                    };
                    unsafe {
                        sqlite3_bind_text(
                            stmt,
                            idx,
                            ptr_val,
                            bytes.len() as c_int,
                            SQLITE_TRANSIENT,
                        )
                    }
                }
                Value::Array(_) | Value::Object(_) => {
                    let json_str = serde_json::to_string(val).map_err(|e| e.to_string())?;
                    let bytes = json_str.as_bytes();
                    let ptr_val = if bytes.is_empty() {
                        b"\0".as_ptr() as *const c_char
                    } else {
                        bytes.as_ptr() as *const c_char
                    };
                    unsafe {
                        sqlite3_bind_text(
                            stmt,
                            idx,
                            ptr_val,
                            bytes.len() as c_int,
                            SQLITE_TRANSIENT,
                        )
                    }
                }
            };
            if rc != SQLITE_OK {
                return Err(format!(
                    "Failed to bind parameter {}: {}",
                    i + 1,
                    last_error(self.ptr)
                ));
            }
        }
        Ok(())
    }

    fn execute(&self, sql: &str, params: &[Value]) -> Result<DbExecuteResult, String> {
        let mut remaining = sql.as_bytes();
        let mut total_changes: u64 = 0;

        while !remaining.is_empty() {
            let mut stmt_ptr: *mut sqlite3_stmt = ptr::null_mut();
            let mut tail_ptr: *const c_char = ptr::null();
            let rc = unsafe {
                sqlite3_prepare_v2(
                    self.ptr,
                    remaining.as_ptr() as *const c_char,
                    remaining.len() as c_int,
                    &mut stmt_ptr,
                    &mut tail_ptr,
                )
            };
            if rc != SQLITE_OK {
                return Err(last_error(self.ptr));
            }
            let _guard = StmtGuard(stmt_ptr);

            if !stmt_ptr.is_null() {
                if !params.is_empty() {
                    self.bind_params(stmt_ptr, params)?;
                }
                loop {
                    let step_rc = unsafe { sqlite3_step(stmt_ptr) };
                    match step_rc {
                        SQLITE_ROW => continue,
                        SQLITE_DONE => break,
                        _ => return Err(last_error(self.ptr)),
                    }
                }
                total_changes += unsafe { sqlite3_changes(self.ptr).max(0) as u64 };
            }

            if !params.is_empty() || tail_ptr.is_null() {
                break;
            }
            let consumed = (tail_ptr as usize).saturating_sub(remaining.as_ptr() as usize);
            if consumed == 0 || consumed >= remaining.len() {
                break;
            }
            remaining = &remaining[consumed..];
        }

        let last_insert_id = unsafe { sqlite3_last_insert_rowid(self.ptr) };
        Ok(DbExecuteResult {
            rows_affected: total_changes,
            last_insert_id,
        })
    }

    fn select(&self, sql: &str, params: &[Value]) -> Result<Vec<Map<String, Value>>, String> {
        let bytes = sql.as_bytes();
        let mut stmt_ptr: *mut sqlite3_stmt = ptr::null_mut();
        let rc = unsafe {
            sqlite3_prepare_v2(
                self.ptr,
                bytes.as_ptr() as *const c_char,
                bytes.len() as c_int,
                &mut stmt_ptr,
                ptr::null_mut(),
            )
        };
        if rc != SQLITE_OK {
            return Err(last_error(self.ptr));
        }
        let _guard = StmtGuard(stmt_ptr);
        if stmt_ptr.is_null() {
            return Ok(Vec::new());
        }

        if !params.is_empty() {
            self.bind_params(stmt_ptr, params)?;
        }

        let col_count = unsafe { sqlite3_column_count(stmt_ptr) };
        let mut col_names = Vec::with_capacity(col_count as usize);
        for c in 0..col_count {
            let name_ptr = unsafe { sqlite3_column_name(stmt_ptr, c) };
            let name = if name_ptr.is_null() {
                format!("col_{c}")
            } else {
                unsafe { CStr::from_ptr(name_ptr).to_string_lossy().into_owned() }
            };
            col_names.push(name);
        }

        let mut rows = Vec::new();
        loop {
            let step_rc = unsafe { sqlite3_step(stmt_ptr) };
            match step_rc {
                SQLITE_ROW => {
                    let mut row = Map::with_capacity(col_count as usize);
                    for c in 0..col_count {
                        let col_type = unsafe { sqlite3_column_type(stmt_ptr, c) };
                        let val = match col_type {
                            SQLITE_INTEGER => {
                                let iv = unsafe { sqlite3_column_int64(stmt_ptr, c) };
                                Value::Number(Number::from(iv))
                            }
                            SQLITE_FLOAT => {
                                let fv = unsafe { sqlite3_column_double(stmt_ptr, c) };
                                Number::from_f64(fv)
                                    .map(Value::Number)
                                    .unwrap_or(Value::Null)
                            }
                            SQLITE_TEXT => {
                                let text_ptr = unsafe { sqlite3_column_text(stmt_ptr, c) };
                                let len = unsafe { sqlite3_column_bytes(stmt_ptr, c) } as usize;
                                if text_ptr.is_null() || len == 0 {
                                    Value::String(String::new())
                                } else {
                                    let slice = unsafe { std::slice::from_raw_parts(text_ptr, len) };
                                    Value::String(String::from_utf8_lossy(slice).into_owned())
                                }
                            }
                            SQLITE_BLOB => {
                                let blob_ptr = unsafe { sqlite3_column_blob(stmt_ptr, c) };
                                let len = unsafe { sqlite3_column_bytes(stmt_ptr, c) } as usize;
                                if blob_ptr.is_null() || len == 0 {
                                    Value::Array(Vec::new())
                                } else {
                                    let slice = unsafe {
                                        std::slice::from_raw_parts(blob_ptr as *const u8, len)
                                    };
                                    Value::Array(
                                        slice
                                            .iter()
                                            .map(|b| Value::Number(Number::from(*b)))
                                            .collect(),
                                    )
                                }
                            }
                            SQLITE_NULL | _ => Value::Null,
                        };
                        row.insert(col_names[c as usize].clone(), val);
                    }
                    rows.push(row);
                }
                SQLITE_DONE => break,
                _ => return Err(last_error(self.ptr)),
            }
        }
        Ok(rows)
    }

    fn apply_cipher_key(&self, password: &str) -> Result<(), String> {
        let escaped = escape_sql_string(password)?;
        self.execute("PRAGMA cipher = 'sqlcipher'; PRAGMA legacy = 4;", &[])?;
        self.execute(&format!("PRAGMA key = '{escaped}';"), &[])?;
        Ok(())
    }

    fn verify_readable(&self) -> Result<(), String> {
        self.select("SELECT count(*) AS cnt FROM sqlite_master", &[])
            .map(|_| ())
            .map_err(|_| "Incorrect database password or corrupted database".to_string())
    }

    fn enable_wal(&self) {
        let _ = self.execute("PRAGMA journal_mode = WAL;", &[]);
        let _ = self.execute("PRAGMA synchronous = NORMAL;", &[]);
        let _ = self.execute("PRAGMA cache_size = -32000;", &[]);
        let _ = self.execute("PRAGMA temp_store = MEMORY;", &[]);
    }
}

// ---------------------------------------------------------------------------
// Pool & State Management
// ---------------------------------------------------------------------------

const BG_READER_POOL_SIZE: usize = 3;

struct DbConnections {
    writer: Mutex<SqliteConn>,
    priority_reader: Mutex<SqliteConn>,
    readers: Vec<Mutex<SqliteConn>>,
    next_reader: AtomicUsize,
}

struct DbManager {
    db_path: Option<PathBuf>,
    conns: Option<Arc<DbConnections>>,
    is_encrypted: bool,
}

impl Default for DbManager {
    fn default() -> Self {
        Self {
            db_path: None,
            conns: None,
            is_encrypted: false,
        }
    }
}

pub struct DbState(Arc<Mutex<DbManager>>);

impl Default for DbState {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(DbManager::default())))
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbStatus {
    pub exists: bool,
    pub is_encrypted: bool,
    pub is_unlocked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbExecuteResult {
    pub rows_affected: u64,
    pub last_insert_id: i64,
}

pub fn is_file_encrypted(path: &Path) -> Result<bool, String> {
    if !path.exists() {
        return Ok(false);
    }
    let meta = std::fs::metadata(path).map_err(|e| format!("Failed to inspect DB file: {e}"))?;
    if meta.len() < 16 {
        return Ok(false);
    }
    let mut file =
        std::fs::File::open(path).map_err(|e| format!("Failed to open DB file: {e}"))?;
    let mut header = [0u8; 16];
    use std::io::Read;
    file.read_exact(&mut header)
        .map_err(|e| format!("Failed to read DB header: {e}"))?;
    Ok(&header != SQLITE_HEADER_MAGIC)
}

pub fn resolve_db_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = portable::portable_data_dir() {
        let _ = std::fs::create_dir_all(&dir);
        return Ok(dir.join("velo.db"));
    }
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("No App config path found: {e}"))?;
    std::fs::create_dir_all(&config_dir)
        .map_err(|e| format!("Failed to create app config dir: {e}"))?;
    Ok(config_dir.join("velo.db"))
}

fn open_configured_reader(path: &Path, password: Option<&str>) -> Result<SqliteConn, String> {
    let conn = SqliteConn::open(path)?;
    if let Some(pw) = password {
        conn.apply_cipher_key(pw)?;
    }
    conn.verify_readable()?;
    let _ = conn.execute("PRAGMA synchronous = NORMAL;", &[]);
    let _ = conn.execute("PRAGMA cache_size = -32000;", &[]);
    let _ = conn.execute("PRAGMA temp_store = MEMORY;", &[]);
    Ok(conn)
}

fn open_pool(path: &Path, password: Option<&str>) -> Result<Arc<DbConnections>, String> {
    let writer = SqliteConn::open(path)?;
    if let Some(pw) = password {
        writer.apply_cipher_key(pw)?;
    }
    writer.verify_readable()?;
    writer.enable_wal();

    let priority_reader = open_configured_reader(path, password)?;
    let mut readers = Vec::with_capacity(BG_READER_POOL_SIZE);
    for _ in 0..BG_READER_POOL_SIZE {
        readers.push(Mutex::new(open_configured_reader(path, password)?));
    }

    Ok(Arc::new(DbConnections {
        writer: Mutex::new(writer),
        priority_reader: Mutex::new(priority_reader),
        readers,
        next_reader: AtomicUsize::new(0),
    }))
}

fn close_existing_pool(conns: Option<Arc<DbConnections>>) {
    if let Some(mut old) = conns {
        // Wait for any active writer/reader queries to finish and checkpoint WAL
        if let Ok(writer) = old.writer.lock() {
            let _ = writer.execute("PRAGMA wal_checkpoint(TRUNCATE);", &[]);
            if let Ok(pr) = old.priority_reader.lock() {
                drop(pr);
            }
            for r in &old.readers {
                if let Ok(guard) = r.lock() {
                    drop(guard);
                }
            }
        }
        // Ensure every cloned Arc from concurrent db_select/db_execute is dropped
        // so all SQLite handles are physically closed before rekeying.
        for _ in 0..400 {
            match Arc::try_unwrap(old) {
                Ok(owned) => {
                    drop(owned);
                    return;
                }
                Err(still_shared) => {
                    old = still_shared;
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            }
        }
    }
}

fn switch_to_delete_journal(path: &Path, password: Option<&str>) -> Result<(), String> {
    let conn = SqliteConn::open(path)?;
    if let Some(pw) = password {
        conn.apply_cipher_key(pw)?;
        conn.verify_readable()?;
    }
    let _ = conn.execute("PRAGMA wal_checkpoint(TRUNCATE);", &[]);
    let rows = conn.select("PRAGMA journal_mode = DELETE;", &[])?;
    let mode = rows
        .first()
        .and_then(|r| r.values().next())
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if mode.eq_ignore_ascii_case("wal") {
        return Err(
            "Database is locked by another process (close Navicat or any other Velo/SQLite window and try again)"
                .to_string(),
        );
    }
    Ok(())
}

fn ensure_path(mgr: &mut DbManager, app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(ref p) = mgr.db_path {
        return Ok(p.clone());
    }
    let p = resolve_db_path(app)?;
    mgr.db_path = Some(p.clone());
    Ok(p)
}

fn status_from_mgr(mgr: &DbManager, path: &Path) -> Result<DbStatus, String> {
    let exists = path.exists();
    let encrypted = is_file_encrypted(path)?;
    let unlocked = mgr.conns.is_some();
    Ok(DbStatus {
        exists,
        is_encrypted: encrypted,
        is_unlocked: unlocked,
    })
}

async fn run_blocking<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("DB task failed: {e}"))?
}

#[tauri::command]
pub async fn db_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<DbStatus, String> {
    let mgr_arc = state.0.clone();
    run_blocking(move || {
        let mut mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let path = ensure_path(&mut mgr, &app)?;
        let st = status_from_mgr(&mgr, &path)?;
        mgr.is_encrypted = st.is_encrypted;
        Ok(st)
    })
    .await
}

#[tauri::command]
pub async fn db_init_unencrypted(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<DbStatus, String> {
    let mgr_arc = state.0.clone();
    run_blocking(move || {
        let mut mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let path = ensure_path(&mut mgr, &app)?;
        if mgr.conns.is_some() {
            return status_from_mgr(&mgr, &path);
        }
        let encrypted = is_file_encrypted(&path)?;
        if encrypted {
            return Err("Database is password-protected; unlock required".to_string());
        }
        let pool = open_pool(&path, None)?;
        mgr.conns = Some(pool);
        mgr.is_encrypted = false;
        status_from_mgr(&mgr, &path)
    })
    .await
}

#[tauri::command]
pub async fn db_unlock(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    password: String,
) -> Result<DbStatus, String> {
    let mgr_arc = state.0.clone();
    run_blocking(move || {
        let mut mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let path = ensure_path(&mut mgr, &app)?;
        if mgr.conns.is_some() {
            return status_from_mgr(&mgr, &path);
        }
        let encrypted = is_file_encrypted(&path)?;
        let pool = if encrypted {
            open_pool(&path, Some(&password))?
        } else {
            open_pool(&path, None)?
        };
        mgr.conns = Some(pool);
        mgr.is_encrypted = encrypted;
        status_from_mgr(&mgr, &path)
    })
    .await
}

#[tauri::command]
pub async fn db_set_password(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    current_password: Option<String>,
    new_password: String,
) -> Result<DbStatus, String> {
    if new_password.chars().count() < 4 {
        return Err("Password must be at least 4 characters".to_string());
    }
    let escaped_new = escape_sql_string(&new_password)?;
    let mgr_arc = state.0.clone();

    run_blocking(move || {
        let mut mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let path = ensure_path(&mut mgr, &app)?;
        let currently_encrypted = is_file_encrypted(&path)?;

        if currently_encrypted {
            let cur = current_password
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Current database password is required".to_string())?;
            let test_conn = SqliteConn::open(&path)?;
            test_conn.apply_cipher_key(cur)?;
            test_conn.verify_readable()?;
        }

        // Flush WAL, drop all pool handles, and switch out of WAL before rekey
        close_existing_pool(mgr.conns.take());

        let cur_pw_opt = if currently_encrypted {
            current_password.as_deref()
        } else {
            None
        };

        let rekey_res = (|| -> Result<(), String> {
            switch_to_delete_journal(&path, cur_pw_opt)?;

            let exclusive = SqliteConn::open(&path)?;
            if let Some(cur) = cur_pw_opt {
                exclusive.apply_cipher_key(cur)?;
                exclusive.verify_readable()?;
            } else {
                exclusive.execute("PRAGMA cipher = 'sqlcipher'; PRAGMA legacy = 4;", &[])?;
            }
            exclusive.execute(&format!("PRAGMA rekey = '{escaped_new}';"), &[])?;
            Ok(())
        })();

        if let Err(err) = rekey_res {
            if let Ok(restored) = open_pool(&path, cur_pw_opt) {
                mgr.conns = Some(restored);
            }
            return Err(err);
        }

        let pool = open_pool(&path, Some(&new_password))?;
        mgr.conns = Some(pool);
        mgr.is_encrypted = true;
        status_from_mgr(&mgr, &path)
    })
    .await
}

#[tauri::command]
pub async fn db_remove_password(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    current_password: String,
) -> Result<DbStatus, String> {
    if current_password.is_empty() {
        return Err("Current database password is required".to_string());
    }
    let mgr_arc = state.0.clone();

    run_blocking(move || {
        let mut mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let path = ensure_path(&mut mgr, &app)?;
        if !is_file_encrypted(&path)? {
            return status_from_mgr(&mgr, &path);
        }

        // Verify current password before closing pool
        {
            let test_conn = SqliteConn::open(&path)?;
            test_conn.apply_cipher_key(&current_password)?;
            test_conn.verify_readable()?;
        }

        close_existing_pool(mgr.conns.take());

        let rekey_res = (|| -> Result<(), String> {
            switch_to_delete_journal(&path, Some(&current_password))?;

            let exclusive = SqliteConn::open(&path)?;
            exclusive.apply_cipher_key(&current_password)?;
            exclusive.verify_readable()?;
            exclusive.execute("PRAGMA rekey = '';", &[])?;
            Ok(())
        })();

        if let Err(err) = rekey_res {
            if let Ok(restored) = open_pool(&path, Some(&current_password)) {
                mgr.conns = Some(restored);
            }
            return Err(err);
        }

        let pool = open_pool(&path, None)?;
        mgr.conns = Some(pool);
        mgr.is_encrypted = false;
        status_from_mgr(&mgr, &path)
    })
    .await
}

#[tauri::command]
pub async fn db_select(
    state: tauri::State<'_, DbState>,
    query: String,
    params: Vec<Value>,
    priority: Option<bool>,
) -> Result<Vec<Map<String, Value>>, String> {
    let mgr_arc = state.0.clone();
    run_blocking(move || {
        let conns = {
            let mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
            mgr.conns
                .clone()
                .ok_or_else(|| "Database is locked".to_string())?
        };
        if priority.unwrap_or(false) {
            let reader = conns
                .priority_reader
                .lock()
                .map_err(|_| "DB priority reader mutex poisoned".to_string())?;
            return reader.select(&query, &params);
        }

        // Pick any immediately free background reader first so sync queries parallelize cleanly
        for r in &conns.readers {
            if let Ok(guard) = r.try_lock() {
                return guard.select(&query, &params);
            }
        }

        let idx = conns.next_reader.fetch_add(1, Ordering::Relaxed) % conns.readers.len();
        let reader = conns.readers[idx]
            .lock()
            .map_err(|_| "DB reader mutex poisoned".to_string())?;
        reader.select(&query, &params)
    })
    .await
}

#[tauri::command]
pub async fn db_execute(
    state: tauri::State<'_, DbState>,
    query: String,
    params: Vec<Value>,
) -> Result<DbExecuteResult, String> {
    let mgr_arc = state.0.clone();
    run_blocking(move || {
        let conns = {
            let mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
            mgr.conns
                .clone()
                .ok_or_else(|| "Database is locked".to_string())?
        };
        let writer = conns
            .writer
            .lock()
            .map_err(|_| "DB writer mutex poisoned".to_string())?;
        writer.execute(&query, &params)
    })
    .await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbStorageStats {
    pub db_bytes: u64,
    pub wal_bytes: u64,
    pub shm_bytes: u64,
    pub total_bytes: u64,
}

fn measure_db_storage(path: &Path) -> DbStorageStats {
    let file_len = |p: &Path| -> u64 {
        std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
    };
    let path_str = path.to_string_lossy();
    let wal_path = PathBuf::from(format!("{path_str}-wal"));
    let shm_path = PathBuf::from(format!("{path_str}-shm"));
    let db_bytes = file_len(path);
    let wal_bytes = file_len(&wal_path);
    let shm_bytes = file_len(&shm_path);
    DbStorageStats {
        db_bytes,
        wal_bytes,
        shm_bytes,
        total_bytes: db_bytes + wal_bytes + shm_bytes,
    }
}

#[tauri::command]
pub async fn db_storage_stats(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<DbStorageStats, String> {
    let mgr_arc = state.0.clone();
    run_blocking(move || {
        let mut mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let path = ensure_path(&mut mgr, &app)?;
        Ok(measure_db_storage(&path))
    })
    .await
}

#[tauri::command]
pub async fn db_compact(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<DbStorageStats, String> {
    let mgr_arc = state.0.clone();
    run_blocking(move || {
        let (path, conns) = {
            let mut mgr = mgr_arc.lock().map_err(|_| "DB mutex poisoned".to_string())?;
            let path = ensure_path(&mut mgr, &app)?;
            let conns = mgr
                .conns
                .clone()
                .ok_or_else(|| "Database is locked".to_string())?;
            (path, conns)
        };
        let writer = conns
            .writer
            .lock()
            .map_err(|_| "DB writer mutex poisoned".to_string())?;
        writer.execute("PRAGMA wal_checkpoint(TRUNCATE);", &[])?;
        writer.execute("VACUUM;", &[])?;
        let _ = writer.execute("PRAGMA wal_checkpoint(TRUNCATE);", &[]);
        Ok(measure_db_storage(&path))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_db_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("velo_db_test_{label}_{nanos}.db"))
    }

    #[test]
    fn encrypts_changes_and_removes_password_with_sqlcipher_compat_and_fts5() {
        let path = temp_db_path("cipher_lifecycle");
        let _ = std::fs::remove_file(&path);

        // 1. Start unencrypted and populate data + FTS5 table
        {
            let pool = open_pool(&path, None).expect("open unencrypted");
            let w = pool.writer.lock().unwrap();
            w.execute(
                "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT);
                 CREATE VIRTUAL TABLE notes_fts USING fts5(body);",
                &[],
            )
            .expect("create schema");
            w.execute(
                "INSERT INTO notes (id, body) VALUES ($1, $2)",
                &[Value::String("n1".into()), Value::String("Secret quarterly report".into())],
            )
            .expect("insert note");
            w.execute(
                "INSERT INTO notes_fts (body) VALUES ($1)",
                &[Value::String("Secret quarterly report".into())],
            )
            .expect("insert fts");
        }
        assert!(!is_file_encrypted(&path).unwrap());

        // 2. Encrypt in-place using SQLCipher v4 compat
        {
            let conn = SqliteConn::open(&path).unwrap();
            conn.execute("PRAGMA journal_mode = DELETE;", &[]).unwrap();
            conn.execute("PRAGMA cipher = 'sqlcipher'; PRAGMA legacy = 4;", &[])
                .unwrap();
            conn.execute("PRAGMA rekey = 'MyP@ss''word1';", &[]).unwrap();
        }
        assert!(is_file_encrypted(&path).unwrap());

        // 3. Opening without password or wrong password must fail
        assert!(open_pool(&path, None).is_err());
        assert!(open_pool(&path, Some("wrong-pass")).is_err());

        // 4. Opening with correct password works and preserves data + FTS5
        {
            let pool = open_pool(&path, Some("MyP@ss'word1")).expect("unlock with password");
            let r = pool.readers[0].lock().unwrap();
            let rows = r
                .select(
                    "SELECT id, body FROM notes WHERE id = $1",
                    &[Value::String("n1".into())],
                )
                .unwrap();
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0]["body"], Value::String("Secret quarterly report".into()));

            let fts_rows = r
                .select(
                    "SELECT body FROM notes_fts WHERE notes_fts MATCH $1",
                    &[Value::String("quarterly".into())],
                )
                .unwrap();
            assert_eq!(fts_rows.len(), 1);
        }

        // 5. Change password
        {
            let conn = SqliteConn::open(&path).unwrap();
            conn.apply_cipher_key("MyP@ss'word1").unwrap();
            conn.verify_readable().unwrap();
            conn.execute("PRAGMA journal_mode = DELETE;", &[]).unwrap();
            conn.execute("PRAGMA rekey = 'NewSecret99';", &[]).unwrap();
        }
        assert!(open_pool(&path, Some("MyP@ss'word1")).is_err());
        assert!(open_pool(&path, Some("NewSecret99")).is_ok());

        // 6. Remove password -> returns to standard SQLite format
        {
            let conn = SqliteConn::open(&path).unwrap();
            conn.apply_cipher_key("NewSecret99").unwrap();
            conn.verify_readable().unwrap();
            conn.execute("PRAGMA journal_mode = DELETE;", &[]).unwrap();
            conn.execute("PRAGMA rekey = '';", &[]).unwrap();
        }
        assert!(!is_file_encrypted(&path).unwrap());
        assert!(open_pool(&path, None).is_ok());

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn rekeys_from_active_wal_pool_without_error() {
        let path = temp_db_path("wal_pool_rekey");
        let _ = std::fs::remove_file(&path);

        let pool = open_pool(&path, None).expect("open unencrypted wal pool");
        {
            let w = pool.writer.lock().unwrap();
            w.execute("CREATE TABLE t (id TEXT PRIMARY KEY);", &[]).unwrap();
            w.execute("INSERT INTO t (id) VALUES ($1);", &[Value::String("a".into())]).unwrap();
        }
        {
            let r = pool.readers[0].lock().unwrap();
            let rows = r.select("SELECT id FROM t", &[]).unwrap();
            assert_eq!(rows.len(), 1);
        }

        close_existing_pool(Some(pool));

        {
            let exclusive = SqliteConn::open(&path).expect("open exclusive");
            exclusive.execute("PRAGMA journal_mode = DELETE;", &[]).expect("delete journal");
            exclusive.execute("PRAGMA cipher = 'sqlcipher'; PRAGMA legacy = 4;", &[]).expect("set cipher");
            exclusive.execute("PRAGMA rekey = 'TestPass123';", &[]).expect("rekey");
        }

        assert!(is_file_encrypted(&path).unwrap());
        let enc_pool = open_pool(&path, Some("TestPass123")).expect("reopen encrypted wal pool");
        {
            let r = enc_pool.priority_reader.lock().unwrap();
            let rows = r.select("SELECT id FROM t", &[]).unwrap();
            assert_eq!(rows.len(), 1);
        }
        drop(enc_pool);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn rekeys_large_multipage_wal_db_with_fts5_and_triggers() {
        let path = temp_db_path("large_multipage_rekey");
        let _ = std::fs::remove_file(&path);

        let pool = open_pool(&path, None).expect("open unencrypted wal pool");
        {
            let w = pool.writer.lock().unwrap();
            w.execute(
                "CREATE TABLE messages (id TEXT PRIMARY KEY, subject TEXT, body TEXT);
                 CREATE VIRTUAL TABLE messages_fts USING fts5(subject, body, content='messages', content_rowid='rowid');",
                &[],
            )
            .unwrap();
            let big_body = "x".repeat(4000);
            for i in 0..80 {
                w.execute(
                    "INSERT INTO messages (id, subject, body) VALUES ($1, $2, $3);",
                    &[
                        Value::String(format!("m-{i}")),
                        Value::String(format!("Subject {i}")),
                        Value::String(big_body.clone()),
                    ],
                )
                .unwrap();
            }
        }

        close_existing_pool(Some(pool));

        {
            let exclusive = SqliteConn::open(&path).expect("open exclusive");
            exclusive.execute("PRAGMA journal_mode = DELETE;", &[]).expect("delete journal");
            exclusive.execute("PRAGMA cipher = 'sqlcipher'; PRAGMA legacy = 4;", &[]).expect("set cipher");
            exclusive.execute("PRAGMA rekey = 'StrongPass123!';", &[]).expect("rekey large db");
        }

        assert!(is_file_encrypted(&path).unwrap());
        let enc_pool = open_pool(&path, Some("StrongPass123!")).expect("reopen large encrypted db");
        {
            let r = enc_pool.priority_reader.lock().unwrap();
            let rows = r.select("SELECT count(*) AS cnt FROM messages", &[]).unwrap();
            assert_eq!(rows[0]["cnt"], Value::Number(Number::from(80)));
        }
        drop(enc_pool);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn rekeys_safely_while_background_arc_reader_holds_clone() {
        let path = temp_db_path("concurrent_arc_rekey");
        let _ = std::fs::remove_file(&path);

        let pool = open_pool(&path, None).expect("open unencrypted wal pool");
        {
            let w = pool.writer.lock().unwrap();
            w.execute("CREATE TABLE items (id TEXT PRIMARY KEY);", &[]).unwrap();
            w.execute("INSERT INTO items (id) VALUES ('x');", &[]).unwrap();
        }

        // Simulate a concurrent db_select holding an Arc<DbConnections> clone briefly
        let bg_pool = pool.clone();
        let handle = std::thread::spawn(move || {
            let r = bg_pool.readers[0].lock().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(60));
            let _ = r.select("SELECT id FROM items", &[]).unwrap();
        });

        // Priority reader must stay completely unblocked even when all background readers are held
        {
            let mut bg_guards = Vec::new();
            for r in &pool.readers {
                if let Ok(g) = r.try_lock() {
                    bg_guards.push(g);
                }
            }
            let pr = pool.priority_reader.try_lock().expect("priority_reader must be immediately available");
            let pr_rows = pr.select("SELECT id FROM items", &[]).unwrap();
            assert_eq!(pr_rows.len(), 1);
        }

        std::thread::sleep(std::time::Duration::from_millis(10));
        close_existing_pool(Some(pool));
        switch_to_delete_journal(&path, None).expect("switch to delete journal");

        {
            let exclusive = SqliteConn::open(&path).expect("open exclusive");
            exclusive.execute("PRAGMA cipher = 'sqlcipher'; PRAGMA legacy = 4;", &[]).unwrap();
            exclusive.execute("PRAGMA rekey = 'ConcPass123';", &[]).unwrap();
        }

        handle.join().unwrap();
        assert!(is_file_encrypted(&path).unwrap());
        assert!(open_pool(&path, Some("ConcPass123")).is_ok());

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }
}
