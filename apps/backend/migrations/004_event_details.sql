ALTER TABLE catalog_events
  DROP CONSTRAINT catalog_events_check,
  ALTER COLUMN description DROP NOT NULL,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by bigint REFERENCES catalog_profiles (telegram_id),
  ADD CONSTRAINT catalog_events_cancellation_check CHECK (
    (cancelled_at IS NULL) = (cancelled_by IS NULL)
  ),
  ADD CONSTRAINT catalog_events_schedule_check CHECK (
    (starts_at IS NULL AND planned_month IS NOT NULL AND duration_minutes IS NULL AND NOT urgent)
    OR (starts_at IS NOT NULL AND planned_month IS NULL AND price_kopecks IS NOT NULL)
  );

-- Preserve historical durations and validate only new or changed values.
CREATE FUNCTION catalog_check_duration_hours() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.duration_minutes IS NOT DISTINCT FROM OLD.duration_minutes THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.duration_minutes < 60 THEN
    RAISE check_violation USING MESSAGE = 'Event duration must be at least one hour';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER catalog_check_duration_hours
BEFORE INSERT OR UPDATE OF duration_minutes ON catalog_events
FOR EACH ROW EXECUTE FUNCTION catalog_check_duration_hours();
