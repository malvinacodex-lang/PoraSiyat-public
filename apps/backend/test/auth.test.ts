import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { ApiError } from "../src/errors.ts";
import { createServer } from "../src/server.ts";
import type { PrivacyService } from "../src/privacy.ts";
import type { Sessions } from "../src/sessions.ts";
import { telegramMembership, verifyInitData } from "../src/telegram.ts";

const token = "123456:example_token_only_for_tests";
const origin = "https://example.test";
const now = Math.floor(Date.now() / 1000);

function signedInput(date: number, userId = 42, launchParams: Record<string, string> = {}) {
  const values = { ...launchParams, user: JSON.stringify({ id: userId, first_name: "Тест" }), auth_date: String(date), signature: "signed-field" };
  const joined = Object.entries(values).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  return new URLSearchParams({ ...values, hash: createHmac("sha256", secret).update(joined).digest("hex") }).toString();
}

function fixture(access: NodeJS.ProcessEnv = {}, privacy?: PrivacyService) {
  const data = new Map<string, { userId: number; fingerprint: string }>();
  const used = new Set<string>();
  const sessions: Sessions = {
    async create(id, userId, fingerprint) {
      if (used.has(fingerprint)) return false;
      used.add(fingerprint);
      data.set(id, { userId, fingerprint });
      return true;
    },
    async find(id) { return data.get(id) ?? null; },
    async revoke(id) { data.delete(id); },
  };
  const config = loadConfig({
    NODE_ENV: "production", APP_ORIGIN: origin, AUTH_ENABLED: "true",
    DATABASE_URL: "postgresql://test:test@localhost/test", TELEGRAM_BOT_TOKEN: token,
    TELEGRAM_CHAT_ID: "-12345", LOG_LEVEL: "silent", ...access,
  });
  const state = { member: true, unavailable: false, calls: 0 };
  const app = createServer(config, {
    sessions,
    async isMember() {
      state.calls++;
      if (state.unavailable) throw new ApiError(503, "MEMBERSHIP_UNAVAILABLE");
      return state.member;
    },
  }, undefined, undefined, undefined, privacy);
  const login = (initData: string, from = origin, cookie = "", attempt?: string, consentVersion?: string) => app.inject({
    method: "POST", url: "/api/auth/telegram", headers: { origin: from, cookie }, payload: { initData, attempt, consentVersion },
  });
  const session = (cookie: string) => app.inject({ method: "GET", url: "/api/auth/session", headers: { cookie } });
  return { app, config, state, login, session };
}
function consentFixture(existingVersion?: string) {
  const versions = new Set(existingVersion ? [existingVersion] : []);
  const calls = { accept: 0 };
  let withdrawn = false;
  const privacy: PrivacyService = {
    ready: true, version: "v1", policy: "Политика", consent: "Согласие",
    async status(userId) {
      if (!this.ready) return "unavailable";
      if (userId !== 42) return "required";
      if (withdrawn) return "withdrawn";
      return versions.has(this.version) ? "active" : "required";
    },
    async permitted(userId) { return await this.status(userId) === "active"; },
    async accept(userId) {
      calls.accept++;
      assert.equal(userId, 42);
      if (withdrawn) return false;
      versions.add(this.version);
      return true;
    },
    async withdraw() { withdrawn = true; },
  };
  return { privacy, versions, calls };
}
test("документы доступны до входа, версия согласия обязательна, отзыв блокирует сессию", async t => {
  const { privacy, versions, calls } = consentFixture();
  const { app, login, session, state } = fixture({}, privacy);
  t.after(() => app.close());
  assert.equal((await app.inject("/api/privacy/policy")).body, "Политика");
  assert.equal((await app.inject("/api/privacy/consent")).body, "Согласие");
  const required = await login(signedInput(now));
  assert.equal(required.statusCode, 403);
  assert.equal(required.json().error, "CONSENT_REQUIRED");
  assert.equal(required.headers["set-cookie"], undefined);
  assert.equal((await login(signedInput(now), origin, "", undefined, "wrong")).statusCode, 403);
  assert.equal(state.calls, 2);
  assert.equal(versions.size, 0);
  assert.equal(calls.accept, 0);
  const issued = await login(signedInput(now), origin, "", undefined, "v1");
  assert.equal(issued.statusCode, 200);
  const cookie = String(issued.headers["set-cookie"]).split(";")[0] ?? "";
  assert.equal((await session(cookie)).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/privacy/withdraw", headers: { origin, cookie } })).statusCode, 204);
  assert.equal((await session(cookie)).json().error, "CONSENT_WITHDRAWN");
  for (const version of [undefined, "v1"]) {
    const denied = await login(signedInput(now - 1), origin, "", undefined, version);
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.json().error, "CONSENT_WITHDRAWN");
    assert.equal(denied.headers["set-cookie"], undefined);
  }
  assert.equal(calls.accept, 1);
});

