import { setTimeout as delay } from "node:timers/promises";
import { deploymentControlIds, loadConfig, telegramMiniAppLink, validateDatabaseUrl } from "@pora/backend/config";
import { createPool } from "@pora/backend/db";
import { deliverNotification, telegramSender } from "@pora/backend/notifications";
import { telegramMembership } from "@pora/backend/telegram";
import { privacyService } from "@pora/backend/privacy";

async function run() {
  const databaseUrl = validateDatabaseUrl(process.env.DATABASE_URL);
  const rawInterval = process.env.WORKER_INTERVAL_SECONDS ?? "60";
  const interval = Number(rawInterval);
  if (!/^\d+$/.test(rawInterval) || !Number.isSafeInteger(interval) || interval < 10 || interval > 3600) {
    throw new Error("Некорректная настройка: WORKER_INTERVAL_SECONDS");
  }
  const pool = createPool(databaseUrl);
  const privacy = process.env.PRIVACY_DIRECTORY ? await privacyService(pool, process.env.PRIVACY_DIRECTORY) : undefined;
  const flag = process.env.NOTIFICATIONS_ENABLED ?? "false";
  if (!["true","false"].includes(flag)) throw new Error("NOTIFICATIONS_ENABLED");
  const delivery = flag === "true" ? (() => {
    const site = process.env.NOTIFICATION_SITE;
    const config = loadConfig({
      NODE_ENV: "production", AUTH_ENABLED: "true", APP_ORIGIN: site ? `https://${site}` : "https://worker.invalid",
      DATABASE_URL: databaseUrl, APP_TIME_ZONE: process.env.APP_TIME_ZONE,
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID,
    });
    const appLink = telegramMiniAppLink(process.env.TELEGRAM_MINI_APP_LINK);
    const testHost = config.origin === "https://test.example.test";
    const ids = process.env.NOTIFICATION_TEST_RECIPIENT_IDS;
    const afterJobId = process.env.NOTIFICATION_TEST_AFTER_JOB_ID;
    const recipientIds = ids?.split(",").map(Number) ?? [];
    if (testHost || ids || afterJobId) {
      if (!testHost || !/^\d+,\d+,\d+$/.test(ids ?? "") ||
        new Set(recipientIds).size !== 3 ||
        !recipientIds.every(id => Number.isSafeInteger(id) && id > 0 && id < 2 ** 52) ||
        !afterJobId || !/^\d{1,19}$/.test(afterJobId) || BigInt(afterJobId) > 9223372036854775807n ||
        !appLink || !/^https:\/\/t\.me\/ExampleTestBot(?:\/[A-Za-z][A-Za-z0-9_]{2,63})?$/i.test(appLink)) {
        throw new Error("NOTIFICATION_TEST_SCOPE");
      }
    }
    const controlIds = deploymentControlIds(process.env.DEPLOYMENT_ACCESS, process.env.DEPLOYMENT_CONTROL_IDS);
    const isMember = telegramMembership(config.botToken,config.chatId);
    return {
      timeZone: config.timeZone, appOrigin: site ? config.origin : undefined,
      testScope: testHost && afterJobId ? { recipientIds, afterJobId } : undefined,
      isMember: async (id: number) => (!controlIds || controlIds.has(id))
        && (!privacy || await privacy.permitted(id)) && await isMember(id),
      send: telegramSender(config.botToken),
    };
  })() : undefined;
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => controller.abort());
  }
  try {
    // Failed initial checks should prevent the worker from appearing operational.
    await pool.query("DELETE FROM auth_sessions WHERE expires_at <= now()");
    if (delivery) await pool.query("SELECT 1 FROM notification_jobs LIMIT 1");
    console.info("Воркер запущен");
    let cleanAt = Date.now() + interval * 1000;
    while (!controller.signal.aborted) {
      let worked = false;
      try {
        if (Date.now() >= cleanAt) {
          cleanAt = Date.now() + interval * 1000;
          await pool.query("DELETE FROM auth_sessions WHERE expires_at <= now()");
        }
        if (delivery) worked = await deliverNotification(pool,delivery);
      } catch {
        console.warn("Не удалось завершить цикл воркера");
      }
      await delay(delivery ? (worked ? 100 : 1000) : interval * 1000, undefined,
        { signal: controller.signal }).catch(() => undefined);
    }
  } finally {
    await pool.end();
  }
}

run().catch(() => {
  console.error("Воркер не запустился. Проверьте конфигурацию БД и миграции");
  process.exitCode = 1;
});
