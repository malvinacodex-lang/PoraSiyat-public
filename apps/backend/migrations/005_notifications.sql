CREATE TABLE notification_access (
  telegram_id bigint PRIMARY KEY CHECK (telegram_id BETWEEN 1 AND 4503599627370495),
  allowed boolean NOT NULL,
  observed_at timestamptz NOT NULL
);

CREATE TABLE notification_jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES catalog_events(id) ON DELETE CASCADE,
  recipient_id bigint NOT NULL REFERENCES catalog_profiles(telegram_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('party','preview','party_date','urgent','remind24','remind2','changed','cancelled')),
  dedupe text NOT NULL,
  due_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','checking','sending','sent','skipped','failed','uncertain','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
  touched_at timestamptz NOT NULL DEFAULT now(),
  outcome text,
  result_id bigint,
  retry_until timestamptz,
  UNIQUE (event_id, recipient_id, kind, dedupe)
);
CREATE INDEX notification_jobs_pending ON notification_jobs (greatest(due_at,available_at), id) WHERE status='pending';
CREATE INDEX notification_jobs_chat_recent ON notification_jobs (recipient_id,touched_at) WHERE status IN ('sending','sent','uncertain','failed');
CREATE INDEX notification_jobs_retry_until ON notification_jobs (retry_until) WHERE retry_until IS NOT NULL;

CREATE FUNCTION notification_schedule(event catalog_events, recipient bigint)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO notification_jobs(event_id,recipient_id,kind,dedupe,due_at,payload)
  SELECT event.id,recipient,slot.kind,extract(epoch FROM event.starts_at)::text,
    event.starts_at-slot.lead, jsonb_build_object('startsAt',event.starts_at)
  FROM (VALUES ('remind24',interval '24 hours'),('remind2',interval '2 hours')) slot(kind,lead)
  WHERE event.cancelled_at IS NULL AND recipient<>event.owner_id
    AND event.starts_at-slot.lead >= statement_timestamp()
  ON CONFLICT(event_id,recipient_id,kind,dedupe) DO UPDATE
    SET status='pending', touched_at=now(), available_at=now(), outcome=NULL
    WHERE notification_jobs.status='cancelled' AND notification_jobs.attempts<4;
$$;

CREATE FUNCTION notification_participation_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE event catalog_events;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.status=NEW.status THEN RETURN NEW; END IF;
  END IF;
  IF NEW.status='confirmed' THEN
    SELECT * INTO event FROM catalog_events WHERE id=NEW.event_id;
    PERFORM notification_schedule(event,NEW.telegram_id);
  ELSE
    UPDATE notification_jobs SET status='cancelled',touched_at=now()
    WHERE event_id=NEW.event_id AND recipient_id=NEW.telegram_id
      AND kind IN ('remind24','remind2') AND status='pending';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION notification_event_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  broadcast text;
  personal text;
  urgent_publication boolean;
  reschedule boolean := false;
  participant bigint;
  body jsonb := jsonb_build_object('title',NEW.title,'startsAt',NEW.starts_at,
    'month',to_char(NEW.planned_month,'YYYY-MM'),'venue',NEW.venue,'price',NEW.price_kopecks);
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.category_id=2 THEN
      broadcast := CASE WHEN NEW.starts_at IS NULL THEN 'preview' ELSE 'party' END;
    END IF;
    urgent_publication := NEW.urgent;
  ELSE
    IF OLD.cancelled_at IS NOT NULL THEN RETURN NEW; END IF;
    reschedule := OLD.starts_at IS DISTINCT FROM NEW.starts_at OR NEW.cancelled_at IS NOT NULL;
    IF reschedule THEN
      UPDATE notification_jobs SET status='cancelled',touched_at=now()
      WHERE event_id=NEW.id AND kind IN ('remind24','remind2') AND status='pending';
    END IF;
    IF NEW.cancelled_at IS NOT NULL THEN
      personal := 'cancelled';
    ELSE
      IF OLD.starts_at IS NULL AND NEW.starts_at IS NOT NULL AND NEW.category_id=2 THEN
        broadcast := 'party_date';
      END IF;
      urgent_publication := NEW.urgent AND NOT OLD.urgent;
      IF OLD.starts_at IS DISTINCT FROM NEW.starts_at OR OLD.venue IS DISTINCT FROM NEW.venue
        OR OLD.price_kopecks IS DISTINCT FROM NEW.price_kopecks THEN
        personal := 'changed';
        body := body || jsonb_build_object('previous',jsonb_build_object(
          'startsAt',OLD.starts_at,'venue',OLD.venue,'price',OLD.price_kopecks));
      END IF;
    END IF;
  END IF;

  INSERT INTO notification_jobs(event_id,recipient_id,kind,dedupe,payload)
  SELECT NEW.id,p.telegram_id,n.kind,n.kind,body
  FROM catalog_profiles p
  CROSS JOIN LATERAL (VALUES (broadcast,p.notify_parties),
    (CASE WHEN urgent_publication THEN 'urgent' END,p.notify_urgent)) n(kind,subscribed)
  WHERE p.telegram_id<>NEW.owner_id AND n.kind IS NOT NULL AND n.subscribed
  ON CONFLICT DO NOTHING;

  IF personal IS NOT NULL THEN
    INSERT INTO notification_jobs(event_id,recipient_id,kind,dedupe,payload)
    SELECT NEW.id,p.telegram_id,personal,NEW.version::text,body FROM catalog_participation p
    WHERE p.event_id=NEW.id AND p.status='confirmed' AND p.telegram_id<>NEW.owner_id
    ON CONFLICT DO NOTHING;
  END IF;
  IF reschedule AND NEW.cancelled_at IS NULL THEN
    FOR participant IN SELECT telegram_id FROM catalog_participation
      WHERE event_id=NEW.id AND status='confirmed' AND telegram_id<>NEW.owner_id
    LOOP
      PERFORM notification_schedule(NEW,participant);
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notification_participation
AFTER INSERT OR UPDATE OF status ON catalog_participation
FOR EACH ROW EXECUTE FUNCTION notification_participation_changed();

CREATE TRIGGER notification_event
AFTER INSERT OR UPDATE OF starts_at,venue,price_kopecks,urgent,cancelled_at ON catalog_events
FOR EACH ROW EXECUTE FUNCTION notification_event_changed();
