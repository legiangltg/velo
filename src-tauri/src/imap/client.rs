use async_imap::{types::Flag, Authenticator, Client, Session};
use base64::Engine;
use futures::StreamExt;
use mail_parser::{MessageParser, MimeHeaders};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_native_tls::TlsStream;

use super::types::*;

// ---------- Timeout constants ----------

const TCP_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const TLS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
const AUTH_TIMEOUT: Duration = Duration::from_secs(30);
const IMAP_CMD_TIMEOUT: Duration = Duration::from_secs(30);
const IMAP_FETCH_TIMEOUT: Duration = Duration::from_secs(120);
const IMAP_SEARCH_TIMEOUT: Duration = Duration::from_secs(60);
const OVERALL_CONNECT_TIMEOUT: Duration = Duration::from_secs(60);

/// Configure TCP keepalive and nodelay on a connected socket.
fn configure_tcp_socket(stream: &TcpStream) {
    // Set TCP nodelay via tokio's built-in API
    if let Err(e) = stream.set_nodelay(true) {
        log::warn!("Failed to set TCP_NODELAY: {e}");
    }

    // Set TCP keepalive via socket2
    let sock_ref = socket2::SockRef::from(stream);
    let keepalive = socket2::TcpKeepalive::new()
        .with_time(Duration::from_secs(60))
        .with_interval(Duration::from_secs(60));
    if let Err(e) = sock_ref.set_tcp_keepalive(&keepalive) {
        log::warn!("Failed to set TCP keepalive: {e}");
    }
}

// ---------- XOAUTH2 authenticator ----------

/// Build raw SASL XOAUTH2 initial client response bytes:
/// `user=<user>\x01auth=Bearer <access_token>\x01\x01`
fn build_xoauth2_payload(user: &str, access_token: &str) -> Vec<u8> {
    format!("user={user}\x01auth=Bearer {access_token}\x01\x01").into_bytes()
}

struct XOAuth2 {
    response: Vec<u8>,
}

impl XOAuth2 {
    fn new(user: &str, access_token: &str) -> Self {
        Self {
            response: build_xoauth2_payload(user, access_token),
        }
    }
}

impl Authenticator for XOAuth2 {
    type Response = Vec<u8>;
    fn process(&mut self, _challenge: &[u8]) -> Self::Response {
        // Return the initial XOAUTH2 string on the first (empty) challenge.
        // If the server sends a second challenge it means auth failed; we send
        // an empty response to let the server return a proper error.
        std::mem::take(&mut self.response)
    }
}

// ---------- Stream wrapper ----------

/// Wrapper to unify TLS / plain streams so Session can be generic.
pub(crate) enum ImapStream {
    Tls(TlsStream<TcpStream>),
    Plain(TcpStream),
}

impl tokio::io::AsyncRead for ImapStream {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Tls(s) => std::pin::Pin::new(s).poll_read(cx, buf),
            ImapStream::Plain(s) => std::pin::Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl tokio::io::AsyncWrite for ImapStream {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        match self.get_mut() {
            ImapStream::Tls(s) => std::pin::Pin::new(s).poll_write(cx, buf),
            ImapStream::Plain(s) => std::pin::Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Tls(s) => std::pin::Pin::new(s).poll_flush(cx),
            ImapStream::Plain(s) => std::pin::Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Tls(s) => std::pin::Pin::new(s).poll_shutdown(cx),
            ImapStream::Plain(s) => std::pin::Pin::new(s).poll_shutdown(cx),
        }
    }
}

impl std::fmt::Debug for ImapStream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ImapStream::Tls(_) => write!(f, "ImapStream::Tls"),
            ImapStream::Plain(_) => write!(f, "ImapStream::Plain"),
        }
    }
}

// ---------- TLS helper ----------

/// Build a TLS connector, optionally accepting invalid certificates
/// (for local mail bridges like ProtonMail Bridge with self-signed certs).
fn build_tls_connector(accept_invalid_certs: bool) -> Result<native_tls::TlsConnector, String> {
    let mut builder = native_tls::TlsConnector::builder();
    if accept_invalid_certs {
        builder.danger_accept_invalid_certs(true);
        builder.danger_accept_invalid_hostnames(true);
    }
    builder.build().map_err(|e| format!("Failed to create TLS connector: {e}"))
}

// ---------- Public API ----------

type ImapSession = Session<ImapStream>;

/// Establish an IMAP connection and authenticate.
///
/// Supports TLS (direct), STARTTLS (upgrade), and plain connections.
/// Auth methods: "password" (LOGIN) or "oauth2" (XOAUTH2).
///
/// Wraps the entire connection + auth sequence in a 60s overall timeout.
pub async fn connect(config: &ImapConfig) -> Result<ImapSession, String> {
    tokio::time::timeout(OVERALL_CONNECT_TIMEOUT, connect_inner(config))
        .await
        .map_err(|_| format!(
            "IMAP connection to {}:{} timed out after {}s — check your server settings or network connection",
            config.host, config.port, OVERALL_CONNECT_TIMEOUT.as_secs()
        ))?
}

async fn connect_inner(config: &ImapConfig) -> Result<ImapSession, String> {
    if config.security == "starttls" {
        return connect_starttls(config).await;
    }

    let stream = connect_stream(config).await?;
    let mut client = Client::new(stream);

    // Consume the initial server greeting (* OK / * PREAUTH) before authenticating.
    // Without this, async_imap::Client::authenticate reads the greeting as the
    // response to AUTHENTICATE instead of the `+ ` continuation challenge and hangs.
    let greeting = tokio::time::timeout(IMAP_CMD_TIMEOUT, client.read_response())
        .await
        .map_err(|_| format!(
            "Reading server greeting timed out after {}s — check your server settings or network connection",
            IMAP_CMD_TIMEOUT.as_secs()
        ))?
        .ok_or_else(|| "IMAP server closed connection before sending greeting".to_string())?
        .map_err(|e| format!("Failed to read IMAP greeting: {e}"))?;

    if matches!(
        greeting.parsed(),
        async_imap::imap_proto::Response::Done {
            status: async_imap::imap_proto::Status::Bye,
            ..
        }
    ) {
        return Err("IMAP server rejected connection (BYE)".to_string());
    }

    tokio::time::timeout(AUTH_TIMEOUT, authenticate(client, config))
        .await
        .map_err(|_| format!(
            "IMAP authentication timed out after {}s — check your server settings or network connection",
            AUTH_TIMEOUT.as_secs()
        ))?
}

/// Returns true if a decoded IMAP folder path is an Exchange/Outlook non-mail PIM
/// or diagnostic folder that should not be queried with STATUS or synced as mail.
pub(crate) fn is_non_mail_exchange_folder(path: &str) -> bool {
    let lower = path.trim().to_lowercase();
    let is_prefix = |name: &str| {
        lower == name
            || lower.starts_with(&format!("{name}/"))
            || lower.starts_with(&format!("{name} ("))
    };
    lower.starts_with("sync issues")
        || is_prefix("calendar")
        || is_prefix("contacts")
        || is_prefix("tasks")
        || is_prefix("notes")
        || is_prefix("journal")
        || is_prefix("rss feeds")
        || is_prefix("externalcontacts")
        || is_prefix("personmetadata")
        || is_prefix("suggested contacts")
        || is_prefix("social activity notifications")
        || is_prefix("yammer root")
        || is_prefix("outbox")
}

