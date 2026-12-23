export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  function invalid(key: string): never {
    throw new Error(`Некорректная настройка: ${key}`);
  }
  function integer(key: string, fallback: number, min: number, max: number) {
    const raw = env[key] ?? String(fallback);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) invalid(key);
    return value;
  }
  function url(key: string, value: string) {
    try {
      return new URL(value);
    } catch {
      return invalid(key);
    }
  }
  const mode = env.NODE_ENV ?? "development";
  if (!["development", "test", "production"].includes(mode)) invalid("NODE_ENV");
  const authFlag = env.AUTH_ENABLED ?? "false";
  if (!["true", "false"].includes(authFlag)) invalid("AUTH_ENABLED");
  const authEnabled = authFlag === "true";
  if (mode === "production" && !authEnabled) invalid("AUTH_ENABLED");
  const origin = url("APP_ORIGIN", env.APP_ORIGIN ?? "http://127.0.0.1:5173");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if (origin.protocol !== "https:" && !(mode !== "production" && loopback && origin.protocol === "http:")) invalid("APP_ORIGIN");
  if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) invalid("APP_ORIGIN");
  const host = env.HOST ?? "127.0.0.1";
  if (!host || (!authEnabled && !["localhost", "127.0.0.1", "::1"].includes(host))) invalid("HOST");
  const timeZone = env.APP_TIME_ZONE ?? "Asia/Yekaterinburg";
  try {
    new Intl.DateTimeFormat("ru", { timeZone });
  } catch {
    invalid("APP_TIME_ZONE");
  }
  const databaseUrl = env.DATABASE_URL || undefined;
  if (databaseUrl) validateDatabaseUrl(databaseUrl);
  const botToken = env.TELEGRAM_BOT_TOKEN ?? "";
  const chatId = env.TELEGRAM_CHAT_ID ?? "";
  if (authEnabled) {
    if (!databaseUrl) invalid("DATABASE_URL");
    if (!/^\d+:[\w-]{20,}$/.test(botToken)) invalid("TELEGRAM_BOT_TOKEN");
    if (!/^-\d+$/.test(chatId) || !Number.isSafeInteger(Number(chatId))) invalid("TELEGRAM_CHAT_ID");
  }
  const logLevel = env.LOG_LEVEL ?? "info";
  if (!["info", "warn", "error", "silent"].includes(logLevel)) invalid("LOG_LEVEL");
  const initDataMaxAgeSeconds = integer("INIT_DATA_MAX_AGE_SECONDS", 300, 30, 600);
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET || undefined;
  if (webhookSecret && (!authEnabled || origin.protocol !== "https:" || !/^[A-Za-z0-9_-]{32,128}$/.test(webhookSecret))) invalid("TELEGRAM_WEBHOOK_SECRET");
  const notificationLink = telegramMiniAppLink(env.TELEGRAM_MINI_APP_LINK);
  const appCreatorId = env.APP_CREATOR_TELEGRAM_ID ? integer("APP_CREATOR_TELEGRAM_ID", 0, 1, 2 ** 52 - 1) : undefined;
  const communityOwnerId = env.COMMUNITY_OWNER_TELEGRAM_ID ? integer("COMMUNITY_OWNER_TELEGRAM_ID", 0, 1, 2 ** 52 - 1) : undefined;
  const authorCardKey = env.AUTHOR_CARD_KEY || undefined;
  if (authorCardKey && (!/^[\w-]{43}$/.test(authorCardKey) || Buffer.from(authorCardKey,"base64url").toString("base64url") !== authorCardKey)) invalid("AUTHOR_CARD_KEY");
  const cardFlag = env.AUTHOR_CARD_PUBLIC || "false";
  if (!["true","false"].includes(cardFlag) || (cardFlag === "true" && (!appCreatorId || !authorCardKey || origin.protocol !== "https:"))) invalid("AUTHOR_CARD_PUBLIC");
  return {
    authEnabled, host, port: integer("PORT", 3000, 1, 65535), origin: origin.origin,
    secureCookie: origin.protocol === "https:", timeZone, databaseUrl, botToken, chatId,
    localPreview: mode === "development" && !authEnabled && loopback,
    initDataMaxAgeSeconds, logLevel, webhookSecret, notificationLink,
    appCreatorId, communityOwnerId, authorCardKey, authorCardPublic: cardFlag === "true",
    controlIds: deploymentControlIds(env.DEPLOYMENT_ACCESS, env.DEPLOYMENT_CONTROL_IDS),
    sessionTtlSeconds: integer("SESSION_TTL_SECONDS", 28800, initDataMaxAgeSeconds + 31, 86400),
  };
}
export function deploymentControlIds(mode: string | undefined, ids: string | undefined) {
  if (!mode || mode === "public") {
    if (ids) throw new Error("DEPLOYMENT_CONTROL_IDS");
    return undefined;
  }
  if (mode === "closed" && !ids) return new Set<number>();
  const values = ids?.split(",").map(Number) ?? [];
  if (mode !== "control" || !ids || !/^[1-9]\d*(,[1-9]\d*)*$/.test(ids) ||
      values.some(id => !Number.isSafeInteger(id) || id >= 2 ** 52)) {
    throw new Error("DEPLOYMENT_ACCESS");
  }
  return new Set(values);
}
export function telegramMiniAppLink(value: string | undefined) {
  if (!value) return undefined;
  if (!/^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{4,31}(?:\/[A-Za-z][A-Za-z0-9_]{2,63})?$/.test(value)) {
    throw new Error("Некорректная настройка: TELEGRAM_MINI_APP_LINK");
  }
  return value;
}
export type Config = ReturnType<typeof loadConfig>;

export function validateDatabaseUrl(value: string | undefined) {
  let url: URL | undefined;
  try {
    if (value) url = new URL(value);
  } catch {
    throw new Error("Некорректная настройка: DATABASE_URL");
  }
  if (!value || !url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname.length < 2) {
    throw new Error("Некорректная настройка: DATABASE_URL");
  }
  return value;
}
