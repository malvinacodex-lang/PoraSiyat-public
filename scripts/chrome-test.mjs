import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { catalogRepository } from "../apps/backend/dist/catalog.js";
import { authorRepository } from "../apps/backend/dist/author-pages.js";
import { loadConfig } from "../apps/backend/dist/config.js";
import { createPool } from "../apps/backend/dist/db.js";
import { createServer } from "../apps/backend/dist/server.js";
import { newSessionToken } from "../apps/backend/dist/sessions.js";
import {
	deliverNotification,
	writeAccess,
} from "../apps/backend/dist/notifications.js";

const host = "127.0.0.1";
const port = 48179;
const origin = `http://${host}:${port}`;
const creatorOnly = process.argv.includes("--creator-only");
const schema = creatorOnly ? "pora_public_chrome_creator" : "pora_public_chrome_test";
let invitation = creatorOnly ? randomBytes(32).toString("base64url") : null;
const profiles = {
	organizer: {
		userId: 2 ** 48 + 701,
		name: "Тест · Организатор",
		username: null,
	},
	member: { userId: 2 ** 48 + 702, name: "Тест · Участница", username: null },
	creator: {
		userId: 2 ** 48 + 703,
		name: "Тест · Создательница",
		username: null,
	},
};
const routes = {
	GET: /^\/api\/(?:author-pages|catalog(?:\/profile|\/[0-9a-f-]{36})?)$/,
	POST: /^\/api\/catalog(?:\/[0-9a-f-]{36}\/cancel)?$/,
	PUT: /^\/api\/(?:author-pages|catalog\/(?:preferences|[0-9a-f-]{36}(?:\/participation)?))$/,
};
const types = {
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".webp": "image/webp",
	".ttf": "font/ttf",
};
const dist = resolve("apps/frontend/dist");
const cookieName = "pora_chrome_session";
const activeSessions = new Map();
const landing = `<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Локальная приёмка · Пора сиять</title>
<style>body{background:#091a50;color:#fff;font:1rem system-ui;max-width:32rem;margin:10vh auto;padding:1rem}
button{display:block;width:100%;margin:.75rem 0;padding:.85rem;border:0;border-radius:.65rem;background:#ffe287;color:#091a50;font:inherit;cursor:pointer}</style>
<h1>Пора сиять</h1><p>Локальная приёмка. Только синтетические данные.</p>
<form method="post" action="/choose"><button name="role" value="organizer">Войти как организатор</button>
<button name="role" value="member">Войти как участница</button>
<button name="role" value="creator">Войти как создательница</button></form>
<p>Для смены профиля вернись на эту страницу.</p>
<p><a style="color:#ffe287" href="/notifications">Журнал тестовых уведомлений</a></p></html>`;
let app;
let pool;
let html;
let ready = false;
let notificationTimer;
let currentDelivery;
let stage = "проверка сборки";

const escapeHtml = (value) =>
	String(value ?? "").replace(
		/[&<>"']/g,
		(char) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				char
			],
	);
async function notificationPage(res, userId) {
	const profilesData = await pool.query(
		`SELECT p.display_name,coalesce(a.allowed,false) AS allowed FROM catalog_profiles p
		 LEFT JOIN notification_access a USING(telegram_id) WHERE p.telegram_id=$1`,
		[userId],
	);
	const { rows: jobs } = await pool.query(
		`SELECT j.id,j.recipient_id,p.display_name,j.kind,coalesce(o.original_due_at,j.due_at) AS due_at,
		  j.status,j.outcome,l.sent_at,l.body,o.job_id IS NOT NULL AS accelerated
		 FROM notification_jobs j JOIN catalog_profiles p ON p.telegram_id=j.recipient_id
		 LEFT JOIN chrome_notification_delivery l ON l.job_id=j.id
		 LEFT JOIN chrome_notification_schedule_override o ON o.job_id=j.id ORDER BY j.id DESC LIMIT 100`,
	);
	const date = new Intl.DateTimeFormat("ru", {
		timeZone: "Asia/Yekaterinburg",
		dateStyle: "short",
		timeStyle: "medium",
	});
	const profile = profilesData.rows[0];
	const rows = jobs
		.map(
			(
				job,
			) => `<tr><td>${escapeHtml(job.display_name)}</td><td>${escapeHtml(job.kind)}</td>
	<td>${escapeHtml(date.format(job.due_at))}</td><td>${job.sent_at ? escapeHtml(date.format(job.sent_at)) : "—"}</td>
	<td>${escapeHtml(job.status)} ${escapeHtml(job.outcome)}
	${
		job.accelerated
			? "<p>Ускорено локально</p>"
			: job.status === "pending" &&
					Number(job.recipient_id) === userId &&
					["remind24", "remind2"].includes(job.kind)
				? `<form method="post" action="/notification-run"><button name="job" value="${escapeHtml(job.id)}">Проверить сейчас</button></form>`
				: ""
	}</td><td><pre>${escapeHtml(job.body)}</pre></td></tr>`,
		)
		.join("");
	return respond(
		res,
		200,
		"text/html; charset=utf-8",
		`<!doctype html><html lang="ru"><meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1"><title>Журнал тестовых уведомлений</title>
	<style>body{background:#091a50;color:#fff;font:1rem system-ui;padding:1rem}a{color:#ffe287}td,th{padding:.5rem;border:1px solid #6c80b0}pre{white-space:pre-wrap}table{border-collapse:collapse}.scroll{overflow:auto}</style>
	<h1>Журнал тестовых уведомлений</h1><p>Имитация доставки. Telegram не используется. Время указано по Челябинску.</p>
	<p><a href="/app">В приложение</a> · <a href="/">Сменить профиль</a> · <a href="/notifications">Обновить журнал</a></p>
	<form method="post" action="/notification-access"><span>${escapeHtml(profile.display_name)}: тестовое разрешение ${profile.allowed ? "выдано" : "не выдано"}. </span>
	<button name="allowed" value="${profile.allowed ? "false" : "true"}">${profile.allowed ? "Отозвать" : "Выдать"} разрешение</button></form>
	<div class="scroll"><table><thead><tr><th>Получатель</th><th>Вид</th><th>Запланировано</th><th>Отправлено</th><th>Результат</th><th>Текст</th></tr></thead><tbody>${rows}</tbody></table></div></html>`,
	);
}

