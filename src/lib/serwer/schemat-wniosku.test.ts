import { describe, it, expect } from 'vitest';
import { wyliczSkladke } from '$lib/domena/skladka';
import { ZGODY } from '$lib/domena/zgody';
import { db, schematWniosku, komunikatWalidacji } from './schemat-wniosku';

/** Payload dokładnie w kształcie, jaki wysyła kreator (Krok6Zgody.svelte). */
function bazowy() {
	const w = wyliczSkladke(db, db.branze[0].slug, 0, { medi: [], gd: false, pakiety: {} }, 4, 0.5);
	return {
		branza: db.branze[0].slug,
		wariant: 0,
		rozszerzenia: { medi: [] as string[], gd: false, pakiety: {} as Record<string, number> },
		zalozona_adopcja: 0.5,
		liczba_osob: 4,
		struktura: [{ rok: 1988, plec: 'K', liczba: 4 }],
		firma: {
			nip: '5252248481',
			nazwa: 'Gabinet sp. z o.o.',
			regon: '012345678',
			adres: 'ul. Długa 1, 00-001 Warszawa',
			zrodlo: 'gus'
		},
		kontakt: {
			imie: 'Anna Nowak',
			stanowisko: 'Prezes',
			email: 'anna@example.com',
			telefon: '+48 123 456 789',
			start: '2027-01-01'
		},
		zgody: Object.fromEntries(ZGODY.map((z) => [z.kod, { wersja: z.wersja }])),
		skladka_klienta: { min: w.min, max: w.max, szacunek: w.szacunek },
		zrodlo_wizyty: null as unknown
	};
}

const przechodzi = (p: unknown) => schematWniosku.safeParse(p).success;
type Wynik = ReturnType<typeof schematWniosku.parse>;
type Payload = ReturnType<typeof bazowy>;

describe('schemat wniosku — poprawne dane', () => {
	it('przyjmuje payload w kształcie wysyłanym przez kreator', () => {
		expect(przechodzi(bazowy())).toBe(true);
	});

	it('przyjmuje nazwę firmy z ampersandem, cudzysłowem i kropkami', () => {
		const p = bazowy();
		p.firma.nazwa = 'P.P.H.U. Jan & Syn "BUD" sp. z o.o.';
		expect(przechodzi(p)).toBe(true);
	});

	it('przyjmuje imię i nazwisko z myślnikiem i apostrofem', () => {
		const p = bazowy();
		p.kontakt.imie = "Anna Nowak-O'Neil";
		expect(przechodzi(p)).toBe(true);
	});

	it('przyjmuje nazwę firmy będącą nazwą domeny — takie firmy są w rejestrze', () => {
		const p = bazowy();
		p.firma.nazwa = 'WWW.SKLEP.PL SP. Z O.O.';
		expect(przechodzi(p)).toBe(true);
	});

	it('przyjmuje sam dziewięciocyfrowy telefon', () => {
		const p = bazowy();
		p.kontakt.telefon = '123456789';
		expect(przechodzi(p)).toBe(true);
	});
});

describe('schemat wniosku — NIP to dokładnie dziesięć cyfr', () => {
	it('odrzuca NIP z doklejonym HTML-em, mimo że zawiera dziesięć poprawnych cyfr', () => {
		const p = bazowy();
		p.firma.nip = '<a href="https://zly.example">kliknij</a>5252248481';
		expect(przechodzi(p)).toBe(false);
	});

	it('odrzuca NIP z tekstem dookoła cyfr', () => {
		const p = bazowy();
		p.firma.nip = 'pilne: 5252248481 zadzwoń';
		expect(przechodzi(p)).toBe(false);
	});
});

