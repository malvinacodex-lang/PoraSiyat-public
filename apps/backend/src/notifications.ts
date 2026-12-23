import type pg from "pg";
import {
	notificationText,
	type NotificationKind,
	type NotificationPayload,
} from "./notification-text.ts";

type Delivery =
	| { state: "sent"; messageId: number }
	| { state: "retry"; seconds: number; throttled?: boolean }
	| { state: "failed"; blocked?: boolean }
	| { state: "uncertain" };
type Message = {
	jobId: string;
	userId: number;
	text: string;
	webAppUrl?: string;
};
export interface NotificationDelivery {
	timeZone: string;
	isMember: (userId: number) => Promise<boolean>;
	send: (message: Message) => Promise<Delivery>;
	appOrigin?: string;
	testScope?: { recipientIds: readonly number[]; afterJobId: string };
}

export async function writeAccess(
	db: pg.Pool | pg.PoolClient,
	id: number,
	allowed: boolean,
	observed: Date,
) {
	await db.query(
		`INSERT INTO notification_access (telegram_id,allowed,observed_at) VALUES ($1,$2,$3)
		ON CONFLICT (telegram_id) DO UPDATE SET allowed=EXCLUDED.allowed,observed_at=EXCLUDED.observed_at
		WHERE notification_access.observed_at < EXCLUDED.observed_at
			OR (notification_access.observed_at = EXCLUDED.observed_at AND NOT EXCLUDED.allowed)`,
		[id, allowed, observed],
	);
}

export function telegramSender(token: string, transport = fetch) {
	return async ({ userId, text, webAppUrl }: Message): Promise<Delivery> => {
		try {
			const response = await transport(
				`https://api.telegram.org/bot${token}/sendMessage`,
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						chat_id: userId,
						text,
						...(webAppUrl
							? {
									reply_markup: {
										inline_keyboard: [
											[
												{
													text: "Открыть «Пора сиять»",
													web_app: { url: webAppUrl },
												},
											],
										],
									},
								}
							: {}),
					}),
					signal: AbortSignal.timeout(6000),
				},
			);
			const data = (await response.json()) as {
				ok?: boolean;
				result?: { message_id?: number };
				error_code?: number;
				parameters?: { retry_after?: number };
			};
			if (
				response.ok &&
				data.ok === true &&
				Number.isSafeInteger(data.result?.message_id)
			)
				return { state: "sent", messageId: Number(data.result?.message_id) };
			if (data.ok !== false || !Number.isInteger(data.error_code))
				return { state: "uncertain" };
			if (data.error_code === 429)
				return {
					state: "retry",
					throttled: true,
					seconds: Math.max(
						1,
						Math.min(86400, Number(data.parameters?.retry_after) || 30),
					),
				};
			if (data.error_code === 403) return { state: "failed", blocked: true };
			if (Number(data.error_code) >= 500)
				return { state: "retry", seconds: 30 };
			return { state: "failed" };
		} catch {
			// A lost response can follow a successful Telegram delivery.
			return { state: "uncertain" };
		}
	};
}

interface Job {
	id: string;
	event_id: string;
	recipient_id: string;
	kind: NotificationKind;
	attempts: number;
	payload: NotificationPayload;
}
async function eligible(db: pg.PoolClient, job: Job) {
	const result = await db.query<{ payload: NotificationPayload }>(
		`SELECT CASE WHEN j.kind NOT IN ('changed','cancelled') THEN jsonb_build_object(
		    'title',e.title,'startsAt',e.starts_at,'month',to_char(e.planned_month,'YYYY-MM'),
		    'venue',e.venue,'price',e.price_kopecks)
		    ELSE j.payload END AS payload
		 FROM notification_jobs j JOIN catalog_events e ON e.id=j.event_id
		 JOIN catalog_profiles p ON p.telegram_id=j.recipient_id
		 JOIN notification_access a ON a.telegram_id=j.recipient_id AND a.allowed
		 WHERE j.id=$1 AND j.recipient_id<>e.owner_id
		 AND CASE j.kind
		   WHEN 'cancelled' THEN e.cancelled_at IS NOT NULL
		   WHEN 'party' THEN e.cancelled_at IS NULL AND e.category_id=2 AND p.notify_parties AND e.starts_at>now()
		   WHEN 'preview' THEN e.cancelled_at IS NULL AND e.category_id=2 AND p.notify_parties AND e.starts_at IS NULL
		   WHEN 'party_date' THEN e.cancelled_at IS NULL AND e.category_id=2 AND p.notify_parties AND e.starts_at>now()
		   WHEN 'urgent' THEN e.cancelled_at IS NULL AND e.urgent AND p.notify_urgent AND e.starts_at>now() AND e.starts_at<=now()+interval '24 hours'
		   ELSE e.cancelled_at IS NULL AND e.starts_at>now()
		     AND (j.kind='changed' OR e.starts_at=(j.payload->>'startsAt')::timestamptz)
		     AND EXISTS (SELECT 1 FROM catalog_participation cp WHERE cp.event_id=e.id AND cp.telegram_id=j.recipient_id AND cp.status='confirmed')
		 END`,
		[job.id],
	);
	return result.rows[0]?.payload;
}

