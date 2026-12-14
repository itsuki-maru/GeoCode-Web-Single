-- 既存の利用者はパスワードで引き続きログインできる。登録済みのTOTP鍵は保持する。
ALTER TABLE user_model ADD COLUMN password_login_allowed BOOLEAN NOT NULL DEFAULT TRUE CHECK (password_login_allowed IN (0, 1));
ALTER TABLE user_model ADD COLUMN password_login_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_model ADD COLUMN totp_last_used_step INTEGER;

CREATE TABLE account_passkey (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES user_model(id) ON DELETE CASCADE,
    rp_id TEXT NOT NULL,
    credential_id BLOB NOT NULL UNIQUE CHECK (typeof(credential_id) = 'blob' AND length(credential_id) BETWEEN 1 AND 1023),
    passkey TEXT NOT NULL CHECK (json_valid(passkey)),
    label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 64),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TEXT,
    revision INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX account_passkey_owner ON account_passkey(user_id, rp_id);

-- 有効期限と試行制限の比較にはSQLiteのUTC時刻（Unix秒）を使用する。
CREATE TABLE passkey_challenge (
    id TEXT PRIMARY KEY NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('login','register','reauth')),
    user_id TEXT REFERENCES user_model(id) ON DELETE CASCADE,
    auth_version INTEGER,
    origin TEXT NOT NULL,
    binding_hash BLOB NOT NULL CHECK (typeof(binding_hash) = 'blob' AND length(binding_hash) = 32),
    action_data TEXT NOT NULL CHECK (json_valid(action_data)),
    state TEXT CHECK (state IS NULL OR json_valid(state)),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    expires_at INTEGER NOT NULL DEFAULT (unixepoch() + 180),
    CHECK ((user_id IS NOT NULL AND auth_version IS NOT NULL AND state IS NOT NULL)
        OR (purpose = 'login' AND user_id IS NULL AND auth_version IS NULL AND state IS NULL))
);
CREATE INDEX passkey_challenge_expiry ON passkey_challenge(expires_at);
CREATE INDEX passkey_challenge_owner ON passkey_challenge(user_id);

CREATE TABLE passkey_rate_limit (
    scope TEXT NOT NULL,
    subject_hash BLOB NOT NULL,
    window_started_at INTEGER NOT NULL DEFAULT (unixepoch()),
    attempt_count INTEGER NOT NULL,
    pending_count INTEGER NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
    PRIMARY KEY(scope, subject_hash)
);
CREATE INDEX passkey_rate_expiry ON passkey_rate_limit(window_started_at);

CREATE TABLE auth_attempt_reservation (
    id TEXT PRIMARY KEY NOT NULL,
    scope TEXT NOT NULL,
    subject_hash BLOB NOT NULL,
    window_started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (scope, subject_hash)
        REFERENCES passkey_rate_limit (scope, subject_hash) ON DELETE CASCADE
);
CREATE INDEX auth_attempt_owner ON auth_attempt_reservation (scope, subject_hash);
CREATE INDEX auth_attempt_expiry ON auth_attempt_reservation (expires_at);
