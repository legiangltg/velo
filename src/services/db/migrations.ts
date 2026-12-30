import { getDb } from "./connection";

const MIGRATIONS = [
  {
    version: 1,
    description: "Initial schema",
    sql: `
      -- Accounts
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT,
        avatar_url TEXT,
        access_token TEXT,
        refresh_token TEXT,
        token_expires_at INTEGER,
        history_id TEXT,
        last_sync_at INTEGER,
        is_active INTEGER DEFAULT 1,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
      );

      -- Labels
      CREATE TABLE IF NOT EXISTS labels (
        id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        color_bg TEXT,
        color_fg TEXT,
        visible INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0,
        PRIMARY KEY (account_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_labels_account ON labels(account_id);

      -- Threads
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        subject TEXT,
        snippet TEXT,
        last_message_at INTEGER,
        message_count INTEGER DEFAULT 0,
        is_read INTEGER DEFAULT 0,
        is_starred INTEGER DEFAULT 0,
        is_important INTEGER DEFAULT 0,
        has_attachments INTEGER DEFAULT 0,
        is_snoozed INTEGER DEFAULT 0,
        snooze_until INTEGER,
        PRIMARY KEY (account_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_threads_date ON threads(account_id, last_message_at DESC);
      CREATE INDEX IF NOT EXISTS idx_threads_snoozed ON threads(is_snoozed, snooze_until);

      -- Thread-Label junction
      CREATE TABLE IF NOT EXISTS thread_labels (
        thread_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        label_id TEXT NOT NULL,
        PRIMARY KEY (account_id, thread_id, label_id),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_thread_labels_label ON thread_labels(account_id, label_id);

      -- Messages
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        from_address TEXT,
        from_name TEXT,
        to_addresses TEXT,
        cc_addresses TEXT,
        bcc_addresses TEXT,
        reply_to TEXT,
        subject TEXT,
        snippet TEXT,
        date INTEGER NOT NULL,
        is_read INTEGER DEFAULT 0,
        is_starred INTEGER DEFAULT 0,
        body_html TEXT,
        body_text TEXT,
        body_cached INTEGER DEFAULT 0,
        raw_size INTEGER,
        internal_date INTEGER,
        PRIMARY KEY (account_id, id),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(account_id, thread_id, date ASC);
      CREATE INDEX IF NOT EXISTS idx_messages_date ON messages(account_id, date DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_from ON messages(from_address);

      -- Attachments
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        filename TEXT,
        mime_type TEXT,
        size INTEGER,
        gmail_attachment_id TEXT,
        content_id TEXT,
        is_inline INTEGER DEFAULT 0,
        local_path TEXT,
        FOREIGN KEY (account_id, message_id) REFERENCES messages(account_id, id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(account_id, message_id);
      CREATE INDEX IF NOT EXISTS idx_attachments_cid ON attachments(content_id);

      -- Contacts
      CREATE TABLE IF NOT EXISTS contacts (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT,
        avatar_url TEXT,
        frequency INTEGER DEFAULT 1,
        last_contacted_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch())
      );
      CREATE INDEX IF NOT EXISTS idx_contacts_email ON contacts(email);
      CREATE INDEX IF NOT EXISTS idx_contacts_frequency ON contacts(frequency DESC);

      -- Signatures
      CREATE TABLE IF NOT EXISTS signatures (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        body_html TEXT NOT NULL,
        is_default INTEGER DEFAULT 0,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch())
      );

      -- Scheduled emails
      CREATE TABLE IF NOT EXISTS scheduled_emails (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        to_addresses TEXT NOT NULL,
        cc_addresses TEXT,
        bcc_addresses TEXT,
        subject TEXT,
        body_html TEXT NOT NULL,
        reply_to_message_id TEXT,
        thread_id TEXT,
        scheduled_at INTEGER NOT NULL,
        signature_id TEXT,
        attachment_paths TEXT,
        status TEXT DEFAULT 'pending',
        created_at INTEGER DEFAULT (unixepoch())
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_status ON scheduled_emails(status, scheduled_at);

      -- App settings
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- Default settings
      INSERT OR IGNORE INTO settings (key, value) VALUES
        ('theme', 'system'),
        ('sidebar_collapsed', 'false'),
        ('reading_pane_position', 'right'),
        ('sync_period_days', '0'),
        ('notifications_enabled', 'true'),
        ('undo_send_delay_seconds', '5'),
        ('default_font', 'system'),
        ('font_size', 'default');

      -- Migration tracking
      CREATE TABLE IF NOT EXISTS _migrations (
        version INTEGER PRIMARY KEY,
        description TEXT,
        applied_at INTEGER DEFAULT (unixepoch())
      );
    `,
  },
  {
    version: 2,
    description: "Full-text search",
    sql: `
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        subject,
        from_name,
        from_address,
        body_text,
        snippet,
        content='messages',
        content_rowid='rowid',
        tokenize='trigram'
      );

      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, subject, from_name, from_address, body_text, snippet)
        VALUES (new.rowid, new.subject, new.from_name, new.from_address, new.body_text, new.snippet);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_address, body_text, snippet)
        VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_address, old.body_text, old.snippet);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_address, body_text, snippet)
        VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_address, old.body_text, old.snippet);
        INSERT INTO messages_fts(rowid, subject, from_name, from_address, body_text, snippet)
        VALUES (new.rowid, new.subject, new.from_name, new.from_address, new.body_text, new.snippet);
      END;
    `,
  },
  {
    version: 3,
    description: "Add List-Unsubscribe header storage",
    sql: `
      ALTER TABLE messages ADD COLUMN list_unsubscribe TEXT;
    `,
  },
  {
    version: 4,
    description: "Filter rules, templates, image allowlist",
    sql: `
      -- Filter rules
      CREATE TABLE IF NOT EXISTS filter_rules (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        is_enabled INTEGER DEFAULT 1,
        criteria_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch())
      );
      CREATE INDEX IF NOT EXISTS idx_filter_rules_account ON filter_rules(account_id);

      -- Templates
      CREATE TABLE IF NOT EXISTS templates (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        name TEXT NOT NULL,
        subject TEXT,
        body_html TEXT NOT NULL,
        shortcut TEXT,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_templates_account ON templates(account_id);

      -- Image allowlist
      CREATE TABLE IF NOT EXISTS image_allowlist (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        sender_address TEXT NOT NULL,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, sender_address)
      );
      CREATE INDEX IF NOT EXISTS idx_image_allowlist_sender ON image_allowlist(account_id, sender_address);

      INSERT OR IGNORE INTO settings (key, value) VALUES ('block_remote_images', 'true');
    `,
  },
  {
    version: 5,
    description: "Pin support, AI cache, thread categories, calendar events, contact enrichment, attachment caching",
    sql: `
      -- Pin support
      ALTER TABLE threads ADD COLUMN is_pinned INTEGER DEFAULT 0;
      CREATE INDEX idx_threads_pinned ON threads(account_id, is_pinned DESC, last_message_at DESC);

      -- AI cache
      CREATE TABLE ai_cache (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, thread_id, type)
      );
      CREATE INDEX idx_ai_cache_lookup ON ai_cache(account_id, thread_id, type);

      -- Thread categories (split inbox)
      CREATE TABLE thread_categories (
        account_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        category TEXT NOT NULL,
        is_manual INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (account_id, thread_id),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
      CREATE INDEX idx_thread_categories_cat ON thread_categories(account_id, category);

      -- Calendar events
      CREATE TABLE calendar_events (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        google_event_id TEXT NOT NULL,
        summary TEXT,
        description TEXT,
        location TEXT,
        start_time INTEGER NOT NULL,
        end_time INTEGER NOT NULL,
        is_all_day INTEGER DEFAULT 0,
        status TEXT DEFAULT 'confirmed',
        organizer_email TEXT,
        attendees_json TEXT,
        html_link TEXT,
        updated_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, google_event_id)
      );
      CREATE INDEX idx_cal_events_time ON calendar_events(account_id, start_time, end_time);

      -- Contact enrichment
      ALTER TABLE contacts ADD COLUMN first_contacted_at INTEGER;

      -- Attachment cache tracking
      ALTER TABLE attachments ADD COLUMN cached_at INTEGER;
      ALTER TABLE attachments ADD COLUMN cache_size INTEGER;

      -- New settings
      INSERT OR IGNORE INTO settings (key, value) VALUES
        ('ai_enabled', 'true'),
        ('ai_auto_categorize', 'true'),
        ('ai_auto_summarize', 'true'),
        ('contact_sidebar_visible', 'true'),
        ('attachment_cache_max_mb', '500'),
        ('calendar_enabled', 'false');
    `,
  },
  {
    version: 6,
    description: "Follow-up reminders, smart notifications, unsubscribe manager, newsletter bundling",
    sql: `
      -- Follow-up reminders (Feature 1)
      CREATE TABLE IF NOT EXISTS follow_up_reminders (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        remind_at INTEGER NOT NULL,
        status TEXT DEFAULT 'pending',
        created_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
      CREATE INDEX idx_followup_status ON follow_up_reminders(status, remind_at);
      CREATE INDEX idx_followup_thread ON follow_up_reminders(account_id, thread_id);

      -- VIP notification senders (Feature 2)
      CREATE TABLE IF NOT EXISTS notification_vips (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        email_address TEXT NOT NULL,
        display_name TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, email_address)
      );
      CREATE INDEX idx_notification_vips ON notification_vips(account_id, email_address);

      -- Unsubscribe tracking (Feature 3)
      CREATE TABLE IF NOT EXISTS unsubscribe_actions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        from_address TEXT NOT NULL,
        from_name TEXT,
        method TEXT NOT NULL,
        unsubscribe_url TEXT NOT NULL,
        status TEXT DEFAULT 'subscribed',
        unsubscribed_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, from_address)
      );
      CREATE INDEX idx_unsub_account ON unsubscribe_actions(account_id, status);

      -- Bundle rules (Feature 4)
      CREATE TABLE IF NOT EXISTS bundle_rules (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        is_bundled INTEGER DEFAULT 1,
        delivery_enabled INTEGER DEFAULT 0,
        delivery_schedule TEXT,
        last_delivered_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, category)
      );
      CREATE INDEX idx_bundle_rules_account ON bundle_rules(account_id);

      -- Held threads for delivery schedules (Feature 4)
      CREATE TABLE IF NOT EXISTS bundled_threads (
        account_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        category TEXT NOT NULL,
        held_until INTEGER,
        PRIMARY KEY (account_id, thread_id),
        FOREIGN KEY (account_id, thread_id) REFERENCES threads(account_id, id) ON DELETE CASCADE
      );
      CREATE INDEX idx_bundled_held ON bundled_threads(held_until);

      -- List-Unsubscribe-Post header (Feature 3)
      ALTER TABLE messages ADD COLUMN list_unsubscribe_post TEXT;

      -- New settings
      INSERT OR IGNORE INTO settings (key, value) VALUES
        ('smart_notifications', 'true'),
        ('notify_categories', 'Primary'),
        ('auto_archive_after_unsubscribe', 'true');
    `,
  },
  {
    version: 7,
    description: "Send-as aliases",
    sql: `
      CREATE TABLE IF NOT EXISTS send_as_aliases (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        display_name TEXT,
        reply_to_address TEXT,
        signature_id TEXT,
        is_primary INTEGER DEFAULT 0,
        is_default INTEGER DEFAULT 0,
        treat_as_alias INTEGER DEFAULT 1,
        verification_status TEXT DEFAULT 'accepted',
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, email)
      );
      CREATE INDEX idx_send_as_account ON send_as_aliases(account_id);
    `,
  },
  {
    version: 8,
    description: "Smart folders",
    sql: `
      CREATE TABLE IF NOT EXISTS smart_folders (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        name TEXT NOT NULL,
        query TEXT NOT NULL,
        icon TEXT DEFAULT 'Search',
        color TEXT,
        sort_order INTEGER DEFAULT 0,
        is_default INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE INDEX idx_smart_folders_account ON smart_folders(account_id);

      INSERT INTO smart_folders (id, account_id, name, query, icon, sort_order, is_default) VALUES
        ('sf-unread', NULL, 'Unread', 'is:unread', 'MailOpen', 0, 1),
        ('sf-attachments', NULL, 'Has Attachments', 'has:attachment', 'Paperclip', 1, 1),
        ('sf-starred-recent', NULL, 'Starred This Week', 'is:starred after:__LAST_7_DAYS__', 'Star', 2, 1);
    `,
  },
  {
    version: 9,
    description: "Email authentication results",
    sql: `ALTER TABLE messages ADD COLUMN auth_results TEXT;`,
  },
  {
    version: 10,
    description: "Mute thread support",
    sql: `
      ALTER TABLE threads ADD COLUMN is_muted INTEGER DEFAULT 0;
      CREATE INDEX idx_threads_muted ON threads(account_id, is_muted);
    `,
  },
  {
    version: 11,
    description: "Phishing detection cache and allowlist",
    sql: `
      CREATE TABLE IF NOT EXISTS link_scan_results (
        message_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        result_json TEXT NOT NULL,
        scanned_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (account_id, message_id)
      );

      CREATE TABLE IF NOT EXISTS phishing_allowlist (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        sender_address TEXT NOT NULL,
        created_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, sender_address)
      );

      INSERT OR IGNORE INTO settings (key, value) VALUES
        ('phishing_detection_enabled', 'true'),
        ('phishing_sensitivity', 'default');
    `,
  },
  {
    version: 12,
    description: "Quick steps",
    sql: `
      CREATE TABLE IF NOT EXISTS quick_steps (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        shortcut TEXT,
        actions_json TEXT NOT NULL,
        icon TEXT,
        is_enabled INTEGER DEFAULT 1,
        continue_on_error INTEGER DEFAULT 0,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch())
      );
      CREATE INDEX idx_quick_steps_account ON quick_steps(account_id);
    `,
  },
  {
    version: 13,
    description: "Contact notes",
    sql: `ALTER TABLE contacts ADD COLUMN notes TEXT;`,
  },
  {
    version: 14,
    description: "IMAP/SMTP provider support",
    sql: `
      -- Accounts: provider and connection settings
      ALTER TABLE accounts ADD COLUMN provider TEXT DEFAULT 'gmail_api';
      ALTER TABLE accounts ADD COLUMN imap_host TEXT;
      ALTER TABLE accounts ADD COLUMN imap_port INTEGER;
      ALTER TABLE accounts ADD COLUMN imap_security TEXT;
      ALTER TABLE accounts ADD COLUMN smtp_host TEXT;
      ALTER TABLE accounts ADD COLUMN smtp_port INTEGER;
      ALTER TABLE accounts ADD COLUMN smtp_security TEXT;
      ALTER TABLE accounts ADD COLUMN auth_method TEXT DEFAULT 'oauth';
      ALTER TABLE accounts ADD COLUMN imap_password TEXT;

      -- Messages: RFC 2822 threading headers and IMAP identifiers
      ALTER TABLE messages ADD COLUMN message_id_header TEXT;
      ALTER TABLE messages ADD COLUMN references_header TEXT;
      ALTER TABLE messages ADD COLUMN in_reply_to_header TEXT;
      ALTER TABLE messages ADD COLUMN imap_uid INTEGER;
      ALTER TABLE messages ADD COLUMN imap_folder TEXT;

      -- Labels: IMAP folder mapping
      ALTER TABLE labels ADD COLUMN imap_folder_path TEXT;
      ALTER TABLE labels ADD COLUMN imap_special_use TEXT;

      -- Attachments: IMAP MIME part identifier
      ALTER TABLE attachments ADD COLUMN imap_part_id TEXT;

      -- Folder sync state for IMAP accounts
      CREATE TABLE IF NOT EXISTS folder_sync_state (
        account_id TEXT NOT NULL,
        folder_path TEXT NOT NULL,
        uidvalidity INTEGER,
        last_uid INTEGER DEFAULT 0,
        modseq INTEGER,
        last_sync_at INTEGER,
        PRIMARY KEY (account_id, folder_path),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );

      -- Indexes for IMAP message lookups
      CREATE INDEX IF NOT EXISTS idx_messages_imap_uid ON messages(account_id, imap_folder, imap_uid);
      CREATE INDEX IF NOT EXISTS idx_messages_message_id ON messages(message_id_header);
    `,
  },
  {
    version: 15,
    description: "OAuth2 provider support for IMAP/SMTP",
    sql: `
      ALTER TABLE accounts ADD COLUMN oauth_provider TEXT;
      ALTER TABLE accounts ADD COLUMN oauth_client_id TEXT;
      ALTER TABLE accounts ADD COLUMN oauth_client_secret TEXT;
    `,
  },
  {
    version: 16,
    description: "Optional IMAP/SMTP username override",
    sql: `ALTER TABLE accounts ADD COLUMN imap_username TEXT;`,
  },
  {
    version: 17,
    description: "Offline mode: pending operations queue and local drafts",
    sql: `
      CREATE TABLE IF NOT EXISTS pending_operations (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        operation_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        params TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        retry_count INTEGER DEFAULT 0,
        max_retries INTEGER DEFAULT 10,
        next_retry_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        error_message TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pending_ops_status ON pending_operations(status, next_retry_at);
      CREATE INDEX IF NOT EXISTS idx_pending_ops_resource ON pending_operations(account_id, resource_id);

      CREATE TABLE IF NOT EXISTS local_drafts (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        to_addresses TEXT,
        cc_addresses TEXT,
        bcc_addresses TEXT,
        subject TEXT,
        body_html TEXT,
        reply_to_message_id TEXT,
        thread_id TEXT,
        from_email TEXT,
        signature_id TEXT,
        remote_draft_id TEXT,
        attachments TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        sync_status TEXT DEFAULT 'pending'
      );
    `,
  },
  {
    version: 18,
    description: "AI auto-drafts writing style profiles and task manager",
    sql: `
      -- Writing style profiles for AI auto-drafts
      CREATE TABLE IF NOT EXISTS writing_style_profiles (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        profile_text TEXT NOT NULL,
        sample_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id)
      );

      -- Tasks
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        title TEXT NOT NULL,
        description TEXT,
        priority TEXT DEFAULT 'none',
        is_completed INTEGER DEFAULT 0,
        completed_at INTEGER,
        due_date INTEGER,
        parent_id TEXT,
        thread_id TEXT,
        thread_account_id TEXT,
        sort_order INTEGER DEFAULT 0,
        recurrence_rule TEXT,
        next_recurrence_at INTEGER,
        tags_json TEXT DEFAULT '[]',
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (parent_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_account ON tasks(account_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_completed_due ON tasks(is_completed, due_date);
      CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_thread ON tasks(thread_account_id, thread_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
      CREATE INDEX IF NOT EXISTS idx_tasks_sort ON tasks(sort_order);

      -- Task tags
      CREATE TABLE IF NOT EXISTS task_tags (
        tag TEXT NOT NULL,
        account_id TEXT,
        color TEXT,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (tag, account_id)
      );

      -- Default settings for auto-drafts
      INSERT OR IGNORE INTO settings (key, value) VALUES
        ('ai_auto_draft_enabled', 'true'),
        ('ai_writing_style_enabled', 'true');
    `,
  },
  {
    version: 19,
    description: "CalDAV calendar integration",
    sql: `
      -- Multi-calendar support
      CREATE TABLE IF NOT EXISTS calendars (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        provider TEXT NOT NULL DEFAULT 'google',
        remote_id TEXT NOT NULL,
        display_name TEXT,
        color TEXT,
        is_primary INTEGER DEFAULT 0,
        is_visible INTEGER DEFAULT 1,
        sync_token TEXT,
        ctag TEXT,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        UNIQUE(account_id, remote_id)
      );
      CREATE INDEX IF NOT EXISTS idx_calendars_account ON calendars(account_id);

      -- Extend calendar_events with multi-calendar and CalDAV fields
      ALTER TABLE calendar_events ADD COLUMN calendar_id TEXT REFERENCES calendars(id) ON DELETE CASCADE;
      ALTER TABLE calendar_events ADD COLUMN remote_event_id TEXT;
      ALTER TABLE calendar_events ADD COLUMN etag TEXT;
      ALTER TABLE calendar_events ADD COLUMN ical_data TEXT;
      ALTER TABLE calendar_events ADD COLUMN uid TEXT;

      CREATE INDEX IF NOT EXISTS idx_cal_events_calendar ON calendar_events(calendar_id);

      -- CalDAV fields on accounts
      ALTER TABLE accounts ADD COLUMN caldav_url TEXT;
      ALTER TABLE accounts ADD COLUMN caldav_username TEXT;
      ALTER TABLE accounts ADD COLUMN caldav_password TEXT;
      ALTER TABLE accounts ADD COLUMN caldav_principal_url TEXT;
      ALTER TABLE accounts ADD COLUMN caldav_home_url TEXT;
      ALTER TABLE accounts ADD COLUMN calendar_provider TEXT;
    `,
  },
  {
    version: 20,
    description: "Fix IMAP attachment part IDs and trigger resync",
    sql: `
      -- Delete IMAP attachment records that have wrong sequential part IDs.
      -- They will be re-created with correct MIME section paths on next sync.
      DELETE FROM attachments
        WHERE account_id IN (SELECT id FROM accounts WHERE provider = 'imap');

      -- Reset IMAP folder sync state so delta sync re-fetches all messages,
      -- which will re-store attachments with correct part IDs.
      DELETE FROM folder_sync_state
        WHERE account_id IN (SELECT id FROM accounts WHERE provider = 'imap');
    `,
  },
  {
    version: 21,
    description: "Force IMAP full resync for corrected attachment part IDs",
    sql: `
      -- Clear history_id so syncManager routes IMAP accounts through
      -- imapInitialSync (which stores attachments per-message) instead of
      -- the delta path that may skip already-known UIDs.
      UPDATE accounts SET history_id = NULL
        WHERE provider = 'imap';

      -- Ensure folder sync state is clear (may have been partially
      -- repopulated if v20 migration's sync failed due to DB lock).
      DELETE FROM folder_sync_state
        WHERE account_id IN (SELECT id FROM accounts WHERE provider = 'imap');

      -- Ensure stale attachment records are gone.
      DELETE FROM attachments
        WHERE account_id IN (SELECT id FROM accounts WHERE provider = 'imap');
    `,
  },
  {
    version: 22,
    description: "Add smart label rules table for AI-powered auto-labeling",
    sql: `
      CREATE TABLE smart_label_rules (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        label_id TEXT NOT NULL,
        ai_description TEXT NOT NULL,
        criteria_json TEXT,
        is_enabled INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (unixepoch())
      );
      CREATE INDEX idx_smart_label_rules_account ON smart_label_rules(account_id);
    `,
  },
  {
    version: 23,
    description: "Accept self-signed certificates for IMAP/SMTP",
    sql: `ALTER TABLE accounts ADD COLUMN accept_invalid_certs INTEGER DEFAULT 0;`,
  },
  {
    version: 24,
    description: "Add thread_notes table for per-email private notes",
    sql: `
      CREATE TABLE IF NOT EXISTS thread_notes (
        account_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        note TEXT NOT NULL,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (account_id, thread_id),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_thread_notes_account ON thread_notes(account_id);
    `,
  },
  {
    version: 25,
    description: "Add message_notes table for per-message notes inside grouped threads",
    sql: `
      CREATE TABLE IF NOT EXISTS message_notes (
        account_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        note TEXT NOT NULL,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (account_id, message_id),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_message_notes_thread ON message_notes(account_id, thread_id);
    `,
  },
  {
    version: 26,
    description: "Add suppressed_imap_uids table to prevent re-downloading deduplicated folder copies",
    sql: `
      CREATE TABLE IF NOT EXISTS suppressed_imap_uids (
        account_id TEXT NOT NULL,
        imap_folder TEXT NOT NULL,
        imap_uid INTEGER NOT NULL,
        keeper_thread_id TEXT,
        rfc_message_id TEXT,
        message_date INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        PRIMARY KEY (account_id, imap_folder, imap_uid),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_suppressed_imap_uids_folder
        ON suppressed_imap_uids(account_id, imap_folder);
    `,
  },
];

