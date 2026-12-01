import type { SupabaseClient } from '@supabase/supabase-js';
import { BAZA_URL } from '$lib/adres';

/**
 * Ochrona publicznych endpointów przed automatami.
 *
 * Formularz wniosku wysyła maila na adres podany przez zgłaszającego, więc bez
 * ograniczeń każdy skrypt mógł rozsyłać wiadomości z naszej domeny i zapełniać
 * bazę. Dwie warstwy: limiter Cloudflare (okno 60 s, na IP i na adresata;
 * tylko tam, gdzie platforma daje binding) oraz limit dobowy liczony w bazie,
 * który działa wszędzie i także wtedy, gdy ruch przychodzi z wielu adresów IP.
 */

/** Binding Workers Rate Limiting (wrangler.jsonc → ratelimits). */
export interface Limiter {
	limit(opcje: { key: string }): Promise<{ success: boolean }>;
}

const HOST_KANONICZNY = new URL(BAZA_URL).host;

/**
 * POST przyjmujemy tylko z własnej strony. Przeglądarka zawsze dołącza Origin
 * do POST-a z fetch, więc jego brak oznacza klienta spoza przeglądarki.
 */
export function zaufanePochodzenie(request: Request, url: URL): boolean {
	if (request.headers.get('sec-fetch-site') === 'cross-site') return false;
	const origin = request.headers.get('origin');
	if (!origin) return false;
	let host: string;
	try {
		host = new URL(origin).host;
	} catch {
		return false;
	}
	return host === url.host || host === HOST_KANONICZNY;
}

/**
 * GET z obcej strony. Starsze przeglądarki nie wysyłają Sec-Fetch-Site —
 * ich nie blokujemy, bo autouzupełnianie z GUS ma działać u każdego.
 */
export function zObcejStrony(request: Request): boolean {
	return request.headers.get('sec-fetch-site') === 'cross-site';
}

/** Klucz limitu na adresata: bez wielkości liter i bez dopisku po plusie. */
export function kluczAdresata(email: string): string {
	const [lokalna, domena = ''] = email.trim().toLowerCase().split('@');
	return `${lokalna.split('+')[0]}@${domena}`;
}

/** Klucz limitu na klienta: IPv4 w całości, IPv6 skrócone do prefiksu /64. */
export function kluczIp(request: Request): string {
	const ip = request.headers.get('cf-connecting-ip')?.trim();
	if (!ip) return 'brak-ip';
	return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}

/**
 * Czy żądanie mieści się w limicie.
 *
 * Limiter jest opcjonalny: binding istnieje tylko w Workerze (wrangler.jsonc),
 * a projekt Cloudflare Pages, z którego serwowana jest produkcja, go nie ma.
 * Tam zostaje limit dobowy w bazie. Awaria samego limitera też nie blokuje
 * formularza — utrata wniosku kosztuje więcej niż chwilowy brak limitu.
 */
export async function wLimicie(limiter: Limiter | undefined, klucz: string): Promise<boolean> {
	if (!limiter) return true;
	try {
		return (await limiter.limit({ key: klucz })).success;
	} catch (e) {
		console.error('limiter:', e);
		return true;
	}
}

/** Ile wniosków w ciągu 24 godzin: na jeden e-mail, na jeden NIP i łącznie. */
export const LIMITY_DOBOWE = { email: 3, nip: 5, ogolem: 60 } as const;

export interface Liczniki {
	ogolem: number | null;
	email: number | null;
	nip: number | null;
}

/** Który limit dobowy został wyczerpany; null, gdy żaden albo gdy liczników nie ma. */
export function ocenLimityDobowe(l: Liczniki): 'email' | 'nip' | 'ogolem' | null {
	if (l.email !== null && l.email >= LIMITY_DOBOWE.email) return 'email';
	if (l.nip !== null && l.nip >= LIMITY_DOBOWE.nip) return 'nip';
	if (l.ogolem !== null && l.ogolem >= LIMITY_DOBOWE.ogolem) return 'ogolem';
	return null;
}

/** Liczniki wniosków z ostatnich 24 godzin. Błąd odczytu daje null, nie wyjątek. */
export async function policzDobowe(
	supabase: SupabaseClient,
	email: string,
	nip: string
): Promise<Liczniki> {
	const od = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
	const licz = async (filtr?: [kolumna: string, wartosc: string]): Promise<number | null> => {
		let zapytanie = supabase
			.from('ezb_wnioski')
			.select('id', { count: 'exact', head: true })
			.gte('utworzono', od);
		if (filtr) zapytanie = zapytanie.eq(filtr[0], filtr[1]);
		const { count, error: blad } = await zapytanie;
		if (blad) {
			console.error('limit dobowy — odczyt licznika:', blad.message);
			return null;
		}
		return count ?? null;
	};
	const [ogolem, naEmail, naNip] = await Promise.all([
		licz(),
		licz(['kontakt->>email', email]),
		licz(['firma->>nip', nip])
	]);
	return { ogolem, email: naEmail, nip: naNip };
}

export type OdczytJson =
	| { ok: true; dane: unknown }
	| { ok: false; powod: 'za-duze' | 'zly-json' };

/** Czyta ciało żądania jako JSON, odrzucając je, gdy przekracza limit bajtów. */
export async function czytajJsonZLimitem(request: Request, maxBajtow: number): Promise<OdczytJson> {
	const deklarowany = Number(request.headers.get('content-length') ?? '0');
	if (deklarowany > maxBajtow) return { ok: false, powod: 'za-duze' };
	const tekst = await request.text();
	if (new TextEncoder().encode(tekst).length > maxBajtow) return { ok: false, powod: 'za-duze' };
	try {
		return { ok: true, dane: JSON.parse(tekst) };
	} catch {
		return { ok: false, powod: 'zly-json' };
	}
}
