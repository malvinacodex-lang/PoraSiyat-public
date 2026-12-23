import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
	categories,
	type AuthorPages,
	type AuthorPatch,
	type Catalog,
	type CatalogEvent,
	type EventInput,
	type Profile,
} from "@pora/shared";
import { AuthorPage } from "./author-page";
import {
	art,
	Calendar,
	type CalendarView,
	categoryName,
	countdown,
	EventForm,
	EventList,
	eventPrice,
	eventTime,
	homeArt,
	homeCategoryArt,
	Icon,
	localStamp,
} from "./catalog-ui";
import {
	askTelegramWriteAccess,
	notificationEventId,
	prepareTelegram,
} from "./telegram";

const sections = [
	["Главная", "home"],
	["Календарь", "calendar"],
	["Создать", "plus"],
	["Мои встречи", "heart"],
	["Профиль", "user"],
] as const;
const tabs = [
	["Я организую", "Мероприятия, которые ты создала", "star"],
	["Я участвую", "Встречи, в которых ты участвуешь", "calendar"],
	[
		"Мне интересно",
		"Встречи, которые ты сохранила, но пока не решила, пойдёшь ли",
		"heart",
	],
] as const;
const banners = [
	"Спонтанные планы на ближайшие 24 часа",
	"Яркие встречи по особым темам",
	"Традиционная встреча недели",
];
const messages: Record<string, string> = {
	EVENT_NOT_CANCELLABLE:
		"Отменить эту встречу больше нельзя или у тебя нет такого права.",
	EVENT_NOT_EDITABLE:
		"Карточку нельзя изменить в текущем состоянии. Открой её заново и проверь доступ.",
	INVALID_REQUEST: "Проверь формат полей, затем попробуй ещё раз.",
	EVENT_PREVIEW_CATEGORY:
		"Предварительный анонс доступен в рубрике «Наши тематические вечеринки».",
	ORGANIZER_REQUIRED: "Этот режим доступен организатору сообщества.",
	PARTICIPATION_UNAVAILABLE:
		"Участие недоступно для этой встречи. Обнови карточку.",
	MEMBERSHIP_REQUIRED: "Для входа необходимо состоять в сообществе.",
	CONSENT_UNAVAILABLE: "Не удалось проверить документы для входа. Попробуй позже.",
	CONSENT_WITHDRAWN: "Согласие отозвано. Для уточнений воспользуйся контактом оператора в политике.",
	MEMBERSHIP_UNAVAILABLE:
		"Telegram временно не подтвердил членство. Попробуй позже.",
	SESSION_REQUIRED: "Открой приложение заново из Telegram.",
	PROFILE_REQUIRED:
		"Открой приложение заново из Telegram для обновления профиля.",
	INIT_DATA_ALREADY_USED: "Открой приложение заново из Telegram.",
	EXPIRED_INIT_DATA: "Открой приложение заново из Telegram.",
	INVALID_INIT_DATA:
		"Telegram передал непроверенные данные входа. Открой Mini App кнопкой бота заново.",
};
class RequestError extends Error {
	code: string;
	status: number;
	constructor(code: string, status: number) {
		super(messages[code] ?? "Не удалось выполнить запрос. Попробуй ещё раз.");
		this.code = code;
		this.status = status;
	}
}
async function request<T>(
	path: string,
	options?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
	const withBody = options?.body !== undefined;
	const response = await fetch(path, {
		method: options?.method,
		signal: options?.signal,
		headers: withBody ? { "content-type": "application/json" } : undefined,
		body: withBody ? JSON.stringify(options.body) : undefined,
	});
	if (!response.ok) {
		const data = await response.json().catch(() => ({}));
		throw new RequestError(
			typeof data.error === "string" ? data.error : "SERVER_ERROR",
			response.status,
		);
	}
	return response.status === 204
		? (undefined as T)
		: (response.json() as Promise<T>);
}
async function authRequest<T>(
	path: string,
	signal: AbortSignal,
	body?: { initData: string; attempt: string; consentVersion?: string },
): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		const controller = new AbortController();
		const cancel = () => controller.abort();
		if (signal.aborted) throw new DOMException("Aborted", "AbortError");
		signal.addEventListener("abort", cancel, { once: true });
		const timer = window.setTimeout(cancel, 9_000);
		try {
			return await request<T>(path, {
				signal: controller.signal,
				method: body ? "POST" : "GET",
				body,
			});
		} catch (error) {
			if (
				signal.aborted ||
				attempt >= 1 ||
				(error instanceof RequestError && error.status < 500)
			)
				throw error;
		} finally {
			window.clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
		}
		await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
	}
}
function newAuthAttempt() {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}
const errorText = (error: unknown) =>
	error instanceof RequestError
		? error.message
		: "Нет связи с приложением. Проверь подключение и повтори попытку.";

