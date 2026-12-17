use crate::imap::client as imap_client;
use crate::imap::types::{
    DeltaCheckRequest, DeltaCheckResult, ImapConfig, ImapFetchResult, ImapFolder,
    ImapFolderSearchResult, ImapFolderStatus, ImapFolderSyncResult, ImapMessage,
    ImapMessageFlags, RenamedImapFolder,
};
use crate::smtp::client as smtp_client;
use crate::smtp::types::{SmtpConfig, SmtpSendResult};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

pub struct ImapIdleState(pub Arc<imap_client::ImapIdleManager>);
pub struct ImapSessionPoolState(pub Arc<imap_client::ImapSessionPool>);

#[derive(Clone, serde::Serialize)]
struct ImapIdleEventPayload {
    account_id: String,
    folder: String,
}

// ---------- IMAP commands ----------

#[tauri::command]
pub async fn imap_test_connection(config: ImapConfig) -> Result<String, String> {
    imap_client::test_connection(&config).await
}

#[tauri::command]
pub async fn imap_list_folders(
    pool: State<'_, ImapSessionPoolState>,
    config: ImapConfig,
) -> Result<Vec<ImapFolder>, String> {
    pool.0
        .with_session(&config, |session| Box::pin(imap_client::list_folders(session)))
        .await
}

