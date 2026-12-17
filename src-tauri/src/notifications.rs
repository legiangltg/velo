use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "windows")]
const AUMID: &str = "com.velomail.app";
#[cfg(target_os = "windows")]
const APP_DISPLAY_NAME: &str = "Velo";
#[cfg(target_os = "windows")]
static APP_ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");

#[cfg(target_os = "windows")]
fn clean_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\")
        .map(|s| s.to_string())
        .unwrap_or_else(|| raw.into_owned())
}

#[cfg(target_os = "windows")]
fn ensure_notification_icon(app: &AppHandle) -> Option<String> {
    let base_dir: PathBuf = crate::portable::portable_data_dir()
        .or_else(|| app.path().app_data_dir().ok())?;
    let _ = std::fs::create_dir_all(&base_dir);
    let icon_path = base_dir.join("notification-icon.png");
    let needs_write = match std::fs::metadata(&icon_path) {
        Ok(meta) => meta.len() != APP_ICON_PNG.len() as u64,
        Err(_) => true,
    };
    if needs_write {
        if let Err(e) = std::fs::write(&icon_path, APP_ICON_PNG) {
            log::warn!("Failed to write notification icon to {:?}: {e}", icon_path);
            return None;
        }
    }
    Some(clean_path(&icon_path))
}

#[cfg(target_os = "windows")]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(target_os = "windows")]
fn reg_set_sz(
    hkey: windows::Win32::System::Registry::HKEY,
    name: &str,
    value: &str,
) -> Result<(), windows::core::Error> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegSetValueExW, REG_SZ};

    let name_w = to_wide_null(name);
    let val_w = to_wide_null(value);
    let bytes = unsafe {
        std::slice::from_raw_parts(val_w.as_ptr() as *const u8, val_w.len() * 2)
    };
    let status = unsafe {
        RegSetValueExW(hkey, PCWSTR(name_w.as_ptr()), 0, REG_SZ, Some(bytes))
    };
    status.ok()
}

#[cfg(target_os = "windows")]
fn reg_set_dword(
    hkey: windows::Win32::System::Registry::HKEY,
    name: &str,
    value: u32,
) -> Result<(), windows::core::Error> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegSetValueExW, REG_DWORD};

    let name_w = to_wide_null(name);
    let bytes = value.to_le_bytes();
    let status = unsafe {
        RegSetValueExW(hkey, PCWSTR(name_w.as_ptr()), 0, REG_DWORD, Some(&bytes))
    };
    status.ok()
}

#[cfg(target_os = "windows")]
fn reg_query_dword(
    hkey: windows::Win32::System::Registry::HKEY,
    name: &str,
) -> Option<u32> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{RegQueryValueExW, REG_DWORD, REG_VALUE_TYPE};

    let name_w = to_wide_null(name);
    let mut val_type = REG_VALUE_TYPE::default();
    let mut buf = [0u8; 4];
    let mut size = 4u32;
    let status = unsafe {
        RegQueryValueExW(
            hkey,
            PCWSTR(name_w.as_ptr()),
            None,
            Some(&mut val_type),
            Some(buf.as_mut_ptr()),
            Some(&mut size),
        )
    };
    if status == ERROR_SUCCESS && val_type == REG_DWORD && size == 4 {
        Some(u32::from_le_bytes(buf))
    } else {
        None
    }
}

/// Register Velo's AppUserModelID (`com.velomail.app`) under HKCU so Windows
/// displays toast notifications even when running unpackaged / in Portable Mode
/// without a Start Menu installer shortcut.
#[cfg(target_os = "windows")]
pub fn ensure_windows_registered(app: &AppHandle) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE,
        REG_OPTION_NON_VOLATILE,
    };

    let icon_path = ensure_notification_icon(app);

    let aumid_subkey = to_wide_null(&format!(r"Software\Classes\AppUserModelId\{AUMID}"));
    let mut aumid_key = HKEY::default();
    let status = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(aumid_subkey.as_ptr()),
            0,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_READ | KEY_WRITE,
            None,
            &mut aumid_key,
            None,
        )
    };
    if status.is_ok() {
        if let Err(e) = reg_set_sz(aumid_key, "DisplayName", APP_DISPLAY_NAME) {
            log::warn!("Failed to set AppUserModelId DisplayName: {e}");
        }
        if let Some(ref icon) = icon_path {
            if let Err(e) = reg_set_sz(aumid_key, "IconUri", icon) {
                log::warn!("Failed to set AppUserModelId IconUri: {e}");
            }
        }
        unsafe {
            let _ = RegCloseKey(aumid_key);
        }
    } else {
        log::warn!("Failed to create AppUserModelId registry key: {:?}", status);
    }

    // Ensure Notification Settings entry exists if not yet present, without overriding
    // an explicit user toggle (Enabled = 0) in Windows Settings.
    let settings_subkey = to_wide_null(&format!(
        r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\{AUMID}"
    ));
    let mut settings_key = HKEY::default();
    let settings_status = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(settings_subkey.as_ptr()),
            0,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_READ | KEY_WRITE,
            None,
            &mut settings_key,
            None,
        )
    };
    if settings_status.is_ok() {
        if reg_query_dword(settings_key, "Enabled").is_none() {
            let _ = reg_set_dword(settings_key, "Enabled", 1);
        }
        if reg_query_dword(settings_key, "ShowInActionCenter").is_none() {
            let _ = reg_set_dword(settings_key, "ShowInActionCenter", 1);
        }
        unsafe {
            let _ = RegCloseKey(settings_key);
        }
    }

    icon_path
}

