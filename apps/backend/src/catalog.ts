import type {
	FastifyInstance,
	FastifyRequest,
	FastifySchemaValidationError,
} from "fastify";
import type pg from "pg";
import type { CatalogEvent, EventInput, Profile } from "@pora/shared";
import { ApiError } from "./errors.ts";
import { writeAccess } from "./notifications.ts";

interface Actor {
	userId: number;
}
interface Identity extends Actor {
	name: string;
	username: string | null;
	writeAccess?: { allowed: boolean; observedAt: Date };
}

export function catalogRepository(
	pool: pg.Pool,
	timeZone: string,
	appLink?: string,
	themeManagers: readonly (number | undefined)[] = [],
) {
	const canManageThemes = (userId: number) => themeManagers.includes(userId);
	const notificationBotUrl = appLink
		? `https://t.me/${new URL(appLink).pathname.split("/")[1]}?start=notifications`
		: undefined;
	async function profile(userId: number): Promise<Profile> {
		const { rows } = await pool.query<Omit<Profile, "timeZone" | "canManageThemes">>(
			`SELECT p.display_name AS name, p.username, p.role, p.notify_urgent AS "notifyUrgent",
				p.notify_parties AS "notifyParties",coalesce(a.allowed,false) AS "canNotify"
				FROM catalog_profiles p LEFT JOIN notification_access a USING (telegram_id) WHERE p.telegram_id=$1`,
			[userId],
		);
		if (!rows[0]) throw new ApiError(401, "PROFILE_REQUIRED");
		return { ...rows[0], timeZone, notificationBotUrl, canManageThemes: canManageThemes(userId) };
	}

	return {
		async sync(identity: Identity) {
			await pool.query(
				`INSERT INTO catalog_profiles (telegram_id,display_name,username) VALUES ($1,$2,$3)
        ON CONFLICT (telegram_id) DO UPDATE SET display_name=EXCLUDED.display_name,username=EXCLUDED.username`,
				[identity.userId, identity.name, identity.username],
			);
			if (identity.writeAccess)
				await writeAccess(
					pool,
					identity.userId,
					identity.writeAccess.allowed,
					identity.writeAccess.observedAt,
				);
		},
		profile,
		async preferences(
			userId: number,
			input: Pick<Profile, "notifyUrgent" | "notifyParties">,
		) {
			await pool.query(
				"UPDATE catalog_profiles SET notify_urgent=$2,notify_parties=$3 WHERE telegram_id=$1",
				[userId, input.notifyUrgent, input.notifyParties],
			);
			return profile(userId);
		},
		async read(userId: number, view: string, id?: string, asOf?: Date) {
			const { rows } = await pool.query<CatalogEvent>(
				`SELECT e.id,e.title,coalesce(e.description,'') AS description,e.category_id AS "categoryId",e.starts_at AS "startsAt",
        timing.ends_at AS "endsAt",to_char(e.planned_month,'YYYY-MM') AS "plannedMonth",e.duration_minutes AS "durationMinutes",
        coalesce(e.venue,'') AS venue,coalesce(e.dress_code,'') AS "dressCode",
        coalesce(e.discussion_url,'') AS "discussionUrl",e.price_kopecks AS "priceKopecks",
        coalesce(e.urgent AND e.starts_at > timing.as_of AND e.starts_at <= timing.as_of+interval '24 hours',false) AS urgent,
        e.version,(e.owner_id=$1) AS mine,p.display_name AS author,p.username,
        CASE WHEN timing.ends_at > timing.as_of
          THEN 1 + (SELECT count(*)::int FROM catalog_participation a WHERE a.event_id=e.id AND a.status='confirmed' AND a.telegram_id<>e.owner_id) ELSE 0 END AS attendees,
        CASE WHEN timing.ends_at > timing.as_of OR e.planned_month >= date_trunc('month',timing.as_of AT TIME ZONE $3)::date
          THEN (SELECT count(*)::int FROM catalog_participation a WHERE a.event_id=e.id AND a.status='interested' AND a.telegram_id<>e.owner_id)
          ELSE 0 END AS "interestedCount", mine.status AS participation,
        CASE WHEN $2='detail' AND timing.ends_at > timing.as_of THEN ARRAY(
          SELECT DISTINCT person.username FROM catalog_participation a JOIN catalog_profiles person ON person.telegram_id=a.telegram_id
          WHERE a.event_id=e.id AND a.status='confirmed' AND a.telegram_id<>e.owner_id AND person.username IS NOT NULL
          ORDER BY person.username
        ) END AS "attendeeUsernames",
        CASE WHEN $2='detail' AND (timing.ends_at > timing.as_of OR e.planned_month >= date_trunc('month',timing.as_of AT TIME ZONE $3)::date) THEN ARRAY(
          SELECT DISTINCT person.username FROM catalog_participation a JOIN catalog_profiles person ON person.telegram_id=a.telegram_id
          WHERE a.event_id=e.id AND a.status='interested' AND a.telegram_id<>e.owner_id AND person.username IS NOT NULL
          ORDER BY person.username
        ) END AS "interestedUsernames"
        FROM catalog_events e JOIN catalog_profiles p ON p.telegram_id=e.owner_id
        CROSS JOIN LATERAL (
          SELECT coalesce(
            e.starts_at + e.duration_minutes * interval '1 minute',
            ((e.starts_at AT TIME ZONE $3)::date + 1)::timestamp AT TIME ZONE $3
          ) AS ends_at, coalesce($5::timestamptz,now()) AS as_of
        ) timing
        LEFT JOIN catalog_participation mine ON mine.event_id=e.id AND mine.telegram_id=$1
          AND (e.starts_at IS NULL OR timing.ends_at > timing.as_of)
        WHERE e.cancelled_at IS NULL AND ($4::uuid IS NULL OR e.id=$4)
        AND CASE
          WHEN $2='archive' THEN e.category_id=2 AND timing.ends_at<=timing.as_of
          WHEN $2='detail' THEN e.category_id=2 OR timing.ends_at>timing.as_of
            OR e.planned_month>=date_trunc('month',timing.as_of AT TIME ZONE $3)::date OR (e.owner_id=$1 AND e.starts_at IS NULL)
          WHEN $2='organized' THEN e.owner_id=$1 AND (e.starts_at IS NULL OR timing.ends_at>timing.as_of)
          ELSE timing.ends_at>timing.as_of OR e.planned_month>=date_trunc('month',timing.as_of AT TIME ZONE $3)::date
        END
        ORDER BY coalesce(e.starts_at AT TIME ZONE $3,e.planned_month::timestamp),e.id LIMIT 500`,
				[userId, view, timeZone, id ?? null, asOf ?? null],
			);
			return rows;
		},
		async save(
			userId: number,
			data: EventInput,
			id?: string,
			version?: number,
		) {
			const manageThemes = canManageThemes(userId);
			if (
				(data.categoryId === 2 ||
					(!data.startsLocal && Boolean(data.plannedMonth))) &&
				!manageThemes
			) {
				throw new ApiError(403, "ORGANIZER_REQUIRED");
			}
			if (!data.startsLocal && data.plannedMonth && data.categoryId !== 2)
				throw new ApiError(400, "EVENT_PREVIEW_CATEGORY");
			const input = {
				...data,
				title: data.title.trim(),
				description: data.description?.trim() || null,
				venue: data.venue?.trim() || null,
				dressCode: data.dressCode?.trim() || null,
				discussionUrl: data.discussionUrl?.trim() || null,
				startsLocal: data.startsLocal ?? null,
				plannedMonth: data.plannedMonth ?? null,
				durationMinutes: data.durationMinutes ?? null,
				priceKopecks: data.priceKopecks ?? (data.startsLocal ? 0 : null),
				urgent: data.urgent ?? false,
			};

			if (
				data.paid &&
				!(typeof data.priceKopecks === "number" && data.priceKopecks > 0)
			)
				throw new ApiError(400, "EVENT_PRICE_INVALID");
			if (!input.title) throw new ApiError(400, "EVENT_TITLE_REQUIRED");
			if (!input.startsLocal && !input.plannedMonth)
				throw new ApiError(
					400,
					data.categoryId === 2 && data.startsLocal === null
						? "EVENT_PLANNED_MONTH_REQUIRED"
						: "EVENT_START_REQUIRED",
				);
			if (
				input.discussionUrl &&
				!/^https:\/\/t\.me\/(?:c\/[1-9]\d*|[A-Za-z][A-Za-z0-9_]{3,31})\/[1-9]\d*(?:\/[1-9]\d*)?$/.test(
					input.discussionUrl,
				)
			)
				throw new ApiError(400, "EVENT_LINK_INVALID");
			if (
				input.durationMinutes !== null &&
				(input.durationMinutes < 60 ||
					input.durationMinutes > 10080 ||
					!input.startsLocal)
			)
				throw new ApiError(400, "EVENT_DURATION_INVALID");
			if (input.urgent && !input.startsLocal)
				throw new ApiError(400, "EVENT_URGENT_INVALID");
			if (input.startsLocal && input.plannedMonth)
				throw new ApiError(400, "EVENT_DATE_INVALID");
			let start: Date | null = null;
			if (input.startsLocal) {
				const parsed = new Date(`${input.startsLocal}:00Z`);
				if (
					!Number.isFinite(parsed.getTime()) ||
					parsed.toISOString().slice(0, 16) !== input.startsLocal
				) {
					throw new ApiError(400, "EVENT_DATE_INVALID");
				}
				const { rows } = await pool.query<{
					instant: Date;
					valid: boolean;
					future: boolean;
					urgent: boolean;
				}>(
					`SELECT instant, instant > now() AS future, to_char(instant AT TIME ZONE $2,'YYYY-MM-DD"T"HH24:MI')=$1 AS valid,
            instant <= now()+interval '24 hours' AS urgent
            FROM (SELECT ($1::text)::timestamp AT TIME ZONE $2 AS instant) AS resolved`,
					[input.startsLocal, timeZone],
				);
				if (!rows[0]?.valid) throw new ApiError(400, "EVENT_DATE_INVALID");
				if (!rows[0].future) throw new ApiError(400, "EVENT_DATE_PAST");
				if (input.urgent && !rows[0].urgent)
					throw new ApiError(400, "EVENT_URGENT_INVALID");
				start = rows[0].instant;
			} else {
				const { rows } = await pool.query<{ valid: boolean }>(
					"SELECT $1 >= to_char(now() AT TIME ZONE $2,'YYYY-MM') AS valid",
					[input.plannedMonth, timeZone],
				);
				if (!rows[0]?.valid)
					throw new ApiError(400, "EVENT_PLANNED_MONTH_PAST");
			}
			const args = [
				userId,
				input.categoryId,
				input.title,
				input.description,
				start,
				input.durationMinutes,
				input.plannedMonth ? `${input.plannedMonth}-01` : null,
				input.venue,
				input.dressCode,
				input.discussionUrl,
				input.priceKopecks,
				input.urgent,
			];
			if (!id) {
				const { rows } = await pool.query<{ id: string }>(
					`INSERT INTO catalog_events (owner_id,category_id,title,description,starts_at,duration_minutes,planned_month,
         venue,dress_code,discussion_url,price_kopecks,urgent)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
					args,
				);
				if (!rows[0]) throw new ApiError(500, "EVENT_NOT_SAVED");
				return rows[0];
			}
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				// Serialize changes and participation on the same event row.
				await client.query(
					"SELECT id FROM catalog_events WHERE id=$1 FOR UPDATE",
					[id],
				);
				const result = await client.query<{ id: string }>(
					`UPDATE catalog_events SET category_id=$2,title=$3,description=$4,starts_at=$5,duration_minutes=$6,
         planned_month=$7,venue=$8,dress_code=$9,discussion_url=$10,price_kopecks=$11,urgent=$12,
         version=version+1 WHERE id=$13 AND version=$14 AND cancelled_at IS NULL
         AND ((category_id<>2 AND owner_id=$1) OR (category_id=2 AND $15::boolean AND (owner_id=$1 OR $2=2)))
         AND (starts_at IS NULL OR starts_at>statement_timestamp())
         AND ($5::timestamptz IS NULL OR ($5::timestamptz>statement_timestamp()
           AND (NOT $12::boolean OR $5::timestamptz<=statement_timestamp()+interval '24 hours')))
         AND (starts_at IS NULL OR $5::timestamptz IS NOT NULL) RETURNING id`,
					[...args, id, version, manageThemes],
				);
				if (!result.rows[0]) throw new ApiError(409, "EVENT_NOT_EDITABLE");
				await client.query("COMMIT");
				return result.rows[0];
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				client.release();
			}
		},
		async cancel(userId: number, id: string) {
			const { rowCount } = await pool.query(
				`UPDATE catalog_events SET cancelled_at=statement_timestamp(), cancelled_by=$1, version=version+1
				WHERE id=$2 AND cancelled_at IS NULL AND (starts_at IS NULL OR starts_at>statement_timestamp())
				AND ((category_id=2 AND $3::boolean) OR (category_id<>2 AND
				  (owner_id=$1 OR EXISTS (SELECT 1 FROM catalog_profiles WHERE telegram_id=$1 AND role='admin'))))`,
				[userId, id, canManageThemes(userId)],
			);
			if (!rowCount) throw new ApiError(409, "EVENT_NOT_CANCELLABLE");
		},
		async participation(userId: number, id: string, action: string) {
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				const { rows } = await client.query<{
					can_join: boolean;
					is_preview: boolean;
					is_owner: boolean;
				}>(
					`SELECT CASE WHEN starts_at IS NULL THEN planned_month>=date_trunc('month',now() AT TIME ZONE $2)::date
            ELSE starts_at>now() END AS can_join,starts_at IS NULL AS is_preview,owner_id=$3 AS is_owner
          FROM catalog_events WHERE id=$1 AND cancelled_at IS NULL FOR UPDATE`,
					[id, timeZone, userId],
				);
				const event = rows[0];
				if (event?.is_owner) throw new ApiError(409, "OWN_EVENT_PARTICIPATION");
				if (
					!event?.can_join ||
					(action === "confirmed" && event.is_preview)
				) {
					throw new ApiError(409, "PARTICIPATION_UNAVAILABLE");
				}
				if (action === "cancelled") {
					await client.query(
						"UPDATE catalog_participation SET status='cancelled' WHERE event_id=$1 AND telegram_id=$2",
						[id, userId],
					);
				} else {
					const { rowCount } = await client.query(
						`INSERT INTO catalog_participation (event_id,telegram_id,status) VALUES ($1,$2,$3)
            ON CONFLICT (event_id,telegram_id) DO UPDATE SET status=EXCLUDED.status
            WHERE EXCLUDED.status<>'interested' OR catalog_participation.status<>'confirmed'`,
						[id, userId, action],
					);
					if (!rowCount) throw new ApiError(409, "PARTICIPATION_UNAVAILABLE");
				}
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				client.release();
			}
		},
	};
}

export type CatalogRepository = ReturnType<typeof catalogRepository>;
const string = (maxLength: number) => ({ type: "string", maxLength });
const object = (
	properties: Record<string, unknown>,
	required = Object.keys(properties),
) => ({
	type: "object",
	properties,
	required,
	additionalProperties: false,
});
const fields = {
	paid: { type: "boolean" },
	title: string(120),
	description: string(3000),
	categoryId: { type: "integer", minimum: 2, maximum: 15 },
	startsLocal: {
		type: ["string", "null"],
		pattern: "^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$",
	},
	plannedMonth: {
		type: ["string", "null"],
		pattern: "^20[0-9]{2}-(0[1-9]|1[0-2])$",
	},
	durationMinutes: { type: ["integer", "null"], minimum: 60, maximum: 10080 },
	venue: string(240),
	dressCode: string(120),
	discussionUrl: string(240),
	priceKopecks: { type: ["integer", "null"], minimum: 0, maximum: 100000000 },
	urgent: { type: "boolean" },
};
const fieldCodes: Record<string, string> = {
	title: "EVENT_TITLE_REQUIRED",
	categoryId: "EVENT_CATEGORY_REQUIRED",
	startsLocal: "EVENT_DATE_INVALID",
	plannedMonth: "EVENT_PLANNED_MONTH_REQUIRED",
	durationMinutes: "EVENT_DURATION_INVALID",
	discussionUrl: "EVENT_LINK_INVALID",
	priceKopecks: "EVENT_PRICE_INVALID",
	paid: "EVENT_PRICE_INVALID",
};
function eventSchemaError(
	errors: FastifySchemaValidationError[],
	data: string,
) {
	const issue = errors[0];
	const field = issue?.instancePath.slice(1) || issue?.params.missingProperty;
	return new ApiError(
		400,
		(data === "body" && typeof field === "string" && fieldCodes[field]) ||
			"INVALID_REQUEST",
	);
}
const idParams = object({
	id: {
		type: "string",
		pattern: "^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$",
	},
});

export function catalogRoutes(
	app: FastifyInstance,
	repo: CatalogRepository,
	authorize: (request: FastifyRequest, write?: boolean) => Promise<Actor>,
) {
	app.get("/api/catalog/profile", async (request) =>
		repo.profile((await authorize(request)).userId),
	);
	type Preferences = Pick<Profile, "notifyUrgent" | "notifyParties">;
	app.put<{ Body: Preferences }>(
		"/api/catalog/preferences",
		{
			schema: {
				body: object({
					notifyUrgent: { type: "boolean" },
					notifyParties: { type: "boolean" },
				}),
			},
		},
		async (request) =>
			repo.preferences((await authorize(request, true)).userId, request.body),
	);
	app.get<{ Querystring: { view?: string } }>(
		"/api/catalog",
		{
			schema: {
				querystring: object(
					{ view: { enum: ["active", "archive", "organized"] } },
					[],
				),
			},
		},
		async (request) => {
			const { userId } = await authorize(request);
			const { timeZone } = await repo.profile(userId);
			const now = new Date();
			return {
				items: await repo.read(
					userId,
					request.query.view ?? "active",
					undefined,
					now,
				),
				now: now.toISOString(),
				timeZone,
			};
		},
	);
	app.get<{ Params: { id: string } }>(
		"/api/catalog/:id",
		{ schema: { params: idParams } },
		async (request) => {
			const [item] = await repo.read(
				(await authorize(request)).userId,
				"detail",
				request.params.id,
			);
			if (!item) throw new ApiError(404, "EVENT_NOT_FOUND");
			return item;
		},
	);
	app.post<{ Body: EventInput }>(
		"/api/catalog",
		{
			schemaErrorFormatter: eventSchemaError,
			schema: { body: object(fields, ["title", "categoryId"]) },
		},
		async (request, reply) =>
			reply
				.code(201)
				.send(
					await repo.save(
						(await authorize(request, true)).userId,
						request.body,
					),
				),
	);
	app.put<{ Params: { id: string }; Body: EventInput & { version: number } }>(
		"/api/catalog/:id",
		{
			schemaErrorFormatter: eventSchemaError,
			schema: {
				params: idParams,
				body: object({ ...fields, version: { type: "integer", minimum: 1 } }, [
					"title",
					"categoryId",
					"version",
				]),
			},
		},
		async (request) =>
			repo.save(
				(await authorize(request, true)).userId,
				request.body,
				request.params.id,
				request.body.version,
			),
	);
	app.post<{ Params: { id: string } }>(
		"/api/catalog/:id/cancel",
		{ schema: { params: idParams } },
		async (request, reply) => {
			await repo.cancel(
				(await authorize(request, true)).userId,
				request.params.id,
			);
			return reply.code(204).send();
		},
	);
	app.put<{ Params: { id: string }; Body: { action: string } }>(
		"/api/catalog/:id/participation",
		{
			schema: {
				params: idParams,
				body: object({
					action: { enum: ["interested", "confirmed", "cancelled"] },
				}),
			},
		},
		async (request, reply) => {
			await repo.participation(
				(await authorize(request, true)).userId,
				request.params.id,
				request.body.action,
			);
			return reply.code(204).send();
		},
	);
}
