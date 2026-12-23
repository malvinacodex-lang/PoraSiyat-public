import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";

export async function privacyService(pool: pg.Pool, directory: string) {
  const [version, policy, consent] = await Promise.all(["version", "policy.txt", "consent.txt"].map(async name => {
    try { return (await readFile(join(directory, name), "utf8")).trim(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }));
  const ready = Boolean(version && /^[\w.-]{1,64}$/.test(version) && policy && consent);
  async function status(id: number) {
    if (!ready) return "unavailable";
    const result = await pool.query<{ active: boolean; withdrawn: boolean }>(
      `SELECT coalesce(bool_or(document_version=$2 AND withdrawn_at IS NULL), false) AS active,
              coalesce(bool_or(withdrawn_at IS NOT NULL), false) AS withdrawn
         FROM privacy_consents WHERE telegram_id=$1`, [id, version]);
    const row = result.rows[0];
    if (!row) throw new Error("Не получен результат проверки согласия");
    if (row.withdrawn) return "withdrawn";
    return row.active ? "active" : "required";
  }
  return {
    ready, version, policy, consent, status,
    async permitted(id: number) {
      if (!ready) return false;
      const result = await pool.query(
        "SELECT 1 FROM privacy_consents WHERE telegram_id=$1 AND document_version=$2 AND withdrawn_at IS NULL", [id, version]);
      return result.rowCount === 1;
    },
    async accept(id: number) {
      if (!ready) return false;
      const result = await pool.query(
        `INSERT INTO privacy_consents(telegram_id, document_version)
         SELECT $1,$2 WHERE NOT EXISTS(SELECT 1 FROM privacy_consents WHERE telegram_id=$1 AND withdrawn_at IS NOT NULL)
         ON CONFLICT(telegram_id, document_version) DO UPDATE SET accepted_at=privacy_consents.accepted_at
         WHERE privacy_consents.withdrawn_at IS NULL`, [id, version]);
      return result.rowCount === 1;
    },
    async withdraw(id: number) {
      await pool.query(
        `WITH blocked AS (
           UPDATE privacy_consents SET withdrawn_at=coalesce(withdrawn_at,now())
           WHERE telegram_id=$1 RETURNING telegram_id
         ) UPDATE auth_sessions SET revoked_at=now() WHERE telegram_user_id IN (SELECT telegram_id FROM blocked)`, [id]);
    },
  };
}
export type PrivacyService = Awaited<ReturnType<typeof privacyService>>;
