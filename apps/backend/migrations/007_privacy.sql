CREATE TABLE privacy_consents (
  telegram_id bigint NOT NULL CHECK (telegram_id BETWEEN 1 AND 4503599627370495),
  document_version text NOT NULL CHECK (document_version ~ '^[A-Za-z0-9._-]{1,64}$'),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  PRIMARY KEY (telegram_id, document_version)
);