test("действующее согласие сохраняет вход после выхода и при других подписанных запусках", async t => {
  const { privacy, versions, calls } = consentFixture("v1");
  const { app, login, session } = fixture({}, privacy);
  t.after(() => app.close());
  const menu = await login(signedInput(now));
  assert.equal(menu.statusCode, 200);
  const cookie = String(menu.headers["set-cookie"]).split(";")[0] ?? "";
  assert.equal((await app.inject({ method: "POST", url: "/api/auth/logout", headers: { origin, cookie } })).statusCode, 204);
  assert.equal((await session(cookie)).statusCode, 401);
  const launches: Record<string, string>[] = [{ start_param: "desktop_check" }, { query_id: "notification-launch" }];
  for (const params of launches) {
    const issued = await login(signedInput(now, 42, params));
    assert.equal(issued.statusCode, 200);
    assert.ok(issued.headers["set-cookie"]);
  }
  const duplicateConfirmation = await login(signedInput(now - 1), origin, "", undefined, "v1");
  assert.equal(duplicateConfirmation.statusCode, 200);
  assert.equal(calls.accept, 0);
  assert.deepEqual([...versions], ["v1"]);
});

test("новая версия требует явного согласия и сохраняет запись старой версии", async t => {
  const { privacy, versions, calls } = consentFixture("v1");
  const { app, login, session } = fixture({}, privacy);
  t.after(() => app.close());
  const issued = await login(signedInput(now));
  assert.equal(issued.statusCode, 200);
  const cookie = String(issued.headers["set-cookie"]).split(";")[0] ?? "";
  privacy.version = "v2";
  assert.equal((await session(cookie)).json().error, "CONSENT_REQUIRED");
  for (const version of [undefined, "v1"]) {
    const rejected = await login(signedInput(now), origin, cookie, undefined, version);
    assert.equal(rejected.json().error, "CONSENT_REQUIRED");
    assert.equal(rejected.headers["set-cookie"], undefined);
  }
  assert.equal(calls.accept, 0);
  assert.equal((await login(signedInput(now), origin, cookie, undefined, "v2")).statusCode, 200);
  assert.equal((await session(cookie)).statusCode, 200);
  assert.equal(calls.accept, 1);
  assert.deepEqual([...versions], ["v1", "v2"]);
});

test("технические ошибки проверки закрывают вход без запроса согласия", async t => {
  const { privacy, calls } = consentFixture("v1");
  const { app, login, session } = fixture({}, privacy);
  t.after(() => app.close());
  const issued = await login(signedInput(now));
  assert.equal(issued.statusCode, 200);
  const cookie = String(issued.headers["set-cookie"]).split(";")[0] ?? "";
  privacy.ready = false;
  const unavailable = await login(signedInput(now - 1));
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.json().error, "CONSENT_UNAVAILABLE");
  assert.equal(unavailable.headers["set-cookie"], undefined);
  assert.equal((await session(cookie)).json().error, "CONSENT_UNAVAILABLE");
  privacy.status = async () => { throw new Error("database unavailable"); };
  const failed = await login(signedInput(now - 1), origin, "", undefined, "v1");
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.json().error, "SERVER_ERROR");
  assert.equal(failed.headers["set-cookie"], undefined);
  assert.equal((await session(cookie)).statusCode, 500);
  assert.equal(calls.accept, 0);
});

test("согласие проверяется по подписанному ID даже при cookie другого аккаунта", async t => {
  const { privacy, calls } = consentFixture("v1");
  const status = t.mock.method(privacy, "status");
  const { app, login, state } = fixture({}, privacy);
  t.after(() => app.close());
  const issued = await login(signedInput(now));
  assert.equal(issued.statusCode, 200);
  const cookie = String(issued.headers["set-cookie"]).split(";")[0] ?? "";
  const otherAccount = await login(signedInput(now, 43), origin, cookie);
  assert.equal(otherAccount.statusCode, 403);
  assert.equal(otherAccount.json().error, "CONSENT_REQUIRED");
  assert.equal(otherAccount.headers["set-cookie"], undefined);
  assert.deepEqual(status.mock.calls.map(call => call.arguments), [[42], [43]]);
  const forged = signedInput(now).replace("%3A42", "%3A43");
  assert.equal((await login(forged, origin, cookie, undefined, "v1")).json().error, "INVALID_INIT_DATA");
  state.member = false;
  assert.equal((await login(signedInput(now), origin, cookie, undefined, "v1")).json().error, "MEMBERSHIP_REQUIRED");
  assert.equal(status.mock.callCount(), 2);
  assert.equal(calls.accept, 0);
});

