import { useId, useState, type FormEvent } from "react";
import type { AuthorPages, AuthorPatch } from "@pora/shared";
import { Icon } from "./catalog-ui";

type Field = keyof AuthorPatch;
const labels: Record<Field, string> = {
	gratefulText: "Текст благодарности",
	offerText: "Текст предложения",
	orderContact: "Ссылка для заказа в Telegram",
	infrastructureText: "Текст о содержании приложения",
	infrastructureCost: "Стоимость в рублях в месяц",
	cardNumber: "Номер карты",
	bestieText: "Объявление участницы",
	bestieContact: "Ссылка на чат с участницей",
};
const editableText = new Set<Field>([
	"gratefulText",
	"offerText",
	"infrastructureText",
	"bestieText",
]);
const message: Record<string, string> = {
	AUTHOR_CONTACT_INVALID:
		"Укажи контакт Telegram в формате @username, t.me/username или https://t.me/username.",
	AUTHOR_COST_PLACEHOLDER:
		"Оставь метку {cost} один раз там, где должна появиться сумма.",
	AUTHOR_CARD_INVALID: "Укажи от 13 до 19 цифр. Можно вводить пробелы.",
	AUTHOR_CARD_UNAVAILABLE: "Хранилище реквизитов пока недоступно.",
	AUTHOR_CREATOR_REQUIRED: "Редактировать страницу может только создательница.",
	AUTHOR_CARD_IN_TEXT: "Для реквизитов используй отдельное поле номера карты.",
};
function paragraphs(text: string) {
	return text
		.split(/\n\s*\n/)
		.filter(Boolean)
		.map((value, index) => <p key={`${index}-${value}`}>{value}</p>);
}

const offerHeading = "Хочешь такое приложение для себя? ✨";
const bestieHeadings = new Map([
	["Твоя личная помощница на кухне", "🍳"],
	["Руки из правильного места", "🔧"],
	["Спасение для занятых мам", "🎨"],
	["Забота о хвостиках", "🐾"],
	["Маленькие поручения - большое облегчение", "🛍️"],
	["Почему мне можно довериться?", "💛"],
]);

function bestieParagraphs(text: string) {
	return text
		.split(/\r?\n(?:[^\S\n]*\n)+/)
		.filter(Boolean)
		.map((block, index) => {
			const [heading, ...lines] = block.split(/\r?\n/);
			const icon = bestieHeadings.get(heading ?? "");
			const key = `${index}-${block}`;
			if (!icon) return <p key={key}>{block}</p>;

			return (
				<section className="author-bestie-section" key={key}>
					<h3>
						<span aria-hidden="true">{icon} </span>
						{heading}
					</h3>
					{lines.length > 0 && <p>{lines.join("\n")}</p>}
				</section>
			);
		});
}

async function copyCard(digits: string) {
	try {
		await navigator.clipboard.writeText(digits);
	} catch {
		const input = document.createElement("textarea");
		input.value = digits;
		input.style.position = "fixed";
		input.style.opacity = "0";
		document.body.append(input);
		try {
			input.select();
			if (!document.execCommand("copy")) throw Error();
		} finally {
			input.remove();
		}
	}
}

