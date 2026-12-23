import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { writeAccess } from "./notifications.ts";

type PrivateChat = { id?: number; type?: string };
type Update = {
	message?: {
		chat?: PrivateChat;
		from?: { id?: number };
		date?: number;
		text?: string;
		write_access_allowed?: object;
	};
	my_chat_member?: {
		chat?: PrivateChat;
		date?: number;
		new_chat_member?: { status?: string };
	};
};
export function notificationWebhook(
	app: FastifyInstance,
	pool: pg.Pool,
	secret: string,
	controlIds?: ReadonlySet<number>,
	permitted?: (id: number) => Promise<boolean>,
) {
	const expected = Buffer.from(secret);
	app.post("/api/telegram/webhook", async (request, reply) => {
		const supplied = request.headers["x-telegram-bot-api-secret-token"];
		const received =
			typeof supplied === "string" ? Buffer.from(supplied) : null;
		if (
			!received ||
			received.length !== expected.length ||
			!timingSafeEqual(received, expected)
		)
			return reply.code(403).send({ error: "WEBHOOK_FORBIDDEN" });
		const update = request.body as Update | null;
		const message = update?.message;
		const membership = update?.my_chat_member;
		let allowed: boolean | undefined;
		if (
			message?.write_access_allowed ||
			(message?.from?.id === message?.chat?.id &&
				typeof message?.text === "string" &&
				/^\/start(?:\s|$)/.test(message.text))
		)
			allowed = true;
		if (["kicked", "left"].includes(membership?.new_chat_member?.status ?? ""))
			allowed = false;
		const subject = allowed === false ? membership : message;
		const id = subject?.chat?.id;
		const timestamp = subject?.date;
		if (
			allowed !== undefined &&
			subject?.chat?.type === "private" &&
			typeof id === "number" &&
			Number.isSafeInteger(id) &&
			id > 0 &&
			id < 2 ** 52 &&
			(!controlIds || controlIds.has(id)) &&
			typeof timestamp === "number" &&
			Number.isSafeInteger(timestamp) &&
			timestamp > 0 &&
			timestamp <= Date.now() / 1000 + 30
		) {
			if (!permitted || await permitted(id)) await writeAccess(pool, id, allowed, new Date(timestamp * 1000));
		}
		return reply.code(204).send();
	});
}