/**
 * Split a SQL string into individual statements, correctly handling
 * BEGIN...END blocks (e.g. inside CREATE TRIGGER) that contain semicolons.
 */
function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let depth = 0;
  const upper = sql.toUpperCase();

  for (let i = 0; i < sql.length; i++) {
    // Check for BEGIN keyword at word boundary
    if (
      upper.startsWith("BEGIN", i) &&
      (i === 0 || /\W/.test(sql[i - 1]!)) &&
      (i + 5 >= sql.length || /\W/.test(sql[i + 5]!))
    ) {
      depth++;
    }

    // Check for END keyword at word boundary
    if (
      upper.startsWith("END", i) &&
      (i === 0 || /\W/.test(sql[i - 1]!)) &&
      (i + 3 >= sql.length || /\W/.test(sql[i + 3]!)) &&
      depth > 0
    ) {
      depth--;
    }

    if (sql[i] === ";" && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) statements.push(trimmed);
      current = "";
    } else {
      current += sql[i];
    }
  }

  const trimmed = current.trim();
  if (trimmed.length > 0) statements.push(trimmed);

  return statements;
}

async function repairScopedMessagesForAccount(
  db: Awaited<ReturnType<typeof getDb>>,
  accountId: string,
  scopeLabel: "TRASH" | "SPAM" | "DRAFT",
  suffix: ":trash" | ":spam" | ":draft",
  folderPaths: string[],
): Promise<void> {
  if (folderPaths.length === 0) return;

  const folderPlaceholders = folderPaths.map((_, i) => `$${i + 2}`).join(", ");
  const candidateThreads = await db.select<{ thread_id: string }[]>(
    `SELECT DISTINCT thread_id
     FROM messages
     WHERE account_id = $1
       AND imap_folder IN (${folderPlaceholders})
       AND thread_id NOT LIKE '%:trash'
       AND thread_id NOT LIKE '%:spam'
       AND thread_id NOT LIKE '%:draft'`,
    [accountId, ...folderPaths],
  );

  const folderSet = new Set(folderPaths);

  for (const { thread_id: oldThreadId } of candidateThreads) {
    const msgs = await db.select<
      {
        id: string;
        subject: string | null;
        snippet: string | null;
        date: number;
        is_read: number;
        is_starred: number;
        imap_folder: string | null;
      }[]
    >(
      `SELECT id, subject, snippet, date, is_read, is_starred, imap_folder
       FROM messages
       WHERE account_id = $1 AND thread_id = $2
       ORDER BY date ASC`,
      [accountId, oldThreadId],
    );

    if (msgs.length === 0) continue;

    const scopedMsgs = msgs.filter((m) => m.imap_folder !== null && folderSet.has(m.imap_folder));
    const remainingMsgs = msgs.filter((m) => m.imap_folder === null || !folderSet.has(m.imap_folder));
    if (scopedMsgs.length === 0) continue;

    const baseId = oldThreadId.replace(/:(trash|spam|draft)$/, "");
    const scopedThreadId = `${baseId}${suffix}`;
    const firstScoped = scopedMsgs[0]!;
    const lastScoped = scopedMsgs[scopedMsgs.length - 1]!;
    const scopedRead = scopedMsgs.every((m) => m.is_read === 1) ? 1 : 0;
    const scopedStarred = scopedMsgs.some((m) => m.is_starred === 1) ? 1 : 0;

    // 1. Ensure destination scoped thread exists BEFORE moving messages (FK constraint)
    await db.execute(
      `INSERT OR IGNORE INTO threads
         (id, account_id, subject, snippet, last_message_at, message_count, is_read, is_starred, is_important, has_attachments)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0)`,
      [
        scopedThreadId,
        accountId,
        firstScoped.subject,
        lastScoped.snippet,
        lastScoped.date,
        scopedMsgs.length,
        scopedRead,
        scopedStarred,
      ],
    );

    // 2. Re-assign scoped messages to the scoped thread
    const scopedMsgPlaceholders = scopedMsgs.map((_, i) => `$${i + 3}`).join(", ");
    await db.execute(
      `UPDATE messages
       SET thread_id = $1
       WHERE account_id = $2 AND id IN (${scopedMsgPlaceholders})`,
      [scopedThreadId, accountId, ...scopedMsgs.map((m) => m.id)],
    );

    // 3. Recompute destination scoped thread aggregate stats (including previously moved msgs)
    const destMsgs = await db.select<
      { id: string; subject: string | null; snippet: string | null; date: number; is_read: number; is_starred: number }[]
    >(
      `SELECT id, subject, snippet, date, is_read, is_starred
       FROM messages
       WHERE account_id = $1 AND thread_id = $2
       ORDER BY date ASC`,
      [accountId, scopedThreadId],
    );
    if (destMsgs.length > 0) {
      const destFirst = destMsgs[0]!;
      const destLast = destMsgs[destMsgs.length - 1]!;
      const destRead = destMsgs.every((m) => m.is_read === 1) ? 1 : 0;
      const destStarred = destMsgs.some((m) => m.is_starred === 1) ? 1 : 0;

      await db.execute(
        `UPDATE threads
         SET subject = $1, snippet = $2, last_message_at = $3, message_count = $4,
             is_read = $5, is_starred = $6,
             has_attachments = CASE WHEN EXISTS (
               SELECT 1 FROM attachments a
               INNER JOIN messages m ON m.account_id = a.account_id AND m.id = a.message_id
               WHERE m.account_id = $7 AND m.thread_id = $8 AND a.is_inline = 0
             ) THEN 1 ELSE 0 END
         WHERE account_id = $7 AND id = $8`,
        [
          destFirst.subject,
          destLast.snippet,
          destLast.date,
          destMsgs.length,
          destRead,
          destStarred,
          accountId,
          scopedThreadId,
        ],
      );

      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
        [accountId, scopedThreadId],
      );
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        [accountId, scopedThreadId, scopeLabel],
      );
      if (destRead === 0) {
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'UNREAD')",
          [accountId, scopedThreadId],
        );
      }
      if (destStarred === 1) {
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'STARRED')",
          [accountId, scopedThreadId],
        );
      }
    }

    // 4. Clean up or recompute the original active thread
    await db.execute(
      "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
      [accountId, oldThreadId, scopeLabel],
    );

    if (remainingMsgs.length === 0) {
      await db.execute(
        "DELETE FROM threads WHERE account_id = $1 AND id = $2",
        [accountId, oldThreadId],
      );
    } else {
      const remFirst = remainingMsgs[0]!;
      const remLast = remainingMsgs[remainingMsgs.length - 1]!;
      const remRead = remainingMsgs.every((m) => m.is_read === 1) ? 1 : 0;
      const remStarred = remainingMsgs.some((m) => m.is_starred === 1) ? 1 : 0;

      await db.execute(
        `UPDATE threads
         SET subject = $1, snippet = $2, last_message_at = $3, message_count = $4,
             is_read = $5, is_starred = $6,
             has_attachments = CASE WHEN EXISTS (
               SELECT 1 FROM attachments a
               INNER JOIN messages m ON m.account_id = a.account_id AND m.id = a.message_id
               WHERE m.account_id = $7 AND m.thread_id = $8 AND a.is_inline = 0
             ) THEN 1 ELSE 0 END
         WHERE account_id = $7 AND id = $8`,
        [
          remFirst.subject,
          remLast.snippet,
          remLast.date,
          remainingMsgs.length,
          remRead,
          remStarred,
          accountId,
          oldThreadId,
        ],
      );

      if (remRead === 1) {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'UNREAD'",
          [accountId, oldThreadId],
        );
      }
    }
  }
}

