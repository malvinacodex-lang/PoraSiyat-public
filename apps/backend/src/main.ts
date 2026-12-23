import { catalogRepository } from "./catalog.ts";
import { loadConfig } from "./config.ts";
import { createPool } from "./db.ts";
import { createServer } from "./server.ts";
import { postgresSessions } from "./sessions.ts";
import { telegramMembership } from "./telegram.ts";
import { notificationWebhook } from "./notification-webhook.ts";
import { authorRepository } from "./author-pages.ts";
import { privacyService } from "./privacy.ts";

async function start() {
  const config = loadConfig();
  const pool = config.databaseUrl ? createPool(config.databaseUrl) : undefined;
  const privacy = pool && process.env.PRIVACY_DIRECTORY ? await privacyService(pool, process.env.PRIVACY_DIRECTORY) : undefined;
  if (process.env.DEPLOYMENT_ACCESS === "public" && !privacy) throw new Error("Некорректная настройка: PRIVACY_DIRECTORY");
  const auth = config.authEnabled && pool ? {
    sessions: postgresSessions(pool), isMember: telegramMembership(config.botToken, config.chatId),
  } : undefined;
  const catalog = pool ? catalogRepository(pool,config.timeZone,config.notificationLink,
    [config.appCreatorId, config.communityOwnerId]) : undefined;
  const app = createServer(config, auth, pool ? () => pool.query("SELECT 1 FROM catalog_events LIMIT 1") : undefined, catalog, pool && config.authEnabled ? authorRepository(pool,config) : undefined, privacy);
  if (pool && config.webhookSecret) notificationWebhook(app,pool,config.webhookSecret,config.controlIds,privacy?.permitted);
  app.addHook("onClose", async () => { await pool?.end(); });
  await app.listen({ host: config.host, port: config.port });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => { void app.close().catch(() => { process.exitCode = 1; }); });
  }
}
start().catch(error => {
  const message = error instanceof Error && /^Некорректная настройка: [A-Z_]+$/.test(error.message) ? error.message : "Не удалось запустить API";
  console.error(message);
  process.exitCode = 1;
});
