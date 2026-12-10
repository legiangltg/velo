use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

static OAUTH_WEBVIEW_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
pub struct OAuthResult {
    pub code: String,
    pub state: String,
}

/// Binds to a localhost port for OAuth callback. Tries the given port first,
/// falls back to nearby ports if taken.
#[tauri::command]
pub async fn start_oauth_server(port: u16, state: String) -> Result<OAuthResult, String> {
    // Try the requested port, then a few alternatives
    let mut listener = None;
    for p in [port, port + 1, port + 2, port + 3] {
        match TcpListener::bind(format!("127.0.0.1:{}", p)).await {
            Ok(l) => {
                listener = Some(l);
                break;
            }
            Err(_) => continue,
        }
    }

    let listener = listener.ok_or("Failed to bind to any port")?;
    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("Failed to get addr: {}", e))?
        .port();

    log::info!("OAuth callback server listening on port {}", actual_port);

    // Wait for exactly one connection (the redirect from Google) with 5-minute timeout
    let (mut stream, _) = tokio::time::timeout(
        Duration::from_secs(300),
        listener.accept(),
    )
    .await
    .map_err(|_| "OAuth timed out — please try again".to_string())?
    .map_err(|e| format!("Failed to accept: {}", e))?;

    // Read the HTTP request
    let mut buf = vec![0u8; 4096];
    let n = stream
        .read(&mut buf)
        .await
        .map_err(|e| format!("Failed to read: {}", e))?;
    let request = String::from_utf8_lossy(&buf[..n]);

    // Extract query string from GET request line
    let (code, returned_state) = parse_auth_code_and_state(&request)?;

    // Validate state parameter (CSRF protection)
    if returned_state != state {
        return Err("OAuth state mismatch — possible CSRF attack".to_string());
    }

    // Send a success response to the browser
    let html = r#"<!DOCTYPE html>
<html>
<head><title>Velo</title></head>
<body style="font-family: -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0f172a; color: #e2e8f0;">
<div style="text-align: center;">
<h1 style="margin-bottom: 8px;">Account Connected!</h1>
<p style="opacity: 0.7;">You can close this tab and return to Velo.</p>
</div>
</body>
</html>"#;

    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );

    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.flush().await;

    drop(listener);

    Ok(OAuthResult { code, state: returned_state })
}

/// Open an in-app OAuth WebView window (Thunderbird-style) and intercept the
/// redirect to `redirect_prefix` (e.g. `https://localhost`) before navigation.
/// Validates the CSRF `state` parameter and returns `{ code, state }`.
#[tauri::command]
pub async fn start_oauth_webview(
    app: tauri::AppHandle,
    auth_url: String,
    redirect_prefix: String,
    state: String,
) -> Result<OAuthResult, String> {
    let parsed_auth_url =
        Url::parse(&auth_url).map_err(|e| format!("Invalid auth URL: {}", e))?;
    let target_redirect =
        Url::parse(&redirect_prefix).map_err(|e| format!("Invalid redirect URI: {}", e))?;

    let (tx, rx) = tokio::sync::oneshot::channel::<Result<OAuthResult, String>>();
    let tx_slot = Arc::new(Mutex::new(Some(tx)));

    let window_id = OAUTH_WEBVIEW_COUNTER.fetch_add(1, Ordering::Relaxed);
    let label = format!("oauth-login-{}", window_id);

    let nav_tx = Arc::clone(&tx_slot);
    let nav_app = app.clone();
    let nav_label = label.clone();
    let expected_state = state.clone();

    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed_auth_url))
        .title("Sign in to your account")
        .inner_size(520.0, 700.0)
        .center()
        .resizable(true)
        .on_navigation(move |url: &Url| {
            let matches_redirect = url.scheme() == target_redirect.scheme()
                && url.host_str() == target_redirect.host_str()
                && url.port() == target_redirect.port();

            if !matches_redirect {
                return true;
            }

            let outcome = match parse_oauth_params(url.as_str()) {
                Ok((code, returned_state)) => {
                    if returned_state != expected_state {
                        Err("OAuth state mismatch — possible CSRF attack".to_string())
                    } else {
                        Ok(OAuthResult {
                            code,
                            state: returned_state,
                        })
                    }
                }
                Err(e) => Err(e),
            };

            if let Ok(mut guard) = nav_tx.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(outcome);
                }
            }

            let app_to_close = nav_app.clone();
            let label_to_close = nav_label.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(w) = app_to_close.get_webview_window(&label_to_close) {
                    let _ = w.close();
                }
            });

            false
        })
        .build()
        .map_err(|e| format!("Failed to open sign-in window: {}", e))?;

    let close_tx = Arc::clone(&tx_slot);
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Ok(mut guard) = close_tx.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(Err(
                        "Sign-in window was closed before completing authentication".to_string(),
                    ));
                }
            }
        }
    });

    match tokio::time::timeout(Duration::from_secs(300), rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("OAuth sign-in was cancelled".to_string()),
        Err(_) => {
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.close();
            }
            Err("OAuth timed out — please try again".to_string())
        }
    }
}

fn parse_auth_code_and_state(request: &str) -> Result<(String, String), String> {
    let first_line = request.lines().next().ok_or("Empty request")?;

    let path = first_line
        .split_whitespace()
        .nth(1)
        .ok_or("No path in request")?;

    parse_oauth_params(path)
}

