import { createHmac, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ApiError } from "./errors.ts";

export function verifyInitData(raw: string, token: string, now: number, maxAge: number, sessionFingerprint?: string) {
  const invalid = () => new ApiError(401, "INVALID_INIT_DATA");
  const fields = new Map<string, string>();
  for (const [key, value] of new URLSearchParams(raw)) {
    if (!/^[a-z][a-z0-9_]*$/.test(key) || fields.has(key) || /[\r\n]/.test(value)) throw invalid();
    fields.set(key, value);
  }
  const hash = fields.get("hash") ?? "";
  if (!/^[a-f0-9]{64}$/.test(hash)) throw invalid();
  fields.delete("hash");
  const checkString = [...fields.keys()].sort().map(key => `${key}=${fields.get(key)}`).join("\n");
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  const expected = createHmac("sha256", key).update(checkString).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, "hex"))) throw invalid();

  const date = fields.get("auth_date") ?? "";
  const timestamp = Number(date);
  if (!/^\d+$/.test(date) || !Number.isSafeInteger(timestamp) || timestamp > now + 30) throw invalid();
  // A verified launch can resume only the live session already bound to this exact signature.
  if (now - timestamp > maxAge && hash !== sessionFingerprint) throw new ApiError(401, "EXPIRED_INIT_DATA");
  let user: { id?: unknown; first_name?: unknown; last_name?: unknown; username?: unknown; allows_write_to_pm?: unknown } | null;
  try {
    user = JSON.parse(fields.get("user") ?? "null");
  } catch {
    throw invalid();
  }
  if (typeof user?.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0 || user.id >= 2 ** 52) throw invalid();
  const parts = [user.first_name,user.last_name].filter((value): value is string => typeof value === "string");
  const name = [...parts.join(" ").trim()].slice(0,129).join("") || "Участница";
  const username = typeof user.username === "string" && /^[A-Za-z0-9_]{1,32}$/.test(user.username) ? user.username : null;
  return {
    userId: user.id, fingerprint: hash, name, username,
    ...(typeof user.allows_write_to_pm === "boolean" && {
      writeAccess: { allowed: user.allows_write_to_pm, observedAt: new Date(timestamp * 1000) },
    }),
  };
}

export function telegramMembership(token: string, chatId: string, transport = fetch) {
  return async (userId: number) => {
    const unavailable = () => new ApiError(503, "MEMBERSHIP_UNAVAILABLE");
    let response: Response | undefined;
    // getChatMember is read-only. Repeat a network failure or upstream 5xx at most once.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await transport(`https://api.telegram.org/bot${token}/getChatMember`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, user_id: userId }),
          signal: AbortSignal.timeout(3500),
        });
        if (response.status < 500) break;
        if (attempt === 0) await response.body?.cancel();
      } catch {
        response = undefined;
      }
      if (attempt === 0) await delay(250);
    }
    try {
      if (!response?.ok) throw unavailable();
      const payload = await response.json() as { ok?: boolean; result?: { user?: { id?: number }; status?: string; is_member?: boolean } };
      const member = payload.result;
      if (payload.ok !== true || member?.user?.id !== userId) throw new Error();
      switch (member.status) {
        case "creator":
        case "administrator":
        case "member":
          return true;
        case "restricted":
          if (typeof member.is_member !== "boolean") throw new Error();
          return member.is_member;
        case "left":
        case "kicked":
          return false;
        default:
          throw new Error();
      }
    } catch {
      throw unavailable();
    }
  };
}
