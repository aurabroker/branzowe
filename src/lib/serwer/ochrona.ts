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
 * POST z cudzej strony odrzucamy: przeglądarka oznacza go Origin obcej domeny
 * albo Sec-Fetch-Site: cross-site. Brak Origin przepuszczamy — skrypt i tak
 * podrobi ten nagłówek, a rzadka przeglądarka lub rozszerzenie, które go
 * wycina, kosztowałoby nas prawdziwy wniosek. Przed skryptami chronią limity.
 */
export function zaufanePochodzenie(request: Request, url: URL): boolean {
	if (request.headers.get('sec-fetch-site') === 'cross-site') return false;
	const origin = request.headers.get('origin');
	if (!origin) return true;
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

/**
 * Limity w oknie 24 godzin.
 * - email, nip: kolejny wniosek na ten sam adres / NIP jest odrzucany;
 * - ogolemBezMaila: powyżej tego progu wniosek jest przyjmowany, ale nie
 *   wysyłamy maila do zgłaszającego — formularz nie służy wtedy do
 *   rozsyłania wiadomości na cudze adresy, a prawdziwy klient nie traci wniosku;
 * - ogolemBlokada: twardy limit chroniący bazę wspólną z CRM przed zalaniem.
 * Dotychczasowy ruch to najwyżej 2 wnioski na dobę.
 */
export const LIMITY_DOBOWE = {
	email: 3,
	nip: 5,
	ogolemBezMaila: 60,
	ogolemBlokada: 300
} as const;

/** Domeny właściciela: agenci i testy wewnętrzne nie podlegają limitom na e-mail i NIP. */
export const DOMENY_WLASCICIELA = [
	'auraexpert.pl',
	'auraconsulting.pl',
	'utratadochodu.pl',
	'utratadochodu.com',
	'beautypolisa.eu',
	'grupowe.pro',
	'gwarancje.pro',
	'idzik.org.pl'
] as const;

export function zDomenyWlasciciela(email: string): boolean {
	const domena = email.trim().toLowerCase().split('@').pop() ?? '';
	return DOMENY_WLASCICIELA.some((d) => domena === d || domena.endsWith('.' + d));
}

export interface Liczniki {
	ogolem: number | null;
	email: number | null;
	nip: number | null;
}

export interface OcenaLimitow {
	/** wyczerpany limit, który blokuje wniosek; null — wniosek przyjmujemy */
	blokada: 'email' | 'nip' | 'ogolem' | null;
	/** czy wysłać mail potwierdzający na adres podany w formularzu */
	mailDoKlienta: boolean;
}

/** Ocena limitów dobowych. Brak liczników (awaria bazy) niczego nie blokuje. */
export function ocenLimityDobowe(l: Liczniki, email: string): OcenaLimitow {
	const wewnetrzny = zDomenyWlasciciela(email);
	if (l.ogolem !== null && l.ogolem >= LIMITY_DOBOWE.ogolemBlokada) {
		return { blokada: 'ogolem', mailDoKlienta: false };
	}
	if (!wewnetrzny && l.email !== null && l.email >= LIMITY_DOBOWE.email) {
		return { blokada: 'email', mailDoKlienta: false };
	}
	if (!wewnetrzny && l.nip !== null && l.nip >= LIMITY_DOBOWE.nip) {
		return { blokada: 'nip', mailDoKlienta: false };
	}
	const mailDoKlienta = l.ogolem === null || l.ogolem < LIMITY_DOBOWE.ogolemBezMaila;
	return { blokada: null, mailDoKlienta };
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

export type OdczytJson = { ok: true; dane: unknown } | { ok: false; powod: 'za-duze' | 'zly-json' };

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
