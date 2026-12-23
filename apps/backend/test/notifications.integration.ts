import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { test } from "node:test";
import type { EventInput } from "@pora/shared";
import Fastify from "fastify";
import { catalogRepository } from "../src/catalog.ts";
import { createPool } from "../src/db.ts";
import { notificationWebhook } from "../src/notification-webhook.ts";
import {
	deliverNotification,
	type NotificationDelivery,
	writeAccess,
} from "../src/notifications.ts";

test("PostgreSQL: paid participation, eight notifications, delivery and retry", async () => {
	const url = new URL(process.env.DATABASE_URL ?? "");
	assert.equal(url.origin, "null");
	assert.equal(url.hostname, "127.0.0.1");
	assert.equal(url.port, "5432");
	assert.equal(url.username, "pora_test");
	assert.equal(url.pathname, "/pora_test");
	assert.equal(url.search, "");
	const base = createPool(url.href);
	try {
		await base.query("CREATE SCHEMA IF NOT EXISTS pora_notifications_test");
	} finally {
		await base.end();
	}
	url.searchParams.set(
		"options",
		"-c search_path=pora_notifications_test -c timezone=UTC",
	);
	execFileSync(process.execPath, [resolve("apps/backend/dist/migrate.js")], {
		env: { ...process.env, MIGRATION_DATABASE_URL: url.href },
		stdio: "ignore",
	});
	const pool = createPool(url.href);
	const zone = "Asia/Yekaterinburg";
	const webhook = Fastify({ logger: false });
	const webhookSecret = "synthetic-webhook-secret-only-for-test";
	notificationWebhook(webhook, pool, webhookSecret);
	const ids = Array.from(
		{ length: 4 },
		() => 2 ** 48 + randomBytes(6).readUIntBE(0, 6),
	);
	const [owner, parties, urgent, denied] = ids as [
		number,
		number,
		number,
		number,
	];
	const repo = catalogRepository(pool, zone, undefined, [owner]);
	const eventIds: string[] = [];
	const inbox: Array<{ userId: number; text: string; webAppUrl?: string }> = [];
	const delivery: NotificationDelivery = {
		timeZone: zone,
		appOrigin: "https://test.example.test",
		isMember: async (id) => ids.includes(id),
		send: async (message) => {
			inbox.push(message);
			return { state: "sent", messageId: inbox.length };
		},
	};
	const local = (hours: number) =>
		new Date(Date.now() + (hours + 5) * 3_600_000).toISOString().slice(0, 16);
	const draft: EventInput = {
		title: "Синтетическое уведомление",
		description: "",
		categoryId: 4,
		startsLocal: local(49),
		plannedMonth: null,
		durationMinutes: 90,
		venue: "",
		dressCode: "",
		discussionUrl: "",
		priceKopecks: 60000,
		urgent: false,
	};
	const create = async (data = draft) => {
		const { id } = await repo.save(owner, data);
		eventIds.push(id);
		return id;
	};
	const jobs = async (id: string) =>
		(
			await pool.query(
				"SELECT * FROM notification_jobs WHERE event_id=$1 ORDER BY id",
				[id],
			)
		).rows;
	const drain = async (service = delivery, runner = pool) => {
		for (let i = 0; i < 60; i++) {
			// Remove only the test clock's per-recipient delay, not job scheduling.
			await pool.query(
				"UPDATE notification_jobs SET touched_at=now()-interval '2 seconds' WHERE event_id=ANY($1::uuid[]) AND status IN ('sent','failed','uncertain')",
				[eventIds],
			);
			if (!(await deliverNotification(runner, service))) return;
		}
		assert.fail("Queue did not drain");
	};
	try {
		assert.equal(
			(await pool.query("SELECT current_schema() AS name")).rows[0].name,
			"pora_notifications_test",
		);
		for (const id of ids)
			await repo.sync({
				userId: id,
				name: "Синтетический профиль",
				username: null,
			});
		await pool.query(
			"UPDATE catalog_profiles SET role='organizer' WHERE telegram_id=$1",
			[owner],
		);
		assert.equal((await repo.profile(parties)).notifyParties, false);
		assert.equal((await repo.profile(parties)).notifyUrgent, false);
		assert.equal((await repo.profile(denied)).canNotify, false);
		const update = async (payload: object, secret = webhookSecret) =>
			webhook.inject({
				method: "POST",
				url: "/api/telegram/webhook",
				headers: { "x-telegram-bot-api-secret-token": secret },
				payload,
			});
		const date = Math.floor(Date.now() / 1000);
		const privateChat = { id: denied, type: "private" };
		const start = {
			message: {
				chat: privateChat,
				from: { id: denied },
				text: "/start notifications",
				date,
			},
		};
		assert.equal((await update(start, "wrong")).statusCode, 403);
		assert.equal((await repo.profile(denied)).canNotify, false);
		assert.equal((await update(start)).statusCode, 204);
		assert.equal((await repo.profile(denied)).canNotify, true);
		assert.equal(
			(
				await update({
					my_chat_member: {
						chat: privateChat,
						date,
						new_chat_member: { status: "kicked" },
					},
				})
			).statusCode,
			204,
		);
		assert.equal((await update(start)).statusCode, 204);
		assert.equal((await repo.profile(denied)).canNotify, false);
		for (const id of [owner, parties, denied])
			await repo.preferences(id, { notifyParties: true, notifyUrgent: false });
		await repo.preferences(urgent, {
			notifyParties: false,
			notifyUrgent: true,
		});
		for (const id of [owner, parties, urgent])
			await writeAccess(pool, id, true, new Date());
		const paid = await create();
		const free = await create({ ...draft, priceKopecks: 0 });
		assert.equal((await jobs(paid)).length, 0);
		assert.equal((await jobs(free)).length, 0);
		for (const id of [paid, free]) {
			for (const person of [parties, urgent])
				await repo.participation(person, id, "confirmed");
			await assert.rejects(repo.participation(owner, id, "confirmed"), {
				code: "OWN_EVENT_PARTICIPATION",
			});
			assert.equal((await repo.read(parties, "detail", id))[0]?.attendees, 3);
			await repo.participation(parties, id, "cancelled");
			assert.equal((await repo.read(parties, "detail", id))[0]?.attendees, 2);
			assert.equal(
				(await jobs(id)).filter(
					(job) =>
						Number(job.recipient_id) === parties && job.status === "cancelled",
				).length,
				2,
			);
			await repo.participation(parties, id, "confirmed");
			await repo.participation(parties, id, "confirmed");
			assert.equal((await jobs(id)).length, 4);
			assert.equal((await repo.read(parties, "detail", id))[0]?.attendees, 3);
		}
		const paidState = await pool.query(
			"SELECT status FROM catalog_participation WHERE event_id=$1",
			[paid],
		);
		assert.deepEqual(paidState.rows, [
			{ status: "confirmed" },
			{ status: "confirmed" },
		]);
		const party = await create({ ...draft, categoryId: 2 });
		const preview = await create({
			...draft,
			categoryId: 2,
			startsLocal: null,
			plannedMonth: local(49).slice(0, 7),
			durationMinutes: null,
		});
		assert.equal(
			(await jobs(party)).some((j) => Number(j.recipient_id) === urgent),
			false,
		);
		await drain();
		await repo.save(owner, { ...draft, categoryId: 2 }, preview, 1);
		const hot = await create({ ...draft, startsLocal: local(5), urgent: true });
		await repo.participation(parties, hot, "confirmed");
		const imminent = await create({ ...draft, startsLocal: local(1) });
		await repo.participation(parties, imminent, "confirmed");
		assert.equal((await jobs(imminent)).length, 0);
		assert.equal(
			(await jobs(hot)).some((j) => j.kind === "remind24"),
			false,
		);
		assert.equal(
			(await jobs(hot)).some((j) => j.kind === "remind2"),
			true,
		);
		await drain();
		assert.equal(
			(await jobs(party)).find((j) => Number(j.recipient_id) === denied)
				?.status,
			"skipped",
		);
		assert.equal(
			inbox.some((m) => m.userId === denied || m.userId === owner),
			false,
		);

		// Personal messages are independent of both subscriptions.
		await repo.preferences(parties, {
			notifyParties: false,
			notifyUrgent: false,
		});
		await repo.preferences(urgent, {
			notifyParties: false,
			notifyUrgent: false,
		});
		await repo.save(
			owner,
			{
				...draft,
				startsLocal: local(52),
				venue: "Тестовый адрес",
				priceKopecks: 70000,
			},
			paid,
			1,
		);
		const rescheduled = await jobs(paid);
		assert.equal(rescheduled.filter((j) => j.status === "cancelled").length, 4);
		assert.equal(
			rescheduled.filter(
				(j) => j.status === "pending" && j.kind.startsWith("remind"),
			).length,
			4,
		);
		const schedule = await pool.query(
			`SELECT extract(epoch FROM (e.starts_at-j.due_at))::int AS lead
			FROM notification_jobs j JOIN catalog_events e ON e.id=j.event_id
			WHERE j.event_id=$1 AND j.kind LIKE 'remind%' AND j.status='pending' ORDER BY lead`,
			[paid],
		);
		assert.deepEqual(
			schedule.rows.map((r) => r.lead),
			[7200, 7200, 86400, 86400],
		);
		await pool.query(
			"UPDATE notification_jobs SET due_at=now() WHERE event_id=$1 AND kind LIKE 'remind%' AND status='pending'",
			[paid],
		);
		const restarted = createPool(url.href);
		try {
			await drain(delivery, restarted);
		} finally {
			await restarted.end();
		}
		await repo.cancel(owner, free);
		assert.equal(
			(await jobs(free)).filter((j) => j.status === "cancelled").length,
			4,
		);
		await drain();
		assert.equal(
			(await jobs(free)).filter(
				(j) => j.kind === "cancelled" && j.status === "sent",
			).length,
			2,
		);
		const headers = [
			"новая тематическая вечеринка",
			"кое-что особенное",
			"дата нашей вечеринки",
			"Срочно ищем",
			"завтра у тебя",
			"через два часа",
			"Небольшие изменения",
			"отменена",
		];
		for (const phrase of headers)
			assert.ok(
				inbox.some((m) => m.text.includes(phrase)),
				phrase,
			);
		assert.ok(
			inbox.some(
				(m) =>
					m.text.includes("Новый адрес: Тестовый адрес") &&
					m.text.includes("Новая стоимость"),
			),
		);
		assert.ok(
			inbox.some(
				(m) =>
					m.text.includes("отменена") &&
					m.webAppUrl === "https://test.example.test/?notification=catalog",
			),
		);
		assert.ok(
			inbox.some(
				(m) =>
					m.text.includes("завтра у тебя") && m.text.includes("Тестовый адрес"),
			),
		);
		const sentCount = inbox.length;
		await drain();
		assert.equal(inbox.length, sentCount);

		await repo.preferences(parties, {
			notifyParties: true,
			notifyUrgent: false,
		});
		const beforeUnsubscribe = await create({ ...draft, categoryId: 2 });
		await repo.preferences(parties, {
			notifyParties: false,
			notifyUrgent: false,
		});
		await drain();
		assert.equal(
			(await jobs(beforeUnsubscribe)).find(
				(j) => Number(j.recipient_id) === parties,
			)?.status,
			"skipped",
		);
		await repo.preferences(parties, {
			notifyParties: true,
			notifyUrgent: false,
		});
		const retryParty = await create({ ...draft, categoryId: 2 });
		await drain({
			...delivery,
			send: async () => ({ state: "retry", seconds: 1, throttled: true }),
		});
		const retry = (await jobs(retryParty)).find(
			(j) => Number(j.recipient_id) === parties,
		);
		assert.equal(retry?.status, "pending");
		assert.equal(retry?.attempts, 1);
		assert.equal(retry?.outcome, "RATE_LIMIT");
		await pool.query(
			"UPDATE notification_jobs SET retry_until=now(),available_at=now() WHERE id=$1",
			[retry.id],
		);
		await drain({
			...delivery,
			send: async () => ({ state: "failed", blocked: true }),
		});
		assert.equal(
			(await jobs(retryParty)).find((j) => j.id === retry.id)?.status,
			"failed",
		);
		assert.equal((await repo.profile(parties)).canNotify, false);
		const unobserved = await create({ ...draft, categoryId: 2 });
		await pool.query(
			"UPDATE notification_jobs SET status='sending' WHERE event_id=$1 AND recipient_id=$2",
			[unobserved, parties],
		);
		await drain();
		assert.equal(
			(await jobs(unobserved)).find((j) => Number(j.recipient_id) === parties)
				?.status,
			"uncertain",
		);
		for (const id of [parties, urgent]) {
			await repo.preferences(id, { notifyParties: true, notifyUrgent: false });
			await writeAccess(pool, id, true, new Date());
		}
		const historical = await create({ ...draft, categoryId: 2 });
		const {
			rows: [{ cutoff }],
		} = await pool.query<{ cutoff: string }>(
			"SELECT coalesce(max(id),0)::text AS cutoff FROM notification_jobs",
		);
		const fresh = await create({ ...draft, categoryId: 2 });
		const previousCount = inbox.length;
		await drain({
			...delivery,
			testScope: { recipientIds: [parties], afterJobId: cutoff },
		});
		const delivered = inbox.slice(previousCount);
		assert.equal(delivered.length, 1);
		assert.equal(delivered[0]?.userId, parties);
		assert.equal(
			delivered[0]?.webAppUrl,
			`https://test.example.test/?notification=event_${fresh}`,
		);
		assert.ok(
			(await jobs(historical)).every((job) => job.status === "pending"),
		);
		assert.equal(
			(await jobs(fresh)).find((job) => Number(job.recipient_id) === urgent)
				?.status,
			"pending",
		);
	} finally {
		try {
			await webhook.close();
			await pool.query(
				"DELETE FROM catalog_participation WHERE event_id=ANY($1::uuid[])",
				[eventIds],
			);
			await pool.query(
				"DELETE FROM catalog_events WHERE id=ANY($1::uuid[]) AND owner_id=$2",
				[eventIds, owner],
			);
			await pool.query(
				"DELETE FROM notification_access WHERE telegram_id=ANY($1::bigint[])",
				[ids],
			);
			await pool.query(
				"DELETE FROM catalog_profiles WHERE telegram_id=ANY($1::bigint[])",
				[ids],
			);
		} finally {
			await pool.end();
		}
	}
});