export async function runMigrations(): Promise<void> {
  const db = await getDb();

  // Ensure migrations table exists
  await db.execute(`
    CREATE TABLE IF NOT EXISTS _migrations (
      version INTEGER PRIMARY KEY,
      description TEXT,
      applied_at INTEGER DEFAULT (unixepoch())
    )
  `);

  // Get already-applied versions
  const applied = await db.select<{ version: number }[]>(
    "SELECT version FROM _migrations ORDER BY version",
  );
  const appliedVersions = new Set(applied.map((r) => r.version));

  // Repair: if migration 18 is marked applied but tasks table is missing,
  // remove the stale record so it re-runs
  if (appliedVersions.has(18)) {
    const tables = await db.select<{ name: string }[]>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='tasks'",
    );
    if (tables.length === 0) {
      console.warn("Migration v18 marked applied but tasks table missing — re-running");
      await db.execute("DELETE FROM _migrations WHERE version = 18");
      appliedVersions.delete(18);
    }
  }

  // Run pending migrations
  for (const migration of MIGRATIONS) {
    if (appliedVersions.has(migration.version)) continue;

    console.log(
      `Running migration v${migration.version}: ${migration.description}`,
    );

    // Split SQL into individual statements, respecting BEGIN...END blocks
    const statements = splitStatements(migration.sql);

    // Execute statements sequentially (no cross-IPC BEGIN/COMMIT across tauri-plugin-sql pool)
    for (const statement of statements) {
      try {
        await db.execute(statement);
      } catch (err) {
        // Tolerate "duplicate column" errors from ALTER TABLE ADD COLUMN
        // in case a migration was partially applied previously
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("duplicate column")) {
          console.warn(`Skipping duplicate column in v${migration.version}: ${msg}`);
        } else {
          throw err;
        }
      }
    }

    await db.execute(
      "INSERT OR IGNORE INTO _migrations (version, description) VALUES ($1, $2)",
      [migration.version, migration.description],
    );
  }

  console.log("All migrations applied.");
}