function respond(res, status, type, body) {
	if (type) res.setHeader("Content-Type", type);
	res.writeHead(status).end(body);
}
async function bodyOf(req) {
	const parts = [];
	let length = 0;
	for await (const part of req) {
		length += part.length;
		if (length > 16_384) return null;
		parts.push(part);
	}
	return Buffer.concat(parts);
}
async function handle(req, res) {
	res.setHeader("Cache-Control", "no-store");
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader(
		"Content-Security-Policy",
		"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
	);
	if (
		req.socket.remoteAddress !== host ||
		req.headers.host !== `${host}:${port}`
	)
		return respond(res, 403);
	if (!ready) return respond(res, 503);
	const url = new URL(req.url, origin);
	if (url.origin !== origin || !Object.hasOwn(routes, req.method))
		return respond(res, 404);
	if (req.method !== "GET" && req.headers.origin !== origin)
		return respond(res, 403);
	const token = req.headers.cookie
		?.split(/;\s*/)
		.find((value) => value.startsWith(`${cookieName}=`))
		?.slice(cookieName.length + 1);
	const session = activeSessions.get(token);
	const creatorEntry = creatorOnly && req.method === "GET" && url.pathname === "/"
		&& invitation !== null && url.searchParams.get("invite") === invitation;
	if (creatorOnly && !creatorEntry && (!session || session.expiresAt <= Date.now()))
		return respond(res, 403);
	if (url.pathname === "/notifications" && req.method === "GET") {
		if (!session || session.expiresAt <= Date.now()) {
			res.setHeader("Location", "/");
			return respond(res, 303);
		}
		return notificationPage(res, session.userId);
	}
	if (url.pathname === "/notification-access" && req.method === "POST") {
		if (!session || session.expiresAt <= Date.now()) return respond(res, 403);
		const body = await bodyOf(req);
		const allowed = body && new URLSearchParams(body.toString()).get("allowed");
		if (!["true", "false"].includes(allowed)) return respond(res, 400);
		await writeAccess(pool, session.userId, allowed === "true", new Date());
		res.setHeader("Location", "/notifications");
		return respond(res, 303);
	}
	if (url.pathname === "/notification-run" && req.method === "POST") {
		if (!session || session.expiresAt <= Date.now()) return respond(res, 403);
		const body = await bodyOf(req);
		const id = body && new URLSearchParams(body.toString()).get("job");
		if (!/^[1-9]\d{0,17}$/.test(id ?? "")) return respond(res, 400);
		await pool.query(
			`WITH original AS (
			INSERT INTO chrome_notification_schedule_override(job_id,original_due_at)
			SELECT id,due_at FROM notification_jobs WHERE id=$1 AND recipient_id=$2
				AND status='pending' AND kind IN ('remind24','remind2') AND due_at>now()
			ON CONFLICT DO NOTHING RETURNING job_id
		)
		UPDATE notification_jobs SET due_at=now() WHERE id IN (SELECT job_id FROM original) AND status='pending'`,
			[id, session.userId],
		);
		res.setHeader("Location", "/notifications");
		return respond(res, 303);
	}
	if (req.method === "GET" && url.pathname === "/" && !creatorEntry) {
		if (creatorOnly) {
			res.setHeader("Location", "/app");
			return respond(res, 303);
		}
		return respond(res, 200, "text/html; charset=utf-8", landing);
	}
	if (creatorEntry || (!creatorOnly && req.method === "POST" && url.pathname === "/choose")) {
		const body = creatorEntry ? null : await bodyOf(req);
		const chosen = creatorEntry ? "creator" : body && new URLSearchParams(body.toString()).get("role");
		if (!Object.hasOwn(profiles, chosen)) return respond(res, 400);
		if (creatorEntry) invitation = null;
		const next = newSessionToken();
		if (session) activeSessions.delete(token);
		for (const [key, value] of activeSessions) {
			if (value.expiresAt <= Date.now()) activeSessions.delete(key);
		}
		activeSessions.set(next, {
			userId: profiles[chosen].userId,
			fingerprint: randomBytes(32).toString("hex"),
			expiresAt: Date.now() + 8 * 3_600_000,
		});
		res.setHeader(
			"Set-Cookie",
			`${cookieName}=${next}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`,
		);
		res.setHeader("Location", "/app");
		return respond(res, 303);
	}
	if (req.method === "GET" && url.pathname === "/app") {
		if (!session || session.expiresAt <= Date.now()) {
			res.setHeader("Location", "/");
			return respond(res, 303);
		}
		return respond(res, 200, "text/html; charset=utf-8", html);
	}
	if (req.method === "GET" && url.pathname === "/chrome-test-sdk.js") {
		return respond(
			res,
			200,
			types[".js"],
			"window.Telegram={WebApp:{initData:'local-browser-only',ready(){},expand(){}}};",
		);
	}
	if (routes[req.method].test(url.pathname)) {
		if (!session || session.expiresAt <= Date.now())
			return respond(
				res,
				401,
				"application/json",
				'{"error":"SESSION_REQUIRED"}',
			);
		const payload = req.method === "GET" ? undefined : await bodyOf(req);
		if (payload === null) return respond(res, 413);
		const response = await app.inject({
			method: req.method,
			url: url.pathname + url.search,
			headers: {
				cookie: `pora_session=${token}`,
				...(req.headers.origin && { origin: req.headers.origin }),
				...(req.headers["content-type"] && {
					"content-type": req.headers["content-type"],
				}),
			},
			payload: payload?.length ? payload : undefined,
		});
		return respond(
			res,
			response.statusCode,
			response.headers["content-type"],
			response.body,
		);
	}
	if (
		req.method === "GET" &&
		/^\/(?:assets\/[A-Za-z0-9_-]+\.(?:css|js)|fonts\/(?:exo-2(?:-italic)?|manrope)\.ttf|images\/(?:home-hero\.webp|category-art\/[0-9]{2}-[a-z-]+\.webp))$/.test(
			url.pathname,
		)
	) {
		const bytes = await readFile(join(dist, url.pathname)).catch(() => null);
		if (bytes) return respond(res, 200, types[extname(url.pathname)], bytes);
	}
	return respond(res, 404);
}
const server = httpServer((req, res) => {
	void handle(req, res).catch(() => {
		if (res.headersSent) res.destroy();
		else respond(res, 500);
	});
});
server.requestTimeout = 15000;

