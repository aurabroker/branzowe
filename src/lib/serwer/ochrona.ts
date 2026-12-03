import type { SupabaseClient } from '@supabase/supabase-js';
import { BAZA_URL } from '$lib/adres';

/**
 * Ochrona publicznych endpointów przed automatami.
 *
 * Formularz wniosku wysyła maila na adres podany przez zgłaszającego, więc bez
 * ograniczeń każdy skrypt mógł rozsyłać wiadomości z naszej domeny i zapełniać
 * bazę. Dwie warstwy: limiter Cloudflare (okno 60 s, na IP i na adresata;
 * tylko tam, gdzie platforma daje binding) oraz limity liczone w bazie, które
 * działają wszędzie (patrz LIMITY).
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
 * Limity liczone w bazie — działają także na Cloudflare Pages, gdzie nie ma
 * limiterów Workers. Żaden nie opiera się na adresie e-mail jako dowodzie
 * tożsamości, bo ten wpisuje sam zgłaszający.
 * - ipNaGodzine: kolejny wniosek z tego samego adresu IP (IPv6: /64) w ciągu
 *   godziny jest odrzucany;
 * - emailBezMaila, nipBezMaila, ogolemBezMaila: powyżej progu (24 h) wniosek
 *   jest przyjmowany, ale bez maila do zgłaszającego — formularz nie rozsyła
 *   wtedy wiadomości na cudze adresy, a prawdziwy klient nie traci wniosku;
 * - ogolemBlokada: twardy limit chroniący bazę wspólną z CRM przed zalaniem;
 *   przy limicie na IP jego wyczerpanie wymaga wielu adresów IP.
 * Dotychczasowy ruch to najwyżej 2 wnioski na dobę.
 */
export const LIMITY = {
	ipNaGodzine: 5,
	emailBezMaila: 3,
	nipBezMaila: 5,
	ogolemBezMaila: 60,
	ogolemBlokada: 300
} as const;

export interface Liczniki {
	/** wnioski w ostatnich 24 h */
	ogolem: number | null;
	/** wnioski na ten adres e-mail w ostatnich 24 h */
	email: number | null;
	/** wnioski na ten NIP w ostatnich 24 h */
	nip: number | null;
	/** wnioski z tego adresu IP w ostatniej godzinie */
	ip: number | null;
}

export interface OcenaLimitow {
	/** wyczerpany limit, który blokuje wniosek; null — wniosek przyjmujemy */
	blokada: 'ip' | 'ogolem' | null;
	/** czy wysłać mail potwierdzający na adres podany w formularzu */
	mailDoKlienta: boolean;
}

const ponad = (n: number | null, prog: number) => n !== null && n >= prog;

/** Ocena limitów. Brak liczników (awaria bazy) niczego nie blokuje. */
export function ocenLimityDobowe(l: Liczniki): OcenaLimitow {
	if (ponad(l.ip, LIMITY.ipNaGodzine)) return { blokada: 'ip', mailDoKlienta: false };
	if (ponad(l.ogolem, LIMITY.ogolemBlokada)) return { blokada: 'ogolem', mailDoKlienta: false };
	const mailDoKlienta = !(
		ponad(l.ogolem, LIMITY.ogolemBezMaila) ||
		ponad(l.email, LIMITY.emailBezMaila) ||
		ponad(l.nip, LIMITY.nipBezMaila)
	);
	return { blokada: null, mailDoKlienta };
}

/**
 * Skrót adresu IP do zapisania w bazie (HMAC-SHA-256 z kluczem serwera).
 * Adres IP to dana osobowa: w bazie nie ma go w postaci jawnej, a bez klucza
 * skrótu nie da się odwrócić przez sprawdzenie wszystkich adresów.
 */
export async function skrotIp(ip: string, klucz: string): Promise<string> {
	const k = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(klucz),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const podpis = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('ip:' + ip));
	return [...new Uint8Array(podpis)]
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('')
		.slice(0, 32);
}

/** Liczniki do oceny limitów. Błąd odczytu daje null, nie wyjątek. */
export async function policzLiczniki(
	supabase: SupabaseClient,
	email: string,
	nip: string,
	ipSkrot: string
): Promise<Liczniki> {
	const teraz = Date.now();
	const doba = new Date(teraz - 24 * 60 * 60 * 1000).toISOString();
	const godzina = new Date(teraz - 60 * 60 * 1000).toISOString();
	const licz = async (
		tabela: string,
		od: string,
		filtry: [kolumna: string, wartosc: string][]
	): Promise<number | null> => {
		let zapytanie = supabase
			.from(tabela)
			.select('id', { count: 'exact', head: true })
			.gte('utworzono', od);
		for (const [kolumna, wartosc] of filtry) zapytanie = zapytanie.eq(kolumna, wartosc);
		const { count, error: blad } = await zapytanie;
		if (blad) {
			console.error('limit — odczyt licznika:', tabela, blad.message);
			return null;
		}
		return count ?? null;
	};
	const [ogolem, naEmail, naNip, naIp] = await Promise.all([
		licz('ezb_wnioski', doba, []),
		licz('ezb_wnioski', doba, [['kontakt->>email', email]]),
		licz('ezb_wnioski', doba, [['firma->>nip', nip]]),
		licz('ezb_zdarzenia', godzina, [
			['typ', 'wyslano'],
			['dane->>ip', ipSkrot]
		])
	]);
	return { ogolem, email: naEmail, nip: naNip, ip: naIp };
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