#[cfg(not(target_os = "windows"))]
pub fn ensure_windows_registered(_app: &AppHandle) -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
fn is_global_windows_toasts_disabled() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings");
    let mut hkey = HKEY::default();
    let status = unsafe {
        RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(subkey.as_ptr()), 0, KEY_READ, &mut hkey)
    };
    if status.is_err() {
        return false;
    }
    let val = reg_query_dword(hkey, "NOC_GLOBAL_SETTING_TOASTS_ENABLED");
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    matches!(val, Some(0))
}

#[cfg(target_os = "windows")]
fn escape_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c => out.push(c),
        }
    }
    out
}

#[cfg(target_os = "windows")]
fn build_toast_xml(title: &str, body: &str, icon_path: Option<&str>, silent: bool) -> String {
    let title_xml = escape_xml(title);
    let body_xml = if body.is_empty() {
        String::new()
    } else {
        format!("<text>{}</text>", escape_xml(body))
    };
    let image_xml = match icon_path {
        Some(p) => {
            let url_path = p.replace('\\', "/");
            format!(
                r#"<image id="1" placement="appLogoOverride" hint-crop="circle" src="file:///{}"/>"#,
                escape_xml(&url_path)
            )
        }
        None => String::new(),
    };
    let audio_xml = if silent {
        r#"<audio silent="true"/>"#
    } else {
        ""
    };

    format!(
        r#"<toast><visual><binding template="ToastGeneric">{image_xml}<text>{title_xml}</text>{body_xml}</binding></visual>{audio_xml}</toast>"#
    )
}

pub async fn show_desktop_notification(
    app: AppHandle,
    title: String,
    body: String,
    silent: bool,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if is_global_windows_toasts_disabled() {
            return Err("Windows notifications are turned off globally in Windows Settings (System > Notifications).".to_string());
        }

        let icon_path = ensure_windows_registered(&app);
        let xml = build_toast_xml(&title, &body, icon_path.as_deref(), silent);
        let app_handle = app.clone();

        tokio::task::spawn_blocking(move || {
            use windows::core::{IInspectable, HSTRING};
            use windows::Data::Xml::Dom::XmlDocument;
            use windows::Foundation::TypedEventHandler;
            use windows::UI::Notifications::{
                NotificationSetting, ToastNotification, ToastNotificationManager,
            };
            use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

            unsafe {
                let _ = RoInitialize(RO_INIT_MULTITHREADED);
            }

            let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID))
                .map_err(|e| format!("Failed to create Windows ToastNotifier: {e}"))?;

            let setting = notifier
                .Setting()
                .map_err(|e| format!("Failed to query Windows notification setting: {e}"))?;
            if setting != NotificationSetting::Enabled {
                let reason = match setting {
                    NotificationSetting::DisabledForApplication => {
                        "Notifications for Velo are disabled in Windows Settings (Settings > System > Notifications)."
                    }
                    NotificationSetting::DisabledForUser => {
                        "Notifications are disabled for the current Windows user or blocked by Focus Assist."
                    }
                    NotificationSetting::DisabledByGroupPolicy => {
                        "Windows notifications are disabled by Group Policy."
                    }
                    NotificationSetting::DisabledByManifest => {
                        "Windows notifications are disabled by application manifest."
                    }
                    _ => "Windows notifications are disabled.",
                };
                return Err(reason.to_string());
            }

            let doc = XmlDocument::new()
                .map_err(|e| format!("Failed to create Toast XmlDocument: {e}"))?;
            doc.LoadXml(&HSTRING::from(xml))
                .map_err(|e| format!("Failed to load Toast XML: {e}"))?;

            let toast = ToastNotification::CreateToastNotification(&doc)
                .map_err(|e| format!("Failed to create ToastNotification: {e}"))?;

            let handler = TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, _| {
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
                Ok(())
            });
            let _ = toast.Activated(&handler);

            notifier
                .Show(&toast)
                .map_err(|e| format!("Windows failed to display toast notification: {e}"))?;

            Ok(())
        })
        .await
        .map_err(|e| format!("Desktop notification task failed: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = silent;
        use tauri_plugin_notification::NotificationExt;
        app.notification()
            .builder()
            .title(title)
            .body(body)
            .show()
            .map_err(|e| format!("Failed to show notification: {e}"))
    }
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "windows")]
    use super::{build_toast_xml, escape_xml};

    #[cfg(target_os = "windows")]
    #[test]
    fn escapes_xml_special_characters() {
        assert_eq!(
            escape_xml(r#"A & B <tag> "quote" 'single'"#),
            "A &amp; B &lt;tag&gt; &quot;quote&quot; &apos;single&apos;"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn builds_toast_xml_with_optional_icon_and_audio() {
        let xml = build_toast_xml(
            "Velo",
            "Hello & welcome",
            Some(r"H:\velo\data\notification-icon.png"),
            false,
        );
        assert!(xml.contains(r#"src="file:///H:/velo/data/notification-icon.png""#));
        assert!(xml.contains("<text>Velo</text>"));
        assert!(xml.contains("<text>Hello &amp; welcome</text>"));
        assert!(!xml.contains("silent=\"true\""));

        let silent_xml = build_toast_xml("Velo", "", None, true);
        assert!(!silent_xml.contains("<image"));
        assert!(silent_xml.contains(r#"<audio silent="true"/>"#));
    }
}