export async function deliverNotification(
	pool: pg.Pool,
	service: NotificationDelivery,
) {
	const db = await pool.connect();
	let ownsLock = false;
	try {
		ownsLock =
			(
				await db.query<{ locked: boolean }>(
					"SELECT pg_try_advisory_lock(730016) AS locked",
				)
			).rows[0]?.locked === true;
		if (!ownsLock) return false;
		await db.query(
			"UPDATE notification_jobs SET status=CASE WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,outcome='CHECK_RESTARTED' WHERE status='checking'",
		);
		await db.query(
			"UPDATE notification_jobs SET status='uncertain',outcome='SEND_INTERRUPTED' WHERE status='sending'",
		);
		const {
			rows: [job],
		} = await db.query<Job>(
			`UPDATE notification_jobs SET status='checking',touched_at=now() WHERE id=(
			  SELECT j.id FROM notification_jobs j WHERE j.status='pending' AND greatest(j.due_at,j.available_at)<=now()
			  AND ($1::bigint[] IS NULL OR (j.recipient_id=ANY($1::bigint[]) AND j.id>$2::bigint))
			  AND NOT EXISTS (SELECT 1 FROM notification_jobs r WHERE r.retry_until>now())
			  AND NOT EXISTS (SELECT 1 FROM notification_jobs recent WHERE recent.recipient_id=j.recipient_id
			    AND recent.status IN ('sending','sent','uncertain','failed') AND recent.touched_at>now()-interval '1100 milliseconds')
			  ORDER BY greatest(j.due_at,j.available_at),j.id LIMIT 1
			) AND status='pending' RETURNING id,event_id,recipient_id,kind,attempts,payload`,
			[
				service.testScope?.recipientIds ?? null,
				service.testScope?.afterJobId ?? null,
			],
		);
		if (!job) return false;
		const userId = Number(job.recipient_id);
		const finish = (status: string, outcome: string, messageId?: number) =>
			db.query(
				"UPDATE notification_jobs SET status=$2,outcome=$3,result_id=$4,touched_at=now() WHERE id=$1",
				[job.id, status, outcome, messageId ?? null],
			);
		const retry = async (
			seconds: number,
			outcome: string,
			throttled = false,
		) => {
			await db.query(
				`UPDATE notification_jobs SET status=CASE WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,
			  outcome=$2, available_at=now()+$3::int*interval '1 second',
			  retry_until=CASE WHEN $4::boolean THEN now()+$3::int*interval '1 second' ELSE NULL END,touched_at=now() WHERE id=$1`,
				[job.id, outcome, Math.ceil(seconds), throttled],
			);
		};
		if (!(await eligible(db, job))) {
			await finish("skipped", "NOT_ELIGIBLE");
			return true;
		}
		await db.query(
			"UPDATE notification_jobs SET attempts=attempts+1 WHERE id=$1",
			[job.id],
		);
		try {
			if (!(await service.isMember(userId))) {
				await finish("skipped", "MEMBERSHIP");
				return true;
			}
		} catch {
			await retry(30 * 2 ** job.attempts, "MEMBERSHIP_TEMPORARY");
			return true;
		}
		const payload = await eligible(db, job);
		if (!payload) {
			await finish("skipped", "NOT_ELIGIBLE");
			return true;
		}
		let webAppUrl: string | undefined;
		if (service.appOrigin) {
			const url = new URL("/", service.appOrigin);
			url.searchParams.set(
				"notification",
				job.kind === "cancelled" ? "catalog" : `event_${job.event_id}`,
			);
			webAppUrl = url.href;
		}
		const text = notificationText(job.kind, payload, service.timeZone);
		const sendingAt =
			(
				await db.query<{ at: Date }>(
					"UPDATE notification_jobs SET status='sending',touched_at=clock_timestamp() WHERE id=$1 RETURNING touched_at AS at",
					[job.id],
				)
			).rows[0]?.at ?? new Date();
		const result = await service
			.send({ jobId: job.id, userId, text, webAppUrl })
			.catch((): Delivery => ({ state: "uncertain" }));
		if (result.state === "sent")
			await finish("sent", "DELIVERED", result.messageId);
		else if (result.state === "retry")
			await retry(
				Math.max(result.seconds, 2 ** job.attempts),
				result.throttled ? "RATE_LIMIT" : "TELEGRAM_TEMPORARY",
				result.throttled,
			);
		else if (result.state === "failed") {
			if (result.blocked) await writeAccess(db, userId, false, sendingAt);
			await finish(
				"failed",
				result.blocked ? "TELEGRAM_FORBIDDEN" : "TELEGRAM_REJECTED",
			);
		} else await finish("uncertain", "DELIVERY_UNKNOWN");
		return true;
	} finally {
		try {
			if (ownsLock) await db.query("SELECT pg_advisory_unlock(730016)");
		} finally {
			db.release();
		}
	}
}