test("перезагрузка продолжает привязанную сессию после истечения срока данных Telegram", async t => {
  let time = now;
  t.mock.method(Date, "now", () => time * 1000);
  const { privacy, calls } = consentFixture("v1");
  const { app, login } = fixture({}, privacy);
  t.after(() => app.close());
  const raw = signedInput(now);
  const issued = await login(raw);
  assert.equal(issued.statusCode, 200);
  const cookie = String(issued.headers["set-cookie"]).split(";")[0] ?? "";
  time += 301;
  assert.equal((await login(raw, origin, cookie)).statusCode, 200);
  assert.equal((await login(raw)).json().error, "EXPIRED_INIT_DATA");
  assert.equal((await login(signedInput(now - 1), origin, cookie)).json().error, "EXPIRED_INIT_DATA");
  assert.equal((await login(raw.replace("%3A42", "%3A43"), origin, cookie)).json().error, "INVALID_INIT_DATA");
  assert.equal(calls.accept, 0);
});

test("контрольный допуск проверяется и при входе, и для выданной сессии", async t => {
  const { app, config, login, session, state } = fixture({
    DEPLOYMENT_ACCESS: "control", DEPLOYMENT_CONTROL_IDS: "42",
  });
  t.after(() => app.close());
  const signed = signedInput(now);
  state.member = false;
  assert.equal((await login(signed)).statusCode, 403);
  state.member = true;
  const issued = await login(signed);
  assert.equal(issued.statusCode, 200);
  const cookie = String(issued.headers["set-cookie"]).split(";")[0] ?? "";
  config.controlIds?.clear();
  assert.equal((await session(cookie)).statusCode, 403);
  assert.equal((await session(cookie)).statusCode, 401);
  assert.equal((await login(signed)).statusCode, 403);
  assert.equal(state.calls, 2);
});

test("фиксированный вектор HMAC, включая Unicode и поле signature", () => {
  const raw = "auth_date=1760000000&signature=example&user=%7B%22id%22%3A42%2C%22first_name%22%3A%22%D0%A2%D0%B5%D1%81%D1%82%22%7D";
  const expected = "467e0fc38a21539571b53efb30e57a1ec46a6cb9123e03e6d0ebb4157cb2af9b";
  assert.deepEqual(verifyInitData(`${raw}&hash=${expected}`, token, 1760000030, 300), { userId: 42, fingerprint: expected, name: "Тест", username: null });
});

test("потерянный ответ можно повторить только с исходным секретом запроса", async t => {
  const { app, login, session, state } = fixture();
  t.after(() => app.close());
  const input = signedInput(now);
  const attempt = "A".repeat(43);
  const issued = await login(input, origin, "", attempt);
  assert.equal(issued.statusCode, 200);
  const retry = await login(input, origin, "", attempt);
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.headers["set-cookie"], issued.headers["set-cookie"]);
  const cookie = String(retry.headers["set-cookie"]).split(";")[0] ?? "";
  assert.equal((await session(cookie)).statusCode, 200);
  assert.equal((await login(input, origin, "", "B".repeat(43))).statusCode, 409);
  state.member = false;
  assert.equal((await login(input, origin, "", attempt)).statusCode, 403);
});

test("ошибка сети Telegram повторяется один раз, исключённое членство — сразу отказ", async () => {
  let requests = 0;
  const member = telegramMembership(token, "-12345", async () => {
    requests++;
    if (requests === 1) throw Error("temporary network");
    return Response.json({ok:true,result:{status:"member",user:{id:42}}});
  });
  assert.equal(await member(42), true);
  assert.equal(requests, 2);
  requests = 0;
  const left = telegramMembership(token, "-12345", async () => {
    requests++;
    return Response.json({ok:true,result:{status:"left",user:{id:42}}});
  });
  assert.equal(await left(42), false);
  assert.equal(requests, 1);
});

test("принимает корректно подписанные данные, отклоняет дубликаты параметров и дату из будущего", () => {
  assert.equal(verifyInitData(signedInput(now), token, now, 300).userId, 42);
  assert.throws(() => verifyInitData(`${signedInput(now)}&auth_date=${now}`, token, now, 300), /INVALID_INIT_DATA/);
  assert.throws(() => verifyInitData(signedInput(now + 31), token, now, 300), /INVALID_INIT_DATA/);
});