fn parse_oauth_params(path_or_url: &str) -> Result<(String, String), String> {
    let params = parse_query_string(path_or_url);

    if let Some(error) = params.get("error") {
        let description = params
            .get("error_description")
            .map(|d| d.trim())
            .filter(|d| !d.is_empty());
        return match description {
            Some(desc) => Err(format!("OAuth error: {} ({})", error, desc)),
            None => Err(format!("OAuth error: {}", error)),
        };
    }

    let code = params
        .get("code")
        .cloned()
        .ok_or_else(|| "No auth code in redirect".to_string())?;
    let state = params
        .get("state")
        .cloned()
        .ok_or_else(|| "No state in redirect".to_string())?;
    Ok((code, state))
}

fn parse_query_string(path: &str) -> HashMap<String, String> {
    let mut params = HashMap::new();
    let without_fragment = path.split('#').next().unwrap_or(path);
    if let Some(query) = without_fragment.split('?').nth(1) {
        for pair in query.split('&') {
            let mut kv = pair.splitn(2, '=');
            if let (Some(key), Some(value)) = (kv.next(), kv.next()) {
                params.insert(key.to_string(), urlencoding_decode(value));
            }
        }
    }
    params
}

fn urlencoding_decode(s: &str) -> String {
    let mut result = Vec::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(byte) = u8::from_str_radix(
                &s[i + 1..i + 3],
                16,
            ) {
                result.push(byte);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            result.push(b' ');
        } else {
            result.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8(result).unwrap_or_else(|_| s.to_string())
}

#[derive(Serialize, Deserialize)]
pub struct TokenExchangeResult {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: u64,
    pub token_type: String,
    pub scope: Option<String>,
    pub id_token: Option<String>,
}

/// Exchange an OAuth authorization code for tokens via Rust HTTP client (avoids CORS).
#[tauri::command]
pub async fn oauth_exchange_token(
    token_url: String,
    code: String,
    client_id: String,
    redirect_uri: String,
    code_verifier: Option<String>,
    client_secret: Option<String>,
    scope: Option<String>,
) -> Result<TokenExchangeResult, String> {
    let mut params = vec![
        ("code", code),
        ("client_id", client_id),
        ("redirect_uri", redirect_uri),
        ("grant_type", "authorization_code".to_string()),
    ];
    if let Some(verifier) = code_verifier {
        params.push(("code_verifier", verifier));
    }
    if let Some(secret) = client_secret {
        if !secret.is_empty() {
            params.push(("client_secret", secret));
        }
    }
    if let Some(s) = scope {
        params.push(("scope", s));
    }

    let client = reqwest::Client::new();
    let response = client
        .post(&token_url)
        .form(&params)
        .send()
        .await
        .map_err(|e| format!("Token exchange request failed: {}", e))?;

    if !response.status().is_success() {
        let error = response
            .text()
            .await
            .unwrap_or_else(|_| "Unknown error".to_string());
        return Err(format!("Token exchange failed: {}", error));
    }

    response
        .json::<TokenExchangeResult>()
        .await
        .map_err(|e| format!("Failed to parse token response: {}", e))
}

/// Refresh an OAuth token via Rust HTTP client (avoids CORS).
#[tauri::command]
pub async fn oauth_refresh_token(
    token_url: String,
    refresh_token: String,
    client_id: String,
    client_secret: Option<String>,
    scope: Option<String>,
) -> Result<TokenExchangeResult, String> {
    let mut params = vec![
        ("refresh_token", refresh_token),
        ("client_id", client_id),
        ("grant_type", "refresh_token".to_string()),
    ];
    if let Some(secret) = client_secret {
        if !secret.is_empty() {
            params.push(("client_secret", secret));
        }
    }
    if let Some(s) = scope {
        params.push(("scope", s));
    }

    let client = reqwest::Client::new();
    let response = client
        .post(&token_url)
        .form(&params)
        .send()
        .await
        .map_err(|e| format!("Token refresh request failed: {}", e))?;

    if !response.status().is_success() {
        let error = response
            .text()
            .await
            .unwrap_or_else(|_| "Unknown error".to_string());
        return Err(format!("Token refresh failed: {}", error));
    }

    response
        .json::<TokenExchangeResult>()
        .await
        .map_err(|e| format!("Failed to parse token response: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_oauth_params_url() {
        let (code, state) = parse_oauth_params("https://localhost/?code=abc123&state=xyz789").unwrap();
        assert_eq!(code, "abc123");
        assert_eq!(state, "xyz789");
    }

    #[test]
    fn test_parse_oauth_params_strips_fragment() {
        let (code, state) = parse_oauth_params("https://localhost/?code=abc&state=st#session=1").unwrap();
        assert_eq!(code, "abc");
        assert_eq!(state, "st");
    }

    #[test]
    fn test_parse_oauth_params_error_with_description() {
        let err = parse_oauth_params(
            "https://localhost/?error=access_denied&error_description=User+cancelled+login",
        )
        .unwrap_err();
        assert_eq!(err, "OAuth error: access_denied (User cancelled login)");
    }

    #[test]
    fn test_parse_auth_code_and_state_http_line() {
        let req = "GET /?code=my_code&state=my_state HTTP/1.1\r\nHost: 127.0.0.1:17248\r\n\r\n";
        let (code, state) = parse_auth_code_and_state(req).unwrap();
        assert_eq!(code, "my_code");
        assert_eq!(state, "my_state");
    }
}