/// List all IMAP folders/mailboxes.
pub async fn list_folders(session: &mut ImapSession) -> Result<Vec<ImapFolder>, String> {
    let names_stream = tokio::time::timeout(IMAP_CMD_TIMEOUT, session.list(Some(""), Some("*")))
        .await
        .map_err(|_| format!("LIST timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("LIST failed: {e}"))?;

    let names: Vec<_> = tokio::time::timeout(IMAP_CMD_TIMEOUT, names_stream.collect::<Vec<_>>())
        .await
        .map_err(|_| format!("LIST stream timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .into_iter()
        .filter_map(|r| r.ok())
        .collect();

    let mut folders = Vec::new();
    for name in &names {
        let raw_path = name.name().to_string();
        let delimiter = name.delimiter().unwrap_or("/").to_string();

        // Decode modified UTF-7 (RFC 3501 §5.1.3) to UTF-8 for display
        let path = utf7_imap::decode_utf7_imap(raw_path.clone());

        // Extract display name (last segment after delimiter)
        let display_name = path
            .rsplit_once(&delimiter)
            .map(|(_, last)| last.to_string())
            .unwrap_or_else(|| path.clone());

        // Detect special-use from attributes (RFC 6154)
        let special_use = detect_special_use(name);

        let is_noselect = name
            .attributes()
            .iter()
            .any(|attr| matches!(attr, async_imap::types::NameAttribute::NoSelect));

        // Skip STATUS on \Noselect container folders or non-mail Exchange PIM folders
        let skip_status = is_noselect || (special_use.is_none() && is_non_mail_exchange_folder(&path));

        // Get message counts via STATUS — use raw_path for IMAP commands
        let (exists, unseen) = if skip_status {
            (0, 0)
        } else {
            match tokio::time::timeout(
                IMAP_CMD_TIMEOUT,
                session.status(&raw_path, "(MESSAGES UNSEEN)"),
            ).await {
                Ok(Ok(mailbox)) => (mailbox.exists, mailbox.unseen.unwrap_or(0)),
                _ => (0, 0),
            }
        };

        folders.push(ImapFolder {
            path,
            raw_path,
            name: display_name,
            delimiter,
            special_use,
            exists,
            unseen,
        });
    }

    Ok(folders)
}

/// Fetch messages from a folder by UID range (e.g. "1:100" or "500:*").
pub async fn fetch_messages(
    session: &mut ImapSession,
    folder: &str,
    uid_range: &str,
) -> Result<ImapFetchResult, String> {
    let mailbox = tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let folder_status = ImapFolderStatus {
        uidvalidity: mailbox.uid_validity.unwrap_or(0),
        uidnext: mailbox.uid_next.unwrap_or(0),
        exists: mailbox.exists,
        unseen: mailbox.unseen.unwrap_or(0),
        highest_modseq: mailbox.highest_modseq,
    };

    log::info!(
        "IMAP SELECT {folder}: exists={}, uidvalidity={}, uidnext={}, fetching UIDs: {uid_range}",
        mailbox.exists,
        mailbox.uid_validity.unwrap_or(0),
        mailbox.uid_next.unwrap_or(0),
    );

    // Try UID FETCH first; if the stream is empty, fall back to sequence-number FETCH.
    // Some IMAP servers return empty streams for UID FETCH despite valid UIDs.
    let fetches = tokio::time::timeout(IMAP_FETCH_TIMEOUT, async {
        let stream = session
            .uid_fetch(uid_range, "(UID FLAGS INTERNALDATE BODY.PEEK[])")
            .await
            .map_err(|e| format!("UID FETCH {folder} uids={uid_range} failed: {e}"))?;
        Ok::<_, String>(stream.collect::<Vec<_>>().await)
    })
    .await
    .map_err(|_| format!("UID FETCH {folder} timed out after {}s — check your server settings or network connection", IMAP_FETCH_TIMEOUT.as_secs()))?;

    let raw_fetches: Vec<_> = fetches?;
    let mut fetch_ok = 0u32;
    let mut fetch_err = 0u32;
    let mut fetches = Vec::new();
    for r in raw_fetches {
        match r {
            Ok(f) => { fetch_ok += 1; fetches.push(f); }
            Err(e) => { fetch_err += 1; log::warn!("IMAP fetch stream error in {folder}: {e}"); }
        }
    }
    log::info!("IMAP FETCH {folder}: {fetch_ok} ok, {fetch_err} errors from uid_fetch");

    // If async-imap returned nothing but messages exist, fallback to raw TCP fetch
    if fetches.is_empty() && mailbox.exists > 0 {
        log::warn!("IMAP {folder}: async-imap returned 0 items but exists={}. Falling back to raw TCP fetch...", mailbox.exists);
        // Return early with raw fetch result — caller doesn't need to know about the fallback
        return Err(format!("ASYNC_IMAP_EMPTY:{folder}"));
    }

    let parser = MessageParser::default();
    let mut messages = Vec::new();
    for fetch in &fetches {
        let uid = match fetch.uid {
            Some(u) => u,
            None => { log::warn!("IMAP FETCH {folder}: response missing UID"); continue; }
        };

        let raw = match fetch.body() {
            Some(b) => b,
            None => { log::warn!("IMAP FETCH {folder}: UID {uid} has no body"); continue; }
        };

        let raw_size = raw.len() as u32;

        // Parse flags
        let flags: Vec<_> = fetch.flags().collect();
        let is_read = flags.iter().any(|f| matches!(f, Flag::Seen));
        let is_starred = flags.iter().any(|f| matches!(f, Flag::Flagged));
        let is_draft = flags.iter().any(|f| matches!(f, Flag::Draft));

        // Extract INTERNALDATE as fallback for messages with unparseable Date headers
        let internal_date = fetch.internal_date().map(|dt| dt.timestamp());

        match parse_message(&parser, raw, uid, folder, raw_size, is_read, is_starred, is_draft, internal_date) {
            Ok(msg) => messages.push(msg),
            Err(e) => {
                log::warn!("Failed to parse message UID {uid}: {e}");
            }
        }
    }

    Ok(ImapFetchResult {
        messages,
        folder_status,
    })
}

/// Fetch only UID and IMAP FLAGS for a set of UIDs (lightweight status sync).
pub async fn fetch_flags(
    session: &mut ImapSession,
    folder: &str,
    uid_range: &str,
) -> Result<Vec<ImapMessageFlags>, String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let raw_fetches = tokio::time::timeout(IMAP_CMD_TIMEOUT, async {
        let stream = session
            .uid_fetch(uid_range, "(UID FLAGS)")
            .await
            .map_err(|e| format!("UID FETCH FLAGS {folder} failed: {e}"))?;
        Ok::<_, String>(stream.collect::<Vec<_>>().await)
    })
    .await
    .map_err(|_| format!("UID FETCH FLAGS {folder} timed out after {}s", IMAP_CMD_TIMEOUT.as_secs()))??;

    let mut out = Vec::new();
    for item in raw_fetches {
        if let Ok(fetch) = item {
            if let Some(uid) = fetch.uid {
                let flags: Vec<_> = fetch.flags().collect();
                out.push(ImapMessageFlags {
                    uid,
                    is_read: flags.iter().any(|f| matches!(f, Flag::Seen)),
                    is_starred: flags.iter().any(|f| matches!(f, Flag::Flagged)),
                    is_draft: flags.iter().any(|f| matches!(f, Flag::Draft)),
                });
            }
        }
    }
    Ok(out)
}

/// Fetch a single message body by UID.
pub async fn fetch_message_body(
    session: &mut ImapSession,
    folder: &str,
    uid: u32,
) -> Result<ImapMessage, String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let uid_str = uid.to_string();
    let fetches: Vec<_> = tokio::time::timeout(IMAP_FETCH_TIMEOUT, async {
        let stream = session
            .uid_fetch(&uid_str, "(UID FLAGS BODY.PEEK[])")
            .await
            .map_err(|e| format!("UID FETCH failed: {e}"))?;
        Ok::<_, String>(stream.collect::<Vec<_>>().await)
    })
    .await
    .map_err(|_| format!("UID FETCH for UID {uid} timed out after {}s — check your server settings or network connection", IMAP_FETCH_TIMEOUT.as_secs()))?
    ?
    .into_iter()
    .filter_map(|r| r.ok())
    .collect();

    let fetch = fetches
        .first()
        .ok_or_else(|| format!("Message UID {uid} not found in {folder}"))?;

    let raw = fetch
        .body()
        .ok_or_else(|| format!("No body for UID {uid}"))?;

    let raw_size = raw.len() as u32;
    let flags: Vec<_> = fetch.flags().collect();
    let is_read = flags.iter().any(|f| matches!(f, Flag::Seen));
    let is_starred = flags.iter().any(|f| matches!(f, Flag::Flagged));
    let is_draft = flags.iter().any(|f| matches!(f, Flag::Draft));

    let parser = MessageParser::default();
    parse_message(&parser, raw, uid, folder, raw_size, is_read, is_starred, is_draft, None)
}

/// Search for UIDs strictly greater than `last_uid` using RFC 3501 `UID <n>:*`.
/// Uses `mailbox.uid_next` for O(1) skip when no new messages exist and falls back
/// to `UID SEARCH ALL` if a non-compliant server rejects `UID <n>:*` or returns empty
/// despite `UIDNEXT > last_uid + 1`.
async fn search_uids_after<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + std::fmt::Debug>(
    session: &mut Session<S>,
    folder: &str,
    last_uid: u32,
    uid_next: Option<u32>,
) -> Result<Vec<u32>, String> {
    let start_uid = last_uid.saturating_add(1);

    if let Some(next) = uid_next {
        if next > 0 && next <= start_uid {
            return Ok(vec![]);
        }
    }

    let uid_query = format!("UID {start_uid}:*");
    match tokio::time::timeout(IMAP_SEARCH_TIMEOUT, session.uid_search(&uid_query)).await {
        Ok(Ok(uids)) => {
            let mut result: Vec<u32> = uids.into_iter().filter(|&u| u > last_uid).collect();
            result.sort();
            if result.is_empty() && uid_next.is_some_and(|next| next > start_uid) {
                log::warn!(
                    "search_uids_after {folder}: `{uid_query}` returned empty despite UIDNEXT={:?}, falling back to ALL",
                    uid_next,
                );
                if let Ok(Ok(all_uids)) =
                    tokio::time::timeout(IMAP_SEARCH_TIMEOUT, session.uid_search("ALL")).await
                {
                    let mut fallback: Vec<u32> =
                        all_uids.into_iter().filter(|&u| u > last_uid).collect();
                    fallback.sort();
                    return Ok(fallback);
                }
            }
            Ok(result)
        }
        Ok(Err(e)) => {
            log::warn!(
                "search_uids_after {folder}: `{uid_query}` failed ({e}), falling back to ALL",
            );
            if let Ok(Ok(all_uids)) =
                tokio::time::timeout(IMAP_SEARCH_TIMEOUT, session.uid_search("ALL")).await
            {
                let mut fallback: Vec<u32> =
                    all_uids.into_iter().filter(|&u| u > last_uid).collect();
                fallback.sort();
                return Ok(fallback);
            }
            Err(format!("UID SEARCH failed: {e}"))
        }
        Err(_) => Err(format!(
            "UID SEARCH timed out after {}s — check your server settings or network connection",
            IMAP_SEARCH_TIMEOUT.as_secs()
        )),
    }
}

/// Get UIDs of messages newer than `last_uid`.
pub async fn fetch_new_uids(
    session: &mut ImapSession,
    folder: &str,
    last_uid: u32,
) -> Result<Vec<u32>, String> {
    let mailbox = tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    search_uids_after(session, folder, last_uid, mailbox.uid_next).await
}

/// Search for all UIDs in a folder using `UID SEARCH ALL`.
/// Returns real UIDs sorted ascending — avoids the sparse UID gap problem.
pub async fn search_all_uids(
    session: &mut ImapSession,
    folder: &str,
) -> Result<Vec<u32>, String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let uids = tokio::time::timeout(IMAP_SEARCH_TIMEOUT, session.uid_search("ALL"))
        .await
        .map_err(|_| format!("UID SEARCH ALL timed out after {}s — check your server settings or network connection", IMAP_SEARCH_TIMEOUT.as_secs()))?
        .map_err(|e| format!("UID SEARCH ALL failed: {e}"))?;

    let mut result: Vec<u32> = uids.into_iter().collect();
    result.sort();
    Ok(result)
}

/// Set or remove flags on messages.
///
/// `flag_op`: "+FLAGS" to add, "-FLAGS" to remove
/// `flags`: e.g. "(\\Seen)" or "(\\Flagged)"
pub async fn set_flags(
    session: &mut ImapSession,
    folder: &str,
    uid_set: &str,
    flag_op: &str,
    flags: &str,
) -> Result<(), String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let query = format!("{flag_op} {flags}");
    tokio::time::timeout(IMAP_CMD_TIMEOUT, async {
        let stream = session
            .uid_store(uid_set, &query)
            .await
            .map_err(|e| format!("UID STORE failed: {e}"))?;
        let _: Vec<_> = stream.collect().await;
        Ok::<_, String>(())
    })
    .await
    .map_err(|_| format!("UID STORE timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
}

/// Move messages between folders.
///
/// Tries MOVE first; falls back to COPY + flag Deleted + EXPUNGE.
pub async fn move_messages(
    session: &mut ImapSession,
    source_folder: &str,
    uid_set: &str,
    dest_folder: &str,
) -> Result<(), String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(source_folder))
        .await
        .map_err(|_| format!("SELECT {source_folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {source_folder} failed: {e}"))?;

    // Try MOVE extension first
    match tokio::time::timeout(IMAP_CMD_TIMEOUT, session.uid_mv(uid_set, dest_folder)).await {
        Ok(Ok(())) => return Ok(()),
        _ => {
            // Fallback: COPY, then mark Deleted, then EXPUNGE
            tokio::time::timeout(IMAP_CMD_TIMEOUT, session.uid_copy(uid_set, dest_folder))
                .await
                .map_err(|_| format!("UID COPY timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
                .map_err(|e| format!("UID COPY failed: {e}"))?;

            tokio::time::timeout(IMAP_CMD_TIMEOUT, async {
                let store_stream = session
                    .uid_store(uid_set, "+FLAGS (\\Deleted)")
                    .await
                    .map_err(|e| format!("UID STORE +Deleted failed: {e}"))?;
                let _: Vec<_> = store_stream.collect().await;
                Ok::<_, String>(())
            })
            .await
            .map_err(|_| format!("UID STORE +Deleted timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))??;

            tokio::time::timeout(IMAP_CMD_TIMEOUT, async {
                let expunge_stream = session
                    .expunge()
                    .await
                    .map_err(|e| format!("EXPUNGE failed: {e}"))?;
                let _: Vec<_> = expunge_stream.collect().await;
                Ok::<_, String>(())
            })
            .await
            .map_err(|_| format!("EXPUNGE timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))??;
        }
    }

    Ok(())
}

/// Flag messages as deleted and expunge them.
pub async fn delete_messages(
    session: &mut ImapSession,
    folder: &str,
    uid_set: &str,
) -> Result<(), String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    tokio::time::timeout(IMAP_CMD_TIMEOUT, async {
        let store_stream = session
            .uid_store(uid_set, "+FLAGS (\\Deleted)")
            .await
            .map_err(|e| format!("UID STORE +Deleted failed: {e}"))?;
        let _: Vec<_> = store_stream.collect().await;
        Ok::<_, String>(())
    })
    .await
    .map_err(|_| format!("UID STORE +Deleted timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))??;

    tokio::time::timeout(IMAP_CMD_TIMEOUT, async {
        let expunge_stream = session
            .expunge()
            .await
            .map_err(|e| format!("EXPUNGE failed: {e}"))?;
        let _: Vec<_> = expunge_stream.collect().await;
        Ok::<_, String>(())
    })
    .await
    .map_err(|_| format!("EXPUNGE timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))??;

    Ok(())
}

/// Extract a header value (case-insensitive) from raw RFC 2822 bytes.
fn extract_raw_header(raw_message: &[u8], header_name: &str) -> Option<String> {
    let raw_str = std::str::from_utf8(raw_message).ok()?;
    let header_end = raw_str
        .find("\r\n\r\n")
        .or_else(|| raw_str.find("\n\n"))
        .unwrap_or(raw_str.len());
    let header_section = &raw_str[..header_end];
    let target = header_name.to_ascii_lowercase();

    for line in header_section.lines() {
        let trimmed = line.trim_end_matches('\r');
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.trim().to_ascii_lowercase() == target {
                let val = value.trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

/// Best-effort lookup of a newly appended message's UID by its Message-ID header.
async fn find_uid_by_message_id(
    session: &mut ImapSession,
    folder: &str,
    message_id: &str,
) -> Option<u32> {
    if tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .ok()?
        .is_err()
    {
        return None;
    }

    let cleaned = message_id.trim().replace('"', "");
    if cleaned.is_empty() {
        return None;
    }
    let query = format!("HEADER Message-ID \"{cleaned}\"");
    let uids = tokio::time::timeout(IMAP_SEARCH_TIMEOUT, session.uid_search(&query))
        .await
        .ok()?
        .ok()?;
    uids.into_iter().max()
}

/// Append a raw message to a folder (for saving sent mail or drafts).
/// For drafts (`\\Draft` flag), performs a best-effort lookup of the appended UID
/// via the `Message-ID` header so subsequent draft updates/deletions can remove it.
pub async fn append_message(
    session: &mut ImapSession,
    folder: &str,
    flags: Option<&str>,
    raw_message: &[u8],
) -> Result<Option<u32>, String> {
    tokio::time::timeout(IMAP_FETCH_TIMEOUT, session.append(folder, flags, None, raw_message))
        .await
        .map_err(|_| format!("APPEND timed out after {}s — check your server settings or network connection", IMAP_FETCH_TIMEOUT.as_secs()))?
        .map_err(|e| format!("APPEND failed: {e}"))?;

    if flags.is_some_and(|f| f.contains("Draft")) {
        if let Some(msg_id) = extract_raw_header(raw_message, "Message-ID") {
            return Ok(find_uid_by_message_id(session, folder, &msg_id).await);
        }
    }

    Ok(None)
}

/// Get folder status (UIDVALIDITY, UIDNEXT, MESSAGES, UNSEEN).
pub async fn get_folder_status(
    session: &mut ImapSession,
    folder: &str,
) -> Result<ImapFolderStatus, String> {
    let mailbox = tokio::time::timeout(
        IMAP_CMD_TIMEOUT,
        session.status(folder, "(UIDVALIDITY UIDNEXT MESSAGES UNSEEN)"),
    )
    .await
    .map_err(|_| format!("STATUS timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
    .map_err(|e| format!("STATUS failed: {e}"))?;

    Ok(ImapFolderStatus {
        uidvalidity: mailbox.uid_validity.unwrap_or(0),
        uidnext: mailbox.uid_next.unwrap_or(0),
        exists: mailbox.exists,
        unseen: mailbox.unseen.unwrap_or(0),
        highest_modseq: mailbox.highest_modseq,
    })
}

/// Fetch a specific MIME part (attachment) by UID and part ID.
/// Returns the decoded binary data as standard base64.
///
/// Fetches the full message via `BODY.PEEK[]`, parses it with `mail-parser`
/// (which handles all content-transfer-encoding decoding), and extracts
/// the requested part's decoded bytes.
pub async fn fetch_attachment(
    session: &mut ImapSession,
    folder: &str,
    uid: u32,
    part_id: &str,
) -> Result<String, String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let uid_str = uid.to_string();
    let fetches: Vec<_> = tokio::time::timeout(IMAP_FETCH_TIMEOUT, async {
        let stream = session
            .uid_fetch(&uid_str, "BODY.PEEK[]")
            .await
            .map_err(|e| format!("UID FETCH attachment failed: {e}"))?;
        Ok::<_, String>(stream.collect::<Vec<_>>().await)
    })
    .await
    .map_err(|_| format!("UID FETCH attachment timed out after {}s — check your server settings or network connection", IMAP_FETCH_TIMEOUT.as_secs()))?
    ?
    .into_iter()
    .filter_map(|r| r.ok())
    .collect();

    let fetch = fetches
        .first()
        .ok_or_else(|| format!("No response for UID {uid}"))?;

    let raw = fetch
        .body()
        .ok_or_else(|| format!("No body for UID {uid}"))?;

    // Parse the full message — mail-parser decodes content-transfer-encoding
    let parser = MessageParser::default();
    let message = parser
        .parse(raw)
        .ok_or_else(|| format!("Failed to parse message UID {uid}"))?;

    // Build section map and find the part index for the requested section path
    let section_map = build_imap_section_map(&message);
    let target_part_idx = section_map
        .iter()
        .find(|(_, section)| section.as_str() == part_id)
        .map(|(&idx, _)| idx)
        .ok_or_else(|| format!("Section {part_id} not found in message UID {uid}"))?;

    let part = message
        .parts
        .get(target_part_idx)
        .ok_or_else(|| format!("Part index {target_part_idx} out of range for UID {uid}"))?;

    // Extract the decoded binary content from the part (handling encoding recovery)
    let data = extract_part_bytes(raw, part).map_err(|msg| {
        if msg.contains("multipart") {
            format!("Part {part_id} is a multipart container, not a leaf part")
        } else {
            msg
        }
    })?;

    Ok(base64::engine::general_purpose::STANDARD.encode(&data))
}

fn part_transfer_encoding<'a>(part: &'a mail_parser::MessagePart<'a>) -> Option<&'a str> {
    for header in &part.headers {
        if header.name == mail_parser::HeaderName::ContentTransferEncoding {
            if let mail_parser::HeaderValue::Text(val) = &header.value {
                return Some(val.as_ref().trim());
            }
        }
    }
    None
}

fn decode_base64_lenient(input: &[u8]) -> Result<Vec<u8>, base64::DecodeError> {
    let cleaned: Vec<u8> = input
        .iter()
        .copied()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    let engine = base64::engine::GeneralPurpose::new(
        &base64::alphabet::STANDARD,
        base64::engine::GeneralPurposeConfig::new()
            .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
    );
    engine.decode(&cleaned)
}

/// Extract raw decoded bytes from a MIME part.
/// Recovers original binary payloads when `mail_parser` hits `is_encoding_problem`
/// (which falls back to un-decoded raw text in `PartType::Text`) or when a
/// base64-encoded binary attachment is parsed as `PartType::Text` via UTF-8 lossy.
fn extract_part_bytes(raw: &[u8], part: &mail_parser::MessagePart<'_>) -> Result<Vec<u8>, String> {
    let cte_is_base64 = part_transfer_encoding(part)
        .map(|v| v.eq_ignore_ascii_case("base64"))
        .unwrap_or(false);
    let has_raw_slice = part.offset_body < part.offset_end && part.offset_end <= raw.len();

    if has_raw_slice && cte_is_base64 {
        if let Ok(decoded) = decode_base64_lenient(&raw[part.offset_body..part.offset_end]) {
            return Ok(decoded);
        }
    }

    if has_raw_slice
        && (part.is_encoding_problem
            || matches!(&part.body, mail_parser::PartType::Text(t) if part.encoding == mail_parser::Encoding::None && t.contains('\u{FFFD}')))
    {
        return Ok(raw[part.offset_body..part.offset_end].to_vec());
    }

    match &part.body {
        mail_parser::PartType::Binary(data) | mail_parser::PartType::InlineBinary(data) => {
            Ok(data.as_ref().to_vec())
        }
        mail_parser::PartType::Text(text) => Ok(text.as_bytes().to_vec()),
        mail_parser::PartType::Html(html) => Ok(html.as_bytes().to_vec()),
        mail_parser::PartType::Message(msg) => Ok(msg.raw_message.as_ref().to_vec()),
        mail_parser::PartType::Multipart(_) => {
            Err("Part is a multipart container, not a leaf part".to_string())
        }
    }
}

/// Fetch the raw RFC822 source of a single message by UID.
/// Returns the full message as a UTF-8 string (lossy conversion for non-UTF-8 bytes).
pub async fn fetch_raw_message(
    session: &mut ImapSession,
    folder: &str,
    uid: u32,
) -> Result<String, String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let uid_str = uid.to_string();
    let fetches: Vec<_> = tokio::time::timeout(IMAP_FETCH_TIMEOUT, async {
        let stream = session
            .uid_fetch(&uid_str, "BODY.PEEK[]")
            .await
            .map_err(|e| format!("UID FETCH failed: {e}"))?;
        Ok::<_, String>(stream.collect::<Vec<_>>().await)
    })
    .await
    .map_err(|_| format!("UID FETCH raw message timed out after {}s — check your server settings or network connection", IMAP_FETCH_TIMEOUT.as_secs()))?
    ?
    .into_iter()
    .filter_map(|r| r.ok())
    .collect();

    let fetch = fetches
        .first()
        .ok_or_else(|| format!("Message UID {uid} not found in {folder}"))?;

    let raw = fetch
        .body()
        .ok_or_else(|| format!("No body for UID {uid}"))?;

    Ok(String::from_utf8_lossy(raw).to_string())
}

/// Check multiple folders for new UIDs in a single IMAP session.
///
/// For each folder: SELECT, compare UIDVALIDITY, UID SEARCH for new messages.
/// This replaces N separate connections (status + fetch_new_uids per folder)
/// with a single connection that checks all folders.
pub async fn delta_check_folders<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + std::fmt::Debug>(
    session: &mut Session<S>,
    folders: &[DeltaCheckRequest],
) -> Result<Vec<DeltaCheckResult>, String> {
    let mut results = Vec::with_capacity(folders.len());

    for req in folders {
        let mailbox = match tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(&req.folder)).await {
            Ok(Ok(m)) => m,
            Ok(Err(e)) => {
                log::warn!("delta_check: SELECT {} failed: {e}", req.folder);
                continue;
            }
            Err(_) => {
                log::warn!("delta_check: SELECT {} timed out after {}s", req.folder, IMAP_CMD_TIMEOUT.as_secs());
                continue;
            }
        };

        let current_uidvalidity = mailbox.uid_validity.unwrap_or(0);
        let uidvalidity_changed = req.uidvalidity != 0 && current_uidvalidity != req.uidvalidity;

        if uidvalidity_changed {
            results.push(DeltaCheckResult {
                folder: req.folder.clone(),
                uidvalidity: current_uidvalidity,
                new_uids: vec![],
                uidvalidity_changed: true,
                exists: Some(mailbox.exists),
            });
            continue;
        }

        // UID SEARCH for messages newer than last_uid (RFC 3501 `UID <n>:*`)
        let new_uids = match search_uids_after(session, &req.folder, req.last_uid, mailbox.uid_next).await {
            Ok(uids) => uids,
            Err(e) => {
                log::warn!("delta_check: {} for {}: {e}", req.folder, req.last_uid);
                vec![]
            }
        };

        results.push(DeltaCheckResult {
            folder: req.folder.clone(),
            uidvalidity: current_uidvalidity,
            new_uids,
            uidvalidity_changed: false,
            exists: Some(mailbox.exists),
        });
    }

    Ok(results)
}

/// Build an RFC 3501 IMAP SEARCH query from optional `SINCE` and `BEFORE` dates (`DD-Mon-YYYY`).
fn build_date_search_query(since_date: Option<&str>, before_date: Option<&str>) -> String {
    match (since_date, before_date) {
        (Some(since), Some(before)) => format!("SINCE {since} BEFORE {before}"),
        (Some(since), None) => format!("SINCE {since}"),
        (None, Some(before)) => format!("BEFORE {before}"),
        (None, None) => "ALL".to_string(),
    }
}

/// Search a folder: SELECT → UID SEARCH, returning UIDs and folder status without fetching bodies.
///
/// This is a lightweight alternative to `sync_folder` for callers that want to
/// fetch messages in smaller IPC-friendly chunks on the TypeScript side.
pub async fn search_folder(
    session: &mut ImapSession,
    folder: &str,
    since_date: Option<String>,
    before_date: Option<String>,
) -> Result<ImapFolderSearchResult, String> {
    // SELECT the folder
    let mailbox = tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let folder_status = ImapFolderStatus {
        uidvalidity: mailbox.uid_validity.unwrap_or(0),
        uidnext: mailbox.uid_next.unwrap_or(0),
        exists: mailbox.exists,
        unseen: mailbox.unseen.unwrap_or(0),
        highest_modseq: mailbox.highest_modseq,
    };

    // UID SEARCH with optional SINCE / BEFORE date filter (RFC 3501 §6.4.4)
    let search_query = build_date_search_query(since_date.as_deref(), before_date.as_deref());
    let uids_raw = tokio::time::timeout(IMAP_SEARCH_TIMEOUT, session.uid_search(&search_query))
        .await
        .map_err(|_| format!("UID SEARCH {search_query} {folder} timed out after {}s — check your server settings or network connection", IMAP_SEARCH_TIMEOUT.as_secs()))?
        .map_err(|e| format!("UID SEARCH {search_query} {folder} failed: {e}"))?;

    let mut uids: Vec<u32> = uids_raw.into_iter().collect();
    uids.sort();

    log::info!(
        "IMAP search_folder {folder}: {} UIDs found (search={search_query}), uidvalidity={}",
        uids.len(),
        folder_status.uidvalidity,
    );

    Ok(ImapFolderSearchResult {
        uids,
        folder_status,
    })
}

/// Sync a folder in a single IMAP session: SELECT → UID SEARCH → batched UID FETCH.
///
/// When `since_date` is provided (format `DD-Mon-YYYY`), uses `UID SEARCH SINCE <date>`
/// to only fetch messages from that date onward, avoiding timeouts on large folders.
///
/// This avoids creating multiple TCP connections per folder (one for search,
/// one per batch for fetch) which causes connection storms on servers with
/// many folders.
pub async fn sync_folder(
    session: &mut ImapSession,
    folder: &str,
    batch_size: u32,
    since_date: Option<String>,
) -> Result<ImapFolderSyncResult, String> {
    // SELECT the folder
    let mailbox = tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select(folder))
        .await
        .map_err(|_| format!("SELECT {folder} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("SELECT {folder} failed: {e}"))?;

    let folder_status = ImapFolderStatus {
        uidvalidity: mailbox.uid_validity.unwrap_or(0),
        uidnext: mailbox.uid_next.unwrap_or(0),
        exists: mailbox.exists,
        unseen: mailbox.unseen.unwrap_or(0),
        highest_modseq: mailbox.highest_modseq,
    };

    // UID SEARCH with optional SINCE date filter (RFC 3501 §6.4.4)
    let search_query = match &since_date {
        Some(date) => format!("SINCE {date}"),
        None => "ALL".to_string(),
    };
    let uids_raw = tokio::time::timeout(IMAP_SEARCH_TIMEOUT, session.uid_search(&search_query))
        .await
        .map_err(|_| format!("UID SEARCH {search_query} {folder} timed out after {}s — check your server settings or network connection", IMAP_SEARCH_TIMEOUT.as_secs()))?
        .map_err(|e| format!("UID SEARCH {search_query} {folder} failed: {e}"))?;

    let mut uids: Vec<u32> = uids_raw.into_iter().collect();
    uids.sort();

    log::info!(
        "IMAP sync_folder {folder}: {} UIDs found (search={search_query}), uidvalidity={}, batch_size={}",
        uids.len(),
        folder_status.uidvalidity,
        batch_size,
    );

    if uids.is_empty() {
        return Ok(ImapFolderSyncResult {
            uids,
            messages: vec![],
            folder_status,
        });
    }

    // Fetch in batches on the SAME session
    let parser = MessageParser::default();
    let mut all_messages = Vec::new();
    let bs = batch_size as usize;

    for chunk in uids.chunks(bs) {
        let uid_set: String = chunk
            .iter()
            .map(|u| u.to_string())
            .collect::<Vec<_>>()
            .join(",");

        let fetches = tokio::time::timeout(IMAP_FETCH_TIMEOUT, async {
            let stream = session
                .uid_fetch(&uid_set, "(UID FLAGS INTERNALDATE BODY.PEEK[])")
                .await
                .map_err(|e| format!("UID FETCH {folder} uids={uid_set} failed: {e}"))?;
            Ok::<_, String>(stream.collect::<Vec<_>>().await)
        })
        .await
        .map_err(|_| format!("UID FETCH {folder} timed out after {}s — check your server settings or network connection", IMAP_FETCH_TIMEOUT.as_secs()))?;

        let raw_fetches: Vec<_> = fetches?;
        for r in raw_fetches {
            match r {
                Ok(f) => {
                    let uid = match f.uid {
                        Some(u) => u,
                        None => { log::warn!("IMAP sync_folder {folder}: response missing UID"); continue; }
                    };
                    let raw = match f.body() {
                        Some(b) => b,
                        None => { log::warn!("IMAP sync_folder {folder}: UID {uid} has no body"); continue; }
                    };
                    let raw_size = raw.len() as u32;
                    let flags: Vec<_> = f.flags().collect();
                    let is_read = flags.iter().any(|fl| matches!(fl, Flag::Seen));
                    let is_starred = flags.iter().any(|fl| matches!(fl, Flag::Flagged));
                    let is_draft = flags.iter().any(|fl| matches!(fl, Flag::Draft));
                    let internal_date = f.internal_date().map(|dt| dt.timestamp());

                    match parse_message(&parser, raw, uid, folder, raw_size, is_read, is_starred, is_draft, internal_date) {
                        Ok(msg) => all_messages.push(msg),
                        Err(e) => log::warn!("sync_folder: failed to parse UID {uid}: {e}"),
                    }
                }
                Err(e) => log::warn!("IMAP sync_folder fetch stream error in {folder}: {e}"),
            }
        }
    }

    log::info!("IMAP sync_folder {folder}: fetched {} messages", all_messages.len());

    Ok(ImapFolderSyncResult {
        uids,
        messages: all_messages,
        folder_status,
    })
}

/// Test IMAP connectivity: connect, login, list, logout.
pub async fn test_connection(config: &ImapConfig) -> Result<String, String> {
    let mut session = connect(config).await?;

    // Try listing folders to verify access
    let count = tokio::time::timeout(IMAP_CMD_TIMEOUT, async {
        let names = session
            .list(Some(""), Some("*"))
            .await
            .map_err(|e| format!("LIST failed: {e}"))?;
        Ok::<_, String>(names.collect::<Vec<_>>().await.len())
    })
    .await
    .map_err(|_| format!("LIST timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
    ?;

    let _ = tokio::time::timeout(IMAP_CMD_TIMEOUT, session.logout()).await;

    Ok(format!(
        "Connected successfully. Found {} folder(s).",
        count
    ))
}

/// Raw IMAP fetch: connect via raw TCP/TLS (bypassing async-imap),
/// authenticate, SELECT folder, UID FETCH with full body, parse responses.
///
/// This is a fallback for servers where async-imap fails to parse responses
/// (e.g. Mailo with non-standard flags like `Sent` without backslash).
pub async fn raw_fetch_messages(
    config: &ImapConfig,
    folder: &str,
    uid_range: &str,
) -> Result<ImapFetchResult, String> {
    log::info!("RAW IMAP FETCH: connecting to {}:{} for folder {folder}, UIDs {uid_range}", config.host, config.port);

    // Connect
    let stream = if config.security == "starttls" {
        raw_connect_starttls(config).await?
    } else {
        connect_stream(config).await?
    };

    let mut reader = BufReader::new(stream);

    // Read greeting (for non-STARTTLS)
    if config.security != "starttls" {
        let mut line = String::new();
        reader.read_line(&mut line).await.map_err(|e| format!("greeting: {e}"))?;
    }

    // LOGIN
    let login_cmd = if config.auth_method == "oauth2" {
        // XOAUTH2: AUTHENTICATE XOAUTH2 <base64>
        let xoauth2 = build_xoauth2_payload(&config.username, &config.password);
        let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &xoauth2);
        format!("a1 AUTHENTICATE XOAUTH2 {b64}\r\n")
    } else {
        format!("a1 LOGIN \"{}\" \"{}\"\r\n", config.username, config.password)
    };
    raw_send_and_wait(&mut reader, login_cmd.as_bytes(), "a1").await?;

    // SELECT
    let select_cmd = format!("a2 SELECT \"{folder}\"\r\n");
    let select_response = raw_send_and_wait(&mut reader, select_cmd.as_bytes(), "a2").await?;

    // Parse SELECT response for UIDVALIDITY, EXISTS, UNSEEN
    let mut exists = 0u32;
    let mut uidvalidity = 0u32;
    let mut unseen = 0u32;
    for line in select_response.lines() {
        if let Some(n) = parse_untagged_number(line, "EXISTS") {
            exists = n;
        }
        if line.contains("[UIDVALIDITY") {
            if let Some(v) = extract_bracket_number(line, "UIDVALIDITY") {
                uidvalidity = v;
            }
        }
        if line.contains("[UNSEEN") {
            if let Some(v) = extract_bracket_number(line, "UNSEEN") {
                unseen = v;
            }
        }
    }

    let folder_status = ImapFolderStatus {
        uidvalidity,
        uidnext: 0,
        exists,
        unseen,
        highest_modseq: None,
    };

    // UID FETCH with full body
    let fetch_cmd = format!("a3 UID FETCH {uid_range} (UID FLAGS INTERNALDATE BODY.PEEK[])\r\n");
    reader.get_mut().write_all(fetch_cmd.as_bytes()).await
        .map_err(|e| format!("FETCH write: {e}"))?;

    // Parse FETCH responses with literal handling
    let raw_messages = raw_parse_fetch_responses(&mut reader, "a3").await?;

    log::info!("RAW IMAP FETCH {folder}: parsed {} raw messages", raw_messages.len());

    // Parse each raw message
    let parser = MessageParser::default();
    let mut messages = Vec::new();

    for raw_msg in &raw_messages {
        match parse_message(
            &parser,
            &raw_msg.body,
            raw_msg.uid,
            folder,
            raw_msg.body.len() as u32,
            raw_msg.is_read,
            raw_msg.is_starred,
            raw_msg.is_draft,
            raw_msg.internal_date,
        ) {
            Ok(msg) => messages.push(msg),
            Err(e) => log::warn!("RAW FETCH: failed to parse UID {}: {e}", raw_msg.uid),
        }
    }

    // LOGOUT
    let _ = reader.get_mut().write_all(b"a4 LOGOUT\r\n").await;

    Ok(ImapFetchResult { messages, folder_status })
}

/// Raw IMAP diagnostic: connect via raw TCP/TLS (bypassing async-imap),
/// authenticate, SELECT folder, FETCH, and return raw server response.
/// This helps diagnose servers that async-imap can't parse.
pub async fn raw_fetch_diagnostic(
    config: &ImapConfig,
    folder: &str,
    uid_range: &str,
) -> Result<String, String> {
    // Connect and wrap in our ImapStream
    let mut stream = if config.security == "starttls" {
        raw_connect_starttls(config).await?
    } else {
        connect_stream(config).await?
    };

    let mut buf = vec![0u8; 16384];
    let mut output = String::new();

    // Read greeting (for non-STARTTLS)
    if config.security != "starttls" {
        let n = stream.read(&mut buf).await.map_err(|e| format!("greeting: {e}"))?;
        output.push_str(&format!("S: {}", String::from_utf8_lossy(&buf[..n])));
    }

    // LOGIN or XOAUTH2
    let login_cmd = if config.auth_method == "oauth2" {
        let xoauth2 = build_xoauth2_payload(&config.username, &config.password);
        let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &xoauth2);
        format!("a1 AUTHENTICATE XOAUTH2 {b64}\r\n")
    } else {
        format!("a1 LOGIN \"{}\" \"{}\"\r\n", config.username, config.password)
    };
    stream.write_all(login_cmd.as_bytes()).await.map_err(|e| format!("LOGIN: {e}"))?;
    let n = stream.read(&mut buf).await.map_err(|e| format!("LOGIN read: {e}"))?;
    output.push_str(&format!("S: {}", String::from_utf8_lossy(&buf[..n])));

    // SELECT
    let select_cmd = format!("a2 SELECT \"{folder}\"\r\n");
    stream.write_all(select_cmd.as_bytes()).await.map_err(|e| format!("SELECT: {e}"))?;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let n = stream.read(&mut buf).await.map_err(|e| format!("SELECT read: {e}"))?;
    output.push_str(&format!("S: {}", String::from_utf8_lossy(&buf[..n])));

    // UID FETCH — just get UID and FLAGS first (small response)
    let fetch_cmd = format!("a3 UID FETCH {uid_range} (UID FLAGS)\r\n");
    stream.write_all(fetch_cmd.as_bytes()).await.map_err(|e| format!("FETCH: {e}"))?;

    let mut fetch_response = String::new();
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        match tokio::time::timeout(std::time::Duration::from_secs(5), stream.read(&mut buf)).await {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => {
                fetch_response.push_str(&String::from_utf8_lossy(&buf[..n]));
                if fetch_response.contains("a3 OK") || fetch_response.contains("a3 NO") || fetch_response.contains("a3 BAD") {
                    break;
                }
            }
            Ok(Err(e)) => { fetch_response.push_str(&format!("[read error: {e}]")); break; }
            Err(_) => { fetch_response.push_str("[timeout]"); break; }
        }
    }
    output.push_str(&format!("FETCH response:\n{fetch_response}"));

    let _ = stream.write_all(b"a4 LOGOUT\r\n").await;

    log::info!("RAW IMAP DIAGNOSTIC for {folder}:\n{output}");

    Ok(output)
}

// ---------- Raw TCP helpers ----------

/// Intermediate struct for a raw-parsed IMAP message before mail-parser processing.
struct RawFetchedMessage {
    uid: u32,
    is_read: bool,
    is_starred: bool,
    is_draft: bool,
    internal_date: Option<i64>,
    body: Vec<u8>,
}

/// Connect via STARTTLS for raw TCP operations.
async fn raw_connect_starttls(config: &ImapConfig) -> Result<ImapStream, String> {
    let addr = (&*config.host, config.port);
    let mut tcp = tokio::time::timeout(TCP_CONNECT_TIMEOUT, TcpStream::connect(addr))
        .await
        .map_err(|_| format!(
            "TCP connect to {}:{} timed out after {}s — check your server settings or network connection",
            config.host, config.port, TCP_CONNECT_TIMEOUT.as_secs()
        ))?
        .map_err(|e| format!("TCP: {e}"))?;
    configure_tcp_socket(&tcp);
    let mut tmp = vec![0u8; 4096];
    let _ = tokio::time::timeout(IMAP_CMD_TIMEOUT, tcp.read(&mut tmp)).await; // consume greeting
    tcp.write_all(b"a0 STARTTLS\r\n").await.map_err(|e| format!("STARTTLS: {e}"))?;
    let n = tokio::time::timeout(IMAP_CMD_TIMEOUT, tcp.read(&mut tmp))
        .await
        .map_err(|_| format!(
            "STARTTLS response timed out after {}s — check your server settings or network connection",
            IMAP_CMD_TIMEOUT.as_secs()
        ))?
        .map_err(|e| format!("STARTTLS resp: {e}"))?;
    let resp = String::from_utf8_lossy(&tmp[..n]);
    if !resp.contains("OK") {
        return Err(format!("STARTTLS rejected: {resp}"));
    }
    let nc = build_tls_connector(config.accept_invalid_certs)?;
    let tc = tokio_native_tls::TlsConnector::from(nc);
    let tls = tokio::time::timeout(TLS_HANDSHAKE_TIMEOUT, tc.connect(&config.host, tcp))
        .await
        .map_err(|_| format!(
            "TLS handshake timed out after {}s — check your server settings or network connection",
            TLS_HANDSHAKE_TIMEOUT.as_secs()
        ))?
        .map_err(|e| format!("TLS: {e}"))?;
    Ok(ImapStream::Tls(tls))
}

/// Send a command and read all response lines until the tagged response (e.g. "a1 OK ...").
async fn raw_send_and_wait(
    reader: &mut tokio::io::BufReader<ImapStream>,
    cmd: &[u8],
    tag: &str,
) -> Result<String, String> {
    reader.get_mut().write_all(cmd).await
        .map_err(|e| format!("{tag} write: {e}"))?;

    let mut response = String::new();
    let tag_ok = format!("{tag} OK");
    let tag_no = format!("{tag} NO");
    let tag_bad = format!("{tag} BAD");

    loop {
        let mut line = String::new();
        match tokio::time::timeout(
            std::time::Duration::from_secs(30),
            reader.read_line(&mut line),
        ).await {
            Ok(Ok(0)) => return Err(format!("{tag}: connection closed")),
            Ok(Ok(_)) => {
                response.push_str(&line);
                if line.starts_with(&tag_ok) {
                    return Ok(response);
                }
                if line.starts_with(&tag_no) || line.starts_with(&tag_bad) {
                    return Err(format!("{tag} failed: {line}"));
                }
            }
            Ok(Err(e)) => return Err(format!("{tag} read: {e}")),
            Err(_) => return Err(format!("{tag}: timeout")),
        }
    }
}

/// Parse untagged responses like "* 3 EXISTS" → 3
fn parse_untagged_number(line: &str, keyword: &str) -> Option<u32> {
    // Format: "* <number> <KEYWORD>"
    let trimmed = line.trim();
    if !trimmed.starts_with("* ") || !trimmed.ends_with(keyword) {
        return None;
    }
    let middle = trimmed[2..trimmed.len() - keyword.len()].trim();
    middle.parse().ok()
}

/// Extract a number from bracket notation like "[UIDVALIDITY 12345]"
fn extract_bracket_number(line: &str, keyword: &str) -> Option<u32> {
    let pattern = format!("[{keyword} ");
    if let Some(start) = line.find(&pattern) {
        let after = &line[start + pattern.len()..];
        if let Some(end) = after.find(']') {
            return after[..end].trim().parse().ok();
        }
    }
    None
}

/// Parse IMAP FETCH responses with literal support ({size}\r\n...data...).
///
/// IMAP FETCH response format:
/// ```text
/// * 1 FETCH (UID 1 FLAGS (\Seen) INTERNALDATE "16-Feb-2026 12:00:00 +0000" BODY[] {1234}
/// <1234 bytes of raw email data>
/// )
/// a3 OK UID FETCH done
/// ```
async fn raw_parse_fetch_responses(
    reader: &mut tokio::io::BufReader<ImapStream>,
    tag: &str,
) -> Result<Vec<RawFetchedMessage>, String> {
    let mut messages: Vec<RawFetchedMessage> = Vec::new();
    let tag_ok = format!("{tag} OK");
    let tag_no = format!("{tag} NO");
    let tag_bad = format!("{tag} BAD");

    loop {
        let mut line = String::new();
        match tokio::time::timeout(
            std::time::Duration::from_secs(60),
            reader.read_line(&mut line),
        ).await {
            Ok(Ok(0)) => return Err("Connection closed during FETCH".to_string()),
            Ok(Ok(_)) => {
                // Check for tagged response (end of FETCH)
                if line.starts_with(&tag_ok) {
                    break;
                }
                if line.starts_with(&tag_no) || line.starts_with(&tag_bad) {
                    return Err(format!("FETCH failed: {line}"));
                }

                // Check for untagged FETCH response: "* <seq> FETCH (...)"
                if !line.starts_with("* ") || !line.contains("FETCH") {
                    continue;
                }

                // Parse UID from the response line
                let uid = extract_fetch_uid(&line).unwrap_or(0);
                if uid == 0 {
                    log::warn!("RAW FETCH: could not parse UID from: {}", line.trim());
                    // Still need to consume any literal
                    if let Some(literal_size) = extract_literal_size(&line) {
                        let mut discard = vec![0u8; literal_size];
                        tokio::time::timeout(
                            IMAP_FETCH_TIMEOUT,
                            reader.read_exact(&mut discard),
                        )
                        .await
                        .map_err(|_| "discard literal timed out".to_string())?
                        .map_err(|e| format!("discard literal: {e}"))?;
                    }
                    continue;
                }

                // Parse flags
                let flags_str = extract_flags_from_fetch(&line);
                let is_read = flags_str.contains("\\Seen");
                let is_starred = flags_str.contains("\\Flagged");
                let is_draft = flags_str.contains("\\Draft");

                // Parse INTERNALDATE
                let internal_date = extract_internal_date(&line);

                // Check for literal: {size}
                if let Some(literal_size) = extract_literal_size(&line) {
                    // Read exactly `literal_size` bytes with timeout
                    let mut body = vec![0u8; literal_size];
                    tokio::time::timeout(
                        IMAP_FETCH_TIMEOUT,
                        reader.read_exact(&mut body),
                    )
                    .await
                    .map_err(|_| format!("read literal for UID {uid} timed out"))?
                    .map_err(|e| format!("read literal for UID {uid}: {e}"))?;

                    // Read the closing ")\r\n" after the literal
                    let mut closing = String::new();
                    let _ = tokio::time::timeout(
                        IMAP_CMD_TIMEOUT,
                        reader.read_line(&mut closing),
                    )
                    .await;

                    messages.push(RawFetchedMessage {
                        uid,
                        is_read,
                        is_starred,
                        is_draft,
                        internal_date,
                        body,
                    });
                }
            }
            Ok(Err(e)) => return Err(format!("FETCH read: {e}")),
            Err(_) => return Err("FETCH timeout".to_string()),
        }
    }

    Ok(messages)
}

/// Extract UID from a FETCH response line like "* 1 FETCH (UID 123 FLAGS ...)"
fn extract_fetch_uid(line: &str) -> Option<u32> {
    // Look for "UID " followed by a number
    let uid_idx = line.find("UID ")?;
    let after_uid = &line[uid_idx + 4..];
    let end = after_uid.find(|c: char| !c.is_ascii_digit()).unwrap_or(after_uid.len());
    after_uid[..end].parse().ok()
}

/// Extract flags string from FETCH response like "FLAGS (\Seen \Flagged)"
fn extract_flags_from_fetch(line: &str) -> String {
    if let Some(flags_start) = line.find("FLAGS (") {
        let after = &line[flags_start + 7..];
        if let Some(end) = after.find(')') {
            return after[..end].to_string();
        }
    }
    String::new()
}

/// Extract INTERNALDATE from FETCH response.
/// Format: INTERNALDATE "16-Feb-2026 12:00:00 +0000"
/// Returns None if not present — mail-parser will use the Date header instead.
fn extract_internal_date(line: &str) -> Option<i64> {
    let idx = line.find("INTERNALDATE \"")?;
    let after = &line[idx + 14..];
    let end = after.find('"')?;
    let date_str = &after[..end];
    // Parse "DD-Mon-YYYY HH:MM:SS +ZZZZ" manually
    parse_imap_date(date_str)
}

/// Parse IMAP date format "16-Feb-2026 12:00:00 +0000" to Unix timestamp.
fn parse_imap_date(s: &str) -> Option<i64> {
    let parts: Vec<&str> = s.split_whitespace().collect();
    if parts.len() < 2 { return None; }

    // "16-Feb-2026"
    let date_parts: Vec<&str> = parts[0].split('-').collect();
    if date_parts.len() != 3 { return None; }

    let day: u32 = date_parts[0].parse().ok()?;
    let month = match date_parts[1].to_lowercase().as_str() {
        "jan" => 1u32, "feb" => 2, "mar" => 3, "apr" => 4,
        "may" => 5, "jun" => 6, "jul" => 7, "aug" => 8,
        "sep" => 9, "oct" => 10, "nov" => 11, "dec" => 12,
        _ => return None,
    };
    let year: i64 = date_parts[2].parse().ok()?;

    // "12:00:00"
    let time_parts: Vec<&str> = parts.get(1)?.split(':').collect();
    if time_parts.len() != 3 { return None; }
    let hour: i64 = time_parts[0].parse().ok()?;
    let minute: i64 = time_parts[1].parse().ok()?;
    let second: i64 = time_parts[2].parse().ok()?;

    // Timezone offset "+0000" (optional)
    let tz_offset_secs: i64 = if let Some(tz) = parts.get(2) {
        let sign = if tz.starts_with('-') { -1i64 } else { 1i64 };
        let tz_num = tz.trim_start_matches(['+', '-']);
        if tz_num.len() == 4 {
            let tz_h: i64 = tz_num[..2].parse().unwrap_or(0);
            let tz_m: i64 = tz_num[2..].parse().unwrap_or(0);
            sign * (tz_h * 3600 + tz_m * 60)
        } else { 0 }
    } else { 0 };

    // Convert to Unix timestamp (days since epoch)
    // Simplified: use a basic calendar calculation
    let mut days: i64 = 0;
    for y in 1970..year {
        days += if is_leap_year(y) { 366 } else { 365 };
    }
    let month_days = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for m in 1..month {
        days += month_days[m as usize] as i64;
        if m == 2 && is_leap_year(year) { days += 1; }
    }
    days += day as i64 - 1;

    Some(days * 86400 + hour * 3600 + minute * 60 + second - tz_offset_secs)
}

fn is_leap_year(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

/// Extract literal size from a line ending with {1234}\r\n
fn extract_literal_size(line: &str) -> Option<usize> {
    let trimmed = line.trim_end();
    if !trimmed.ends_with('}') {
        return None;
    }
    let brace_start = trimmed.rfind('{')?;
    trimmed[brace_start + 1..trimmed.len() - 1].parse().ok()
}

// ---------- Internal helpers ----------

/// Establish TCP + TLS or plain stream for "tls" and "none" security modes.
async fn connect_stream(config: &ImapConfig) -> Result<ImapStream, String> {
    let addr = (&*config.host, config.port);

    match config.security.as_str() {
        "tls" => {
            let native_connector = build_tls_connector(config.accept_invalid_certs)?;
            let tls_connector = tokio_native_tls::TlsConnector::from(native_connector);
            let tcp = tokio::time::timeout(TCP_CONNECT_TIMEOUT, TcpStream::connect(addr))
                .await
                .map_err(|_| format!(
                    "TCP connect to {}:{} timed out after {}s — check your server settings or network connection",
                    config.host, config.port, TCP_CONNECT_TIMEOUT.as_secs()
                ))?
                .map_err(|e| format!("TCP connect to {}:{} failed: {e}", config.host, config.port))?;
            configure_tcp_socket(&tcp);
            let tls = tokio::time::timeout(TLS_HANDSHAKE_TIMEOUT, tls_connector.connect(&config.host, tcp))
                .await
                .map_err(|_| format!(
                    "TLS handshake with {} timed out after {}s — check your server settings or network connection",
                    config.host, TLS_HANDSHAKE_TIMEOUT.as_secs()
                ))?
                .map_err(|e| format!("TLS handshake with {} failed: {e}", config.host))?;
            Ok(ImapStream::Tls(tls))
        }
        "none" => {
            let tcp = tokio::time::timeout(TCP_CONNECT_TIMEOUT, TcpStream::connect(addr))
                .await
                .map_err(|_| format!(
                    "TCP connect to {}:{} timed out after {}s — check your server settings or network connection",
                    config.host, config.port, TCP_CONNECT_TIMEOUT.as_secs()
                ))?
                .map_err(|e| format!("TCP connect to {}:{} failed: {e}", config.host, config.port))?;
            configure_tcp_socket(&tcp);
            Ok(ImapStream::Plain(tcp))
        }
        other => Err(format!(
            "Unknown security mode: {other}. Use \"tls\", \"starttls\", or \"none\"."
        )),
    }
}

/// Handle STARTTLS connection: connect plain, upgrade to TLS, then authenticate.
///
/// STARTTLS is special because we must issue the STARTTLS command on the plain
/// connection, upgrade the underlying TCP stream to TLS, and then create a new
/// Client on the TLS stream for authentication.
async fn connect_starttls(config: &ImapConfig) -> Result<ImapSession, String> {
    let addr = (&*config.host, config.port);
    let mut tcp = tokio::time::timeout(TCP_CONNECT_TIMEOUT, TcpStream::connect(addr))
        .await
        .map_err(|_| format!(
            "TCP connect to {}:{} timed out after {}s — check your server settings or network connection",
            config.host, config.port, TCP_CONNECT_TIMEOUT.as_secs()
        ))?
        .map_err(|e| format!("TCP connect to {}:{} failed: {e}", config.host, config.port))?;
    configure_tcp_socket(&tcp);

    // Read the server greeting
    let mut buf = vec![0u8; 4096];
    let n = tokio::time::timeout(IMAP_CMD_TIMEOUT, tcp.read(&mut buf))
        .await
        .map_err(|_| format!(
            "Reading server greeting timed out after {}s — check your server settings or network connection",
            IMAP_CMD_TIMEOUT.as_secs()
        ))?
        .map_err(|e| format!("Failed to read server greeting: {e}"))?;
    let greeting = String::from_utf8_lossy(&buf[..n]);
    if !greeting.contains("OK") {
        return Err(format!("Unexpected server greeting: {greeting}"));
    }

    // Send STARTTLS command
    tcp.write_all(b"a001 STARTTLS\r\n")
        .await
        .map_err(|e| format!("Failed to send STARTTLS: {e}"))?;

    // Read STARTTLS response
    let n = tokio::time::timeout(IMAP_CMD_TIMEOUT, tcp.read(&mut buf))
        .await
        .map_err(|_| format!(
            "STARTTLS response timed out after {}s — check your server settings or network connection",
            IMAP_CMD_TIMEOUT.as_secs()
        ))?
        .map_err(|e| format!("Failed to read STARTTLS response: {e}"))?;
    let response = String::from_utf8_lossy(&buf[..n]);
    if !response.contains("OK") {
        return Err(format!("STARTTLS rejected: {response}"));
    }

    // Upgrade to TLS
    let native_connector = build_tls_connector(config.accept_invalid_certs)?;
    let tls_connector = tokio_native_tls::TlsConnector::from(native_connector);
    let tls = tokio::time::timeout(TLS_HANDSHAKE_TIMEOUT, tls_connector.connect(&config.host, tcp))
        .await
        .map_err(|_| format!(
            "TLS upgrade after STARTTLS timed out after {}s — check your server settings or network connection",
            TLS_HANDSHAKE_TIMEOUT.as_secs()
        ))?
        .map_err(|e| format!("TLS upgrade after STARTTLS failed: {e}"))?;

    // Create a new IMAP client on the TLS stream and authenticate
    let client = Client::new(ImapStream::Tls(tls));
    tokio::time::timeout(AUTH_TIMEOUT, authenticate(client, config))
        .await
        .map_err(|_| format!(
            "IMAP authentication timed out after {}s — check your server settings or network connection",
            AUTH_TIMEOUT.as_secs()
        ))?
}

/// Authenticate with the IMAP server (LOGIN or XOAUTH2).
async fn authenticate(
    client: Client<ImapStream>,
    config: &ImapConfig,
) -> Result<ImapSession, String> {
    match config.auth_method.as_str() {
        "oauth2" => {
            let auth = XOAuth2::new(&config.username, &config.password);
            client
                .authenticate("XOAUTH2", auth)
                .await
                .map_err(|(e, _)| format!("XOAUTH2 authentication failed: {e}"))
        }
        _ => client
            .login(&config.username, &config.password)
            .await
            .map_err(|(e, _)| format!("Login failed: {e}")),
    }
}

/// Detect special-use attribute from IMAP folder attributes and name heuristics.
fn detect_special_use(name: &async_imap::types::Name) -> Option<String> {
    use async_imap::types::NameAttribute;

    // Check RFC 6154 attributes first
    for attr in name.attributes() {
        let special = match attr {
            NameAttribute::Sent => Some("\\Sent"),
            NameAttribute::Trash => Some("\\Trash"),
            NameAttribute::Drafts => Some("\\Drafts"),
            NameAttribute::Junk => Some("\\Junk"),
            NameAttribute::Archive => Some("\\Archive"),
            NameAttribute::All => Some("\\All"),
            NameAttribute::Flagged => Some("\\Flagged"),
            _ => None,
        };
        if let Some(s) = special {
            return Some(s.to_string());
        }
    }

    // Heuristic fallback based on common folder names
    let lower = name.name().to_lowercase();
    match lower.as_str() {
        "inbox" => Some("\\Inbox".to_string()),
        "sent" | "sent messages" | "sent items" | "[gmail]/sent mail" => {
            Some("\\Sent".to_string())
        }
        "trash" | "deleted" | "deleted items" | "deleted messages" | "bin" | "corbeille"
        | "unsolbox" | "[gmail]/trash" => {
            Some("\\Trash".to_string())
        }
        "drafts" | "draft" | "draftbox" | "brouillons" | "[gmail]/drafts" => Some("\\Drafts".to_string()),
        "junk" | "spam" | "junk e-mail" | "[gmail]/spam" => Some("\\Junk".to_string()),
        "archive" | "archives" | "[gmail]/all mail" => Some("\\Archive".to_string()),
        _ => None,
    }
}

/// Parse a raw email message into our ImapMessage struct.
///
/// `internal_date`: optional INTERNALDATE timestamp from the IMAP server,
/// used as fallback when the Date header cannot be parsed.
fn parse_message(
    parser: &MessageParser,
    raw: &[u8],
    uid: u32,
    folder: &str,
    raw_size: u32,
    is_read: bool,
    is_starred: bool,
    is_draft: bool,
    internal_date: Option<i64>,
) -> Result<ImapMessage, String> {
    let message = parser.parse(raw).ok_or("Failed to parse MIME message")?;

    let message_id = message.message_id().map(|s| s.to_string());
    let subject = message.subject().map(|s| s.to_string());
    let received_date = message
        .header_values(mail_parser::HeaderName::Received)
        .filter_map(|v| match v {
            mail_parser::HeaderValue::Received(r) => r.date.as_ref().map(|d| d.to_timestamp()),
            _ => None,
        })
        .find(|&ts| ts > 0);
    let resent_date = message
        .header_values(mail_parser::HeaderName::ResentDate)
        .filter_map(|v| match v {
            mail_parser::HeaderValue::DateTime(d) => Some(d.to_timestamp()),
            _ => None,
        })
        .find(|&ts| ts > 0);
    let date = message
        .date()
        .map(|d| d.to_timestamp())
        .filter(|&ts| ts > 0)
        .or(resent_date)
        .or(received_date)
        .or(internal_date)
        .unwrap_or(0);

    // In-Reply-To
    let in_reply_to = match message.in_reply_to() {
        mail_parser::HeaderValue::Text(t) => Some(t.to_string()),
        mail_parser::HeaderValue::TextList(list) => list.first().map(|s| s.to_string()),
        _ => None,
    };

    // References (space-separated message IDs)
    let references = match message.references() {
        mail_parser::HeaderValue::Text(t) => Some(t.to_string()),
        mail_parser::HeaderValue::TextList(list) => {
            if list.is_empty() {
                None
            } else {
                Some(list.iter().map(|s| s.as_ref()).collect::<Vec<_>>().join(" "))
            }
        }
        _ => None,
    };

    // Addresses
    let (from_address, from_name) = extract_first_address(message.from());
    let to_addresses = format_address_list(message.to());
    let cc_addresses = format_address_list(message.cc());
    let bcc_addresses = format_address_list(message.bcc());
    let reply_to = format_address_list(message.reply_to());

    // Body
    let body_text = message.body_text(0).map(|s| s.to_string());
    let body_html = message.body_html(0).map(|s| s.to_string());

    // Generate snippet from text body (truncate at char boundary)
    let snippet = body_text.as_ref().map(|text| {
        let cleaned: String = text
            .chars()
            .map(|c| if c.is_whitespace() { ' ' } else { c })
            .collect();
        let trimmed = cleaned.trim();
        if trimmed.chars().count() > 200 {
            let end: String = trimmed.chars().take(200).collect();
            format!("{end}...")
        } else {
            trimmed.to_string()
        }
    });

    // List-Unsubscribe headers
    let list_unsubscribe = extract_header_text(message.header(mail_parser::HeaderName::ListUnsubscribe));
    let list_unsubscribe_post = extract_header_text(
        message.header(mail_parser::HeaderName::Other("List-Unsubscribe-Post".into())),
    );

    // Authentication-Results header
    let auth_results = extract_header_text(
        message.header(mail_parser::HeaderName::Other("Authentication-Results".into())),
    );

    // Build a map from mail-parser part index → IMAP MIME section path.
    // IMAP numbers children of multipart containers starting at 1 (e.g. "1", "2", "1.2.3").
    // mail-parser stores all parts flat in a Vec, with Multipart variants holding child indices.
    let section_map = build_imap_section_map(&message);

    log::debug!(
        "IMAP parse UID {uid}: {} parts, {} attachment indices {:?}, section_map: {:?}",
        message.parts.len(),
        message.attachments.len(),
        message.attachments,
        section_map,
    );

    // Attachments
    let attachments: Vec<ImapAttachment> = message
        .attachments
        .iter()
        .filter_map(|&part_idx| {
            let att = message.parts.get(part_idx)?;
            let section = match section_map.get(&part_idx) {
                Some(s) => s.clone(),
                None => {
                    log::warn!(
                        "IMAP UID {uid}: attachment at part index {part_idx} not found in section map (map has {} entries)",
                        section_map.len(),
                    );
                    return None;
                }
            };

            let mime_type = att
                .content_type()
                .map(|ct| {
                    let ctype = ct.ctype();
                    let subtype = ct.subtype().unwrap_or("octet-stream");
                    format!("{ctype}/{subtype}")
                })
                .unwrap_or_else(|| "application/octet-stream".to_string());

            let decoded_size = extract_part_bytes(raw, att)
                .map(|bytes| bytes.len())
                .unwrap_or_else(|_| att.len()) as u32;
            Some(ImapAttachment {
                part_id: section,
                filename: att
                    .attachment_name()
                    .unwrap_or("attachment")
                    .to_string(),
                mime_type,
                size: decoded_size,
                content_id: att.content_id().map(|s| s.to_string()),
                is_inline: att.content_disposition().map_or(false, |cd| cd.is_inline()),
            })
        })
        .collect();

    Ok(ImapMessage {
        uid,
        folder: folder.to_string(),
        message_id,
        in_reply_to,
        references,
        from_address,
        from_name,
        to_addresses,
        cc_addresses,
        bcc_addresses,
        reply_to,
        subject,
        date,
        is_read,
        is_starred,
        is_draft,
        body_html,
        body_text,
        snippet,
        raw_size,
        list_unsubscribe,
        list_unsubscribe_post,
        auth_results,
        attachments,
    })
}

/// Build a mapping from mail-parser part index → IMAP MIME section path string.
///
/// IMAP section numbering: children of a multipart container are numbered 1, 2, 3, ...
/// Nested multipart children get dot-separated paths (e.g., "1.2" for the 2nd child of the 1st child).
/// For non-multipart messages, the single body is section "1".
fn build_imap_section_map(message: &mail_parser::Message) -> std::collections::HashMap<usize, String> {
    use mail_parser::PartType;

    let mut map = std::collections::HashMap::new();

    fn walk(
        parts: &[mail_parser::MessagePart],
        part_idx: usize,
        prefix: &str,
        map: &mut std::collections::HashMap<usize, String>,
    ) {
        if let Some(part) = parts.get(part_idx) {
            if let PartType::Multipart(children) = &part.body {
                for (i, &child_idx) in children.iter().enumerate() {
                    let section = if prefix.is_empty() {
                        format!("{}", i + 1)
                    } else {
                        format!("{}.{}", prefix, i + 1)
                    };
                    walk(parts, child_idx, &section, map);
                }
            } else {
                // Leaf part — use the section path as-is
                let section = if prefix.is_empty() {
                    // Non-multipart message: the body is section "1"
                    "1".to_string()
                } else {
                    prefix.to_string()
                };
                map.insert(part_idx, section);
            }
        }
    }

    // Start from part 0 (root) with empty prefix
    if !message.parts.is_empty() {
        walk(&message.parts, 0, "", &mut map);
    }

    map
}

/// Extract a text value from a HeaderValue, if present.
fn extract_header_text(hv: Option<&mail_parser::HeaderValue>) -> Option<String> {
    match hv {
        Some(mail_parser::HeaderValue::Text(t)) => Some(t.to_string()),
        Some(mail_parser::HeaderValue::TextList(list)) => {
            Some(list.iter().map(|s| s.as_ref()).collect::<Vec<_>>().join(", "))
        }
        _ => None,
    }
}

/// Extract the first address (email, display name) from an Address field.
fn extract_first_address(
    addr: Option<&mail_parser::Address>,
) -> (Option<String>, Option<String>) {
    let addr = match addr {
        Some(a) => a,
        None => return (None, None),
    };

    if let Some(first) = addr.first() {
        let email = first.address.as_ref().map(|s| s.to_string());
        let name = first.name.as_ref().map(|s| s.to_string());
        (email, name)
    } else {
        (None, None)
    }
}

/// Format an address list as a comma-separated string of "Name <email>" or "email".
fn format_address_list(addr: Option<&mail_parser::Address>) -> Option<String> {
    let addr = match addr {
        Some(a) => a,
        None => return None,
    };

    let parts: Vec<String> = addr
        .iter()
        .map(|a| {
            let email = a.address.as_deref().unwrap_or("");
            match a.name.as_deref() {
                Some(name) if !name.is_empty() => format!("{name} <{email}>"),
                _ => email.to_string(),
            }
        })
        .collect();

    if parts.is_empty() {
        None
    } else {
        Some(parts.join(", "))
    }
}

fn build_renamed_folder_paths(old_raw_path: &str, new_name: &str) -> (String, String, String) {
    let trimmed = new_name.trim();
    let old_decoded = utf7_imap::decode_utf7_imap(old_raw_path.to_string());
    let new_utf8_path = if trimmed.contains('/') || trimmed.contains('.') {
        trimmed.to_string()
    } else if let Some((parent, _)) = old_decoded.rsplit_once('/') {
        format!("{parent}/{trimmed}")
    } else if let Some((parent, _)) = old_decoded.rsplit_once('.') {
        format!("{parent}.{trimmed}")
    } else {
        trimmed.to_string()
    };

    let leaf_name = new_utf8_path
        .rsplit_once('/')
        .or_else(|| new_utf8_path.rsplit_once('.'))
        .map(|(_, last)| last.to_string())
        .unwrap_or_else(|| new_utf8_path.clone());
    let new_raw_path = utf7_imap::encode_utf7_imap(new_utf8_path.clone());
    (new_utf8_path, new_raw_path, leaf_name)
}

/// Create a new IMAP mailbox/folder.
pub async fn create_folder(
    session: &mut ImapSession,
    folder: &str,
) -> Result<RenamedImapFolder, String> {
    let trimmed = folder.trim();
    if trimmed.is_empty() {
        return Err("Folder name cannot be empty".to_string());
    }
    let raw_path = utf7_imap::encode_utf7_imap(trimmed.to_string());
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.create(&raw_path))
        .await
        .map_err(|_| format!("CREATE {trimmed} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("CREATE {trimmed} failed: {e}"))?;

    let leaf_name = trimmed
        .rsplit_once('/')
        .or_else(|| trimmed.rsplit_once('.'))
        .map(|(_, last)| last.to_string())
        .unwrap_or_else(|| trimmed.to_string());

    Ok(RenamedImapFolder {
        path: trimmed.to_string(),
        raw_path,
        name: leaf_name,
    })
}

/// Rename an existing IMAP mailbox/folder.
pub async fn rename_folder(
    session: &mut ImapSession,
    old_raw_path: &str,
    new_name: &str,
) -> Result<RenamedImapFolder, String> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err("Folder name cannot be empty".to_string());
    }
    let (path, new_raw_path, leaf_name) = build_renamed_folder_paths(old_raw_path, trimmed);
    if old_raw_path != new_raw_path {
        tokio::time::timeout(IMAP_CMD_TIMEOUT, session.rename(old_raw_path, &new_raw_path))
            .await
            .map_err(|_| format!("RENAME {old_raw_path} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
            .map_err(|e| format!("RENAME {old_raw_path} failed: {e}"))?;
    }
    Ok(RenamedImapFolder {
        path,
        raw_path: new_raw_path,
        name: leaf_name,
    })
}

/// Delete an existing IMAP mailbox/folder.
pub async fn delete_folder(
    session: &mut ImapSession,
    raw_path: &str,
) -> Result<(), String> {
    tokio::time::timeout(IMAP_CMD_TIMEOUT, session.delete(raw_path))
        .await
        .map_err(|_| format!("DELETE {raw_path} timed out after {}s — check your server settings or network connection", IMAP_CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("DELETE {raw_path} failed: {e}"))?;
    Ok(())
}

struct CachedImapSession {
    password: String,
    session: ImapSession,
    last_used: tokio::time::Instant,
}

const SESSION_MAX_IDLE: Duration = Duration::from_secs(240);

/// Reuses authenticated IMAP sessions across sequential sync commands
/// (`list_folders`, `search_folder`, `fetch_messages`, etc.) to avoid
/// repeating TCP+TLS+XOAUTH2 handshakes and hitting server auth throttling.
pub struct ImapSessionPool {
    entries: tokio::sync::Mutex<
        std::collections::HashMap<
            String,
            std::sync::Arc<tokio::sync::Mutex<Option<CachedImapSession>>>,
        >,
    >,
}

impl ImapSessionPool {
    pub fn new() -> Self {
        Self {
            entries: tokio::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }

    fn key_for(config: &ImapConfig) -> String {
        format!(
            "{}|{}|{}|{}|{}",
            config.host, config.port, config.security, config.username, config.auth_method
        )
    }

    async fn slot_for(
        &self,
        config: &ImapConfig,
    ) -> std::sync::Arc<tokio::sync::Mutex<Option<CachedImapSession>>> {
        let key = Self::key_for(config);
        let mut guard = self.entries.lock().await;
        guard
            .entry(key)
            .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(None)))
            .clone()
    }

    /// Execute an IMAP operation using a cached session if valid, reconnecting
    /// once on a stale-connection failure, and returning the healthy session to
    /// the pool when done.
    pub async fn with_session<F, T>(&self, config: &ImapConfig, mut op: F) -> Result<T, String>
    where
        F: for<'a> FnMut(
            &'a mut ImapSession,
        ) -> futures::future::BoxFuture<'a, Result<T, String>>,
    {
        let slot = self.slot_for(config).await;
        let mut slot_guard = slot.lock().await;

        let mut cached = slot_guard.take();
        if let Some(ref entry) = cached {
            if entry.password != config.password || entry.last_used.elapsed() > SESSION_MAX_IDLE {
                if let Some(mut stale) = cached.take() {
                    let _ = tokio::time::timeout(Duration::from_secs(5), stale.session.logout()).await;
                }
            }
        }

        let (mut session, was_cached) = match cached {
            Some(entry) => (entry.session, true),
            None => (connect(config).await?, false),
        };

        match op(&mut session).await {
            Ok(result) => {
                *slot_guard = Some(CachedImapSession {
                    password: config.password.clone(),
                    session,
                    last_used: tokio::time::Instant::now(),
                });
                Ok(result)
            }
            Err(err) => {
                // Always discard the broken/errored session cleanly
                drop(session);
                if err.starts_with("ASYNC_IMAP_EMPTY:") || !was_cached {
                    return Err(err);
                }

                // Cached session may have been dropped by server idle timeout — retry once with a fresh connection
                log::info!(
                    "[ImapSessionPool] Cached session error ({err}), reconnecting fresh for {}",
                    config.username
                );
                let mut fresh = connect(config).await?;
                match op(&mut fresh).await {
                    Ok(result) => {
                        *slot_guard = Some(CachedImapSession {
                            password: config.password.clone(),
                            session: fresh,
                            last_used: tokio::time::Instant::now(),
                        });
                        Ok(result)
                    }
                    Err(retry_err) => {
                        let _ = tokio::time::timeout(Duration::from_secs(5), fresh.logout()).await;
                        Err(retry_err)
                    }
                }
            }
        }
    }

    /// Close and remove any cached session for `config`.
    pub async fn close_session(&self, config: &ImapConfig) {
        let slot = self.slot_for(config).await;
        let mut slot_guard = slot.lock().await;
        if let Some(mut entry) = slot_guard.take() {
            let _ = tokio::time::timeout(Duration::from_secs(5), entry.session.logout()).await;
        }
    }
}

/// Manages persistent IMAP IDLE background watchers keyed by account ID.
pub struct ImapIdleManager {
    watchers: tokio::sync::Mutex<std::collections::HashMap<String, tokio::sync::watch::Sender<bool>>>,
}

impl ImapIdleManager {
    pub fn new() -> Self {
        Self {
            watchers: tokio::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }

    pub async fn stop_watcher(&self, account_id: &str) {
        let mut guard = self.watchers.lock().await;
        if let Some(tx) = guard.remove(account_id) {
            let _ = tx.send(true);
        }
    }

    pub async fn start_watcher<F, G>(
        &self,
        account_id: String,
        config: ImapConfig,
        on_new_mail: F,
        on_auth_error: G,
    ) where
        F: Fn() + Send + Sync + 'static,
        G: Fn() + Send + Sync + 'static,
    {
        let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);
        {
            let mut guard = self.watchers.lock().await;
            if let Some(prev) = guard.insert(account_id.clone(), stop_tx) {
                let _ = prev.send(true);
            }
        }

        tokio::spawn(async move {
            let mut backoff_secs = 5u64;
            loop {
                if *stop_rx.borrow() {
                    break;
                }

                let mut session = match connect(&config).await {
                    Ok(s) => {
                        backoff_secs = 5;
                        s
                    }
                    Err(e) => {
                        log::warn!("[IMAP IDLE] Connect failed for {account_id}: {e}");
                        let lower = e.to_lowercase();
                        if config.auth_method == "oauth2"
                            && (lower.contains("authenticate")
                                || lower.contains("xoauth2")
                                || lower.contains("auth"))
                        {
                            on_auth_error();
                            break;
                        }
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {},
                            _ = stop_rx.changed() => break,
                        }
                        backoff_secs = (backoff_secs * 2).min(60);
                        continue;
                    }
                };

                if let Err(e) = tokio::time::timeout(IMAP_CMD_TIMEOUT, session.select("INBOX"))
                    .await
                    .map_err(|_| "SELECT INBOX timed out".to_string())
                    .and_then(|r| r.map_err(|e| format!("SELECT INBOX failed: {e}")))
                {
                    log::warn!("[IMAP IDLE] {e}");
                    let _ = session.logout().await;
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {},
                        _ = stop_rx.changed() => break,
                    }
                    backoff_secs = (backoff_secs * 2).min(60);
                    continue;
                }

                // Inner IDLE loop on the live INBOX session (RFC 2177: refresh every 5 min)
                loop {
                    if *stop_rx.borrow() {
                        let _ = session.logout().await;
                        return;
                    }

                    let mut idle = session.idle();
                    match tokio::time::timeout(IMAP_CMD_TIMEOUT, idle.init()).await {
                        Ok(Ok(())) => {}
                        Ok(Err(e)) => {
                            log::warn!("[IMAP IDLE] IDLE unsupported or init error for {account_id}: {e}");
                            break;
                        }
                        Err(e) => {
                            log::warn!("[IMAP IDLE] IDLE init timed out for {account_id}: {e}");
                            break;
                        }
                    }

                    // Wait up to 5 minutes for server unilateral update or cancellation
                    let outcome = {
                        let (idle_fut, stop_src) =
                            idle.wait_with_timeout(Duration::from_secs(5 * 60));
                        tokio::select! {
                            res = idle_fut => Some(res),
                            _ = stop_rx.changed() => {
                                drop(stop_src);
                                None
                            }
                        }
                    };

                    match outcome {
                        None => {
                            // Cancelled cleanly
                            let _ = idle.done().await;
                            return;
                        }
                        Some(Ok(async_imap::extensions::idle::IdleResponse::NewData(_))) => {
                            on_new_mail();
                            match tokio::time::timeout(IMAP_CMD_TIMEOUT, idle.done()).await {
                                Ok(Ok(s)) => {
                                    session = s;
                                }
                                _ => break,
                            }
                        }
                        Some(Ok(async_imap::extensions::idle::IdleResponse::Timeout)) => {
                            match tokio::time::timeout(IMAP_CMD_TIMEOUT, idle.done()).await {
                                Ok(Ok(s)) => {
                                    session = s;
                                }
                                _ => break,
                            }
                        }
                        Some(Ok(async_imap::extensions::idle::IdleResponse::ManualInterrupt)) => {
                            let _ = idle.done().await;
                            return;
                        }
                        Some(Err(e)) => {
                            log::warn!("[IMAP IDLE] Wait error for {account_id}: {e}");
                            break;
                        }
                    }
                }

                if *stop_rx.borrow() {
                    break;
                }
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {},
                    _ = stop_rx.changed() => break,
                }
                backoff_secs = (backoff_secs * 2).min(60);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_xoauth2_payload_format() {
        let payload = build_xoauth2_payload("user@contoso.com", "tok123");
        assert_eq!(payload, b"user=user@contoso.com\x01auth=Bearer tok123\x01\x01");
    }

    #[test]
    fn test_xoauth2_authenticator_sends_once() {
        let mut auth = XOAuth2::new("user@contoso.com", "tok123");
        assert_eq!(
            auth.process(b""),
            b"user=user@contoso.com\x01auth=Bearer tok123\x01\x01"
        );
        // Second challenge (error response) returns empty slice
        assert!(auth.process(b"error").is_empty());
    }

    #[tokio::test]
    async fn test_xoauth2_handshake_consumes_greeting_and_succeeds() {
        let (client_io, mut server_io) = tokio::io::duplex(4096);

        let server_task = tokio::spawn(async move {
            // 1. Send Exchange Online-style greeting
            server_io
                .write_all(b"* OK Microsoft Exchange IMAP4 service ready.\r\n")
                .await
                .unwrap();

            // 2. Read tagged AUTHENTICATE XOAUTH2 command
            let mut reader = BufReader::new(server_io);
            let mut cmd = String::new();
            reader.read_line(&mut cmd).await.unwrap();
            let tag = cmd.split_whitespace().next().unwrap().to_string();
            assert!(cmd.ends_with("AUTHENTICATE XOAUTH2\r\n"));

            // 3. Send continuation prompt `+ `
            reader.get_mut().write_all(b"+ \r\n").await.unwrap();

            // 4. Read base64 XOAUTH2 payload
            let mut b64_line = String::new();
            reader.read_line(&mut b64_line).await.unwrap();
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(b64_line.trim())
                .unwrap();
            assert_eq!(
                decoded,
                b"user=gianglt@hilo.com.vn\x01auth=Bearer my-access-token\x01\x01"
            );

            // 5. Send tagged OK
            reader
                .get_mut()
                .write_all(format!("{tag} OK AUTHENTICATE completed.\r\n").as_bytes())
                .await
                .unwrap();
        });

        let mut client = Client::new(client_io);
        let greeting = client.read_response().await.unwrap().unwrap();
        assert!(!matches!(
            greeting.parsed(),
            async_imap::imap_proto::Response::Done {
                status: async_imap::imap_proto::Status::Bye,
                ..
            }
        ));

        let auth = XOAuth2::new("gianglt@hilo.com.vn", "my-access-token");
        let _session = client
            .authenticate("XOAUTH2", auth)
            .await
            .map_err(|(e, _)| e)
            .unwrap();

        server_task.await.unwrap();
    }

    #[tokio::test]
    async fn test_delta_check_uses_uid_search_key() {
        let (client_io, mut server_io) = tokio::io::duplex(4096);

        let server_task = tokio::spawn(async move {
            server_io.write_all(b"* OK IMAP ready\r\n").await.unwrap();
            let mut reader = BufReader::new(server_io);

            // LOGIN
            let mut cmd = String::new();
            reader.read_line(&mut cmd).await.unwrap();
            let tag = cmd.split_whitespace().next().unwrap().to_string();
            reader.get_mut().write_all(format!("{tag} OK LOGIN\r\n").as_bytes()).await.unwrap();

            // SELECT INBOX
            cmd.clear();
            reader.read_line(&mut cmd).await.unwrap();
            let tag = cmd.split_whitespace().next().unwrap().to_string();
            reader.get_mut().write_all(
                b"* 100 EXISTS\r\n* OK [UIDVALIDITY 42] ok\r\n* OK [UIDNEXT 70003] ok\r\n"
            ).await.unwrap();
            reader.get_mut().write_all(format!("{tag} OK [READ-WRITE] SELECT completed\r\n").as_bytes()).await.unwrap();

            // Expect RFC 3501 `UID SEARCH UID 70001:*` (not sequence-set `70001:*`)
            cmd.clear();
            reader.read_line(&mut cmd).await.unwrap();
            let tag = cmd.split_whitespace().next().unwrap().to_string();
            assert!(
                cmd.contains("UID SEARCH UID 70001:*"),
                "Expected UID SEARCH with UID keyword, got: {cmd}",
            );
            reader.get_mut().write_all(b"* SEARCH 70001 70002\r\n").await.unwrap();
            reader.get_mut().write_all(format!("{tag} OK SEARCH completed\r\n").as_bytes()).await.unwrap();
        });

        let mut client = Client::new(client_io);
        client.read_response().await.unwrap().unwrap();
        let mut session = client.login("user", "pass").await.map_err(|(e, _)| e).unwrap();

        let results = delta_check_folders(
            &mut session,
            &[DeltaCheckRequest {
                folder: "INBOX".to_string(),
                last_uid: 70000,
                uidvalidity: 42,
            }],
        )
        .await
        .unwrap();

        assert_eq!(results.len(), 1);
        assert_eq!(results[0].new_uids, vec![70001, 70002]);
        server_task.await.unwrap();
    }

    #[test]
    fn test_build_date_search_query() {
        assert_eq!(build_date_search_query(None, None), "ALL");
        assert_eq!(
            build_date_search_query(Some("1-Jan-2025"), None),
            "SINCE 1-Jan-2025"
        );
        assert_eq!(
            build_date_search_query(None, Some("1-Feb-2025")),
            "BEFORE 1-Feb-2025"
        );
        assert_eq!(
            build_date_search_query(Some("1-Jan-2025"), Some("1-Feb-2025")),
            "SINCE 1-Jan-2025 BEFORE 1-Feb-2025"
        );
    }

    #[test]
    fn test_build_renamed_folder_paths() {
        assert_eq!(
            build_renamed_folder_paths("Projects", "Clients"),
            ("Clients".to_string(), "Clients".to_string(), "Clients".to_string())
        );
        assert_eq!(
            build_renamed_folder_paths("Work/Old", "New"),
            ("Work/New".to_string(), "Work/New".to_string(), "New".to_string())
        );
        assert_eq!(
            build_renamed_folder_paths("INBOX.Old", "New"),
            ("INBOX.New".to_string(), "INBOX.New".to_string(), "New".to_string())
        );
    }

    #[test]
    fn test_is_non_mail_exchange_folder() {
        assert!(is_non_mail_exchange_folder("Calendar"));
        assert!(is_non_mail_exchange_folder("Calendar/Birthdays"));
        assert!(is_non_mail_exchange_folder("Calendar (This computer only)"));
        assert!(is_non_mail_exchange_folder("Contacts"));
        assert!(is_non_mail_exchange_folder("Sync Issues/Conflicts"));
        assert!(is_non_mail_exchange_folder("Sync Issues (This computer only)"));
        assert!(is_non_mail_exchange_folder("Sync Issues (This computer only)/Local Failures"));
        assert!(is_non_mail_exchange_folder("Tasks"));
        assert!(is_non_mail_exchange_folder("Notes"));
        assert!(is_non_mail_exchange_folder("Journal"));
        assert!(!is_non_mail_exchange_folder("INBOX"));
        assert!(!is_non_mail_exchange_folder("Sent Items"));
        assert!(!is_non_mail_exchange_folder("Projects/2026"));
        assert!(!is_non_mail_exchange_folder("Tasks Review"));
    }

    #[test]
    fn test_extract_part_bytes_recovers_base64_and_encoding_problem_p7b() {
        // 5120 bytes of DER-like binary payload starting with ASN.1 SEQUENCE (0x30)
        let original_bytes: Vec<u8> = (0..5120).map(|i| if i == 0 { 0x30 } else { ((i * 37) % 256) as u8 }).collect();
        let b64 = base64::engine::general_purpose::STANDARD.encode(&original_bytes);
        // Wrap at 76 chars like Exchange/SMTP does
        let wrapped_b64: String = b64
            .as_bytes()
            .chunks(76)
            .map(|c| std::str::from_utf8(c).unwrap())
            .collect::<Vec<_>>()
            .join("\r\n");

        // Case 1: Content-Type lies (text/plain) for a base64 .p7b attachment
        let raw_text_type = format!(
            "Subject: Cert\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"bnd\"\r\n\r\n--bnd\r\nContent-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=\"smime.p7b\"\r\n\r\n{wrapped_b64}\r\n--bnd--\r\n"
        );
        let parsed = MessageParser::default().parse(raw_text_type.as_bytes()).unwrap();
        let att_idx = parsed.attachments[0];
        let extracted = extract_part_bytes(raw_text_type.as_bytes(), &parsed.parts[att_idx]).unwrap();
        assert_eq!(extracted.len(), original_bytes.len());
        assert_eq!(extracted, original_bytes);

        // Case 2: Unpadded / irregular base64 causing mail-parser encoding recovery
        let unpadded_b64 = b64.trim_end_matches('=');
        let raw_unpadded = format!(
            "Subject: Cert\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"bnd2\"\r\n\r\n--bnd2\r\nContent-Type: application/pkcs7-mime; name=\"cert.p7b\"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=\"cert.p7b\"\r\n\r\n{unpadded_b64}\r\n--bnd2--\r\n"
        );
        let parsed2 = MessageParser::default().parse(raw_unpadded.as_bytes()).unwrap();
        let att_idx2 = parsed2.attachments[0];
        let extracted2 = extract_part_bytes(raw_unpadded.as_bytes(), &parsed2.parts[att_idx2]).unwrap();
        assert_eq!(extracted2, original_bytes);
    }

    #[test]
    fn test_parse_message_prefers_received_header_over_move_internal_date() {
        let raw = b"From: alice@example.com\r\nSubject: Restored\r\nReceived: from mail.example.com; Tue, 10 Nov 2026 09:00:00 +0000\r\n\r\nBody";
        let parser = MessageParser::default();
        let move_internal_date = Some(1797517000i64);
        let parsed = parse_message(&parser, raw, 100, "INBOX", raw.len() as u32, true, false, false, move_internal_date).unwrap();
        assert_ne!(parsed.date, 1797517000i64);
        assert!(parsed.date > 1700000000 && parsed.date < 1797517000);
    }
}
