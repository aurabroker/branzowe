import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { WariantIdx } from '$lib/domena/typy';
import { wyliczSkladke } from '$lib/domena/skladka';
import { KODY_WYMAGANE } from '$lib/domena/zgody';
import { zawieraPesel } from '$lib/domena/rodo';
import { supabaseAdmin } from '$lib/serwer/supabase';
import { wyslijMaile } from '$lib/serwer/resend';
import { db, CENNIK_WERSJA, schematWniosku, komunikatWalidacji } from '$lib/serwer/schemat-wniosku';
import {
	czytajJsonZLimitem,
	kluczAdresata,
	kluczIp,
	blokadaPrzedZapisem,
	mailDoKlientaPoZapisie,
	policzLiczniki,
	skrotIp,
	wLimicie,
	zaufanePochodzenie
} from '$lib/serwer/ochrona';

/** Największy prawidłowy wniosek (200 pozycji struktury) ma kilka kB; reszta to nadużycie. */
const MAX_CIALO_BAJTOW = 32 * 1024;

const ZA_CZESTO = 'Zbyt wiele zgłoszeń w krótkim czasie — spróbuj ponownie za minutę';
const LIMIT_DOBOWY: Record<'ip' | 'ogolem', string> = {
	ip: 'Z tej sieci wpłynęło w ciągu godziny kilka wniosków. Spróbuj później albo napisz do nas: zgloszenie@auraexpert.pl',
	ogolem:
		'Chwilowo nie przyjmujemy wniosków online. Napisz do nas: zgloszenie@auraexpert.pl — odezwiemy się w ciągu dnia roboczego.'
};

/**
 * Czy błąd zapisu to „nie ma takiej kolumny"? PostgREST zwraca PGRST204, gdy
 * kolumny nie ma w cache schematu; Postgres 42703 dla nieznanej kolumny.
 */
function brakKolumnyZrodla(blad: { code?: string; message?: string }): boolean {
	if (blad.code === 'PGRST204' || blad.code === '42703') return true;
	return !!blad.message?.includes('zrodlo_wizyty');
}

/**
 * Załącznik z assetów Workera (base64). Brakujący plik nie blokuje wysyłki —
 * zwracamy undefined i mail idzie bez niego.
 */
async function pobierzZalacznik(
	platform: Readonly<App.Platform> | undefined,
	fetchSvelteKit: typeof fetch,
	origin: string,
	sciezka: string,
	filename: string
): Promise<{ filename: string; content: string } | undefined> {
	try {
		const zapytanie = new Request(origin + sciezka);
		const odp = platform?.env?.ASSETS
			? await platform.env.ASSETS.fetch(zapytanie)
			: await fetchSvelteKit(sciezka);
		if (!odp.ok) return undefined;
		const { Buffer } = await import('node:buffer');
		return { filename, content: Buffer.from(await odp.arrayBuffer()).toString('base64') };
	} catch (e) {
		console.error('pobierzZalacznik', sciezka, e);
		return undefined;
	}
}

/** Komplet załączników maila klienta: RODO + informacja o dystrybutorze (zawsze), arkusz (gdy brak struktury). */
async function zalacznikiMaila(
	platform: Readonly<App.Platform> | undefined,
	fetchSvelteKit: typeof fetch,
	origin: string,
	zArkuszem: boolean
): Promise<{ filename: string; content: string }[]> {
	const pobierz = (sciezka: string, nazwa: string) =>
		pobierzZalacznik(platform, fetchSvelteKit, origin, sciezka, nazwa);
	const zebrane = await Promise.all([
		pobierz('/dokumenty/rodo.pdf', 'RODO.pdf'),
		pobierz('/dokumenty/informacja-o-dystrybutorze.pdf', 'Informacja-o-dystrybutorze.pdf'),
		zArkuszem
			? pobierz('/dokumenty/lista-ubezpieczonych.xlsx', 'lista-ubezpieczonych.xlsx')
			: Promise.resolve(undefined)
	]);
	return zebrane.filter((z): z is { filename: string; content: string } => !!z);
}

