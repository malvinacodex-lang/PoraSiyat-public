import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { authorRepository } from "../src/author-pages.ts";
import { loadConfig } from "../src/config.ts";
import { createPool } from "../src/db.ts";
import { createServer } from "../src/server.ts";
import { newSessionToken } from "../src/sessions.ts";

test("author pages keep card private, restrict editing and persist settings", async () => {
	const url = new URL(process.env.DATABASE_URL ?? "");
	assert.equal(url.hostname, "127.0.0.1");
	assert.equal(url.port, "5432");
	assert.equal(url.pathname, "/pora_test");
	assert.equal(url.username, "pora_test");
	assert.equal(url.search, "");
	const base = createPool(url.href);
	try {
		await base.query("CREATE SCHEMA IF NOT EXISTS pora_author_test");
	} finally {
		await base.end();
	}
	url.searchParams.set(
		"options",
		"-c search_path=pora_author_test -c timezone=UTC",
	);
	execFileSync(process.execPath, ["apps/backend/dist/migrate.js"], {
		env: { ...process.env, MIGRATION_DATABASE_URL: url.href },
		stdio: "ignore",
	});
	const origin = "https://author.example.test";
	const creator = 2 ** 48 + 801;
	const organizer = 2 ** 48 + 802;
	const member = 2 ** 48 + 803;
	const parted = 2 ** 48 + 804;
	const env = {
		NODE_ENV: "test",
		AUTH_ENABLED: "true",
		APP_ORIGIN: origin,
		DATABASE_URL: url.href,
		TELEGRAM_BOT_TOKEN: "1:synthetic_token_only_for_tests",
		TELEGRAM_CHAT_ID: "-1",
		LOG_LEVEL: "silent",
		APP_CREATOR_TELEGRAM_ID: String(creator),
		AUTHOR_CARD_KEY: randomBytes(32).toString("base64url"),
	};
	const config = loadConfig(env);
	const pool = createPool(url.href);
	const canRead = createPool(url.href);
	const tokens = new Map(
		[creator, organizer, member, parted].map((id) => [id, newSessionToken()]),
	);
	const auth = {
		sessions: {
			create: async () => false,
			find: async (token: string) => {
				for (const [id, value] of tokens)
					if (token === value) return { userId: id, fingerprint: "test" };
				return null;
			},
			revoke: async () => {},
		},
		isMember: async (id: number) => id !== parted,
	};
	const app = createServer(
		config,
		auth,
		undefined,
		undefined,
		authorRepository(pool, config),
	);
	// This invalid issuer prefix is generated only for clipboard / storage testing.
	const specimen = "0".repeat(16);
	const request = (user: number, patch?: object, from = origin) =>
		app.inject({
			method: patch ? "PUT" : "GET",
			url: "/api/author-pages",
			headers: {
				cookie: `__Host-pora_session=${tokens.get(user)}`,
				origin: from,
			},
			payload: patch,
		});
	try {
		assert.equal(
			(await pool.query("SELECT current_schema() AS name")).rows[0].name,
			"pora_author_test",
		);
		const before = (
			await pool.query(
				"SELECT content,encrypted_card FROM author_pages WHERE id",
			)
		).rows[0];
		try {
			assert.equal((await app.inject("/api/author-pages")).statusCode, 401);
			assert.equal((await request(parted)).statusCode, 403);
			assert.equal(
				(
					await request(
						creator,
						{ offerText: "Попытка" },
						"https://other.invalid",
					)
				).statusCode,
				403,
			);
			for (const id of [organizer, member]) {
				assert.equal(
					(await request(id, { offerText: "Запрещено" })).statusCode,
					403,
				);
				assert.equal((await request(id)).json().canEdit, false);
			}
			assert.equal(
				(
					await request(creator, {
						orderContact: "https://other.invalid/contact",
					})
				).statusCode,
				400,
			);
			assert.equal(
				(await request(creator, { gratefulText: specimen })).statusCode,
				400,
			);
			for (const contact of [
				"@TestUser",
				"t.me/TestUser",
				"https://t.me/TestUser",
			]) {
				const result = await request(creator, {
					orderContact: contact,
					bestieContact: contact,
				});
				assert.equal(result.statusCode, 200);
				assert.equal(result.json().orderContact, "https://t.me/TestUser");
				assert.equal(result.json().bestieContact, "https://t.me/TestUser");
			}
			for (const contact of [
				"http://t.me/TestUser",
				"t.me.evil.invalid/TestUser",
				"t.me/TestUser?x=1",
				"t.me/TestUser/1",
				"javascript:alert(1)",
			]) {
				assert.equal(
					(await request(creator, { bestieContact: contact })).statusCode,
					400,
				);
			}
			assert.equal(
				(
					await request(creator, {
						gratefulText: "Синтетическая благодарность",
						offerText: "Синтетическое предложение",
						orderContact: "",
						bestieText: "Синтетическое объявление",
						bestieContact: "",
						infrastructureCost: 1600,
						infrastructureText: "Содержание — {cost} рублей.",
						cardNumber: specimen,
					})
				).statusCode,
				200,
			);
			const owner = (await request(creator)).json();
			assert.ok(owner.cardNumber === specimen);
			assert.equal(owner.cardPublished, false);
			assert.equal(owner.cardPublicationEnabled, false);
			const response = await request(member);
			assert.equal(response.headers["cache-control"], "no-store");
			const publicView = response.json();
			assert.equal(publicView.cardNumber, null);
			assert.equal(publicView.infrastructureCost, 1600);
			assert.equal(publicView.bestieText, "Синтетическое объявление");
			const raw = (
				await pool.query(
					"SELECT encrypted_card,content FROM author_pages WHERE id",
				)
			).rows[0];
			assert.ok(
				Buffer.isBuffer(raw.encrypted_card) &&
					!raw.encrypted_card.includes(Buffer.from(specimen)),
			);
			assert.ok(!JSON.stringify(raw.content).includes(specimen));
			assert.ok(
				(await authorRepository(canRead, config).read(creator)).cardNumber ===
					specimen,
			);
			const publishedConfig = loadConfig({
				...env,
				AUTHOR_CARD_PUBLIC: "true",
			});
			assert.ok(
				(await authorRepository(canRead, publishedConfig).read(member))
					.cardNumber === specimen,
			);
			assert.throws(() =>
				loadConfig({ ...env, AUTHOR_CARD_PUBLIC: "true", AUTHOR_CARD_KEY: "" }),
			);
			assert.equal(
				(await request(creator, { cardNumber: "" })).statusCode,
				200,
			);
			assert.equal((await request(creator)).json().cardNumber, null);
		} finally {
			await pool.query(
				"UPDATE author_pages SET content=$1,encrypted_card=$2 WHERE id",
				[JSON.stringify(before.content), before.encrypted_card],
			);
		}
	} finally {
		await app.close();
		await Promise.all([pool.end(), canRead.end()]);
	}
});
