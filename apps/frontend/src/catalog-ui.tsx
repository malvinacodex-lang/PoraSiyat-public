import type { FormEvent } from "react";
import { useId, useState } from "react";
import { TimePicker } from "./time-picker";
import {
	categories,
	type CatalogEvent,
	type EventInput,
	type Profile,
} from "@pora/shared";

const artNames = [
	"urgent",
	"theme-party",
	"thursday",
	"cinema",
	"theatre",
	"restaurant",
	"hookah",
	"club-bar",
	"workshop",
	"walk",
	"karaoke",
	"quiz",
	"concert",
	"travel",
	"other",
];
export const art = (id: number) =>
	`/images/category-art/${String(id).padStart(2, "0")}-${artNames[id - 1]}.webp`;
export const homeArt = (name: string) =>
	`/images/category-art/00-home-${name}.webp`;
export const homeCategoryArt = (id: number) =>
	homeArt(
		id <= 3
			? `mark-${id === 1 ? "urgent" : id === 2 ? "party" : "thursday"}`
			: `icon-${String.fromCharCode(97 + id - 4)}`,
	);
export const categoryName = (id: number) => categories[id - 1] ?? "Рубрика";

const paths: Record<string, string> = {
	pencil: "m4 16 11-11 4 4L8 20H4zm9-9 4 4",
	chevron: "m9 5 7 7-7 7",
	home: "M3 11 12 3l9 8v9h-6v-6H9v6H3z",
	calendar: "M4 5h16v16H4z M4 10h16 M8 3v4 M16 3v4",
	plus: "M12 4v16 M4 12h16",
	heart: "M12 20 4 12C-1 6 8 2 12 8c4-6 13-2 8 4z",
	user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 7 0 0 1 16 0",
	urgent:
		"M12 22c-9 0-11-8-4-13 0 3 2 4 3 3-2-5 3-7 3-10 1 5 7 7 7 13a8 7 0 0 1-9 7z",
	party:
		"M12 3v4m-2 0h4m-2 0a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M5 14h14 M12 7c-5 4-5 10 0 14 5-4 5-10 0-14",
	cinema: "M3 8h18v13H3z M3 8l16-5 2 5 M7 7l2 2m4-4 2 2",
	theatre: "M4 4h16v7c0 6-4 8-8 10-4-2-8-4-8-10z M8 9h1m6 0h1m-8 5q4 4 8 0",
	food: "M4 17h16m-14-2a6 6 0 0 1 12 0m-6-6V6m-8 13h16",
	hookah: "M5 6h9m-4 0v9m-4 0h8l2 5H4z M14 16c7 0 8-5 3-7",
	glass: "M4 4h16l-8 9z M12 13v7m-5 0h10",
	palette:
		"M12 3a9 9 0 1 0 0 18c4 0 0-5 4-5h2c5 0 3-13-6-13z M7 10h.1m3-4h.1m5 1h.1m3 4h.1",
	walk: "M12 4h.1m0 3-4 4-4 1m8-5 4 5 4 1m-8-5-2 7-5 5m5-5 5 2 2 4",
	mic: "M14 4a4 4 0 1 1 6 6l-4 4-6-6z M10 8l-7 10 3 3 10-7",
	quiz: "M9 8a3 3 0 1 1 5 2l-2 2v3m0 4h.1 M3 3h18v18H3z",
	music: "M9 18V6l11-2v11 M9 18c0 4-7 4-7 1s7-5 7-1zm11-3c0 4-7 4-7 1s7-5 7-1z",
	travel: "M3 8h18v13H3z M8 8V4h8v4 M7 11v7m10-7v7",
	star: "M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z",
};
export const icons = [
	"urgent",
	"party",
	"calendar",
	"cinema",
	"theatre",
	"food",
	"hookah",
	"glass",
	"palette",
	"walk",
	"mic",
	"quiz",
	"music",
	"travel",
	"star",
];
export function Icon({ name }: { name: string }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.7"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={paths[name] ?? paths.star} />
		</svg>
	);
}

export function localStamp(date: string | number, timeZone: string) {
	const values = Object.fromEntries(
		new Intl.DateTimeFormat("en-GB", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		})
			.formatToParts(new Date(date))
			.map(({ type, value }) => [type, value]),
	);
	return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}