async function migrate(connection) {
	const runner = spawn(process.execPath, ["apps/backend/dist/migrate.js"], {
		env: { ...process.env, MIGRATION_DATABASE_URL: connection },
		stdio: "ignore",
		windowsHide: true,
	});
	const code = await new Promise((ok, fail) => {
		runner.once("error", fail);
		runner.once("exit", ok);
	});
	if (code !== 0) throw Error();
}
async function openChrome() {
	const entry = invitation ? `${origin}/?invite=${invitation}` : origin;
	for (const parent of [
		process.env.ProgramFiles,
		process.env["ProgramFiles(x86)"],
		process.env.LOCALAPPDATA,
	]) {
		if (!parent) continue;
		const path = join(parent, "Google/Chrome/Application/chrome.exe");
		try {
			await access(path);
			const chrome = spawn(path, [entry], { detached: true, stdio: "ignore" });
			await new Promise((ok, fail) => {
				chrome.once("spawn", ok);
				chrome.once("error", fail);
			});
			chrome.unref();
			return;
		} catch {}
	}
	console.log(`Если Chrome не открылся, открой эту ссылку на своём компьютере: ${entry}`);
}
async function stop() {
	ready = false;
	clearInterval(notificationTimer);
	server.closeAllConnections();
	await new Promise((ok) => server.close(ok));
	await currentDelivery;
	await app?.close();
	await pool?.end();
}
try {
	html = (await readFile(join(dist, "index.html"), "utf8")).replace(
		"<head>",
		'<head><script src="/chrome-test-sdk.js"></script>',
	);
	stage = "открытие локального порта. Если окно уже открыто, используйте его";
	await new Promise((ok, fail) => {
		server.once("error", fail);
		server.listen(port, host, ok);
	});
	stage = "настройка локальной PostgreSQL";
	const env = parseEnv(await readFile(".env", "utf8"));
	const url = new URL(env.DATABASE_URL);
	if (
		url.protocol !== "postgresql:" ||
		url.hostname !== host ||
		url.port !== "5432" ||
		url.pathname !== "/pora_test" ||
		url.username !== "pora_test" ||
		url.search ||
		url.hash
	)
		throw Error();
	stage = "отдельная схема Chrome. Проверь, что служба PostgreSQL запущена";
	const base = createPool(url.href);
	try {
		await base.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
	} finally {
		await base.end();
	}
	url.searchParams.set("options", `-c search_path=${schema} -c timezone=UTC`);
	pool = createPool(url.href);
	const isolated = await pool.query("SELECT current_schema() AS name");
	if (isolated.rows[0]?.name !== schema) throw Error();
	await migrate(url.href);
	await pool.query(`CREATE TABLE IF NOT EXISTS chrome_notification_delivery (
		job_id bigint PRIMARY KEY REFERENCES notification_jobs(id) ON DELETE CASCADE,
		body text NOT NULL, sent_at timestamptz NOT NULL DEFAULT now())`);
	await pool.query(`CREATE TABLE IF NOT EXISTS chrome_notification_schedule_override (
		job_id bigint PRIMARY KEY REFERENCES notification_jobs(id) ON DELETE CASCADE,
		original_due_at timestamptz NOT NULL)`);
	await mkdir("test-runtime.local", { recursive: true });
	const keyPath = resolve("test-runtime.local", `${schema}-author.key`);
	await writeFile(keyPath, randomBytes(32).toString("base64url"), {
		mode: 0o600,
		flag: "wx",
	}).catch((err) => {
		if (err.code !== "EEXIST") throw err;
	});
	const config = loadConfig({
		NODE_ENV: "test",
		AUTH_ENABLED: "true",
		HOST: host,
		APP_ORIGIN: origin,
		DATABASE_URL: url.href,
		APP_TIME_ZONE: env.APP_TIME_ZONE || "Asia/Yekaterinburg",
		TELEGRAM_BOT_TOKEN: `1:${randomBytes(32).toString("base64url")}`,
		TELEGRAM_CHAT_ID: "-1",
		LOG_LEVEL: "silent",
		APP_CREATOR_TELEGRAM_ID: String(profiles.creator.userId),
		AUTHOR_CARD_KEY: await readFile(keyPath, "utf8"),
	});
	const repository = catalogRepository(pool, config.timeZone, undefined, [
		profiles.organizer.userId,
		profiles.creator.userId,
	]);
	for (const [role, profile] of Object.entries(profiles)) {
		await repository.sync(profile);
		await pool.query(
			"UPDATE catalog_profiles SET role=$1 WHERE telegram_id=$2",
			[role === "creator" ? "member" : role, profile.userId],
		);
	}
	app = createServer(
		config,
		{
			sessions: {
				create: async () => false,
				find: async (token) => {
					const session = activeSessions.get(token);
					return session?.expiresAt > Date.now() ? session : null;
				},
				revoke: async (token) => {
					activeSessions.delete(token);
				},
			},
			isMember: async (id) =>
				Object.values(profiles).some((profile) => profile.userId === id),
		},
		undefined,
		repository,
		authorRepository(pool, config),
	);
	await app.ready();
	const simulation = {
		timeZone: config.timeZone,
		isMember: async (id) =>
			Object.values(profiles).some((profile) => profile.userId === id),
		send: async ({ jobId, text }) => {
			await pool.query(
				"INSERT INTO chrome_notification_delivery(job_id,body) VALUES($1,$2) ON CONFLICT DO NOTHING",
				[jobId, text],
			);
			return { state: "sent", messageId: Number(jobId) };
		},
	};
	notificationTimer = setInterval(() => {
		if (!currentDelivery)
			currentDelivery = deliverNotification(pool, simulation)
				.catch(() =>
					console.warn("Не удалось обработать тестовое уведомление."),
				)
				.finally(() => {
					currentDelivery = undefined;
				});
	}, 600);
	ready = true;
	process.once("SIGINT", () => void stop());
	process.once("SIGTERM", () => void stop());
	console.log(`Локальная приёмка готова: ${origin}`);
	console.log("Для остановки закрой это окно или нажми Ctrl+C.");
	if (!process.argv.includes("--no-open")) await openChrome();
	else if (invitation) console.log(`Одноразовая локальная ссылка: ${origin}/?invite=${invitation}`);
} catch {
	console.error(`Локальная приёмка не запустилась. Этап: ${stage}.`);
	process.exitCode = 1;
	await stop();
}