export function AuthorPage({
	page,
	data,
	back,
	save,
	busy,
	loading,
}: {
	page: "support" | "bestie";
	data: AuthorPages | null;
	back: () => void;
	save: (patch: AuthorPatch) => Promise<void>;
	busy: boolean;
	loading: boolean;
}) {
	const [editing, setEditing] = useState<Field[]>([]);
	const editorId = useId();
	const [notice, setNotice] = useState("");
	const [copyNotice, setCopyNotice] = useState("");
	const [error, setError] = useState("");
	const title =
		page === "support" ? "благодарочка амазонке" : "моя рукастая бэсти";
	const pencil = (fields: Field[], name: string) =>
		data?.canEdit && (
			<button
				className="author-pencil"
				type="button"
				aria-label={name}
				onClick={() => {
					setEditing(fields);
					setNotice("");
					setError("");
				}}
				disabled={busy}
			>
				<Icon name="pencil" />
			</button>
		);
	async function commit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget);
		const patch = Object.fromEntries(
			editing.map((field) => {
				const value = String(fields.get(field) ?? "").trim();
				return [field, field === "infrastructureCost" ? Number(value) : value];
			}),
		) as AuthorPatch;
		setError("");
		try {
			await save(patch);
			setEditing([]);
			setNotice("Изменения сохранены");
		} catch (err) {
			setError(
				(err instanceof Error ? message[err.message] : undefined) ??
					"Не удалось сохранить изменения. Попробуй ещё раз.",
			);
		}
	}
	const editor = (first: Field) =>
		data &&
		editing[0] === first && (
			<form className="author-editor" key={first} onSubmit={commit}>
				{editing.map((field) => {
					const value = data[field] ?? "";
					return (
						<label key={field} htmlFor={`${editorId}-${field}`}>
							{labels[field]}
							{editableText.has(field) ? (
								<textarea
									id={`${editorId}-${field}`}
									name={field}
									rows={field === "bestieText" ? 9 : 5}
									maxLength={6000}
									defaultValue={value}
								/>
							) : field === "infrastructureCost" ? (
								<input
									id={`${editorId}-${field}`}
									name={field}
									type="number"
									inputMode="numeric"
									min={0}
									max={1_000_000}
									step={1}
									required
									defaultValue={value}
								/>
							) : (
								<input
									id={`${editorId}-${field}`}
									name={field}
									type="text"
									inputMode={field === "cardNumber" ? "numeric" : "url"}
									autoComplete="off"
									maxLength={field === "cardNumber" ? 64 : 60}
									defaultValue={value}
								/>
							)}
							{field === "infrastructureText" && (
								<small>Оставь метку {"{cost}"} на месте суммы.</small>
							)}
						</label>
					);
				})}
				{error && (
					<p className="error" role="alert">
						{error}
					</p>
				)}
				<div className="actions">
					<button className="primary" type="submit" disabled={busy}>
						Сохранить
					</button>
					<button
						type="button"
						disabled={busy}
						onClick={() => {
							setEditing([]);
							setError("");
						}}
					>
						Отмена
					</button>
				</div>
			</form>
		);
	const copy = async (value: string) => {
		try {
			await copyCard(value);
			setCopyNotice("Номер скопирован!");
		} catch {
			setCopyNotice(
				"Не удалось скопировать номер. Выдели его и скопируй вручную.",
			);
		}
	};
	return (
		<article className={`author-page author-${page}`}>
			<img
				className="author-banner"
				src={`/images/category-art/00-author-${page}.webp`}
				width={1774}
				height={887}
				alt=""
			/>
			<div className="author-content">
				<button className="subtle" type="button" onClick={back}>
					‹ На главную
				</button>
				<h1 className="author-page-title">{title}</h1>
				{!data && (
					<p className="notice">
						{loading
							? "Загружаем страницу…"
							: "Страница доступна после входа через Telegram."}
					</p>
				)}
				{data &&
					(page === "support" ? (
						<>
							<section className="author-block">
								<div className="author-heading">
									<h2>Благодарность за труд</h2>
									{pencil(["gratefulText"], "Редактировать благодарность")}
								</div>
								<div className="author-copy">
									{paragraphs(data.gratefulText)}
								</div>
								{editor("gratefulText")}
								{(data.cardNumber || data.canEdit) && (
									<div className="author-payment">
										{data.canEdit && (
											<div className="author-heading">
												<h3>Реквизиты</h3>
												{data.cardEditingAvailable &&
													pencil(["cardNumber"], "Редактировать номер карты")}
											</div>
										)}
										{data.canEdit && !data.cardPublicationEnabled && (
											<p className="muted">Публикация реквизитов выключена.</p>
										)}
										{data.canEdit && data.cardPublicationEnabled && !data.cardPublished && (
											<p className="muted">Реквизиты появятся после сохранения номера карты.</p>
										)}
										{data.canEdit && !data.cardEditingAvailable && (
											<p className="muted">
												Хранилище реквизитов пока не настроено.
											</p>
										)}
										{data.cardNumber && (
											<div className="actions">
												<button
													type="button"
													className="author-card-number"
													onClick={() => void copy(data.cardNumber ?? "")}
												>
													{data.cardNumber.match(/.{1,4}/g)?.join(" ")}
												</button>
												<button
													className="author-neon"
													type="button"
													onClick={() => void copy(data.cardNumber ?? "")}
												>
													Скопировать номер карты
												</button>
											</div>
										)}
										{editor("cardNumber")}
										{copyNotice && (
											<output className="notice">{copyNotice}</output>
										)}
									</div>
								)}
							</section>
							<section className="author-block author-offer">
								<div className="author-heading">
									<h2>{offerHeading}</h2>
									{pencil(
										["offerText", "orderContact"],
										"Редактировать предложение и контакт",
									)}
								</div>
								<div className="author-copy">
									{paragraphs(
										data.offerText
											.replace(
												/^Хочешь такое приложение для себя\?[^\S\n]*✨?\s*(?=\r?\n|$)/,
												"",
											)
											.trimStart(),
									)}
								</div>
								{data.orderContact && (
									<a
										className="action-link author-neon"
										href={data.orderContact}
										target="_blank"
										rel="noopener noreferrer"
									>
										Хочу своё приложение
									</a>
								)}
								{data.canEdit && !data.orderContact && (
									<p className="muted">
										Кнопка появится после сохранения ссылки на твой чат.
									</p>
								)}
								{editor("offerText")}
							</section>
							<section className="author-block author-infrastructure">
								<div className="author-heading">
									<h2>
										<span aria-hidden="true">✦ </span>Поддержка содержания
										приложения
									</h2>
									{pencil(
										["infrastructureText", "infrastructureCost"],
										"Редактировать текст о сервере и стоимость",
									)}
								</div>
								<div className="author-copy">
									{paragraphs(
										data.infrastructureText.replace(
											"{cost}",
											new Intl.NumberFormat("ru").format(
												data.infrastructureCost,
											),
										),
									)}
								</div>
								<p className="muted">
									Поддержка добровольная. Доступ к приложению не зависит от
									переводов.
								</p>
								{editor("infrastructureText")}
							</section>
						</>
					) : (
						<section className="author-block author-bestie-ad">
							<div className="author-heading">
								<h2>Объявление участницы</h2>
								{pencil(
									["bestieText", "bestieContact"],
										"Редактировать объявление и контакт участницы",
								)}
							</div>
							<div className="author-copy">
								{bestieParagraphs(data.bestieText)}
							</div>
							{data.bestieContact && (
								<div className="author-bestie-contact">
									<p>Telegram: @{data.bestieContact.split("/").at(-1)}</p>
									<a
										className="action-link author-neon"
										href={data.bestieContact}
										target="_blank"
										rel="noopener noreferrer"
									>
										Написать в Telegram
									</a>
								</div>
							)}
							{editor("bestieText")}
						</section>
					))}
				{notice && <output className="notice author-notice">{notice}</output>}
			</div>
		</article>
	);
}