export const POST: RequestHandler = async ({ request, platform, fetch, url }) => {
	const env = platform?.env;
	if (!env?.SUPABASE_URL) error(503, 'Backend nieskonfigurowany');

	if (!zaufanePochodzenie(request, url)) {
		error(403, 'Wniosek można wysłać tylko z formularza na stronie');
	}
	if (!(await wLimicie(env.LIMIT_WNIOSKI_IP, `ip:${kluczIp(request)}`))) error(429, ZA_CZESTO);

	const odczyt = await czytajJsonZLimitem(request, MAX_CIALO_BAJTOW);
	if (!odczyt.ok) {
		if (odczyt.powod === 'za-duze') error(413, 'Zbyt duże żądanie');
		error(400, 'Nieprawidłowy JSON');
	}
	const wynik = schematWniosku.safeParse(odczyt.dane);
	if (!wynik.success) error(422, komunikatWalidacji(wynik.error));
	const dane = wynik.data;

	if (zawieraPesel(dane)) error(422, 'Payload zawiera ciąg wyglądający jak PESEL — odrzucono');

	if (dane.struktura) {
		const suma = dane.struktura.reduce((a, p) => a + p.liczba, 0);
		if (suma !== dane.liczba_osob) error(422, 'Suma struktury nie zgadza się z liczbą osób');
	}

	for (const kod of KODY_WYMAGANE) {
		if (!dane.zgody[kod]) error(422, `Brak wymaganej zgody ${kod}`);
	}

	// składce klienta nie ufamy — przeliczamy z cennika po stronie serwera
	const w = wyliczSkladke(
		db,
		dane.branza,
		dane.wariant as WariantIdx,
		{
			medi: dane.rozszerzenia.medi,
			gd: dane.rozszerzenia.gd,
			pakiety: dane.rozszerzenia.pakiety as Record<string, WariantIdx>
		},
		dane.liczba_osob,
		dane.zalozona_adopcja
	);
	const rozjazd =
		Math.abs(w.min - dane.skladka_klienta.min) > 0.01 ||
		Math.abs(w.max - dane.skladka_klienta.max) > 0.01;
	if (rozjazd) {
		return json(
			{ blad: 'Cennik się zmienił — odśwież stronę', skladka: { min: w.min, max: w.max } },
			{ status: 409 }
		);
	}

	// Mail idzie na adres podany w formularzu — limit na adresata zamyka drogę
	// do zasypywania cudzej skrzynki; limit dobowy działa też przy wielu IP.
	const emailKlucz = kluczAdresata(dane.kontakt.email);
	if (!(await wLimicie(env.LIMIT_WNIOSKI_ADRESAT, `mail:${emailKlucz}`))) {
		error(429, ZA_CZESTO);
	}
	const supabase = supabaseAdmin(env);
	const ipSkrot = await skrotIp(kluczIp(request), env.SUPABASE_SERVICE_ROLE_KEY);
	const blokada = blokadaPrzedZapisem(
		await policzLiczniki(supabase, emailKlucz, dane.firma.nip, ipSkrot)
	);
	if (blokada) {
		console.error('wnioski: wyczerpany limit dobowy:', blokada);
		error(429, LIMIT_DOBOWY[blokada]);
	}

	const wiersz = {
		cennik_wersja: CENNIK_WERSJA,
		branza: dane.branza,
		wariant: dane.wariant + 1,
		rozszerzenia: dane.rozszerzenia,
		zalozona_adopcja: dane.zalozona_adopcja,
		liczba_osob: dane.liczba_osob,
		struktura: dane.struktura,
		firma: dane.firma,
		// klucz skrzynki do limitu maili: ofiara+1@ i ofiara+2@ to ta sama skrzynka
		kontakt: { ...dane.kontakt, email_klucz: emailKlucz },
		zgody: Object.fromEntries(
			Object.entries(dane.zgody).map(([k, v]) => [k, { ...v, ts: new Date().toISOString() }])
		),
		skladka: { os: w.baza, min: w.min, max: w.max, szacunek: w.szacunek }
	};

	let { data: wpis, error: bladBazy } = await supabase
		.from('ezb_wnioski')
		.insert({ ...wiersz, zrodlo_wizyty: dane.zrodlo_wizyty ?? null })
		.select('id, nr_wniosku')
		.single();

	// Kolumna zrodlo_wizyty pochodzi z migracji 20260904. Gdyby Worker wjechał
	// przed nią, ponawiamy zapis bez atrybucji — utrata leada jest droższa niż
	// utrata informacji o kampanii (ta sama zasada, co przy błędzie maila).
	let atrybucjaPominieta = false;
	if (bladBazy && brakKolumnyZrodla(bladBazy)) {
		console.error('brak kolumny zrodlo_wizyty — zapis bez atrybucji:', bladBazy.message);
		atrybucjaPominieta = true;
		({ data: wpis, error: bladBazy } = await supabase
			.from('ezb_wnioski')
			.insert(wiersz)
			.select('id, nr_wniosku')
			.single());
	}

	if (bladBazy || !wpis) {
		console.error('wnioski insert:', bladBazy);
		error(500, 'Nie udało się zapisać wniosku');
	}

	// O mailu do zgłaszającego decydują liczniki odczytane PO zapisie (wliczają
	// ten wniosek) — przy sprawdzeniu przed zapisem równoległe żądania widziały
	// ten sam stan i każde wysyłało mail. Szczegóły: mailDoKlientaPoZapisie.
	const mailDoKlienta = mailDoKlientaPoZapisie(
		await policzLiczniki(supabase, emailKlucz, dane.firma.nip, ipSkrot)
	);
	if (!mailDoKlienta) {
		console.error(
			'wnioski: przekroczony próg dobowy — wniosek przyjęty bez maila do zgłaszającego'
		);
	}

	// maile: błąd nie wycofuje wniosku — logujemy do zdarzenia i jedziemy dalej
	const zalaczniki = await zalacznikiMaila(platform, fetch, url.origin, !dane.struktura);
	const bledyMaili = await wyslijMaile(
		env,
		{
			nrWniosku: wpis.nr_wniosku,
			branzaNazwa: db.branze.find((b) => b.slug === dane.branza)!.nazwa,
			wariant: dane.wariant,
			liczbaOsob: dane.liczba_osob,
			kompletny: !!dane.struktura,
			firmaNazwa: dane.firma.nazwa,
			nip: dane.firma.nip,
			email: dane.kontakt.email,
			imie: dane.kontakt.imie,
			telefon: dane.kontakt.telefon,
			wyliczenie: w,
			adopcja: dane.zalozona_adopcja,
			bazaUrl: url.origin,
			zalaczniki
		},
		{ doKlienta: mailDoKlienta }
	).catch((e) => [{ adresat: '-', blad: String(e) }]);

	const zdarzenia = [
		{
			typ: 'wyslano',
			dane: {
				wniosek: wpis.id,
				branza: dane.branza,
				zrodlo: dane.zrodlo_wizyty ?? null,
				// skrót adresu IP (HMAC) — podstawa limitu na IP, bez jawnego adresu
				ip: ipSkrot
			}
		},
		...(atrybucjaPominieta ? [{ typ: 'atrybucja_pominieta', dane: { wniosek: wpis.id } }] : []),
		...(mailDoKlienta ? [] : [{ typ: 'mail_klienta_pominiety', dane: { wniosek: wpis.id } }]),
		...bledyMaili.map((b) => ({
			typ: 'mail_blad',
			dane: { wniosek: wpis.id, ...b }
		}))
	];
	await supabase.from('ezb_zdarzenia').insert(zdarzenia.map((z) => ({ ...z, sesja: wpis.id })));

	const mailWyslany = mailDoKlienta && !bledyMaili.some((b) => b.adresat === dane.kontakt.email);
	return json({ nr_wniosku: wpis.nr_wniosku, mail_wyslany: mailWyslany }, { status: 201 });
};