function CategoryButtons({
	select,
	items,
}: {
	select: (id: number) => void;
	items: CatalogEvent[];
}) {
	const featureArt = ["urgent", "party", "thursday"] as const;
	const counts = new Map<number, number>();
	for (const { categoryId } of items) {
		counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
	}
	const button = (name: string, i: number) => (
		<button
			type="button"
			className={i < 3 ? `feature feature-${i}` : "category"}
			key={name}
			onClick={() => select(i + 1)}
			aria-label={
				i >= 3 && counts.has(i + 1)
					? `${name}. Актуальных встреч: ${counts.get(i + 1)}`
					: undefined
			}
		>
			{i < 3 ? (
				<img
					className="feature-art"
					src={homeArt(featureArt[i] ?? "urgent")}
					alt=""
				/>
			) : (
				<img className="category-icon" src={homeCategoryArt(i + 1)} alt="" />
			)}
			<span>
				<strong>
					{i === 1 ? (
						<>
							{name.slice(0, name.lastIndexOf(" "))}{" "}
							<span className="feature-last-word">
								{name.slice(name.lastIndexOf(" ") + 1)}
							</span>
						</>
					) : (
						name
					)}
				</strong>
				{i < 3 && <small>{banners[i]}</small>}
			</span>
			{i >= 3 && Boolean(counts.get(i + 1)) && (
				<span className="category-count" aria-hidden="true">
					{counts.get(i + 1)}
				</span>
			)}
		</button>
	);
	return (
		<>
			<div className="feature-list">{categories.slice(0, 3).map(button)}</div>
			<div className="category-list">
				{categories.slice(3).map((name, i) => button(name, i + 3))}
			</div>
		</>
	);
}

