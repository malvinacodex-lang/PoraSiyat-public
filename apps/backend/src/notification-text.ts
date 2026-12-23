export type NotificationKind =
	| "party"
	| "preview"
	| "party_date"
	| "urgent"
	| "remind24"
	| "remind2"
	| "changed"
	| "cancelled";

type Fields = {
	startsAt: string | null;
	venue: string | null;
	price: number | null;
};
export type NotificationPayload = Fields & {
	title: string;
	month?: string | null;
	previous?: Fields;
};

const money = new Intl.NumberFormat("ru", {
	style: "currency",
	currency: "RUB",
	minimumFractionDigits: 0,
});
const price = (value: number | null) =>
	value === null ? "" : value === 0 ? "Бесплатно" : money.format(value / 100);

export function notificationText(
	kind: NotificationKind,
	data: NotificationPayload,
	zone: string,
) {
	const day = new Intl.DateTimeFormat("ru", {
		timeZone: zone,
		dateStyle: "long",
	});
	const time = new Intl.DateTimeFormat("ru", {
		timeZone: zone,
		timeStyle: "short",
	});
	const start = data.startsAt && new Date(data.startsAt);
	const when = start ? `📅 ${day.format(start)}, ${time.format(start)}` : "";
	const cost = data.price === null ? "" : `💰 ${price(data.price)}`;
	const address = data.venue ? `📍 ${data.venue}` : "";
	const details = (...lines: string[]) => lines.filter(Boolean).join("\n");
	const message = (heading: string, lines: string, closing?: string) =>
		[heading, details(data.title, lines), closing].filter(Boolean).join("\n\n");
	switch (kind) {
		case "party":
			return message(
				"✨ Амазонка, у нас новая тематическая вечеринка!",
				details(when, cost),
				"Загляни в «Пора сиять» и присоединяйся!",
			);
		case "preview": {
			const month =
				data.month &&
				new Intl.DateTimeFormat("ru", {
					timeZone: "UTC",
					month: "long",
					year: "numeric",
				}).format(new Date(`${data.month}-01T00:00:00Z`));
			return message(
				"✨ Готовим для тебя кое-что особенное!",
				month ? `📅 ${month}. Дата уточняется.` : "Дата уточняется.",
				"Загляни в приложение и отметь, если тебе интересно!",
			);
		}
		case "party_date":
			return message(
				"🎉 Ура, дата нашей вечеринки определена!",
				when,
				"Все подробности уже в «Пора сиять»!",
			);
		case "urgent":
			return message(
				"🔥 Срочно ищем компанию!",
				details(when, cost),
				"Присоединяйся, если хочешь провести время вместе!",
			);
		case "remind24":
			return message(
				"🦊 Амазонка, напоминаем: завтра у тебя встреча!",
				details(when, address),
			);
		case "remind2":
			return message(
				"✨ Уже через два часа встречаемся!",
				details(when, address),
				"Хорошего тебе настроения!",
			);
		case "changed": {
			const previous = data.previous;
			const oldStart = previous?.startsAt && new Date(previous.startsAt);
			const lines = [];
			if (start && (!oldStart || day.format(start) !== day.format(oldStart)))
				lines.push(`📅 Новая дата: ${day.format(start)}`);
			if (start && (!oldStart || time.format(start) !== time.format(oldStart)))
				lines.push(`🕒 Новое время: ${time.format(start)}`);
			if (previous && previous.venue !== data.venue)
				lines.push(
					data.venue ? `📍 Новый адрес: ${data.venue}` : "📍 Адрес уточняется.",
				);
			if (previous && previous.price !== data.price)
				lines.push(
					data.price === null
						? "💰 Стоимость уточняется."
						: `💰 Новая стоимость: ${price(data.price)}`,
				);
			return message(
				"💫 Небольшие изменения в нашей встрече!",
				lines.join("\n"),
				"Загляни в приложение и проверь актуальные подробности.",
			);
		}
		case "cancelled":
			return `Амазонка, встреча «${data.title}» отменена. 💔\n\nНе расстраивайся, впереди ещё много прекрасных встреч!`;
	}
}
