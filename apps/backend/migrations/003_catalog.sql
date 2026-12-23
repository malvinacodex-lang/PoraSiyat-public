CREATE TABLE catalog_profiles (
  telegram_id bigint PRIMARY KEY CHECK (telegram_id BETWEEN 1 AND 4503599627370495),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 129),
  username text CHECK (username ~ '^[A-Za-z0-9_]{1,32}$'),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'organizer', 'admin')),
  notify_urgent boolean NOT NULL DEFAULT false,
  notify_parties boolean NOT NULL DEFAULT false
);

CREATE TABLE catalog_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id bigint NOT NULL REFERENCES catalog_profiles (telegram_id),
  category_id smallint NOT NULL REFERENCES categories (id) CHECK (category_id > 1),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 3000),
  starts_at timestamptz,
  duration_minutes integer CHECK (duration_minutes BETWEEN 1 AND 10080),
  planned_month date CHECK (extract(day FROM planned_month) = 1),
  venue text,
  format text,
  dress_code text,
  discussion_url text,
  price_kopecks integer CHECK (price_kopecks BETWEEN 0 AND 100000000),
  urgent boolean NOT NULL DEFAULT false,
  artwork boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (
    (starts_at IS NULL AND planned_month IS NOT NULL AND duration_minutes IS NULL AND NOT urgent)
    OR (starts_at IS NOT NULL AND planned_month IS NULL AND duration_minutes IS NOT NULL
      AND length(btrim(coalesce(venue,''))) > 0 AND length(btrim(coalesce(format,''))) > 0
      AND discussion_url IS NOT NULL AND price_kopecks IS NOT NULL)
  )
);
CREATE INDEX catalog_events_start_idx ON catalog_events (starts_at, id);
CREATE INDEX catalog_events_owner_idx ON catalog_events (owner_id);

CREATE TABLE catalog_participation (
  event_id uuid REFERENCES catalog_events (id),
  telegram_id bigint REFERENCES catalog_profiles (telegram_id),
  status text NOT NULL CHECK (status IN ('interested', 'confirmed', 'cancelled')),
  PRIMARY KEY (event_id, telegram_id)
);
CREATE INDEX catalog_participation_user_idx ON catalog_participation (telegram_id);