test("подделка и просрочка отклоняются до вызова Telegram", async t => {
  const { app, state, login } = fixture();
  t.after(() => app.close());
  const forged = await login(signedInput(now).replace("%3A42", "%3A41"));
  assert.equal(forged.statusCode, 401);
  assert.equal(forged.json().error, "INVALID_INIT_DATA");
  const expired = await login(signedInput(now - 301));
  assert.equal(expired.statusCode, 401);
  assert.equal(expired.json().error, "EXPIRED_INIT_DATA");
  assert.equal(state.calls, 0);
});

test("отказывает вне сообщества и при недоступности Telegram", async t => {
  const { app, state, login } = fixture();
  t.after(() => app.close());
  state.member = false;
  assert.equal((await login(signedInput(now))).statusCode, 403);
  state.unavailable = true;
  const response = await login(signedInput(now));
  assert.equal(response.statusCode, 503);
  assert.equal(response.headers["set-cookie"], undefined);
});

test("выдаёт безопасную cookie и защищает обмен от повторного использования", async t => {
  const { app, login, session } = fixture();
  t.after(() => app.close());
  const raw = signedInput(now);
  assert.equal((await login(raw, "https://other.example")).statusCode, 403);
  const responses = await Promise.all([login(raw), login(raw)]);
  assert.deepEqual(responses.map(response => response.statusCode).sort(), [200, 409]);
  const issued = responses.find(response => response.statusCode === 200);
  const header = issued?.headers["set-cookie"];
  assert.equal(typeof header, "string");
  assert.match(String(header), /^__Host-pora_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure$/);
  const cookie = String(header).split(";")[0] ?? "";
  assert.equal((await session(cookie)).statusCode, 200);
  assert.equal((await login(raw, origin, cookie)).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/auth/logout", headers: { origin, cookie } })).statusCode, 204);
  assert.equal((await session(cookie)).statusCode, 401);
  assert.equal((await login(raw)).statusCode, 409);
});

test("отзывает действующую сессию при выходе из сообщества", async t => {
  const { app, state, login, session } = fixture();
  t.after(() => app.close());
  const issued = await login(signedInput(now));
  const cookie = String(issued.headers["set-cookie"]).split(";")[0] ?? "";
  state.member = false;
  assert.equal((await session(cookie)).statusCode, 403);
  state.member = true;
  assert.equal((await session(cookie)).statusCode, 401);
});

test("getChatMember учитывает restricted, left и ошибку ответа", async () => {
  const replies: unknown[] = [
    { ok: true, result: { status: "restricted", is_member: true, user: { id: 42 } } },
    { ok: true, result: { status: "restricted", is_member: false, user: { id: 42 } } },
    { ok: true, result: { status: "left", user: { id: 42 } } },
    { ok: true, result: { status: "member", user: { id: 41 } } },
    { ok: false },
  ];
  const check = telegramMembership(token, "-12345", async (url, options) => {
    assert.equal(url, `https://api.telegram.org/bot${token}/getChatMember`);
    assert.deepEqual(JSON.parse(String(options?.body)), { chat_id: "-12345", user_id: 42 });
    return new Response(JSON.stringify(replies.shift()));
  });
  assert.equal(await check(42), true);
  assert.equal(await check(42), false);
  assert.equal(await check(42), false);
  await assert.rejects(check(42), /MEMBERSHIP_UNAVAILABLE/);
  await assert.rejects(check(42), /MEMBERSHIP_UNAVAILABLE/);
});

test("без интеграции доступен только health, production требует авторизации", async t => {
  assert.throws(() => loadConfig({ NODE_ENV: "production" }), /AUTH_ENABLED/);
  assert.throws(() => loadConfig({ HOST: "0.0.0.0" }), /HOST/);
  assert.throws(() => loadConfig({ APP_TIME_ZONE: "Unknown/Zone" }), /APP_TIME_ZONE/);
  const app = createServer(loadConfig({ LOG_LEVEL: "silent" }));
  t.after(() => app.close());
  assert.equal((await app.inject("/api/health")).statusCode, 200);
  assert.equal((await app.inject("/api/ready")).statusCode, 503);
  assert.equal((await app.inject("/api/auth/session")).statusCode, 503);
});
test("Telegram ID собственницы проверяется на тестовом и основном адресах", () => {
  const env = {
    APP_CREATOR_TELEGRAM_ID: "10001",
    COMMUNITY_OWNER_TELEGRAM_ID: "10002",
  };
  for (const APP_ORIGIN of ["https://test.example.test", "https://app.example.test"]) {
    const config = loadConfig({ ...env, APP_ORIGIN });
    assert.equal(config.appCreatorId, 10001);
    assert.equal(config.communityOwnerId, 10002);
    assert.throws(() => loadConfig({ ...env, APP_ORIGIN, COMMUNITY_OWNER_TELEGRAM_ID: "@username" }), /COMMUNITY_OWNER_TELEGRAM_ID/);
  }
});
