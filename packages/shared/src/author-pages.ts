export const authorDefaults = {
	gratefulText: "Спасибо за поддержку проекта!",
	offerText: "",
	orderContact: "",
	infrastructureText: "Ориентировочная стоимость содержания приложения — {cost} рублей в месяц.",
	infrastructureCost: 0,
	bestieText: "Здесь можно разместить объявление участницы сообщества.",
	bestieContact: "",
};

export type AuthorPatch = Partial<typeof authorDefaults> & {
	cardNumber?: string;
};
export type AuthorPages = typeof authorDefaults & {
	canEdit: boolean;
	cardEditingAvailable: boolean;
	cardPublished: boolean;
	cardPublicationEnabled: boolean;
	cardNumber: string | null;
};