describe('schemat wniosku — pola tekstowe nie przenoszą znaczników ani linków', () => {
	it.each([
		['nazwa firmy z adresem strony', (p: Payload) => (p.firma.nazwa = 'Zaloguj: https://zly.example')],
		['imię z www', (p: Payload) => (p.kontakt.imie = 'Wejdź na www.zly.example')],
		['imię z adresem strony', (p: Payload) => (p.kontakt.imie = 'Kliknij http://zly.example')],
		['stanowisko z adresem strony', (p: Payload) => (p.kontakt.stanowisko = 'https://zly.example')]
	])('odrzuca: %s', (_opis, zepsuj) => {
		const p = bazowy();
		zepsuj(p);
		expect(przechodzi(p)).toBe(false);
	});

	it.each([
		['nazwa firmy', (p: Payload) => (p.firma.nazwa = 'Beauty <3 Studio'), (w: Wynik) => w.firma.nazwa],
		['nazwa ze znacznikiem', (p: Payload) => (p.firma.nazwa = 'ACME <b>pilne</b>'), (w: Wynik) => w.firma.nazwa],
		['imię', (p: Payload) => (p.kontakt.imie = '<img src=x onerror=alert(1)>'), (w: Wynik) => w.kontakt.imie],
		['stanowisko', (p: Payload) => (p.kontakt.stanowisko = 'Właściciel -> HR'), (w: Wynik) => w.kontakt.stanowisko],
		['adres', (p: Payload) => (p.firma.adres = 'ul. <u>Długa</u> 1'), (w: Wynik) => w.firma.adres]
	])('znaki < i > w polu „%s” zamienia na spację zamiast odrzucać wniosek', (_opis, ustaw, pole) => {
		const p = bazowy();
		ustaw(p);
		expect(pole(schematWniosku.parse(p))).not.toMatch(/[<>]/);
	});

	it('z telefonu zostawia tylko znaki numeru — dopisek nie może kosztować utraty wniosku', () => {
		const p = bazowy();
		p.kontakt.telefon = 'tel. <i>+48 123 456 789</i> (rano)';
		expect(schematWniosku.parse(p).kontakt.telefon).toBe('+48 123 456 789');
	});

	it.each([
		['600 000 000 wew. 12', '600 000 000 wew. 12'],
		['22 123 45 67 w. 12', '22 123 45 67 wew. 12'],
		['+48 600 100 200 ext. 5', '+48 600 100 200 wew. 5'],
		['+48 600 100 200#12', '+48 600 100 200 wew. 12'],
		['600 100 200 lub 601 200 300', '600 100 200 / 601 200 300']
	])('w telefonie „%s” zachowuje numer wewnętrzny i separator', (wejscie, oczekiwany) => {
		const p = bazowy();
		p.kontakt.telefon = wejscie;
		expect(schematWniosku.parse(p).kontakt.telefon).toBe(oczekiwany);
	});

	it('datę startu w zapisie polskim zachowuje dla opiekuna', () => {
		const p = bazowy();
		p.kontakt.start = '01.02.2027';
		expect(schematWniosku.parse(p).kontakt.start).toBe('01.02.2027');
	});

	it('nieczytelną datę startu zeruje zamiast odrzucać wniosek — pole jest informacyjne', () => {
		const p = bazowy();
		p.kontakt.start = 'od zaraz';
		expect(schematWniosku.parse(p).kontakt.start).toBe('');
	});

	it('odrzuca telefon, w którym po oczyszczeniu jest mniej niż dziewięć cyfr', () => {
		const p = bazowy();
		p.kontakt.telefon = 'zadzwoń 12345';
		expect(przechodzi(p)).toBe(false);
	});

	it('znaki nowej linii w nazwie firmy zamienia na spację', () => {
		const p = bazowy();
		p.firma.nazwa = 'ACME\r\nsp. z o.o.';
		const wynik = schematWniosku.parse(p);
		expect(wynik.firma.nazwa).toBe('ACME sp. z o.o.');
	});
});

describe('schemat wniosku — zgody i atrybucja', () => {
	it('odrzuca zgodę o nieznanym kodzie', () => {
		const p = bazowy();
		(p.zgody as Record<string, { wersja: string }>)['<b>x</b>'] = { wersja: '1' };
		expect(przechodzi(p)).toBe(false);
	});

	it('odrzuca wersję zgody ze znakami spoza identyfikatora', () => {
		const p = bazowy();
		p.zgody.z1 = { wersja: '<b>2026</b>' };
		expect(przechodzi(p)).toBe(false);
	});

	it('nie odrzuca wniosku przez znaczniki w atrybucji kampanii, tylko je wycina', () => {
		const p = bazowy();
		p.zrodlo_wizyty = { utm_source: 'google', skad: 'https://x.example/<script>alert(1)</script>' };
		const wynik = schematWniosku.parse(p);
		expect(wynik.zrodlo_wizyty?.skad).not.toMatch(/[<>]/);
		expect(wynik.zrodlo_wizyty?.utm_source).toBe('google');
	});

	it('zapisuje adres e-mail małymi literami, żeby limit na adresata nie zależał od wielkości liter', () => {
		const p = bazowy();
		p.kontakt.email = 'Anna.Nowak@Example.COM';
		expect(schematWniosku.parse(p).kontakt.email).toBe('anna.nowak@example.com');
	});
});

describe('komunikatWalidacji — klient widzi, które pole poprawić', () => {
	it('podaje polską nazwę pola', () => {
		const p = bazowy();
		p.kontakt.imie = 'Kliknij http://zly.example';
		const wynik = schematWniosku.safeParse(p);
		expect(wynik.success).toBe(false);
		if (!wynik.success) {
			expect(komunikatWalidacji(wynik.error)).toBe('Imię i nazwisko: pole nie może zawierać adresu strony');
		}
	});
});
