export const categories = [
	"Горящая встреча",
	"Наши тематические вечеринки",
	"Четверговая встреча",
	"Кино",
	"Театр/выставка",
	"Ресторан",
	"Кальян",
	"Клуб/бар",
	"Мастер-класс",
	"Просто погулять",
	"Караоке",
	"Квиз",
	"Концерт",
	"Далёкие поездки",
	"Активность вне списка",
] as const;

export interface Profile {
	name: string;
	username: string | null;
	role: "member" | "organizer" | "admin";
	canManageThemes: boolean;
	notifyUrgent: boolean;
	notifyParties: boolean;
	canNotify: boolean;
	notificationBotUrl?: string;
	timeZone: string;
}

export interface EventInput {
	paid?: boolean;
	title: string;
	description: string;
	categoryId: number;
	startsLocal: string | null;
	plannedMonth: string | null;
	durationMinutes: number | null;
	venue: string;
	dressCode: string;
	discussionUrl: string;
	priceKopecks: number | null;
	urgent: boolean;
}

export interface CatalogEvent extends Omit<EventInput, "startsLocal" | "paid"> {
	id: string;
	startsAt: string | null;
	endsAt: string | null;
	version: number;
	mine: boolean;
	author: string;
	username: string | null;
	attendees: number;
	interestedCount: number;
	attendeeUsernames?: string[] | null;
	interestedUsernames?: string[] | null;
	participation: "interested" | "confirmed" | "cancelled" | null;
}

export interface Catalog {
	items: CatalogEvent[];
	now: string;
	timeZone: string;
}