/**
 * Run one-time IMAP data repairs and placeholder cleanup asynchronously after startup UI is visible.
 * Avoids blocking the splashscreen with multi-thousand-row SQLite scans on launch.
 */
export async function runStartupMaintenance(): Promise<void> {
  const db = await getDb();

  // Fetch all one-time repair flags in a single query
  const repairKeys = [
    "imap_attachment_repair_v1",
    "imap_orphan_thread_repair_v1",
    "imap_trash_spam_thread_repair_v1",
    "imap_draft_and_sent_repair_v1",
    "threads_distinct_count_repair_v1",
    "drop_legacy_null_uid_idx_v1",
    "perf_indexes_imap_att_v1",
  ];
  const placeholders = repairKeys.map((_, i) => `$${i + 1}`).join(", ");
  const flagRows = await db.select<{ key: string }[]>(
    `SELECT key FROM settings WHERE key IN (${placeholders})`,
    repairKeys,
  );
  const doneFlags = new Set(flagRows.map((r) => r.key));
  let mutatedThreads = false;

  // One-time repair: force IMAP attachment resync with corrected Rust binary.
  if (!doneFlags.has("imap_attachment_repair_v1")) {
    const imapAccounts = await db.select<{ id: string }[]>(
      "SELECT id FROM accounts WHERE provider = 'imap'",
    );
    if (imapAccounts.length > 0) {
      console.log("[repair] Forcing IMAP attachment resync with corrected part IDs...");
      await db.execute(
        "DELETE FROM attachments WHERE account_id IN (SELECT id FROM accounts WHERE provider = 'imap')",
      );
      await db.execute(
        "DELETE FROM folder_sync_state WHERE account_id IN (SELECT id FROM accounts WHERE provider = 'imap')",
      );
      await db.execute(
        "UPDATE accounts SET history_id = NULL WHERE provider = 'imap'",
      );
    }
    await db.execute(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('imap_attachment_repair_v1', '1')",
    );
  }

  // One-time repair: remove orphan IMAP threads (0 messages, rendered as "Unknown")
  // and trigger a clean resync for affected accounts so missing recent messages are fetched.
  if (!doneFlags.has("imap_orphan_thread_repair_v1")) {
    const affectedAccounts = await db.select<{ account_id: string }[]>(
      `SELECT DISTINCT t.account_id
       FROM threads t
       INNER JOIN accounts a ON a.id = t.account_id
       WHERE a.provider = 'imap'
         AND NOT EXISTS (
           SELECT 1 FROM messages m
           WHERE m.account_id = t.account_id AND m.thread_id = t.id
         )`,
    );
    if (affectedAccounts.length > 0) {
      console.log(`[repair] Cleaning orphan threads and forcing resync for ${affectedAccounts.length} IMAP account(s)...`);
      for (const { account_id } of affectedAccounts) {
        await db.execute(
          `DELETE FROM threads
           WHERE account_id = $1
             AND NOT EXISTS (
               SELECT 1 FROM messages m
               WHERE m.account_id = $1 AND m.thread_id = threads.id
             )`,
          [account_id],
        );
        await db.execute(
          "DELETE FROM folder_sync_state WHERE account_id = $1",
          [account_id],
        );
        await db.execute(
          "UPDATE accounts SET history_id = NULL WHERE id = $1",
          [account_id],
        );
      }
      mutatedThreads = true;
    }
    await db.execute(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('imap_orphan_thread_repair_v1', '1')",
    );
  }

  // One-time repair: isolate TRASH (Deleted Items) and SPAM (Junk Email) messages
  if (!doneFlags.has("imap_trash_spam_thread_repair_v1")) {
    const imapAccounts = await db.select<{ id: string }[]>(
      "SELECT id FROM accounts WHERE provider = 'imap'",
    );
    for (const { id: accountId } of imapAccounts) {
      const trashRows = await db.select<{ imap_folder_path: string }[]>(
        `SELECT DISTINCT imap_folder_path FROM labels
         WHERE account_id = $1 AND imap_folder_path IS NOT NULL
           AND (id = 'TRASH' OR imap_special_use = '\\Trash')`,
        [accountId],
      );
      const spamRows = await db.select<{ imap_folder_path: string }[]>(
        `SELECT DISTINCT imap_folder_path FROM labels
         WHERE account_id = $1 AND imap_folder_path IS NOT NULL
           AND (id = 'SPAM' OR imap_special_use = '\\Junk')`,
        [accountId],
      );

      const trashFolders = trashRows.map((r) => r.imap_folder_path);
      const spamFolders = spamRows.map((r) => r.imap_folder_path);

      if (trashFolders.length > 0 || spamFolders.length > 0) {
        console.log(`[repair] Isolating TRASH/SPAM threads for IMAP account ${accountId}...`);
        await repairScopedMessagesForAccount(db, accountId, "TRASH", ":trash", trashFolders);
        await repairScopedMessagesForAccount(db, accountId, "SPAM", ":spam", spamFolders);

        await db.execute(
          `DELETE FROM thread_labels
           WHERE account_id = $1
             AND label_id IN ('TRASH', 'SPAM')
             AND thread_id NOT LIKE '%:trash'
             AND thread_id NOT LIKE '%:spam'`,
          [accountId],
        );
        mutatedThreads = true;
      }
    }
    await db.execute(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('imap_trash_spam_thread_repair_v1', '1')",
    );
  }

  // One-time repair: isolate DRAFT messages into :draft threads & restore missing labels
  if (!doneFlags.has("imap_draft_and_sent_repair_v1")) {
    const imapAccounts = await db.select<{ id: string }[]>(
      "SELECT id FROM accounts WHERE provider = 'imap'",
    );
    for (const { id: accountId } of imapAccounts) {
      const draftRows = await db.select<{ imap_folder_path: string }[]>(
        `SELECT DISTINCT imap_folder_path FROM labels
         WHERE account_id = $1 AND imap_folder_path IS NOT NULL
           AND (id = 'DRAFT' OR imap_special_use = '\\Drafts')`,
        [accountId],
      );
      const draftFolders = draftRows.map((r) => r.imap_folder_path);

      console.log(`[repair] Isolating DRAFT threads & restoring SENT labels for IMAP account ${accountId}...`);
      await repairScopedMessagesForAccount(db, accountId, "DRAFT", ":draft", draftFolders);

      await db.execute(
        `DELETE FROM thread_labels
         WHERE account_id = $1
           AND label_id = 'DRAFT'
           AND thread_id NOT LIKE '%:draft'`,
        [accountId],
      );

      await db.execute(
        `INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id)
         SELECT DISTINCT m.account_id, m.thread_id, l.id
         FROM messages m
         INNER JOIN labels l ON l.account_id = m.account_id AND l.imap_folder_path = m.imap_folder
         WHERE m.account_id = $1
           AND m.thread_id NOT LIKE '%:trash'
           AND m.thread_id NOT LIKE '%:spam'
           AND m.thread_id NOT LIKE '%:draft'
           AND l.id NOT IN ('TRASH', 'SPAM', 'DRAFT')`,
        [accountId],
      );

      const mismatchedThreads = await db.select<{ id: string }[]>(
        `SELECT t.id FROM threads t
         WHERE t.account_id = $1
           AND t.message_count != (
             SELECT COUNT(*) FROM messages m
             WHERE m.account_id = t.account_id AND m.thread_id = t.id
           )`,
        [accountId],
      );
      for (const { id: tid } of mismatchedThreads) {
        await db.execute(
          `UPDATE threads
           SET message_count = (SELECT COUNT(*) FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2),
               last_message_at = COALESCE((SELECT MAX(m.date) FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2), last_message_at),
               snippet = COALESCE((SELECT m.snippet FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2 ORDER BY m.date DESC LIMIT 1), snippet),
               is_read = CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2 AND m.is_read = 0) THEN 0 ELSE 1 END,
               is_starred = CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2 AND m.is_starred = 1) THEN 1 ELSE 0 END
           WHERE account_id = $1 AND id = $2`,
          [accountId, tid],
        );
      }
      mutatedThreads = true;
    }
    await db.execute(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('imap_draft_and_sent_repair_v1', '1')",
    );
  }

  // Drop old broad index that included all Gmail rows (imap_uid IS NULL) and create
  // a narrow partial index covering ONLY local IMAP placeholders.
  if (!doneFlags.has("drop_legacy_null_uid_idx_v1")) {
    await db.execute("DROP INDEX IF EXISTS idx_messages_null_uid");
    await db.execute(
      "CREATE INDEX IF NOT EXISTS idx_messages_imap_placeholder ON messages(account_id, thread_id) WHERE imap_uid IS NULL AND (id LIKE 'imap-sent-%' OR imap_folder IS NOT NULL)",
    );
    await db.execute(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('drop_legacy_null_uid_idx_v1', '1')",
    );
  }

  // Add covering partial indexes for IMAP folder flag reconciliation and uncached attachment lookup
  if (!doneFlags.has("perf_indexes_imap_att_v1")) {
    await db.execute(
      "CREATE INDEX IF NOT EXISTS idx_messages_folder_date ON messages(account_id, imap_folder, date DESC) WHERE imap_uid IS NOT NULL",
    );
    await db.execute(
      "CREATE INDEX IF NOT EXISTS idx_attachments_account_cached ON attachments(account_id, cached_at, size) WHERE cached_at IS NULL",
    );
    await db.execute(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('perf_indexes_imap_att_v1', '1')",
    );
  }

  // Fast check via narrow partial index (0ms when no local IMAP placeholders exist; never matches Gmail rows)
  const hasPlaceholders = await db.select<{ id: string }[]>(
    "SELECT id FROM messages WHERE imap_uid IS NULL AND (id LIKE 'imap-sent-%' OR imap_folder IS NOT NULL) LIMIT 1",
  );
  let ranPlaceholderCleanup = false;
  if (hasPlaceholders.length > 0) {
    ranPlaceholderCleanup = true;
    await db.execute(
      `DELETE FROM messages
       WHERE imap_uid IS NULL
         AND (id LIKE 'imap-sent-%' OR imap_folder IS NOT NULL)
         AND message_id_header IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM messages srv
           WHERE srv.account_id = messages.account_id
             AND srv.imap_uid IS NOT NULL
             AND srv.message_id_header IS NOT NULL
             AND LOWER(REPLACE(REPLACE(TRIM(srv.message_id_header), '<', ''), '>', '')) =
                 LOWER(REPLACE(REPLACE(TRIM(messages.message_id_header), '<', ''), '>', ''))
         )`,
    );

    await db.execute(
      `DELETE FROM messages
       WHERE imap_uid IS NULL
         AND id LIKE 'imap-sent-%'
         AND EXISTS (
           SELECT 1 FROM messages srv
           WHERE srv.account_id = messages.account_id
             AND srv.thread_id = messages.thread_id
             AND srv.imap_uid IS NOT NULL
             AND LOWER(COALESCE(srv.from_address, '')) = LOWER(COALESCE(messages.from_address, ''))
             AND ABS(srv.date - messages.date) <= 180000
         )`,
    );
    mutatedThreads = true;
  }

  // One-time repair (or after placeholder cleanup): clean orphan empty threads and
  // reconcile cached threads.message_count.
  if (ranPlaceholderCleanup || !doneFlags.has("threads_distinct_count_repair_v1")) {
    await db.execute(
      `DELETE FROM threads
       WHERE NOT EXISTS (
         SELECT 1 FROM messages m
         WHERE m.account_id = threads.account_id AND m.thread_id = threads.id
       )`,
    );

    await db.execute(
      `UPDATE threads
       SET message_count = (
         SELECT COUNT(DISTINCT COALESCE(NULLIF(LOWER(REPLACE(REPLACE(TRIM(m.message_id_header), '<', ''), '>', '')), ''), m.id))
         FROM messages m
         WHERE m.account_id = threads.account_id AND m.thread_id = threads.id
       )
       WHERE message_count != (
         SELECT COUNT(DISTINCT COALESCE(NULLIF(LOWER(REPLACE(REPLACE(TRIM(m.message_id_header), '<', ''), '>', '')), ''), m.id))
         FROM messages m
         WHERE m.account_id = threads.account_id AND m.thread_id = threads.id
       )`,
    );

    if (!doneFlags.has("threads_distinct_count_repair_v1")) {
      await db.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('threads_distinct_count_repair_v1', '1')",
      );
    }
    mutatedThreads = true;
  }

  if (mutatedThreads && typeof window !== "undefined") {
    window.dispatchEvent(new Event("velo-sync-done"));
    window.dispatchEvent(new Event("velo-counts-changed"));
  }
}
