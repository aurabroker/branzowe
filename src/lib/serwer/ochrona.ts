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

/** Domeny Gmaila: kropki w części lokalnej nie zmieniają skrzynki. */
const GMAIL = new Set(['gmail.com', 'googlemail.com']);

/**
 * Klucz limitu na adresata — jeden na skrzynkę: bez wielkości liter, bez
 * dopisku po plusie, a w Gmailu także bez kropek (a.nna@ i anna@ to ta sama
 * skrzynka). Inaczej ofiara+1@, ofiara+2@… dostawałyby osobne limity.
 */
export function kluczAdresata(email: string): string {
	const [lokalna, domena = ''] = email.trim().toLowerCase().split('@');
	const bezPlusa = lokalna.split('+')[0];
	if (GMAIL.has(domena)) return `${bezPlusa.replaceAll('.', '')}@gmail.com`;
	return `${bezPlusa}@${domena}`;
}

/**
 * Pierwsze cztery grupy adresu IPv6 (prefiks /64) w postaci kanonicznej:
 * „::” rozwinięte, małe litery, bez zer wiodących. Bez tego 2001:db8::1
 * dawał klucz „2001:db8::1”, a ten sam klient pod 2001:db8::2 — inny.
 */
function prefiks64(ip: string): string {
	const [lewa, prawa] = ip.toLowerCase().split('::');
	const grupy = (s: string | undefined) => (s ? s.split(':') : []);
	const l = grupy(lewa);
	const p = prawa === undefined ? [] : grupy(prawa);
	const zera = prawa === undefined ? [] : Array(Math.max(0, 8 - l.length - p.length)).fill('0');
	return [...l, ...zera, ...p]
		.slice(0, 4)
		.map((g) => g.replace(/^0+(?=.)/, ''))
		.join(':');
}

/** Klucz limitu na klienta: IPv4 w całości, IPv6 skrócone do prefiksu /64. */
export function kluczIp(request: Request): string {
	const ip = request.headers.get('cf-connecting-ip')?.trim();
	if (!ip) return 'brak-ip';
	if (!ip.includes(':')) return ip;
	// IPv4 zapisany jako IPv6 (::ffff:203.0.113.7)
	const ipv4 = ip.match(/:(\d{1,3}(?:\.\d{1,3}){3})$/);
	return ipv4 ? ipv4[1] : prefiks64(ip);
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

const ponad = (n: number | null, prog: number) => n !== null && n >= prog;

/**
 * Blokada na podstawie liczników sprzed zapisu: limit na IP i twardy limit
 * ogólny. Brak liczników (awaria bazy) niczego nie blokuje.
 */
export function blokadaPrzedZapisem(l: Liczniki): 'ip' | 'ogolem' | null {
	if (ponad(l.ip, LIMITY.ipNaGodzine)) return 'ip';
	if (ponad(l.ogolem, LIMITY.ogolemBlokada)) return 'ogolem';
	return null;
}

/**
 * Czy wysłać potwierdzenie na adres z formularza. Liczniki MUSZĄ pochodzić z
 * odczytu po zapisie tego wniosku (wliczają go). Wtedy wynik nie zależy od
 * wyścigu równoległych żądań: k-ty zatwierdzony zapis widzi co najmniej k
 * wierszy, więc mail dostaje najwyżej tylu zgłaszających, ile wynosi próg.
 * Sprawdzenie przed zapisem przepuszczało 20 równoległych żądań naraz.
 */
export function mailDoKlientaPoZapisie(l: Liczniki): boolean {
	const ponadProgiem = (n: number | null, prog: number) => n !== null && n > prog;
	return !(
		ponadProgiem(l.ogolem, LIMITY.ogolemBezMaila) ||
		ponadProgiem(l.email, LIMITY.emailBezMaila) ||
		ponadProgiem(l.nip, LIMITY.nipBezMaila)
	);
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
	emailKlucz: string,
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
		// klucz skrzynki (kluczAdresata), nie adres: ofiara+1@ i ofiara+2@ liczą się razem
		licz('ezb_wnioski', doba, [['kontakt->>email_klucz', emailKlucz]]),
		licz('ezb_wnioski', doba, [['firma->>nip', nip]]),
		licz('ezb_zdarzenia', godzina, [
			['typ', 'wyslano'],
			['dane->>ip', ipSkrot]
		])
	]);
	return { ogolem, email: naEmail, nip: naNip, ip: naIp };
}

export type OdczytJson = { ok: true; dane: unknown } | { ok: false; powod: 'za-duze' | 'zly-json' };

/**
 * Czyta ciało żądania jako JSON, odrzucając je, gdy przekracza limit bajtów.
 * Czyta strumieniowo i przerywa po przekroczeniu limitu — request.text()
 * wczytałby całe ciało bez Content-Length (chunked) do pamięci.
 */
export async function czytajJsonZLimitem(request: Request, maxBajtow: number): Promise<OdczytJson> {
	const deklarowany = Number(request.headers.get('content-length') ?? '0');
	if (deklarowany > maxBajtow) return { ok: false, powod: 'za-duze' };
	const czesci: Uint8Array[] = [];
	let razem = 0;
	if (request.body) {
		const czytnik = request.body.getReader();
		for (;;) {
			const { done, value } = await czytnik.read();
			if (done) break;
			razem += value.byteLength;
			if (razem > maxBajtow) {
				await czytnik.cancel().catch(() => {});
				return { ok: false, powod: 'za-duze' };
			}
			czesci.push(value);
		}
	}
	const bajty = new Uint8Array(razem);
	let pozycja = 0;
	for (const c of czesci) {
		bajty.set(c, pozycja);
		pozycja += c.byteLength;
	}
	try {
		return { ok: true, dane: JSON.parse(new TextDecoder().decode(bajty)) };
	} catch {
		return { ok: false, powod: 'zly-json' };
	}
}