#[tauri::command]
pub async fn imap_fetch_messages(
    pool: State<'_, ImapSessionPoolState>,
    config: ImapConfig,
    folder: String,
    uids: Vec<u32>,
) -> Result<ImapFetchResult, String> {
    if uids.is_empty() {
        return Err("No UIDs provided".to_string());
    }

    // Build a UID set string like "1,5,10,20"
    let uid_set: String = uids
        .iter()
        .map(|u| u.to_string())
        .collect::<Vec<_>>()
        .join(",");

    let result = pool
        .0
        .with_session(&config, |session| {
            let folder_ref = folder.clone();
            let uid_set_ref = uid_set.clone();
            Box::pin(async move { imap_client::fetch_messages(session, &folder_ref, &uid_set_ref).await })
        })
        .await;

    match result {
        Ok(r) => Ok(r),
        Err(e) if e.starts_with("ASYNC_IMAP_EMPTY:") => {
            // async-imap can't parse this server's responses — use raw TCP fallback
            log::info!("Falling back to raw TCP fetch for folder {folder}");
            imap_client::raw_fetch_messages(&config, &folder, &uid_set).await
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn imap_fetch_new_uids(
    pool: State<'_, ImapSessionPoolState>,
    config: ImapConfig,
    folder: String,
    since_uid: u32,
) -> Result<Vec<u32>, String> {
    pool.0
        .with_session(&config, |session| {
            let folder_ref = folder.clone();
            Box::pin(async move { imap_client::fetch_new_uids(session, &folder_ref, since_uid).await })
        })
        .await
}

#[tauri::command]
pub async fn imap_search_all_uids(
    config: ImapConfig,
    folder: String,
) -> Result<Vec<u32>, String> {
    let mut session = imap_client::connect(&config).await?;
    let uids = imap_client::search_all_uids(&mut session, &folder).await?;
    let _ = session.logout().await;
    Ok(uids)
}

#[tauri::command]
pub async fn imap_fetch_message_body(
    config: ImapConfig,
    folder: String,
    uid: u32,
) -> Result<ImapMessage, String> {
    let mut session = imap_client::connect(&config).await?;
    let message = imap_client::fetch_message_body(&mut session, &folder, uid).await?;
    let _ = session.logout().await;
    Ok(message)
}

#[tauri::command]
pub async fn imap_fetch_raw_message(
    config: ImapConfig,
    folder: String,
    uid: u32,
) -> Result<String, String> {
    let mut session = imap_client::connect(&config).await?;
    let raw = imap_client::fetch_raw_message(&mut session, &folder, uid).await?;
    let _ = session.logout().await;
    Ok(raw)
}

#[tauri::command]
pub async fn imap_set_flags(
    config: ImapConfig,
    folder: String,
    uids: Vec<u32>,
    flags: Vec<String>,
    add: bool,
) -> Result<(), String> {
    if uids.is_empty() {
        return Ok(());
    }

    let mut session = imap_client::connect(&config).await?;

    let uid_set: String = uids
        .iter()
        .map(|u| u.to_string())
        .collect::<Vec<_>>()
        .join(",");

    let flag_op = if add { "+FLAGS" } else { "-FLAGS" };

    // Format flags like "(\Seen \Flagged)"
    let flags_str = format!(
        "({})",
        flags
            .iter()
            .map(|f| {
                // Ensure flags have the backslash prefix if they're standard flags
                if f.starts_with('\\') {
                    f.clone()
                } else {
                    format!("\\{f}")
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    );

    imap_client::set_flags(&mut session, &folder, &uid_set, flag_op, &flags_str).await?;
    let _ = session.logout().await;
    Ok(())
}

#[tauri::command]
pub async fn imap_move_messages(
    config: ImapConfig,
    folder: String,
    uids: Vec<u32>,
    destination: String,
) -> Result<(), String> {
    if uids.is_empty() {
        return Ok(());
    }

    let mut session = imap_client::connect(&config).await?;

    let uid_set: String = uids
        .iter()
        .map(|u| u.to_string())
        .collect::<Vec<_>>()
        .join(",");

    imap_client::move_messages(&mut session, &folder, &uid_set, &destination).await?;
    let _ = session.logout().await;
    Ok(())
}

#[tauri::command]
pub async fn imap_delete_messages(
    config: ImapConfig,
    folder: String,
    uids: Vec<u32>,
) -> Result<(), String> {
    if uids.is_empty() {
        return Ok(());
    }

    let mut session = imap_client::connect(&config).await?;

    let uid_set: String = uids
        .iter()
        .map(|u| u.to_string())
        .collect::<Vec<_>>()
        .join(",");

    imap_client::delete_messages(&mut session, &folder, &uid_set).await?;
    let _ = session.logout().await;
    Ok(())
}

#[tauri::command]
pub async fn imap_get_folder_status(
    pool: State<'_, ImapSessionPoolState>,
    config: ImapConfig,
    folder: String,
) -> Result<ImapFolderStatus, String> {
    pool.0
        .with_session(&config, |session| {
            let folder_ref = folder.clone();
            Box::pin(async move { imap_client::get_folder_status(session, &folder_ref).await })
        })
        .await
}

#[tauri::command]
pub async fn imap_fetch_attachment(
    config: ImapConfig,
    folder: String,
    uid: u32,
    part_id: String,
) -> Result<String, String> {
    let mut session = imap_client::connect(&config).await?;
    let data = imap_client::fetch_attachment(&mut session, &folder, uid, &part_id).await?;
    let _ = session.logout().await;
    Ok(data)
}

#[tauri::command]
pub async fn imap_append_message(
    config: ImapConfig,
    folder: String,
    flags: Option<String>,
    raw_message: String,
) -> Result<Option<u32>, String> {
    let mut session = imap_client::connect(&config).await?;

    // raw_message is base64url-encoded; decode it
    let raw_bytes = base64url_decode(&raw_message)?;

    let flags_ref = flags.as_deref();
    let uid = imap_client::append_message(&mut session, &folder, flags_ref, &raw_bytes).await?;
    let _ = session.logout().await;
    Ok(uid)
}

fn base64url_decode(input: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let engine = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    engine
        .decode(input)
        .map_err(|e| format!("base64url decode failed: {e}"))
}

#[tauri::command]
pub async fn imap_search_folder(
    pool: State<'_, ImapSessionPoolState>,
    config: ImapConfig,
    folder: String,
    since_date: Option<String>,
    before_date: Option<String>,
) -> Result<ImapFolderSearchResult, String> {
    pool.0
        .with_session(&config, |session| {
            let folder_ref = folder.clone();
            let since_ref = since_date.clone();
            let before_ref = before_date.clone();
            Box::pin(async move {
                imap_client::search_folder(session, &folder_ref, since_ref, before_ref).await
            })
        })
        .await
}

#[tauri::command]
pub async fn imap_sync_folder(
    config: ImapConfig,
    folder: String,
    batch_size: u32,
    since_date: Option<String>,
) -> Result<ImapFolderSyncResult, String> {
    let mut session = imap_client::connect(&config).await?;
    let result = imap_client::sync_folder(&mut session, &folder, batch_size, since_date).await;
    let _ = session.logout().await;
    result
}

#[tauri::command]
pub async fn imap_raw_fetch_diagnostic(
    config: ImapConfig,
    folder: String,
    uid_range: String,
) -> Result<String, String> {
    imap_client::raw_fetch_diagnostic(&config, &folder, &uid_range).await
}

#[tauri::command]
pub async fn imap_delta_check(
    pool: State<'_, ImapSessionPoolState>,
    config: ImapConfig,
    folders: Vec<DeltaCheckRequest>,
) -> Result<Vec<DeltaCheckResult>, String> {
    pool.0
        .with_session(&config, |session| {
            let folders_ref = folders.clone();
            Box::pin(async move { imap_client::delta_check_folders(session, &folders_ref).await })
        })
        .await
}

#[tauri::command]
pub async fn imap_close_session(
    pool: State<'_, ImapSessionPoolState>,
    config: ImapConfig,
) -> Result<(), String> {
    pool.0.close_session(&config).await;
    Ok(())
}

#[tauri::command]
pub async fn imap_create_folder(
    config: ImapConfig,
    folder: String,
) -> Result<RenamedImapFolder, String> {
    let mut session = imap_client::connect(&config).await?;
    let result = imap_client::create_folder(&mut session, &folder).await;
    let _ = session.logout().await;
    result
}

#[tauri::command]
pub async fn imap_rename_folder(
    config: ImapConfig,
    old_folder: String,
    new_name: String,
) -> Result<RenamedImapFolder, String> {
    let mut session = imap_client::connect(&config).await?;
    let result = imap_client::rename_folder(&mut session, &old_folder, &new_name).await;
    let _ = session.logout().await;
    result
}

#[tauri::command]
pub async fn imap_delete_folder(
    config: ImapConfig,
    folder: String,
) -> Result<(), String> {
    let mut session = imap_client::connect(&config).await?;
    let result = imap_client::delete_folder(&mut session, &folder).await;
    let _ = session.logout().await;
    result
}

// ---------- SMTP commands ----------

#[tauri::command]
pub async fn smtp_send_email(
    config: SmtpConfig,
    raw_email: String,
) -> Result<SmtpSendResult, String> {
    smtp_client::send_raw_email(&config, &raw_email).await
}

#[tauri::command]
pub async fn smtp_test_connection(config: SmtpConfig) -> Result<SmtpSendResult, String> {
    smtp_client::test_connection(&config).await
}

#[tauri::command]
pub async fn imap_fetch_flags(
    pool: State<'_, ImapSessionPoolState>,
    config: ImapConfig,
    folder: String,
    uids: Vec<u32>,
) -> Result<Vec<ImapMessageFlags>, String> {
    if uids.is_empty() {
        return Ok(Vec::new());
    }
    let uid_set: String = uids
        .iter()
        .map(|u| u.to_string())
        .collect::<Vec<_>>()
        .join(",");
    pool.0
        .with_session(&config, |session| {
            let folder_ref = folder.clone();
            let uid_set_ref = uid_set.clone();
            Box::pin(async move { imap_client::fetch_flags(session, &folder_ref, &uid_set_ref).await })
        })
        .await
}

#[tauri::command]
pub async fn imap_start_idle(
    app: AppHandle,
    state: State<'_, ImapIdleState>,
    account_id: String,
    config: ImapConfig,
) -> Result<(), String> {
    let emitted_account_id = account_id.clone();
    let app_for_auth = app.clone();
    let auth_account_id = account_id.clone();
    state
        .0
        .start_watcher(
            account_id,
            config,
            move || {
                let _ = app.emit(
                    "imap-idle-new-mail",
                    ImapIdleEventPayload {
                        account_id: emitted_account_id.clone(),
                        folder: "INBOX".to_string(),
                    },
                );
            },
            move || {
                let _ = app_for_auth.emit(
                    "imap-idle-auth-error",
                    ImapIdleEventPayload {
                        account_id: auth_account_id.clone(),
                        folder: "INBOX".to_string(),
                    },
                );
            },
        )
        .await;
    Ok(())
}

#[tauri::command]
pub async fn imap_stop_idle(
    state: State<'_, ImapIdleState>,
    account_id: String,
) -> Result<(), String> {
    state.0.stop_watcher(&account_id).await;
    Ok(())
}

// ---------- Windows Hello / App Lock commands ----------

#[tauri::command]
pub async fn check_windows_hello_available() -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(|| {
            use windows::Security::Credentials::UI::{
                UserConsentVerifier, UserConsentVerifierAvailability,
            };
            let op = UserConsentVerifier::CheckAvailabilityAsync()
                .map_err(|e| format!("Windows Hello check failed: {e}"))?;
            let avail = op
                .get()
                .map_err(|e| format!("Windows Hello check failed: {e}"))?;
            Ok(avail == UserConsentVerifierAvailability::Available)
        })
        .await
        .map_err(|e| format!("Windows Hello task failed: {e}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub async fn verify_windows_hello(
    window: tauri::WebviewWindow,
    reason: String,
) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd_raw = window
            .hwnd()
            .map_err(|e| format!("Failed to get window handle: {e}"))?
            .0 as isize;
        tokio::task::spawn_blocking(move || {
            use windows::core::{factory, HSTRING};
            use windows::Foundation::IAsyncOperation;
            use windows::Security::Credentials::UI::{
                UserConsentVerificationResult, UserConsentVerifier,
            };
            use windows::Win32::Foundation::HWND;
            use windows::Win32::System::WinRT::IUserConsentVerifierInterop;

            let message = HSTRING::from(reason);
            let op: IAsyncOperation<UserConsentVerificationResult> = match factory::<
                UserConsentVerifier,
                IUserConsentVerifierInterop,
            >() {
                Ok(interop) => unsafe {
                    interop
                        .RequestVerificationForWindowAsync(
                            HWND(hwnd_raw as *mut core::ffi::c_void),
                            &message,
                        )
                        .map_err(|e| format!("Windows Hello verification failed: {e}"))?
                },
                Err(_) => UserConsentVerifier::RequestVerificationAsync(&message)
                    .map_err(|e| format!("Windows Hello verification failed: {e}"))?,
            };
            let result = op
                .get()
                .map_err(|e| format!("Windows Hello verification failed: {e}"))?;
            Ok(result == UserConsentVerificationResult::Verified)
        })
        .await
        .map_err(|e| format!("Windows Hello task failed: {e}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, reason);
        Ok(false)
    }
}

// ---------- Desktop Notification command ----------

#[tauri::command]
pub async fn show_desktop_notification(
    app: AppHandle,
    title: String,
    body: String,
    silent: Option<bool>,
) -> Result<(), String> {
    crate::notifications::show_desktop_notification(app, title, body, silent.unwrap_or(false))
        .await
}
