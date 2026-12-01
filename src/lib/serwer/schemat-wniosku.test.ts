import { describe, it, expect } from 'vitest';
import { wyliczSkladke } from '$lib/domena/skladka';
import { ZGODY } from '$lib/domena/zgody';
import { db, schematWniosku } from './schemat-wniosku';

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
		['nazwa firmy ze znacznikiem', (p: ReturnType<typeof bazowy>) => (p.firma.nazwa = 'ACME <b>pilne</b>')],
		['nazwa firmy z adresem strony', (p: ReturnType<typeof bazowy>) => (p.firma.nazwa = 'Zaloguj się: https://zly.example/login')],
		['imię z www', (p: ReturnType<typeof bazowy>) => (p.kontakt.imie = 'Wejdź na www.zly.example')],
		['imię ze znacznikiem', (p: ReturnType<typeof bazowy>) => (p.kontakt.imie = '<img src=x onerror=alert(1)>')],
		['imię z adresem strony', (p: ReturnType<typeof bazowy>) => (p.kontakt.imie = 'Kliknij http://zly.example')],
		['stanowisko ze znacznikiem', (p: ReturnType<typeof bazowy>) => (p.kontakt.stanowisko = '<script>x</script>')],
		['adres ze znacznikiem', (p: ReturnType<typeof bazowy>) => (p.firma.adres = 'ul. <u>Długa</u> 1')]
	])('odrzuca: %s', (_opis, zepsuj) => {
		const p = bazowy();
		zepsuj(p);
		expect(przechodzi(p)).toBe(false);
	});

	it('z telefonu zostawia tylko znaki numeru — dopisek nie może kosztować utraty wniosku', () => {
		const p = bazowy();
		p.kontakt.telefon = 'tel. <i>+48 123 456 789</i> (rano)';
		expect(schematWniosku.parse(p).kontakt.telefon).toBe('+48 123 456 789');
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
