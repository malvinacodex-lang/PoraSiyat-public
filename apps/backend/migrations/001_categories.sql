CREATE TABLE categories (
  id smallint PRIMARY KEY CHECK (id > 0),
  name text NOT NULL UNIQUE CHECK (name <> '' AND name = btrim(name)),
  display_order smallint NOT NULL UNIQUE CHECK (display_order > 0),
  CHECK ((id BETWEEN 1 AND 3 AND display_order = id)
      OR (id > 3 AND display_order > 3))
);

INSERT INTO categories (id, name, display_order) VALUES
  (1, 'Горящая встреча', 1),
  (2, 'Наши тематические вечеринки', 2),
  (3, 'Четверговая встреча', 3),
  (4, 'Кино', 4),
  (5, 'Театр/выставка', 5),
  (6, 'Ресторан', 6),
  (7, 'Кальян', 7),
  (8, 'Клуб/бар', 8),
  (9, 'Мастер-класс', 9),
  (10, 'Просто погулять', 10),
  (11, 'Караоке', 11),
  (12, 'Квиз', 12),
  (13, 'Концерт', 13),
  (14, 'Далёкие поездки', 14),
  (15, 'Активность вне списка', 15);

CREATE FUNCTION protect_initial_categories() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'Categories cannot be truncated';
  END IF;
  IF TG_OP = 'DELETE' OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Pinned category cannot be removed or reassigned';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER protect_pinned_categories
BEFORE UPDATE OR DELETE ON categories
FOR EACH ROW WHEN (OLD.id BETWEEN 1 AND 3)
EXECUTE FUNCTION protect_initial_categories();

CREATE TRIGGER prevent_category_truncate
BEFORE TRUNCATE ON categories
FOR EACH STATEMENT EXECUTE FUNCTION protect_initial_categories();
