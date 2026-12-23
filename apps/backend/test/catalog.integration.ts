import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import type { Catalog, EventInput, Profile } from "@pora/shared";
import { catalogRepository } from "../src/catalog.ts";
import { loadConfig } from "../src/config.ts";
import { createPool } from "../src/db.ts";
import { createServer } from "../src/server.ts";
import { postgresSessions } from "../src/sessions.ts";

const token = "123456:example_token_only_for_tests";
const origin = "https://example.test";
const date = (hour: number) =>
	new Date(Date.now() + (hour + 5) * 3_600_000).toISOString().slice(0, 16);

function signedInput(userId: number) {
	const values = new URLSearchParams({
		user: JSON.stringify({ id: userId, first_name: "Синтетический профиль", username: `test_${userId}` }),
		auth_date: String(Math.floor(Date.now() / 1000)),
		query_id: randomBytes(8).toString("hex"),
	});
	values.sort();
	const secret = createHmac("sha256", "WebAppData").update(token).digest();
	values.set(
		"hash",
		createHmac("sha256", secret)
			.update([...values].map(([key, value]) => `${key}=${value}`).join("\n"))
			.digest("hex"),
	);
	return values.toString();
}

test("каталог PostgreSQL: роли, единое событие, ссылки, время, участие и приватность", async () => {
	const rawUrl = process.env.DATABASE_URL;
	const url = rawUrl ? new URL(rawUrl) : null;
	assert.ok(
		url?.hostname === "127.0.0.1" &&
			url.pathname === "/pora_test" &&
			url.username === "pora_test",
		"Допускается только локальная база pora_test",
	);
	assert.equal(url.port, "5432");
	assert.equal(url.search, "");
	url.searchParams.set(
		"options",
		"-c search_path=pora_telegram_test -c timezone=UTC",
	);
	const pool = createPool(url.href);
	const knownIds = Array.from(
		{ length: 4 },
		() => randomBytes(6).readUIntBE(0, 6) + 2 ** 48,
	);
	const [member, organizer, outsider, cohost] = knownIds as [
		number,
		number,
		number,
		number,
	];
	const config = loadConfig({
		NODE_ENV: "test",
		APP_ORIGIN: origin,
		AUTH_ENABLED: "true",
		DATABASE_URL: url.href,
		TELEGRAM_BOT_TOKEN: token,
		TELEGRAM_CHAT_ID: "-12345",
		LOG_LEVEL: "silent",
		APP_TIME_ZONE: "Asia/Yekaterinburg",
	});
	const repository = catalogRepository(pool, config.timeZone, undefined, [
		organizer,
		cohost,
	]);
	const app = createServer(
		config,
		{
			sessions: postgresSessions(pool),
			isMember: async (id) => id !== outsider,
		},
		undefined,
		repository,
	);
	const created: string[] = [];
	let ownedProfiles = false;
	async function login(id: number) {
		return app.inject({
			method: "POST",
			url: "/api/auth/telegram",
			headers: { origin },
			payload: { initData: signedInput(id) },
		});
	}
	async function client(id: number) {
		const response = await login(id);
		assert.equal(response.statusCode, 200);
		const cookie = String(response.headers["set-cookie"]).split(";")[0] ?? "";
		return (
			method: "GET" | "POST" | "PUT",
			path: string,
			payload?: Record<string, unknown>,
			from = origin,
		) =>
			app.inject({
				method,
				url: path,
				headers: { cookie, origin: from },
				payload,
			});
	}
	try {
		assert.equal(
			(
				await pool.query(
					"SELECT 1 FROM catalog_profiles WHERE telegram_id=ANY($1::bigint[]) UNION ALL SELECT 1 FROM auth_sessions WHERE telegram_user_id=ANY($1::bigint[])",
					[knownIds],
				)
			).rowCount,
			0,
		);
		ownedProfiles = true;
		const user = await client(member);
		const host = await client(organizer);
		const secondHost = await client(cohost);
		assert.equal((await login(outsider)).statusCode, 403);
		assert.equal((await app.inject("/api/catalog")).statusCode, 401);
		await pool.query(
			"UPDATE catalog_profiles SET role='organizer' WHERE telegram_id=$1",
			[organizer],
		);
		const profile = (await user("GET", "/api/catalog/profile")).json<Profile>();
		assert.equal(profile.name, "Синтетический профиль");
		assert.equal(profile.notifyParties, false);
		assert.equal(profile.notifyUrgent, false);
		assert.equal(
			(
				await user("PUT", "/api/catalog/preferences", {
					notifyParties: true,
					notifyUrgent: false,
				})
			).json<Profile>().notifyParties,
			true,
		);
		const minimal = { categoryId: 4, title: "Минимум", startsLocal: date(3) };
		async function create(payload: Record<string, unknown>) {
			const result = await user("POST", "/api/catalog", payload);
			assert.equal(result.statusCode, 201);
			const id = result.json<{ id: string }>().id;
			created.push(id);
			return `/api/catalog/${id}`;
		}
		async function invalid(payload: Record<string, unknown>, code: string) {
			const result = await user("POST", "/api/catalog", payload);
			assert.equal(result.statusCode, 400);
			assert.equal(result.json().error, code);
		}
		const sparse = await create(minimal);
		const sparseDetails = (await user("GET", sparse)).json();
		assert.equal(sparseDetails.priceKopecks, 0);
		assert.equal(sparseDetails.attendees, 1);
		assert.equal(sparseDetails.durationMinutes, null);
		assert.equal(sparseDetails.description, "");
		assert.equal(sparseDetails.format, undefined);
		assert.equal(sparseDetails.artwork, undefined);
		const interestPath = `${sparse}/participation`;
		await pool.query(
			"INSERT INTO catalog_participation(event_id,telegram_id,status) VALUES ($1,$2,'interested')",
			[sparse.split("/").at(-1), organizer],
		);
		assert.deepEqual((await user("GET", sparse)).json().interestedUsernames, [`test_${organizer}`]);
		assert.equal((await app.inject(sparse)).statusCode, 401);
		for (const [action, expectedInterest, expectedAttendees] of [
			["interested", 1, 1],
			["confirmed", 0, 2],
			["cancelled", 0, 1],
			["interested", 1, 1],
			["cancelled", 0, 1],
		] as const) {
			assert.equal(
				(await host("PUT", interestPath, { action })).statusCode,
				204,
			);
			const counts = (await user("GET", sparse)).json();
			assert.equal(counts.interestedCount, expectedInterest);
			assert.equal(counts.attendees, expectedAttendees);
			assert.deepEqual(counts.attendeeUsernames, expectedAttendees === 2 ? [`test_${organizer}`] : []);
			assert.deepEqual(counts.interestedUsernames, expectedInterest ? [`test_${organizer}`] : []);
			if (action === "confirmed")
				assert.equal(
					(await host("PUT", interestPath, { action: "interested" }))
						.statusCode,
					409,
				);
		}
		const paid = await create({
			...minimal,
			paid: true,
			priceKopecks: 60050,
			durationMinutes: 90,
		});
		assert.equal((await user("GET", paid)).json().durationMinutes, 90);
		assert.equal((await user("GET", paid)).json().priceKopecks, 60050);
		for (const [action, count] of [
			["confirmed", 2],
			["cancelled", 1],
			["confirmed", 2],
		] as const) {
			assert.equal(
				(await host("PUT", `${paid}/participation`, { action })).statusCode,
				204,
			);
			const paymentFree = (await host("GET", paid)).json();
			assert.equal(paymentFree.attendees, count);
			assert.equal(paymentFree.participation, action);
			assert.equal(paymentFree.paymentStatus, undefined);
		}
		await invalid({ ...minimal, paid: true }, "EVENT_PRICE_INVALID");
		await invalid(
			{ ...minimal, paid: true, priceKopecks: -1 },
			"EVENT_PRICE_INVALID",
		);
		await invalid(
			{ ...minimal, durationMinutes: 59 },
			"EVENT_DURATION_INVALID",
		);
		await invalid({ ...minimal, startsLocal: date(-1) }, "EVENT_DATE_PAST");
		await invalid(
			{ ...minimal, startsLocal: undefined },
			"EVENT_START_REQUIRED",
		);
		await invalid({ ...minimal, title: undefined }, "EVENT_TITLE_REQUIRED");
		await invalid(
			{ ...minimal, categoryId: undefined },
			"EVENT_CATEGORY_REQUIRED",
		);
		await invalid(
			{ ...minimal, discussionUrl: "https://example.test/1" },
			"EVENT_LINK_INVALID",
		);
		await invalid(
			{ ...minimal, startsLocal: date(24 + 1 / 30), urgent: true },
			"EVENT_URGENT_INVALID",
		);
		const boundary = await create({
			...minimal,
			startsLocal: date(24),
			urgent: true,
		});
		assert.equal((await user("GET", boundary)).json().urgent, true);
		assert.equal((await user("GET", sparse)).json().urgent, false);
		const sparseId = sparse.split("/").at(-1);
		await assert.rejects(
			pool.query("UPDATE catalog_events SET duration_minutes=59 WHERE id=$1", [
				sparseId,
			]),
			{ code: "23514" },
		);
		assert.equal(
			(await host("PUT", `${sparse}/participation`, { action: "confirmed" }))
				.statusCode,
			204,
		);
		assert.equal((await host("POST", `${sparse}/cancel`)).statusCode, 409);
		assert.equal(
			(
				await user(
					"POST",
					`${sparse}/cancel`,
					undefined,
					"https://other.example",
				)
			).statusCode,
			403,
		);
		assert.equal((await user("POST", `${sparse}/cancel`)).statusCode, 204);
		assert.equal((await user("GET", sparse)).statusCode, 404);
		assert.equal(
			(
				await pool.query(
					"SELECT status FROM catalog_participation WHERE event_id=$1 AND telegram_id=$2",
					[sparseId, organizer],
				)
			).rows[0]?.status,
			"confirmed",
		);
		assert.equal(
			(await host("PUT", `${sparse}/participation`, { action: "confirmed" }))
				.statusCode,
			409,
		);
		assert.ok(
			!(await user("GET", "/api/catalog"))
				.json<Catalog>()
				.items.some((item) => `/api/catalog/${item.id}` === sparse),
		);
		await pool.query(
			"UPDATE catalog_profiles SET role='admin' WHERE telegram_id=$1",
			[organizer],
		);
		assert.equal((await host("POST", `${paid}/cancel`)).statusCode, 204);
		assert.equal((await user("GET", paid)).statusCode, 404);
		const cancelled = await pool.query(
			"SELECT cancelled_by, cancelled_at FROM catalog_events WHERE id=$1",
			[paid.split("/").at(-1)],
		);
		assert.equal(Number(cancelled.rows[0]?.cancelled_by), organizer);
		assert.ok(cancelled.rows[0]?.cancelled_at);
		await pool.query(
			"UPDATE catalog_profiles SET role='organizer' WHERE telegram_id=$1",
			[organizer],
		);
		const draft: EventInput = {
			categoryId: 4,
			title: "Синтетическая встреча",
			description: "Тест",
			startsLocal: date(2),
			plannedMonth: null,
			durationMinutes: 60,
			venue: "Тестовый адрес",

			dressCode: "",
			discussionUrl: "https://t.me/example_test/12",
			priceKopecks: 0,
			urgent: true,
		};
		const preview = {
			...draft,
			categoryId: 2,
			startsLocal: null,
			plannedMonth: date(48).slice(0, 7),
			durationMinutes: null,
			urgent: false,
		};
		assert.equal(
			(await user("POST", "/api/catalog", { ...draft, categoryId: 2 }))
				.statusCode,
			403,
		);
		assert.equal(
			(await user("POST", "/api/catalog", { ...preview, categoryId: 4 }))
				.statusCode,
			403,
		);
		const outsideTheme = await host("POST", "/api/catalog", {
			...preview,
			categoryId: 4,
		});
		assert.equal(outsideTheme.statusCode, 400);
		assert.equal(outsideTheme.json().error, "EVENT_PREVIEW_CATEGORY");
		assert.equal(
			(
				await user(
					"POST",
					"/api/catalog",
					{ ...draft },
					"https://other.example",
				)
			).statusCode,
			403,
		);
		assert.equal(
			(
				await user("POST", "/api/catalog", {
					...draft,
					discussionUrl: "https://t.me.example.net/topic/12",
				})
			).statusCode,
			400,
		);
		assert.equal(
			(await user("POST", "/api/catalog", { ...draft, startsLocal: date(27) }))
				.statusCode,
			400,
		);
		assert.equal(
			(await user("POST", "/api/catalog", { ...draft, ownerId: organizer }))
				.statusCode,
			400,
		);
		const saved = await user("POST", "/api/catalog", { ...draft });
		assert.equal(saved.statusCode, 201);
		const id = saved.json<{ id: string }>().id;
		created.push(id);
		const path = `/api/catalog/${id}`;
		const ownJoin = await user("PUT", `${path}/participation`, {
			action: "confirmed",
		});
		assert.equal(ownJoin.statusCode, 409);
		assert.equal(ownJoin.json().error, "OWN_EVENT_PARTICIPATION");
		const ownRows = () =>
			pool.query(
				"SELECT status FROM catalog_participation WHERE event_id=$1 AND telegram_id=$2",
				[id, member],
			);
		assert.equal((await ownRows()).rowCount, 0);
		// Previously stored self-participation is preserved but never counted twice.
		await pool.query(
			"INSERT INTO catalog_participation (event_id,telegram_id,status) VALUES ($1,$2,'confirmed')",
			[id, member],
		);
		const before = (await user("GET", path)).json();
		assert.equal(before.urgent, true);
		assert.equal(before.attendees, 1);
		assert.equal(
			new Date(Date.parse(before.startsAt) + 5 * 3_600_000)
				.toISOString()
				.slice(0, 16),
			draft.startsLocal,
		);
		assert.equal(
			(await host("PUT", path, { ...draft, version: 1 })).statusCode,
			409,
		);
		assert.equal(
			(
				await user("PUT", path, {
					...draft,
					title: "Обновлённая встреча",
					version: 1,
				})
			).statusCode,
			200,
		);
		assert.equal(
			(await user("PUT", path, { ...draft, version: 1 })).statusCode,
			409,
		);
		const active = (await user("GET", "/api/catalog"))
			.json<Catalog>()
			.items.filter((item) => item.id === id);
		assert.equal(active.length, 1);
		assert.equal(active[0]?.title, "Обновлённая встреча");
		const joins = await Promise.all([
			host("PUT", `${path}/participation`, { action: "confirmed" }),
			host("PUT", `${path}/participation`, { action: "confirmed" }),
		]);
		assert.deepEqual(
			joins.map((result) => result.statusCode),
			[204, 204],
		);
		const details = (await user("GET", path)).json();
		assert.equal(details.attendees, 2);
		assert.equal(details.participation, "confirmed");
		assert.deepEqual((await ownRows()).rows, [{ status: "confirmed" }]);
		assert.deepEqual(
			Object.keys(details).filter((key) =>
				/payment|payer|participant/i.test(key),
			),
			[],
		);
		assert.equal(
			(await user("GET", `${path}/payments/${organizer}`)).statusCode,
			404,
		);
		assert.equal(
			(
				await host("PUT", `${path}/participation`, {
					action: "confirmed",
					paymentStatus: "paid",
				})
			).statusCode,
			400,
		);
		assert.equal(
			(await host("PUT", `${path}/participation`, { action: "cancelled" }))
				.statusCode,
			204,
		);
		assert.equal((await user("GET", path)).json().attendees, 1);
		const year = new Date(Date.now() + 5 * 3_600_000).getUTCFullYear() + 1;
		for (const [month, code] of [
			[null, "EVENT_PLANNED_MONTH_REQUIRED"],
			[`${year}–04`, "EVENT_PLANNED_MONTH_REQUIRED"],
			["2000-01", "EVENT_PLANNED_MONTH_PAST"],
		] as const) {
			const rejected = await host("POST", "/api/catalog", {
				...preview,
				plannedMonth: month,
			});
			assert.equal(rejected.statusCode, 400);
			assert.equal(rejected.json().error, code);
		}
		const announced = await host("POST", "/api/catalog", {
			...preview,
			plannedMonth: `${year}-04`,
		});
		assert.equal(announced.statusCode, 201);
		const announceId = announced.json<{ id: string }>().id;
		created.push(announceId);
		const announcePath = `/api/catalog/${announceId}`;
		const originalPreview = (await user("GET", announcePath)).json();
		assert.equal(originalPreview.startsAt, null);
		assert.equal(originalPreview.plannedMonth, `${year}-04`);
		assert.equal(
			(await secondHost("GET", "/api/catalog/profile")).json().canManageThemes,
			true,
		);
		assert.equal(
			(await user("GET", "/api/catalog/profile")).json().canManageThemes,
			false,
		);
		await pool.query(
			"UPDATE catalog_profiles SET role='admin' WHERE telegram_id=$1",
			[member],
		);
		assert.equal(
			(
				await user("POST", "/api/catalog", {
					...preview,
					plannedMonth: `${year}-05`,
				})
			).statusCode,
			403,
		);
		assert.equal(
			(await user("POST", `${announcePath}/cancel`)).statusCode,
			409,
		);
		await pool.query(
			"UPDATE catalog_profiles SET role='member' WHERE telegram_id=$1",
			[member],
		);
		assert.equal(
			(
				await secondHost("PUT", announcePath, {
					...preview,
					plannedMonth: `${year}-05`,
					version: 1,
				})
			).statusCode,
			200,
		);
		assert.equal(
			(await user("GET", announcePath)).json().plannedMonth,
			`${year}-05`,
		);
		assert.equal(
			(
				await user("PUT", `${announcePath}/participation`, {
					action: "interested",
				})
			).statusCode,
			204,
		);
		assert.equal(
			(
				await host("PUT", announcePath, {
					...draft,
					categoryId: 2,
					startsLocal: `${year}-05-15T12:00`,
					urgent: false,
					version: 2,
				})
			).statusCode,
			200,
		);
		const converted = (await user("GET", announcePath)).json();
		assert.equal(converted.participation, "interested");
		assert.equal(converted.interestedCount, 1);
		assert.equal(converted.attendees, 1);
		assert.equal(typeof converted.startsAt, "string");
		assert.equal(converted.plannedMonth, null);
		const disposable = await host("POST", "/api/catalog", {
			...draft,
			categoryId: 2,
			urgent: false,
		});
		assert.equal(disposable.statusCode, 201);
		const disposableId = disposable.json<{ id: string }>().id;
		created.push(disposableId);
		assert.equal(
			(await secondHost("POST", `/api/catalog/${disposableId}/cancel`))
				.statusCode,
			204,
		);
		assert.deepEqual(
			(
				await pool.query(
					"SELECT kind FROM notification_jobs WHERE event_id=$1 AND recipient_id=$2 ORDER BY id",
					[announceId, member],
				)
			).rows,
			[{ kind: "preview" }, { kind: "party_date" }],
		);
		await pool.query(
			"UPDATE catalog_events SET starts_at=now()-interval '2 hours' WHERE id=ANY($1::uuid[])",
			[created],
		);
		assert.equal((await user("GET", path)).statusCode, 404);
		const archive = (
			await user("GET", "/api/catalog?view=archive")
		).json<Catalog>().items;
		assert.equal(
			archive.some((item) => item.id === id),
			false,
		);
		assert.equal(archive.find((item) => item.id === announceId)?.urgent, false);
		assert.equal(
			archive.find((item) => item.id === announceId)?.participation,
			null,
		);

		// 31 December, 23:30 in Chelyabinsk. The UTC date changes later.
		const starts = "2030-12-31T18:30:00Z";
		const midnight = "2030-12-31T19:00:00Z";
		const withDuration = boundary.split("/").at(-1);
		await pool.query(
			"UPDATE catalog_events SET starts_at=$1, duration_minutes=NULL WHERE id=ANY($2::uuid[])",
			[starts, [id, announceId]],
		);
		await pool.query(
			"UPDATE catalog_events SET starts_at=$1, duration_minutes=90 WHERE id=$2",
			[starts, withDuration],
		);
		const readAt = (eventId: string, view: string, asOf: string) =>
			repository.read(member, view, eventId, new Date(asOf));
		const beforeStart = await readAt(id, "active", "2030-12-31T18:29:59Z");
		assert.equal(beforeStart[0]?.urgent, true);
		const stillActive = await readAt(id, "active", "2030-12-31T18:59:59.999Z");
		assert.equal(stillActive.length, 1);
		assert.equal(
			new Date(stillActive[0]?.endsAt ?? "").toISOString(),
			new Date(midnight).toISOString(),
		);
		assert.equal(stillActive[0]?.urgent, false);
		assert.equal(stillActive[0]?.attendees, 1);
		assert.equal(
			(await readAt(id, "organized", "2030-12-31T18:59:59.999Z")).length,
			1,
		);
		assert.equal((await readAt(id, "detail", midnight)).length, 0);
		assert.equal((await readAt(id, "active", midnight)).length, 0);
		assert.equal((await readAt(id, "organized", midnight)).length, 0);
		assert.equal((await readAt(id, "archive", midnight)).length, 0);
		assert.equal(
			(await readAt(announceId, "archive", "2030-12-31T18:59:59.999Z")).length,
			0,
		);
		const archivedParty = await readAt(announceId, "archive", midnight);
		assert.equal(archivedParty.length, 1);
		assert.equal(archivedParty[0]?.attendees, 0);
		assert.equal(archivedParty[0]?.participation, null);
		assert.ok(withDuration);
		assert.equal((await readAt(withDuration, "active", midnight)).length, 1);
		assert.equal(
			(await readAt(withDuration, "active", "2030-12-31T20:00:00Z")).length,
			0,
		);
	} finally {
		try {
			await app.close();
			if (ownedProfiles) {
				await pool.query(
					"DELETE FROM catalog_participation WHERE event_id=ANY($1::uuid[])",
					[created],
				);
				await pool.query(
					"DELETE FROM catalog_events WHERE id=ANY($1::uuid[]) AND owner_id=ANY($2::bigint[])",
					[created, knownIds],
				);
				await pool.query(
					"DELETE FROM auth_sessions WHERE telegram_user_id=ANY($1::bigint[])",
					[knownIds],
				);
				await pool.query(
					"DELETE FROM catalog_profiles WHERE telegram_id=ANY($1::bigint[])",
					[knownIds],
				);
			}
		} finally {
			await pool.end();
		}
	}
});
