import { createHash, createHmac, randomBytes } from "node:crypto";
import type pg from "pg";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export const newSessionToken = () => randomBytes(32).toString("base64url");
export function retryableSessionToken(secret: string, fingerprint: string, attempt: string) {
  return createHmac("sha256", secret).update(`pora-session-v1:${fingerprint}:${attempt}`).digest("base64url");
}

export interface Sessions {
  create(token: string, userId: number, fingerprint: string, ttl: number): Promise<boolean>;
  find(token: string): Promise<{ userId: number; fingerprint: string } | null>;
  revoke(token: string): Promise<void>;
}

export function postgresSessions(pool: pg.Pool): Sessions {
  return {
    async create(token, userId, fingerprint, ttl) {
      const result = await pool.query(
        `INSERT INTO auth_sessions (token_hash, telegram_user_id, init_data_hash, expires_at)
         VALUES ($1, $2, $3, now() + $4::integer * interval '1 second')
         ON CONFLICT (init_data_hash) DO NOTHING`,
        [digest(token), userId, fingerprint, ttl],
      );
      return result.rowCount === 1;
    },
    async find(token) {
      const result = await pool.query<{ telegram_user_id: string; init_data_hash: string }>(
        "SELECT telegram_user_id, init_data_hash FROM auth_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()",
        [digest(token)],
      );
      const row = result.rows[0];
      return row ? { userId: Number(row.telegram_user_id), fingerprint: row.init_data_hash } : null;
    },
    async revoke(token) {
      await pool.query("UPDATE auth_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [digest(token)]);
    },
  };
}