export default function App() {
	const homeTitleId = useId();
	const agendaTitleId = useId();
	const [section, setSection] = useState(0);
	const [calendarView, setCalendarView] = useState<CalendarView>({
		mode: "month",
		offset: 0,
		day: null,
	});
	const [category, setCategory] = useState<number | null>(null);
	const [archive, setArchive] = useState<CatalogEvent[] | null>(null);
	const [extra, setExtra] = useState<"support" | "bestie" | null>(null);
	const [authorData, setAuthorData] = useState<AuthorPages | null>(null);
	const [authorLoading, setAuthorLoading] = useState(false);
	const [profile, setProfile] = useState<Profile | null>(null);
	const [catalog, setCatalog] = useState<Catalog | null>(null);
	const [event, setEvent] = useState<CatalogEvent | null>(null);
	const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
	const [editing, setEditing] = useState<CatalogEvent | null>(null);
	const [status, setStatus] = useState("Подключаем Telegram…");
	const [authPending, setAuthPending] = useState(true);
	const [canRetryAuth, setCanRetryAuth] = useState(false);
	const [authCheck, setAuthCheck] = useState(0);
	const [privacy, setPrivacy] = useState<{ ready: boolean; version: string | null } | null>(null);
	const [requiredVersion, setRequiredVersion] = useState<string | null>(null);
	const [consentChecked, setConsentChecked] = useState(false);
	const [declined, setDeclined] = useState(false);
	const confirmedConsent = useRef<{ initData: string; version: string } | null>(null);
	const [permissionNote, setPermissionNote] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [celebrate, setCelebrate] = useState(false);
	const [myTab, setMyTab] = useState(0);
	const [organized, setOrganized] = useState<CatalogEvent[] | null>(null);
	const [now, setNow] = useState(Date.now);
	const offset = useRef(0);
	const content = useRef<HTMLElement>(null);
	const exchange = useRef<{ initData: string; attempt: string } | null>(null);

	const assignCatalog = useCallback((data: Catalog) => {
		offset.current = Date.parse(data.now) - Date.now();
		setNow(Date.now() + offset.current);
		setCatalog(data);
	}, []);
	async function refresh() {
		assignCatalog(await request<Catalog>("/api/catalog"));
		setOrganized(null);
	}
	useEffect(() => {
		const interval = window.setInterval(
			() => setNow(Date.now() + offset.current),
			15000,
		);
		return () => window.clearInterval(interval);
	}, []);
	useEffect(() => {
		const controller = new AbortController();
		const signal = controller.signal;
		setRequiredVersion(null);
		if (authCheck > 0) setStatus("Повторяем проверку Telegram…");
		async function start() {
			const legal = await request<{ ready: boolean; version: string | null }>("/api/privacy", { signal }).catch(e => {
				if (e instanceof RequestError && e.status === 404) return null;
				throw e;
			});
			if (signal.aborted) return;
			setPrivacy(legal);
			if (legal && !legal.ready) throw new RequestError("CONSENT_UNAVAILABLE", 503);
			const init = await prepareTelegram();
			if (signal.aborted) return;
			if (!init) {
				try {
					const preview = await request<{ database: string }>(
						"/api/local-preview",
						{ signal },
					);
					setStatus(
						preview.database === "not-configured"
							? "Локальный просмотр. PostgreSQL и Telegram не подключены."
							: "Локальный просмотр. Вход через Telegram отключён. Встречи доступны после входа.",
					);
				} catch {
					if (signal.aborted) return;
					setStatus(
						"Telegram не передал данные входа. Открой Mini App кнопкой бота или повтори проверку.",
					);
					setCanRetryAuth(true);
				}
				return;
			}
			setStatus("Проверяем доступ…");
			if (exchange.current?.initData !== init) {
				exchange.current = { initData: init, attempt: newAuthAttempt() };
			}
			try {
				const confirmation = confirmedConsent.current;
				await authRequest("/api/auth/telegram", signal, {
					...exchange.current,
					consentVersion: confirmation?.initData === init && confirmation.version === legal?.version
						? confirmation.version : undefined,
				});
				if (signal.aborted) return;
				confirmedConsent.current = null;
			} catch (e) {
				if (!(e instanceof RequestError) || e.code !== "CONSENT_REQUIRED") throw e;
				confirmedConsent.current = null;
				const current = await authRequest<{ ready: boolean; version: string | null }>("/api/privacy", signal);
				if (signal.aborted) return;
				setPrivacy(current);
				if (!current.ready || !current.version) throw new RequestError("CONSENT_UNAVAILABLE", 503);
				setConsentChecked(false);
				setRequiredVersion(current.version);
				setStatus("");
				return;
			}
			const account = await authRequest<Profile>("/api/catalog/profile", signal);
			const data = await authRequest<Catalog>("/api/catalog", signal);
			if (signal.aborted) return;
			assignCatalog(data);
			setProfile(account);
			const target = notificationEventId(init, new URL(window.location.href));
			if (target) {
				const linked = await authRequest<CatalogEvent>(
					`/api/catalog/${target}`,
					signal,
				).catch((e) => {
					if (
						!signal.aborted &&
						!(e instanceof RequestError && e.status === 404)
					)
						setError(errorText(e));
					return null;
				});
				if (linked && !signal.aborted) setEvent(linked);
			}
			if (!signal.aborted) setStatus("");
		}
		void start()
			.catch((e) => {
				if (signal.aborted) return;
				setStatus(errorText(e));
				setCanRetryAuth(
					!(e instanceof RequestError) ||
						![
							"INVALID_INIT_DATA",
							"EXPIRED_INIT_DATA",
							"INIT_DATA_ALREADY_USED",
							"CONSENT_WITHDRAWN",
						].includes(e.code),
				);
			})
			.finally(() => {
				if (!signal.aborted) setAuthPending(false);
			});
		return () => controller.abort();
	}, [assignCatalog, authCheck]);

	const canReadAuthors = Boolean(profile);
	useEffect(() => {
		if (!extra || !canReadAuthors) return;
		const controller = new AbortController();
		setAuthorLoading(true);
		void request<AuthorPages>("/api/author-pages", {
			signal: controller.signal,
		})
			.then(setAuthorData)
			.catch(() => {
				if (!controller.signal.aborted)
					setError("Не удалось открыть авторскую страницу. Попробуй ещё раз.");
			})
			.finally(() => {
				if (!controller.signal.aborted) setAuthorLoading(false);
			});
		return () => controller.abort();
	}, [extra, canReadAuthors]);

	function openAuthor(page: "support" | "bestie" | null) {
		setAuthorData(null);
		setAuthorLoading(Boolean(page && profile));
		setError("");
		setExtra(page);
		content.current?.scrollTo(0, 0);
	}

	async function saveAuthor(patch: AuthorPatch) {
		setBusy(true);
		try {
			setAuthorData(
				await request<AuthorPages>("/api/author-pages", {
					method: "PUT",
					body: patch,
				}),
			);
		} catch (err) {
			if (err instanceof RequestError) throw Error(err.code);
			throw err;
		} finally {
			setBusy(false);
		}
	}

	function move(index: number) {
		setSection(index);
		setCategory(null);
		setArchive(null);
		setEvent(null);
		setEditing(null);
		setExtra(null);
		setAuthorData(null);
		setError("");
		setCelebrate(false);
		content.current?.scrollTo(0, 0);
		content.current?.focus({ preventScroll: true });
	}
	function showCategory(id: number) {
		setCategory(id);
		setArchive(null);
		setError("");
		content.current?.scrollTo(0, 0);
		content.current?.focus({ preventScroll: true });
	}
	async function open(id: string) {
		setError("");
		try {
			setConfirmCancel(null);
			setEvent(await request<CatalogEvent>(`/api/catalog/${id}`));
			content.current?.scrollTo(0, 0);
			content.current?.focus({ preventScroll: true });
		} catch (e) {
			setError(errorText(e));
		}
	}
	async function action(run: () => Promise<void>) {
		if (busy) return;
		setBusy(true);
		setError("");
		setCelebrate(false);
		try {
			await run();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	async function save(form: EventInput) {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			const saved = await request<{ id: string }>(
				editing ? `/api/catalog/${editing.id}` : "/api/catalog",
				{
					method: editing ? "PUT" : "POST",
					body: editing ? { ...form, version: editing.version } : form,
				},
			);
			const created = !editing;
			setEditing(null);
			await refresh();
			await open(saved.id);
			setCelebrate(created);
		} catch (e) {
			if (
				e instanceof RequestError &&
				/^EVENT_(TITLE_REQUIRED|CATEGORY_REQUIRED|START_REQUIRED|PLANNED_MONTH_REQUIRED|PLANNED_MONTH_PAST|DATE_INVALID|DATE_PAST|PRICE_INVALID|DURATION_INVALID|LINK_INVALID|URGENT_INVALID)$/.test(
					e.code,
				)
			)
				return e.code;
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	async function cancel(item: CatalogEvent) {
		await action(async () => {
			await request(`/api/catalog/${item.id}/cancel`, { method: "POST" });
			setConfirmCancel(null);
			setEvent(null);
			setArchive(null);
			await refresh();
		});
	}
	async function participate(item: CatalogEvent, value: string) {
		await action(async () => {
			await request(`/api/catalog/${item.id}/participation`, {
				method: "PUT",
				body: { action: value },
			});
			await open(item.id);
			await refresh();
			setCelebrate(value === "confirmed");
		});
	}
	const zone = profile?.timeZone ?? "Asia/Yekaterinburg";
	const month = localStamp(now, zone).slice(0, 7);
	const hasTimeLeft = (item: CatalogEvent) =>
		item.endsAt !== null && Date.parse(item.endsAt) > now;
	const items = (catalog?.items ?? []).filter((item) =>
		item.startsAt
			? hasTimeLeft(item)
			: Boolean(item.plannedMonth && item.plannedMonth >= month),
	);
	const isUrgent = (item: CatalogEvent) =>
		Boolean(item.urgent && item.startsAt && Date.parse(item.startsAt) > now);
	const filtered =
		category === 1
			? items.filter(isUrgent)
			: category
				? items.filter((item) => item.categoryId === category)
				: items;
	const ordered = (events: CatalogEvent[]) =>
		[...events].sort((a, b) => {
			const key = (item: CatalogEvent) =>
				item.startsAt
					? localStamp(item.startsAt, zone)
					: `${item.plannedMonth}-01T00:00`;
			return key(a).localeCompare(key(b));
		});
	const myItems = [
		ordered(
			organized
				? organized.filter((item) => !item.startsAt || hasTimeLeft(item))
				: items.filter((item) => item.mine),
		),
		ordered(
			items.filter((item) => !item.mine && item.participation === "confirmed"),
		),
		ordered(
			items.filter((item) => !item.mine && item.participation === "interested"),
		),
	];
	const activeEvent =
		event && (!event.startsAt || Date.parse(event.startsAt) > now);
	const canEditEvent =
		event?.categoryId === 2 ? profile?.canManageThemes : event?.mine;
	const canCancelEvent =
		event?.categoryId === 2
			? profile?.canManageThemes
			: event?.mine || profile?.role === "admin";
	const canParticipate =
		activeEvent &&
		event &&
		!event.mine &&
		(!event.plannedMonth || event.plannedMonth >= month);
	const create = profile ? () => move(2) : undefined;
	useEffect(() => {
		if (section !== 3 || !profile || organized) return;
		const controller = new AbortController();
		void request<Catalog>("/api/catalog?view=organized", {
			signal: controller.signal,
		})
			.then((data) => setOrganized(data.items))
			.catch((e) => {
				if (!controller.signal.aborted) setError(errorText(e));
			});
		return () => controller.abort();
	}, [section, profile, organized]);
	const homeVisible = section === 0 && category === null && !event && !extra;
	const shellStyle = homeVisible
		? "shell-home"
		: extra
			? "shell-interior shell-author"
			: "shell-interior";
	const calendarVisible =
		section === 1 && !event && !calendarView.day && !status && !error;
	const legalLinks = (
		<div className="event-actions legal-links">
			<a className="subtle" href="/api/privacy/policy" target="_blank" rel="noreferrer">Политика обработки персональных данных</a>
			<a className="subtle" href="/api/privacy/consent" target="_blank" rel="noreferrer">Согласие на обработку персональных данных</a>
		</div>
	);
	if (requiredVersion) return (
		<div className="shell shell-interior">
			<header className="top"><span className="moon" aria-hidden="true" />Пора сиять</header>
			<main>
				<section className="profile-block profile-subscriptions consent-screen">
					<h1>Привет, Амазонка!</h1>
					{privacy?.ready && legalLinks}
					{(declined || status) && <output className="notice">{declined ? "Вход отменён. Можешь закрыть приложение." : status}</output>}
					{privacy?.ready && !declined && (
						<form onSubmit={e => {
							e.preventDefault();
							if (!consentChecked || !exchange.current) return;
							confirmedConsent.current = { initData: exchange.current.initData, version: requiredVersion };
							setAuthPending(true);
							setAuthCheck(n => n + 1);
						}}>
							<p><label><input type="checkbox" checked={consentChecked} required onChange={e => setConsentChecked(e.currentTarget.checked)} /> Даю согласие на обработку персональных данных</label></p>
							<div className="event-actions">
								<button className="primary" type="submit" disabled={!consentChecked || authPending}>Начать сиять! ✨</button>
								<button className="subtle" type="button" disabled={authPending} onClick={() => setDeclined(true)}>Отказаться</button>
							</div>
						</form>
					)}
				</section>
			</main>
		</div>
	);
	return (
		<div
			className={`shell ${shellStyle}${calendarVisible ? " shell-calendar" : ""}`.trim()}
		>
			<header className="top">
				<span className="moon" aria-hidden="true" />
				Пора сиять
			</header>
			<main ref={content} tabIndex={-1}>
				{status && <output className="notice">{status}</output>}
				{privacy?.ready && !profile && !authPending && legalLinks}
				{canRetryAuth && !authPending && (
					<button
						className="subtle"
						type="button"
						onClick={() => {
							setAuthPending(true);
							setCanRetryAuth(false);
							setStatus("Подключаем Telegram…");
							setAuthCheck((value) => value + 1);
						}}
					>
						Повторить вход
					</button>
				)}
				<div hidden={authPending}>
					{error && (
						<p className="error" role="alert">
							{error}
						</p>
					)}
					{celebrate && (
						<div
							className="confetti"
							aria-hidden="true"
							onAnimationEnd={() => setCelebrate(false)}
						>
							<i />
							<i />
							<i />
							<i />
							<i />
							<i />
						</div>
					)}
					{event ? (
						<article className="detail">
							<button
								type="button"
								className="subtle"
								onClick={() => {
									setEvent(null);
									setError("");
									setCelebrate(false);
								}}
							>
								‹ Назад
							</button>
							<div className="detail-heading">
								<img
									className="detail-art"
									src={art(event.categoryId)}
									alt="Тематическая иллюстрация встречи"
								/>
								<div className="detail-summary">
									<p className="eyebrow">{categoryName(event.categoryId)}</p>
									<h1>{event.title}</h1>
									<p>
										{eventTime(event, zone)} · {eventPrice(event.priceKopecks)}
									</p>
								</div>
							</div>
							{isUrgent(event) && (
								<p className="urgent-time">
									До начала · {event.startsAt && countdown(event.startsAt, now)}
								</p>
							)}
							{event.description && (
								<p className="description">{event.description}</p>
							)}
							<dl>
								<dt>Организатор</dt>
								<dd>{event.username ? `@${event.username}` : event.author}</dd>
								{event.venue && (
									<>
										<dt>Адрес</dt>
										<dd>{event.venue}</dd>
									</>
								)}
								{event.durationMinutes && (
									<>
										<dt>Продолжительность</dt>
										<dd>
											{new Intl.NumberFormat("ru", {
												maximumFractionDigits: 2,
											}).format(event.durationMinutes / 60)}{" "}
											ч
										</dd>
									</>
								)}
								{event.dressCode && (
									<>
										<dt>Дресс-код</dt>
										<dd>{event.dressCode}</dd>
									</>
								)}
								{hasTimeLeft(event) && (
									<>
										<dt>Участвуют</dt>
										<dd>{event.attendees}</dd>
										{Boolean(event.attendeeUsernames?.length) && (
											<dd>{event.attendeeUsernames?.map(name => `@${name}`).join(", ")}</dd>
										)}
									</>
								)}
								{(hasTimeLeft(event) ||
									(event.plannedMonth && event.plannedMonth >= month)) && (
									<>
										<dt>Заинтересовались</dt>
										<dd>{event.interestedCount}</dd>
										{Boolean(event.interestedUsernames?.length) && (
											<dd>{event.interestedUsernames?.map(name => `@${name}`).join(", ")}</dd>
										)}
									</>
								)}
							</dl>
							<div className="actions">
								{event.mine && (
									<p className="notice">Ты организуешь эту встречу</p>
								)}
								{canParticipate &&
									(event.participation === "interested" ||
										event.participation === "confirmed") && (
										<button
											type="button"
											disabled={busy}
											onClick={() => void participate(event, "cancelled")}
										>
											{event.participation === "interested"
												? "Отменить интерес"
												: "Отменить участие"}
										</button>
									)}
								{canParticipate &&
									event.participation !== "confirmed" &&
									event.participation !== "interested" && (
										<button
											type="button"
											className="interest-action"
											disabled={busy}
											onClick={() => void participate(event, "interested")}
										>
											<Icon name="heart" /> Мне интересно
										</button>
									)}
								{canParticipate &&
									event.participation !== "confirmed" &&
									!event.plannedMonth && (
										<button
											type="button"
											className="primary"
											disabled={busy}
											onClick={() => void participate(event, "confirmed")}
										>
											Записаться
										</button>
									)}
								{event.discussionUrl && (
									<a
										className="action-link"
										href={event.discussionUrl}
										rel="noreferrer"
									>
										Обсудить в Telegram
									</a>
								)}
								{canEditEvent && activeEvent && (
									<button
										type="button"
										onClick={() => {
											const editingEvent = event;
											move(2);
											setEditing(editingEvent);
										}}
									>
										Редактировать
									</button>
								)}

								{activeEvent &&
									canCancelEvent &&
									(confirmCancel === event.id ? (
										<fieldset
											className="cancel-confirm"
											aria-label="Подтверждение отмены"
										>
											<p>
												Отменить мероприятие? Оно исчезнет из афиши и календаря.
											</p>
											<button
												type="button"
												disabled={busy}
												onClick={() => void cancel(event)}
											>
												Да, отменить
											</button>
											<button
												type="button"
												disabled={busy}
												onClick={() => setConfirmCancel(null)}
											>
												Оставить встречу
											</button>
										</fieldset>
									) : (
										<button
											type="button"
											disabled={busy}
											onClick={() => setConfirmCancel(event.id)}
										>
											Отменить мероприятие
										</button>
									))}
							</div>
						</article>
					) : extra ? (
						<AuthorPage
							key={extra}
							page={extra}
							data={authorData}
							loading={authorLoading}
							busy={busy}
							back={() => openAuthor(null)}
							save={saveAuthor}
						/>
					) : section === 0 ? (
						category === null ? (
							<div className="home">
								<section className="hero" aria-labelledby={homeTitleId}>
									<img
										className="hero-art"
										src={homeArt("hero")}
										alt=""
										width={1024}
										height={324}
										fetchPriority="high"
									/>
									<div className="home-sr-only">
										<h1 id={homeTitleId}>Пора сиять</h1>
										<p>Встречи, события и люди, с которыми ярче!</p>
									</div>
								</section>
								<CategoryButtons select={showCategory} items={items} />
								<section
									className="home-agenda"
									aria-labelledby={agendaTitleId}
								>
									<h2 id={agendaTitleId}>
										Актуальная афиша <img src={homeArt("agenda-star")} alt="" />
									</h2>
									{catalog ? (
										<EventList
											items={items}
											zone={zone}
											open={open}
											now={now}
											create={create}
										/>
									) : (
										<p className="notice">
											Афиша открывается после проверки членства.
										</p>
									)}
								</section>
								<div className="extras home-extras">
									<button type="button" onClick={() => openAuthor("support")}>
										<img src={homeArt("thanks")} alt="" />
										<span>благодарочка амазонке</span>
									</button>
									<button type="button" onClick={() => openAuthor("bestie")}>
										<img src={homeArt("bestie")} alt="" />
										<span>моя рукастая бэсти</span>
									</button>
								</div>
							</div>
						) : (
							<>
								<button
									type="button"
									className="subtle"
									onClick={() => {
										setCategory(null);
										setArchive(null);
									}}
								>
									‹ Все рубрики
								</button>
								<h1>{categoryName(category)}</h1>
								{category === 2 && profile && (
									<button
										type="button"
										className="subtle"
										aria-pressed={archive !== null}
										onClick={() =>
											void action(async () => {
												if (archive) {
													setArchive(null);
													return;
												}
												setArchive(
													(await request<Catalog>("/api/catalog?view=archive"))
														.items,
												);
											})
										}
									>
										{archive ? "Актуальные вечеринки" : "Архив вечеринок"}
									</button>
								)}
								{catalog ? (
									<EventList
										items={archive ?? filtered}
										emptyArt={art(category)}
										now={now}
										create={archive ? undefined : create}
										zone={zone}
										open={open}
									/>
								) : (
									<p className="notice">
										Встречи в рубрике доступны после входа.
									</p>
								)}
							</>
						)
					) : section === 1 ? (
						<Calendar
							items={items}
							zone={zone}
							now={now}
							open={open}
							create={create}
							view={calendarView}
							change={setCalendarView}
						/>
					) : section === 2 ? (
						<>
							<h1>
								{editing ? "Редактировать мероприятие" : "Создать мероприятие"}
							</h1>
							{profile ? (
								<EventForm
									key={editing?.id ?? "new"}
									profile={profile}
									event={editing}
									save={save}
									now={now}
									busy={busy}
								/>
							) : (
								<p className="notice">
									Создание встреч доступно после входа через Telegram.
								</p>
							)}
						</>
					) : section === 3 ? (
						<>
							<h1>Мои встречи</h1>
							<fieldset className="my-tabs" aria-label="Мои встречи">
								{tabs.map(([tab, hint, icon], i) => (
									<button
										type="button"
										key={tab}
										data-icon={icon}
										onClick={() => setMyTab(i)}
										aria-pressed={myTab === i}
									>
										<span className="my-tab-icon">
											<img
												src={homeArt(
													icon === "star"
														? "icon-l"
														: icon === "calendar"
															? "nav-calendar"
															: "nav-meetings",
												)}
												alt=""
											/>
										</span>
										<span className="my-tab-text">
											{tab}
											<small>{hint}</small>
										</span>
										{profile && <strong>{myItems[i]?.length ?? 0}</strong>}
									</button>
								))}
							</fieldset>
							{profile ? (
								<EventList
									items={myItems[myTab] ?? []}
									emptyArt={art(3)}
									now={now}
									create={myTab === 0 ? create : undefined}
									zone={zone}
									open={open}
								/>
							) : (
								<p className="notice">Войди, чтобы увидеть свои встречи.</p>
							)}
						</>
					) : (
						<>
							<h1>Профиль</h1>
							{profile && (
								<p>
									<strong>{profile.name}</strong>
									{profile.username && <> · @{profile.username}</>}
								</p>
							)}
							<h2>Уведомления</h2>
							<div className="preferences">
								<section className="profile-block profile-subscriptions">
									<h3>
										<img src={homeArt("icon-l")} alt="" />
										Подписки на мероприятия
									</h3>
									{(["notifyParties", "notifyUrgent"] as const).map(
										(key, i) => (
											<div key={key}>
												<label className="check">
													<input
														type="checkbox"
														role="switch"
														aria-checked={profile?.[key] ?? false}
														checked={profile?.[key] ?? false}
														disabled={!profile || busy}
														onChange={(e) => {
															if (!profile) return;
															const checked = e.target.checked;
															void action(async () =>
																setProfile(
																	await request<Profile>(
																		"/api/catalog/preferences",
																		{
																			method: "PUT",
																			body: {
																				notifyParties: profile.notifyParties,
																				notifyUrgent: profile.notifyUrgent,
																				[key]: checked,
																			},
																		},
																	),
																),
															);
														}}
													/>
													{i === 0
														? "Тематические вечеринки"
														: "Горящие встречи"}
												</label>
												<p className="muted">
													{i === 0
														? "Узнавай первой о новых тематических вечеринках, предварительных анонсах и назначении даты"
														: "Получай уведомления о новых встречах, которые состоятся в ближайшие 24 часа"}
												</p>
											</div>
										),
									)}
								</section>
								<section className="profile-block profile-reminders">
									<h3>
										<img src={homeArt("nav-calendar")} alt="" />
										Персональные напоминания
									</h3>
									<p className="muted">
										Напомним тебе о встрече за сутки и за два часа до начала
									</p>
									<p className="muted">
										Предупредим, если встреча изменится или будет отменена
									</p>
								</section>
								<section className="profile-block profile-permission">
									<h3>
										<img src={homeArt("nav-profile")} alt="" />
										Разрешение на сообщения в Telegram
									</h3>
									{profile && (
										<p className="muted">
											{profile.canNotify
												? "Боту разрешено писать тебе в Telegram."
												: "Чтобы получать уведомления, разреши боту отправлять тебе сообщения в Telegram"}
										</p>
									)}
									{profile && !profile.canNotify && (
										<div className="actions">
											<button
												type="button"
												disabled={busy}
												onClick={() => {
													setPermissionNote("");
													const started = askTelegramWriteAccess((allowed) => {
														if (!allowed) {
															setPermissionNote(
																"Ты можешь дать разрешение позже.",
															);
															return;
														}
														void action(async () => {
															for (let i = 0; i < 5; i++) {
																const current = await request<Profile>(
																	"/api/catalog/profile",
																);
																setProfile(current);
																if (current.canNotify) return;
																await new Promise((ok) =>
																	window.setTimeout(ok, 800),
																);
															}
															setPermissionNote(
																"Telegram ещё не подтвердил разрешение. Открой приложение заново или нажми «Старт» в чате с ботом.",
															);
														});
													});
													if (!started)
														setPermissionNote(
															"Открой приложение в Telegram или нажми «Старт» в чате с ботом.",
														);
												}}
											>
												Разрешить сообщения
											</button>
											{profile.notificationBotUrl && (
												<a
													className="action-link"
													href={profile.notificationBotUrl}
													rel="noreferrer"
												>
													Открыть чат с ботом
												</a>
											)}
										</div>
									)}
									{permissionNote && (
										<output className="muted">{permissionNote}</output>
									)}
								</section>
								{privacy?.ready && profile && (
									<section className="profile-block">
										<h2>Персональные данные</h2>
										{legalLinks}
										<p>Запрос на удаление можно направить оператору. Контакт указан в политике.</p>
										<button className="subtle" type="button" onClick={async () => {
											if (!window.confirm("Отозвать согласие и выйти из приложения?")) return;
											try {
												await request("/api/privacy/withdraw", { method: "POST" });
												window.location.reload();
											} catch (e) { setError(errorText(e)); }
										}}>Отозвать согласие</button>
									</section>
								)}
							</div>
						</>
					)}
				</div>
			</main>
			<nav
				className="navigation home-navigation"
				aria-label="Разделы приложения"
			>
				{sections.map(([label], i) => (
					<button
						type="button"
						disabled={authPending}
						key={label}
						aria-current={section === i ? "page" : undefined}
						onClick={() => move(i)}
					>
						<img
							className={i === 2 ? "home-nav-create" : "home-nav-icon"}
							src={homeArt(
								`nav-${["home", "calendar", "create", "meetings", "profile"][i]}`,
							)}
							alt=""
						/>
						<span>{label}</span>
					</button>
				))}
			</nav>
		</div>
	);
}