export function eventTime(event: CatalogEvent, timeZone: string) {
	if (event.startsAt)
		return new Intl.DateTimeFormat("ru", {
			timeZone,
			dateStyle: "medium",
			timeStyle: "short",
		}).format(new Date(event.startsAt));
	const month = new Intl.DateTimeFormat("ru", {
		timeZone: "UTC",
		month: "long",
		year: "numeric",
	}).format(new Date(`${event.plannedMonth}-01T00:00:00Z`));
	return `Дата уточняется · ${month}`;
}
const money = new Intl.NumberFormat("ru", {
	style: "currency",
	currency: "RUB",
	minimumFractionDigits: 0,
	maximumFractionDigits: 2,
});
export const eventPrice = (value: number | null) =>
	value === null
		? "Стоимость уточняется"
		: value === 0
			? "Бесплатно"
			: money.format(value / 100);
export function countdown(start: string, now: number) {
	const minutes = Math.max(0, Math.ceil((Date.parse(start) - now) / 60000));
	return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}
export function EventList({
	items,
	zone,
	open,
	now = Date.now(),
	create,
	emptyArt = art(15),
}: {
	items: CatalogEvent[];
	zone: string;
	open: (id: string) => void;
	now?: number;
	create?: () => void;
	emptyArt?: string;
}) {
	if (!items.length)
		return (
			<div className="empty-events">
				<img src={emptyArt} alt="" />
				<p>
					{create
						? "Пока здесь тихо. Может, организуем встречу?"
						: "Пока здесь тихо."}
				</p>
				{create && (
					<button type="button" className="subtle" onClick={create}>
						Создать встречу
					</button>
				)}
			</div>
		);
	return (
		<ul className="events compact-events">
			{items.map((event) => (
				<li key={event.id}>
					<button
						className="event-card"
						type="button"
						onClick={() => open(event.id)}
					>
						<img
							className="agenda-icon"
							src={homeCategoryArt(event.categoryId)}
							alt=""
						/>
						<span className="event-category">
							{categoryName(event.categoryId)}
							{event.urgent &&
								event.startsAt &&
								Date.parse(event.startsAt) > now &&
								" · Горящая"}
						</span>
						<strong>{event.title}</strong>
						{event.urgent &&
							event.startsAt &&
							Date.parse(event.startsAt) > now && (
								<span className="urgent-time">
									До начала · {countdown(event.startsAt, now)}
								</span>
							)}
						<span className="event-meta">
							<span>{eventTime(event, zone)}</span>
							<span className="event-price">
								{eventPrice(event.priceKopecks)}
							</span>
						</span>
						<span className="event-author">
							{event.username ? `@${event.username}` : event.author}
						</span>
						<span className="agenda-arrow">
							<Icon name="chevron" />
						</span>
					</button>
				</li>
			))}
		</ul>
	);
}

const fieldErrors: Record<string, [string, string]> = {
	EVENT_TITLE_REQUIRED: ["title", "Укажи название."],
	EVENT_CATEGORY_REQUIRED: ["category", "Выбери рубрику."],
	EVENT_START_REQUIRED: ["start", "Укажи дату и время."],
	EVENT_PLANNED_MONTH_REQUIRED: ["month", "Выбери планируемый месяц и год"],
	EVENT_PLANNED_MONTH_PAST: ["month", "Выбери текущий или будущий месяц"],
	EVENT_DATE_INVALID: ["start", "Проверь дату и время."],
	EVENT_DATE_PAST: ["start", "Дата мероприятия находится в прошлом."],
	EVENT_DURATION_INVALID: [
		"duration",
		"Введи продолжительность от 1 до 168 часов.",
	],
	EVENT_PRICE_INVALID: ["price", "Введи стоимость от 0,01 до 1 000 000 ₽."],
	EVENT_LINK_INVALID: [
		"discussion",
		"Укажи ссылку на ветку или сообщение на t.me.",
	],
	EVENT_URGENT_INVALID: [
		"urgent",
		"Встреча ещё не началась, до начала должно оставаться не более 24 часов.",
	],
};

