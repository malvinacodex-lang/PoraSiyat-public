interface TelegramWebApp {
	initData: string;
	ready(): void;
	expand(): void;
	isVersionAtLeast?(version: string): boolean;
	requestWriteAccess?(callback: (allowed: boolean) => void): void;
}
export function askTelegramWriteAccess(callback: (allowed: boolean) => void) {
	const app = window.Telegram?.WebApp;
	if (!app?.requestWriteAccess || app.isVersionAtLeast?.("6.9") === false)
		return false;
	try {
		app.requestWriteAccess(callback);
		return true;
	} catch {
		return false;
	}
}

export function notificationEventId(initData: string, pageUrl: URL) {
	const targets = [
		pageUrl.searchParams.get("notification"),
		new URLSearchParams(initData).get("start_param"),
		pageUrl.searchParams.get("tgWebAppStartParam"),
		new URLSearchParams(pageUrl.hash.slice(1)).get("tgWebAppStartParam"),
	];
	for (const target of targets) {
		if (target === "catalog") return null;
		if (
			target &&
			/^event_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(target)
		)
			return target.slice(6);
	}
	return null;
}

declare global {
	interface Window {
		Telegram?: { WebApp?: TelegramWebApp };
	}
}

let sdkLoading: Promise<void> | undefined;

function loadTelegramSdk() {
	sdkLoading ??= new Promise<void>((resolve) => {
		const script = document.createElement("script");
		const finish = () => {
			window.clearTimeout(timer);
			script.onload = null;
			script.onerror = null;
			if (!window.Telegram?.WebApp) sdkLoading = undefined;
			resolve();
		};
		const timer = window.setTimeout(() => {
			script.remove();
			finish();
		}, 10_000);
		script.src = "https://telegram.org/js/telegram-web-app.js?65";
		script.onload = finish;
		script.onerror = finish;
		document.head.append(script);
	});
	return sdkLoading;
}

export async function prepareTelegram() {
	const fragment = new URLSearchParams(window.location.hash.slice(1));
	const launchData = fragment.get("tgWebAppData") ?? "";
	if (!window.Telegram?.WebApp) {
		const loading = loadTelegramSdk();
		if (!launchData) await loading;
	}
	const app = window.Telegram?.WebApp;
	if (app?.initData) {
		try {
			app.ready();
			app.expand();
		} catch {
			// Viewport integration is optional. The server validates the signed data.
		}
	}
	return app?.initData || launchData;
}
