import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import {
	authorDefaults,
	type AuthorPages,
	type AuthorPatch,
} from "@pora/shared";
import type { Config } from "./config.ts";
import { ApiError } from "./errors.ts";

type Settings = Pick<
	Config,
	"appCreatorId" | "authorCardKey" | "authorCardPublic"
>;
const context = Buffer.from("pora-siyat:author-pages:card:v1");
const telegram = /^(?:@|(?:https:\/\/)?t\.me\/)([a-z][a-z0-9_]{3,31})$/i;
const text = { type: "string", maxLength: 6000 };

export function authorRepository(pool: pg.Pool, config: Settings) {
	const key =
		config.authorCardKey && Buffer.from(config.authorCardKey, "base64url");
	const canEdit = (userId: number) => userId === config.appCreatorId;
	async function read(userId: number): Promise<AuthorPages> {
		const {
			rows: [stored],
		} = await pool.query<{
			content: Partial<typeof authorDefaults>;
			encrypted_card: Buffer | null;
		}>("SELECT content,encrypted_card FROM author_pages WHERE id");
		if (!stored) throw new ApiError(503, "AUTHOR_SETTINGS_UNAVAILABLE");
		const isCreator = canEdit(userId);
		let cardNumber: string | null = null;
		if (
			key &&
			stored.encrypted_card &&
			(isCreator || config.authorCardPublic)
		) {
			const [iv, tag, body] = [
				stored.encrypted_card.subarray(0, 12),
				stored.encrypted_card.subarray(12, 28),
				stored.encrypted_card.subarray(28),
			];
			const cipher = createDecipheriv("aes-256-gcm", key, iv);
			cipher.setAAD(context);
			cipher.setAuthTag(tag);
			cardNumber = Buffer.concat([
				cipher.update(body),
				cipher.final(),
			]).toString("utf8");
		}
		return {
			...authorDefaults,
			...stored.content,
			canEdit: isCreator,
			cardEditingAvailable: isCreator && Boolean(key),
			cardNumber,
			cardPublished: config.authorCardPublic && Boolean(cardNumber),
			cardPublicationEnabled: config.authorCardPublic,
		};
	}
	return {
		read,
		async save(userId: number, patch: AuthorPatch) {
			if (!canEdit(userId)) throw new ApiError(403, "AUTHOR_CREATOR_REQUIRED");
			const { cardNumber, ...content } = patch;
			if (
				Object.values(content).some(
					(value) =>
						typeof value === "string" && /\d(?:[ -]*\d){12,18}/u.test(value),
				)
			)
				throw new ApiError(400, "AUTHOR_CARD_IN_TEXT");
			for (const field of ["orderContact", "bestieContact"] as const) {
				const contact = content[field]?.trim();
				if (contact === undefined) continue;
				const match = telegram.exec(contact);
				if (contact && !match)
					throw new ApiError(400, "AUTHOR_CONTACT_INVALID");
				content[field] = match ? `https://t.me/${match[1]}` : "";
			}
			if (
				content.infrastructureText !== undefined &&
				content.infrastructureText.split("{cost}").length !== 2
			)
				throw new ApiError(400, "AUTHOR_COST_PLACEHOLDER");
			let encrypted: Buffer | null = null;
			if (cardNumber !== undefined) {
				if (!key) throw new ApiError(503, "AUTHOR_CARD_UNAVAILABLE");
				const digits = cardNumber.replace(/\s/g, "");
				if (digits && !/^\d{13,19}$/.test(digits))
					throw new ApiError(400, "AUTHOR_CARD_INVALID");
				if (digits) {
					const iv = randomBytes(12);
					const cipher = createCipheriv("aes-256-gcm", key, iv);
					cipher.setAAD(context);
					const body = Buffer.concat([
						cipher.update(digits, "utf8"),
						cipher.final(),
					]);
					encrypted = Buffer.concat([iv, cipher.getAuthTag(), body]);
				}
			}
			const result = await pool.query(
				"UPDATE author_pages SET content=content || $1::jsonb, encrypted_card=CASE WHEN $2 THEN $3 ELSE encrypted_card END WHERE id",
				[JSON.stringify(content), cardNumber !== undefined, encrypted],
			);
			if (result.rowCount !== 1)
				throw new ApiError(503, "AUTHOR_SETTINGS_UNAVAILABLE");
			return read(userId);
		},
	};
}

export function authorRoutes(
	app: FastifyInstance,
	repo: ReturnType<typeof authorRepository>,
	authorize: (
		request: FastifyRequest,
		write?: boolean,
	) => Promise<{ userId: number }>,
) {
	app.get("/api/author-pages", async (request) =>
		repo.read((await authorize(request)).userId),
	);
	app.put<{ Body: AuthorPatch }>(
		"/api/author-pages",
		{
			schema: {
				body: {
					type: "object",
					additionalProperties: false,
					minProperties: 1,
					properties: {
						gratefulText: text,
						offerText: text,
						infrastructureText: text,
						bestieText: text,
						orderContact: { type: "string", maxLength: 60 },
						bestieContact: { type: "string", maxLength: 60 },
						infrastructureCost: {
							type: "integer",
							minimum: 0,
							maximum: 1_000_000,
						},
						cardNumber: { type: "string", maxLength: 64 },
					},
				},
			},
		},
		async (request) =>
			repo.save((await authorize(request, true)).userId, request.body),
	);
}