function CalendarInput({
	value,
	today,
	change,
}: {
	value: string;
	today: string;
	change: (value: string) => void;
}) {
	const [month, setMonth] = useState((value || today).slice(0, 7));
	const [shown, show] = useState(false);
	const date = new Date(`${month}-01T12:00:00Z`);
	const position = (date.getUTCDay() + 6) % 7;
	const end = new Date(
		Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
	).getUTCDate();
	const shift = (step: number) => {
		date.setUTCMonth(date.getUTCMonth() + step);
		setMonth(date.toISOString().slice(0, 7));
	};
	return (
		<div className="date-picker">
			<button
				type="button"
				className="form-choice"
				aria-expanded={shown}
				onClick={() => show(!shown)}
			>
				{value ? value.split("-").reverse().join(".") : "Выбрать дату"}
			</button>
			{shown && (
				<div className="date-options">
					<div className="toolbar">
						<button
							type="button"
							aria-label="Предыдущий месяц"
							onClick={() => shift(-1)}
						>
							‹
						</button>
						<span>
							{new Intl.DateTimeFormat("ru", {
								month: "long",
								year: "numeric",
								timeZone: "UTC",
							}).format(date)}
						</span>
						<button
							type="button"
							aria-label="Следующий месяц"
							onClick={() => shift(1)}
						>
							›
						</button>
					</div>
					<div className="calendar-grid">
						{["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((day) => (
							<span key={day}>{day}</span>
						))}
						{Array.from({ length: end + position }, (_, index) => {
							const day = index + 1 - position;
							const key = `${month}-${String(day).padStart(2, "0")}`;
							return day < 1 ? (
								<span key={day} />
							) : (
								<button
									type="button"
									key={day}
									aria-label={key}
									aria-pressed={key === value}
									onClick={() => {
										change(key);
										show(false);
									}}
								>
									{day}
								</button>
							);
						})}
					</div>
				</div>
			)}
		</div>
	);
}

