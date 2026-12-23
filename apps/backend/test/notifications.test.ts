import assert from "node:assert/strict";
import { test } from "node:test";
import { notificationEventId } from "../../frontend/src/telegram.ts";
import { notificationText } from "../src/notification-text.ts";
import { telegramSender } from "../src/notifications.ts";

test("notification copy uses Chelyabinsk time and hides absent values", () => {
	const payload = {
		title: "Тест",
		startsAt: "2026-12-09T19:30:00Z",
		price: 0,
		venue: null,
	};
	const reminder = notificationText("remind2", payload, "Asia/Yekaterinburg");
	assert.match(reminder, /10 декабря.*00:30/);
	assert.doesNotMatch(reminder, /📍|undefined|null/);
	assert.match(
		notificationText("party", payload, "Asia/Yekaterinburg"),
		/Бесплатно/,
	);
	const changed = notificationText(
		"changed",
		{
			...payload,
			venue: "Новый зал",
			price: 50000,
			previous: { startsAt: payload.startsAt, venue: null, price: 0 },
		},
		"Asia/Yekaterinburg",
	);
	assert.match(changed, /Новый адрес: Новый зал/);
	assert.match(changed, /Новая стоимость: 500/);
	assert.doesNotMatch(changed, /Новая дата|Новое время/);
});

test("transport distinguishes rate limits, forbidden, and an unknown outcome", async () => {
	const message = {
		jobId: "1",
		userId: 1,
		text: "Тест",
		webAppUrl: "https://test.example.test/?notification=catalog",
	};
	const token = "1:synthetic_token_not_used";
	const respond = (status: number, data: object) => async () =>
		Response.json(data, { status });
	assert.deepEqual(
		await telegramSender(
			token,
			respond(429, {
				ok: false,
				error_code: 429,
				parameters: { retry_after: 17 },
			}),
		)(message),
		{ state: "retry", seconds: 17, throttled: true },
	);
	assert.deepEqual(
		await telegramSender(
			token,
			respond(403, { ok: false, error_code: 403 }),
		)(message),
		{ state: "failed", blocked: true },
	);
	assert.deepEqual(
		await telegramSender(token, async () => {
			throw Error();
		})(message),
		{ state: "uncertain" },
	);
	const sent = telegramSender(token, async (_url, options) => {
		const body = JSON.parse(String(options?.body));
		assert.equal(body.chat_id, 1);
		assert.equal(body.parse_mode, undefined);
		assert.deepEqual(body.reply_markup.inline_keyboard[0][0], {
			text: "Открыть «Пора сиять»",
			web_app: { url: message.webAppUrl },
		});
		return Response.json({ ok: true, result: { message_id: 123 } });
	});
	assert.deepEqual(await sent(message), { state: "sent", messageId: 123 });
});

test("notification routes support native buttons, legacy Telegram launch data and catalog fallback", () => {
	const id = "e578f64c-4c0b-469d-9bc5-f0d362677be0";
	const base = "https://test.example.test/";
	const target = `event_${id}`;
	for (const url of [
		`?notification=${target}`,
		`?tgWebAppStartParam=${target}`,
		`#tgWebAppStartParam=${target}`,
	]) {
		assert.equal(notificationEventId("", new URL(url, base)), id);
	}
	assert.equal(notificationEventId(`start_param=${target}`, new URL(base)), id);
	assert.equal(
		notificationEventId(
			`start_param=${target}`,
			new URL("?notification=catalog", base),
		),
		null,
	);
	assert.equal(
		notificationEventId("", new URL("?notification=event_..%2Fprofile", base)),
		null,
	);
});
