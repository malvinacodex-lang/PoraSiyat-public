CREATE TABLE auth_sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  telegram_user_id bigint NOT NULL CHECK (telegram_user_id BETWEEN 1 AND 4503599627370495),
  init_data_hash text NOT NULL UNIQUE CHECK (init_data_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at timestamptz CHECK (revoked_at >= created_at)
);

CREATE INDEX auth_sessions_expiry_idx ON auth_sessions (expires_at);