export function EventForm({
	profile,
	event,
	save,
	busy,
	now,
}: {
	profile: Profile;
	event: CatalogEvent | null;
	save: (data: EventInput) => Promise<string | undefined>;
	busy: boolean;
	now: number;
}) {
	const initial = event?.startsAt
		? localStamp(event.startsAt, profile.timeZone)
		: "";
	const [previewSelected, setPreview] = useState(Boolean(event?.plannedMonth));
	const [plannedYear, setPlannedYear] = useState(
		event?.plannedMonth?.slice(0, 4) ?? "",
	);
	const [plannedMonth, setPlannedMonth] = useState(
		event?.plannedMonth?.slice(5) ?? "",
	);
	const [paid, setPaid] = useState(Boolean(event?.priceKopecks));
	const [date, setDate] = useState(initial.slice(0, 10));
	const [hour, setHour] = useState(initial.slice(11, 13));
	const [minute, setMinute] = useState(initial.slice(14, 16));
	const [urgent, setUrgent] = useState(Boolean(event?.urgent));
	const [category, setCategory] = useState(event?.categoryId ?? 0);
	const [categoryOpen, setCategoryOpen] = useState(false);
	const formId = useId();
	const [errors, setErrors] = useState<Record<string, string>>({});
	const organizer = profile.canManageThemes;
	const canChooseMode =
		organizer && category === 2 && (!event || Boolean(event.plannedMonth));
	const preview = canChooseMode && previewSelected;
	const timeValid =
		/^\d{1,2}$/.test(hour) &&
		/^\d{1,2}$/.test(minute) &&
		Number(hour) < 24 &&
		Number(minute) < 60;
	const start =
		date && timeValid
			? `${date}T${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`
			: "";
	const today = localStamp(now, profile.timeZone);
	const currentYear = today.slice(0, 4);
	const currentMonth = today.slice(5, 7);
	const yearStart = Math.min(
		Number(currentYear),
		Number(plannedYear || currentYear),
	);
	const monthPast = (year: string, month: string) =>
		year < currentYear || (year === currentYear && month < currentMonth);
	const canUrgent =
		!preview &&
		start > today &&
		start <= localStamp(now + 86_400_000, profile.timeZone);
	const feedback = (field: string) =>
		errors[field] && (
			<small
				id={`${formId}-error-${field}`}
				className="field-error"
				role="alert"
			>
				{errors[field]}
			</small>
		);
	const a11y = (field: string) => ({
		"aria-invalid": errors[field] ? true : undefined,
		"aria-describedby": errors[field] ? `${formId}-error-${field}` : undefined,
	});
	async function submit(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const data = new FormData(e.currentTarget);
		const get = (name: string) => String(data.get(name) ?? "").trim();
		const durationText = get("duration").replace(",", ".");
		const priceText = get("price").replace(",", ".");
		const minutes = durationText ? Math.round(Number(durationText) * 60) : null;
		const price = paid
			? Math.round(Number(priceText) * 100)
			: preview
				? null
				: 0;
		const next: Record<string, string> = {};
		const add = (code: string) => {
			const info = fieldErrors[code];
			if (info) next[info[0]] = info[1];
		};
		if (!category) add("EVENT_CATEGORY_REQUIRED");
		if (!get("title")) add("EVENT_TITLE_REQUIRED");
		if (preview) {
			if (!plannedYear || !plannedMonth) add("EVENT_PLANNED_MONTH_REQUIRED");
			else if (monthPast(plannedYear, plannedMonth))
				add("EVENT_PLANNED_MONTH_PAST");
		} else if (!start) add("EVENT_START_REQUIRED");
		else if (start <= today) add("EVENT_DATE_PAST");
		if (
			durationText &&
			(!/^\d+(?:\.\d+)?$/.test(durationText) ||
				Number(durationText) < 1 ||
				Number(durationText) > 168)
		)
			add("EVENT_DURATION_INVALID");
		if (
			paid &&
			(!/^\d+(?:\.\d{1,2})?$/.test(priceText) ||
				price === null ||
				price < 1 ||
				price > 100_000_000)
		)
			add("EVENT_PRICE_INVALID");
		if (
			get("discussion") &&
			!/^https:\/\/t\.me\/(?:c\/[1-9]\d*|[A-Za-z][A-Za-z0-9_]{3,31})\/[1-9]\d*(?:\/[1-9]\d*)?$/.test(
				get("discussion"),
			)
		)
			add("EVENT_LINK_INVALID");
		setErrors(next);
		if (Object.keys(next).length) return;
		const code = await save({
			categoryId: category,
			title: get("title"),
			description: get("description"),
			startsLocal: preview ? null : start,
			plannedMonth: preview ? `${plannedYear}-${plannedMonth}` : null,
			durationMinutes: preview ? null : minutes,
			venue: get("venue"),
			dressCode: get("dress"),
			discussionUrl: get("discussion"),
			priceKopecks: price,
			paid,
			urgent: canUrgent && urgent,
		});
		const result = code && fieldErrors[code];
		if (result) setErrors({ [result[0]]: result[1] });
	}
	return (
		<form className="event-form" noValidate onSubmit={submit}>
			<div className="form-field">
				<span id={`${formId}-category`}>Рубрика *</span>
				<button
					type="button"
					className="form-choice"
					aria-labelledby={`${formId}-category ${formId}-category-value`}
					aria-expanded={categoryOpen}
					{...a11y("category")}
					onClick={() => setCategoryOpen(!categoryOpen)}
				>
					<span id={`${formId}-category-value`}>
						{category ? categoryName(category) : "Выбрать рубрику"}
					</span>
				</button>
				{categoryOpen && (
					<div className="category-options">
						{categories.map((name, i) =>
							i === 0 ||
							(i === 1 && !organizer) ||
							(!event?.mine && event?.categoryId === 2 && i !== 1) ? null : (
								<button
									key={name}
									type="button"
									aria-pressed={category === i + 1}
									onClick={() => {
										setCategory(i + 1);
										if (i !== 1) setPreview(false);
										setCategoryOpen(false);
									}}
								>
									{name}
								</button>
							),
						)}
					</div>
				)}
				{feedback("category")}
			</div>
			{canChooseMode && (
				<label>
					Режим
					<select
						value={preview ? "preview" : "dated"}
						onChange={(e) => {
							setPreview(e.target.value === "preview");
							setUrgent(false);
						}}
					>
						<option value="dated">Встреча с датой</option>
						<option value="preview">Предварительный анонс</option>
					</select>
				</label>
			)}
			<label>
				Название *
				<input
					name="title"
					required
					maxLength={120}
					defaultValue={event?.title}
					{...a11y("title")}
				/>
				{feedback("title")}
			</label>
			{preview ? (
				<fieldset className="form-schedule">
					<legend>Планируемый месяц и год *</legend>
					<div className="planned-month-fields">
						<label>
							Месяц
							<select
								value={plannedMonth}
								{...a11y("month")}
								onChange={(e) => setPlannedMonth(e.target.value)}
							>
								<option value="">Выбрать месяц</option>
								{Array.from({ length: 12 }, (_, index) => {
									const value = String(index + 1).padStart(2, "0");
									const name = new Intl.DateTimeFormat("ru", {
										month: "long",
										timeZone: "UTC",
									}).format(new Date(Date.UTC(2026, index, 1)));
									return (
										<option
											key={value}
											value={value}
											disabled={Boolean(
												plannedYear && monthPast(plannedYear, value),
											)}
										>
											{name}
										</option>
									);
								})}
							</select>
						</label>
						<label>
							Год
							<select
								value={plannedYear}
								{...a11y("month")}
								onChange={(e) => {
									const year = e.target.value;
									setPlannedYear(year);
									if (year && plannedMonth && monthPast(year, plannedMonth))
										setPlannedMonth("");
								}}
							>
								<option value="">Выбрать год</option>
								{Array.from(
									{ length: Math.max(0, 2100 - yearStart) },
									(_, index) => yearStart + index,
								).map((year) => (
									<option
										key={year}
										value={year}
										disabled={
											year < Number(currentYear) ||
											Boolean(
												plannedMonth && monthPast(String(year), plannedMonth),
											)
										}
									>
										{year}
									</option>
								))}
							</select>
						</label>
					</div>
					<small className="muted">Точную дату сможешь указать позже</small>
					{feedback("month")}
				</fieldset>
			) : (
				<fieldset className="form-schedule" {...a11y("start")}>
					<legend>
						Дата и время * ·{" "}
						{profile.timeZone === "Asia/Yekaterinburg"
							? "Время Челябинска"
							: "Местное время сообщества"}
					</legend>
					<div className="date-time-fields">
						<CalendarInput
							value={date}
							today={today.slice(0, 10)}
							change={(value) => {
								setDate(value);
								setUrgent(false);
							}}
						/>
						<TimePicker
							hour={hour}
							minute={minute}
							zone={
								profile.timeZone === "Asia/Yekaterinburg"
									? "Время Челябинска"
									: "Местное время сообщества"
							}
							change={(hours, minutes) => {
								setHour(hours);
								setMinute(minutes);
								setUrgent(false);
							}}
						/>
					</div>
					{feedback("start")}
				</fieldset>
			)}
			<label>
				Описание
				<textarea
					name="description"
					rows={2}
					maxLength={3000}
					defaultValue={event?.description}
				/>
			</label>
			{!preview && (
				<label>
					Продолжительность в часах
					<input
						name="duration"
						inputMode="decimal"
						placeholder="Например, 1,5"
						defaultValue={
							event?.durationMinutes
								? String(event.durationMinutes / 60).replace(".", ",")
								: ""
						}
						{...a11y("duration")}
					/>
					{feedback("duration")}
				</label>
			)}
			<label>
				Адрес
				<input name="venue" maxLength={240} defaultValue={event?.venue} />
			</label>
			<label>
				Дресс-код
				<input name="dress" maxLength={120} defaultValue={event?.dressCode} />
			</label>
			<label>
				Ссылка на ветку Telegram
				<input
					name="discussion"
					type="url"
					maxLength={240}
					defaultValue={event?.discussionUrl}
					placeholder="https://t.me/…"
					{...a11y("discussion")}
				/>
				{feedback("discussion")}
			</label>
			{canUrgent && (
				<label className="check">
					<input
						type="checkbox"
						checked={urgent}
						onChange={(e) => setUrgent(e.target.checked)}
						{...a11y("urgent")}
					/>
					<span>
						Горящая встреча
						<small>
							Поставь галочку, если встреча состоится в ближайшие 24 часа и ты
							хочешь срочно найти компанию.
						</small>
					</span>
				</label>
			)}
			{feedback("urgent")}
			<label className="check">
				<input
					type="checkbox"
					checked={paid}
					onChange={(e) => setPaid(e.target.checked)}
				/>
				<span>
					{preview ? "Указать стоимость" : "Платная встреча"}
					<small>
						Поставь галочку и укажи стоимость, если участие в мероприятии
						платное.
					</small>
				</span>
			</label>
			{paid && (
				<label>
					Стоимость в рублях *
					<input
						name="price"
						inputMode="decimal"
						defaultValue={event?.priceKopecks ? event.priceKopecks / 100 : ""}
						{...a11y("price")}
					/>
					{feedback("price")}
				</label>
			)}

			<button className="primary" type="submit" disabled={busy}>
				{event ? "Сохранить изменения" : "Создать встречу"}
			</button>
		</form>
	);
}

