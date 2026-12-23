import rateLimit from "@fastify/rate-limit";
import type { HealthResponse, SessionResponse } from "@pora/shared";
import Fastify, { type FastifyRequest, LogController } from "fastify";
import { type CatalogRepository, catalogRoutes } from "./catalog.ts";
import { type authorRepository, authorRoutes } from "./author-pages.ts";
import type { Config } from "./config.ts";
import { ApiError } from "./errors.ts";
import { newSessionToken, retryableSessionToken, type Sessions } from "./sessions.ts";
import { verifyInitData } from "./telegram.ts";
import type { PrivacyService } from "./privacy.ts";

interface AuthServices {
  sessions: Sessions;
  isMember(userId: number): Promise<boolean>;
}

export function createServer(config: Config, auth?: AuthServices, checkDatabase?: () => Promise<unknown>, catalog?: CatalogRepository, author?: ReturnType<typeof authorRepository>, privacy?: PrivacyService) {
  if (config.authEnabled && !auth) throw new Error("Сервисы авторизации обязательны");
  const app = Fastify({
    logger: { level: config.logLevel },
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 16_384,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
    // Compose exposes only Caddy. Ignore forwarded values outside the configured HTTPS path.
    trustProxy: config.secureCookie ? (_address, hop) => hop === 0 : false,
  });
  app.register(rateLimit, { global: false });
  app.setErrorHandler((error, request, reply) => {
    const statusCode = error && typeof error === "object" && "statusCode" in error
      ? error.statusCode : undefined;
    const status = error instanceof ApiError ? error.status
      : typeof statusCode === "number" && statusCode >= 400 && statusCode < 500 ? statusCode : 500;
    if (status >= 500) request.log.warn({ status }, "Ошибка обработки запроса");
    const code = error instanceof ApiError ? error.code : ({ 400: "INVALID_REQUEST", 413: "BODY_TOO_LARGE", 415: "UNSUPPORTED_CONTENT_TYPE", 429: "RATE_LIMITED" } as Record<number, string>)[status] ?? "SERVER_ERROR";
    reply.code(status).send({ error: code });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: "NOT_FOUND" }));
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "no-store").header("x-content-type-options", "nosniff");
  });
  app.get("/api/health", (): HealthResponse => ({ status: "ok" }));
  if (config.localPreview) {
    app.get("/api/local-preview", () => ({
      database: config.databaseUrl ? "unverified" : "not-configured",
    }));
  }
  app.get("/api/ready", async (): Promise<HealthResponse> => {
    if (!config.authEnabled || !checkDatabase) throw new ApiError(503, "NOT_READY");
    try {
      await checkDatabase();
    } catch {
      throw new ApiError(503, "NOT_READY");
    }
    return { status: "ok" };
  });
  const cookieName = config.secureCookie ? "__Host-pora_session" : "pora_session";
  function cookie(token: string, ttl: number) {
    return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttl}${config.secureCookie ? "; Secure" : ""}`;
  }
  function readToken(header = "") {
    const matches = header.split(";").map(value => value.trim()).filter(value => value.startsWith(`${cookieName}=`));
    const token = matches.length === 1 ? matches[0]?.slice(cookieName.length + 1) : undefined;
    return token && /^[\w-]{43}$/.test(token) ? token : undefined;
  }
  function services() {
    if (!config.authEnabled || !auth) throw new ApiError(503, "AUTH_UNAVAILABLE");
    return auth;
  }
  function checkOrigin(origin: string | undefined) {
    if (origin !== config.origin) throw new ApiError(403, "ORIGIN_DENIED");
  }
  async function hasAccess(service: AuthServices, userId: number) {
    return (!config.controlIds || config.controlIds.has(userId)) && await service.isMember(userId);
  }
  async function checkConsent(userId: number, acceptedVersion?: string) {
    if (!privacy) return;
    const status = await privacy.status(userId);
    if (status === "unavailable") throw new ApiError(503, "CONSENT_UNAVAILABLE");
    if (status === "withdrawn") throw new ApiError(403, "CONSENT_WITHDRAWN");
    if (status === "active") return;
    if (!acceptedVersion || acceptedVersion !== privacy.version) throw new ApiError(403, "CONSENT_REQUIRED");
    if (!await privacy.accept(userId)) throw new ApiError(403, "CONSENT_WITHDRAWN");
  }
  if (privacy) {
    app.get("/api/privacy", () => ({ ready: privacy.ready, version: privacy.ready ? privacy.version : null }));
    app.get("/api/privacy/:document", (request, reply) => {
      const { document } = request.params as { document: string };
      if (!privacy.ready || !["policy", "consent"].includes(document)) throw new ApiError(404, "NOT_FOUND");
      return reply.type("text/plain; charset=utf-8").send(document === "policy" ? privacy.policy : privacy.consent);
    });
    app.post("/api/privacy/withdraw", async (request, reply) => {
      const session = await authorize(request, true);
      await privacy.withdraw(session.userId);
      return reply.header("set-cookie", cookie("", 0)).code(204).send();
    });
  }
  async function authorize(request: FastifyRequest, write = false) {
    if (write) checkOrigin(request.headers.origin);
    const service = services();
    const token = readToken(request.headers.cookie);
    const session = token && await service.sessions.find(token);
    if (!token || !session) throw new ApiError(401, "SESSION_REQUIRED");
    await checkConsent(session.userId);
    if (!await hasAccess(service, session.userId)) {
      await service.sessions.revoke(token);
      throw new ApiError(403, "MEMBERSHIP_REQUIRED");
    }
    return session;
  }
  if (catalog) catalogRoutes(app, catalog, authorize);
  if (author) authorRoutes(app, author, authorize);
  app.post<{ Body: { initData: string; attempt?: string; consentVersion?: string } }>("/api/auth/telegram", {
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: {
      type: "object", required: ["initData"], additionalProperties: false,
      properties: {
        consentVersion: { type: "string", pattern: "^[A-Za-z0-9._-]{1,64}$" },
        initData: { type: "string", minLength: 1, maxLength: 12000 },
        attempt: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" },
      },
    } },
  }, async (request, reply): Promise<SessionResponse> => {
    checkOrigin(request.headers.origin);
    const service = services();
    const priorToken = readToken(request.headers.cookie);
    const prior = priorToken ? await service.sessions.find(priorToken) : null;
    const verified = verifyInitData(request.body.initData, config.botToken, Math.floor(Date.now() / 1000),
      config.initDataMaxAgeSeconds, prior?.fingerprint);
    if (!await hasAccess(service, verified.userId)) throw new ApiError(403, "MEMBERSHIP_REQUIRED");
    await checkConsent(verified.userId, request.body.consentVersion);
    if (prior?.userId === verified.userId && prior.fingerprint === verified.fingerprint) {
      await catalog?.sync(verified);
      return { authenticated: true };
    }
    const attempt = request.body.attempt;
    const token = attempt ? retryableSessionToken(config.botToken, verified.fingerprint, attempt) : newSessionToken();
    if (!await service.sessions.create(token, verified.userId, verified.fingerprint, config.sessionTtlSeconds)) {
      const existing = attempt ? await service.sessions.find(token) : null;
      if (existing?.userId !== verified.userId || existing.fingerprint !== verified.fingerprint) {
        throw new ApiError(409, "INIT_DATA_ALREADY_USED");
      }
    }
    try {
      await catalog?.sync(verified);
    } catch (error) {
      if (!attempt) await service.sessions.revoke(token);
      throw error;
    }
    reply.header("set-cookie", cookie(token, config.sessionTtlSeconds));
    return { authenticated: true };
  });
  app.get("/api/auth/session", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request, reply): Promise<SessionResponse> => {
    const service = services();
    const token = readToken(request.headers.cookie);
    const session = token && await service.sessions.find(token);
    if (!token || !session) throw new ApiError(401, "SESSION_REQUIRED");
    await checkConsent(session.userId);
    if (!await hasAccess(service, session.userId)) {
      await service.sessions.revoke(token);
      reply.header("set-cookie", cookie("", 0));
      throw new ApiError(403, "MEMBERSHIP_REQUIRED");
    }
    return { authenticated: true };
  });
  app.post("/api/auth/logout", async (request, reply) => {
    checkOrigin(request.headers.origin);
    const service = services();
    const token = readToken(request.headers.cookie);
    if (token) await service.sessions.revoke(token);
    return reply.header("set-cookie", cookie("", 0)).code(204).send();
  });
  return app;
}
