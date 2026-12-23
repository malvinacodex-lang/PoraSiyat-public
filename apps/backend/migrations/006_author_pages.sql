CREATE TABLE author_pages (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  content jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(content) = 'object'),
  encrypted_card bytea
);
INSERT INTO author_pages DEFAULT VALUES;