export interface CalendarView {
	mode: "month" | "week";
	offset: number;
	day: string | null;
}

export function Calendar({
	items,
	zone,
	now,
	open,
	create,
	view,
	change,
}: {
	items: CatalogEvent[];
	zone: string;
	now: number;
	open: (id: string) => void;
	create?: () => void;
	view: CalendarView;
	change: (view: CalendarView) => void;
}) {
	const { mode, offset, day } = view;
	const today = localStamp(now, zone).slice(0, 10);
	const base = new Date(`${today}T12:00:00Z`);
	if (mode === "month") {
		base.setUTCDate(1);
		base.setUTCMonth(base.getUTCMonth() + offset);
	} else {
		base.setUTCDate(
			base.getUTCDate() - ((base.getUTCDay() + 6) % 7) + offset * 7,
		);
	}
	const first = new Date(base);
	const next = new Date(base);
	if (mode === "month") {
		first.setUTCDate(1 - ((first.getUTCDay() + 6) % 7));
		next.setUTCMonth(next.getUTCMonth() + 1);
	} else next.setUTCDate(next.getUTCDate() + 7);
	const last = new Date(next.getTime() - 86_400_000);
	const size =
		mode === "week"
			? 7
			: Math.ceil((next.getTime() - first.getTime()) / (7 * 86_400_000)) * 7;
	const periodStart = base.toISOString().slice(0, 10);
	const periodEnd = next.toISOString().slice(0, 10);
	const dates = new Map<string, CatalogEvent[]>();
	for (const event of items) {
		if (!event.startsAt) continue;
		const key = localStamp(event.startsAt, zone).slice(0, 10);
		if (key < periodStart || key >= periodEnd) continue;
		const entries = dates.get(key) ?? [];
		entries.push(event);
		dates.set(key, entries);
	}
	const format = (options: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat("ru", { ...options, timeZone: "UTC" });
	const title =
		mode === "month"
			? format({ month: "long", year: "numeric" }).format(base)
			: format({ day: "numeric", month: "short", year: "numeric" }).formatRange(
					base,
					last,
				);
	const dayLimit = mode === "month" ? 2 : 4;
	const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
	if (day)
		return (
			<section className="calendar-day-view">
				<button
					type="button"
					className="subtle"
					onClick={() => change({ ...view, day: null })}
				>
					‹ К календарю
				</button>
				<h1>
					{format({ dateStyle: "full" }).format(new Date(`${day}T12:00:00Z`))}
				</h1>
				<EventList
					items={dates.get(day) ?? []}
					zone={zone}
					open={open}
					now={now}
					create={create}
					emptyArt={art(10)}
				/>
			</section>
		);
	return (
		<section className="calendar-page">
			<h1>Календарь</h1>
			<div className="toolbar calendar-period">
				<button
					type="button"
					aria-label="Предыдущий период"
					onClick={() => change({ ...view, offset: offset - 1 })}
				>
					‹
				</button>
				<strong>{title}</strong>
				<button
					type="button"
					aria-label="Следующий период"
					onClick={() => change({ ...view, offset: offset + 1 })}
				>
					›
				</button>
			</div>
			<fieldset className="tabs" aria-label="Вид календаря">
				{(["month", "week"] as const).map((value) => (
					<button
						type="button"
						key={value}
						aria-pressed={mode === value}
						onClick={() => {
							if (mode !== value) change({ mode: value, offset: 0, day: null });
						}}
					>
						{value === "month" ? "Месяц" : "Неделя"}
					</button>
				))}
			</fieldset>
			{mode === "month" && (
				<div className="calendar-weekdays" aria-hidden="true">
					{weekdays.map((label) => (
						<span key={label}>{label}</span>
					))}
				</div>
			)}
			<div className={`calendar-board calendar-board-${mode}`}>
				{Array.from({ length: size }, (_, i) => {
					const date = new Date(first);
					date.setUTCDate(first.getUTCDate() + i);
					const key = date.toISOString().slice(0, 10);
					const entries = dates.get(key) ?? [];
					const visible = entries.length > dayLimit ? dayLimit - 1 : dayLimit;
					return (
						<button
							type="button"
							key={key}
							aria-label={`${key}, событий: ${entries.length}`}
							aria-current={key === today ? "date" : undefined}
							disabled={key < periodStart || key >= periodEnd}
							onClick={() => change({ ...view, day: key })}
						>
							<span className="calendar-number">
								{date.getUTCDate()}
								{mode === "week" && <small>{weekdays[i]}</small>}
							</span>
							{entries.length > 0 && (
								<span className="calendar-events" aria-hidden="true">
									{entries.slice(0, visible).map((event) => (
										<img
											key={event.id}
											src={homeCategoryArt(event.categoryId)}
											alt=""
										/>
									))}
									{entries.length > visible && (
										<span>+{entries.length - visible}</span>
									)}
								</span>
							)}
						</button>
					);
				})}
			</div>
		</section>
	);
}
