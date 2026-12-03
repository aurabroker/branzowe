import { z } from 'zod';
import produkty from '$lib/dane/produkty.json';
import type { Produkty } from '$lib/domena/typy';
import { nipPoprawny } from '$lib/domena/nip';
import { ZGODY } from '$lib/domena/zgody';

/**
 * Schemat payloadu POST /api/wnioski. Wydzielony z endpointu, żeby dało się go
 * testować bez uruchamiania Workera.
 *
 * Dane z tego formularza trafiają do maila wysyłanego na adres podany przez
 * zgłaszającego, więc pola tekstowe nie mogą nieść adresów stron: inaczej
 * formularz służy do rozsyłania cudzych treści z naszej domeny. Znaki < i >
 * zamieniamy na spację (mail i tak koduje każdą wartość przez esc()), białe
 * znaki scalamy, telefon i atrybucję czyścimy — odrzucony wniosek to utracony
 * klient, więc odrzucamy tylko to, czego nie da się bezpiecznie oczyścić.
 */
export const db = produkty as unknown as Produkty;
export const CENNIK_WERSJA = 'branze-2607';

const RokNajstarszy = 1940;
const RokNajmlodszy = new Date().getFullYear() - 10;

/** Białe znaki i znaki sterujące (w tym nowe linie) → pojedyncza spacja. */
const scalBialeZnaki = (s: string) => s.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();

const bezProtokolu = (s: string) => !s.includes('://');
const bezWww = (s: string) => !/www\./i.test(s);

/**
 * Pole tekstowe wpisywane przez człowieka albo pobrane z GUS.
 * `dopuscWww` tylko dla nazwy firmy: w rejestrze są podmioty nazwane domeną.
 */
function tekst(min: number, max: number, opcje: { dopuscWww?: boolean } = {}) {
	const pole = z
		.string()
		.min(min)
		.refine(
			(s) => bezProtokolu(s) && (opcje.dopuscWww || bezWww(s)),
			'pole nie może zawierać adresu strony'
		);
	return z
		.string()
		.max(max)
		.transform((s) => scalBialeZnaki(s.replace(/[<>]/g, ' ')))
		.pipe(pole);
}

/**
 * Z numeru telefonu zostają cyfry, plus, spacje, nawiasy, myślniki, ukośnik
 * rozdzielający dwa numery i oznaczenie numeru wewnętrznego („wew.”, także
 * zapisane jako „w.”, „ext”, „x” albo „#”); wymagane 9 cyfr.
 */
const telefon = z
	.string()
	.max(60)
	.transform((s) =>
		scalBialeZnaki(
			s
				.replace(/(?:\b(?:wewn?|w|ext|x)\b\.?|#)\s*(?=\d)/gi, ' wew. ')
				.replace(/\s*(?:\/|,|;|\blub\b)\s*/gi, ' / ')
				.split(/wew\.?/i)
				.map((czesc) => czesc.replace(/[^0-9+ ()/-]/g, ' ').replace(/\(\s*\)/g, ' '))
				.join(' wew. ')
		)
			// po wycięciu dopisków mogą zostać osierocone myślniki, nawiasy i „wew.” na brzegach
			.replace(/^[^0-9+(]+|[^0-9)]+$/g, '')
	)
	.pipe(
		z
			.string()
			.max(30)
			.refine((s) => s.replace(/\D/g, '').length >= 9, 'nieprawidłowy numer telefonu')
	);

/** Atrybucja kampanii nigdy nie blokuje wniosku — znaczniki i znaki sterujące wycinamy. */
const atrybucja = z
	.string()
	.max(200)
	.transform((s) => s.replace(/[<>\u0000-\u001f\u007f]/g, ''))
	.optional();

const KODY_ZGOD = ZGODY.map((z) => z.kod) as [string, ...string[]];

export const schematWniosku = z.object({
	branza: z.string().refine((s) => db.branze.some((b) => b.slug === s), 'nieznana branża'),
	wariant: z.number().int().min(0).max(2),
	rozszerzenia: z.object({
		medi: z.array(z.string().refine((s) => db.mediopieka.some((m) => m.slug === s))).max(10),
		gd: z.boolean(),
		pakiety: z.record(
			z.string().refine((s) => db.pakiety_dodatkowe.some((p) => p.slug === s)),
			z.number().int().min(0).max(2)
		)
	}),
	zalozona_adopcja: z.number().min(0).max(1),
	liczba_osob: z.number().int().min(2).max(100),
	// agregat rocznik × płeć — jedyny dopuszczalny kształt danych o zespole
	struktura: z
		.array(
			z.object({
				rok: z.number().int().min(RokNajstarszy).max(RokNajmlodszy),
				plec: z.enum(['K', 'M']),
				liczba: z.number().int().min(1).max(100)
			})
		)
		.max(200)
		.nullable(),
	firma: z.object({
		// Dokładnie dziesięć cyfr. Wcześniej wystarczało, że dziesięć cyfr było
		// gdziekolwiek w tekście — reszta trafiała do bazy i do maila.
		nip: z
			.string()
			.regex(/^\d{10}$/, 'błędny NIP')
			.refine(nipPoprawny, 'błędny NIP'),
		nazwa: tekst(3, 300, { dopuscWww: true }),
		regon: tekst(0, 20).optional(),
		adres: tekst(0, 300).optional(),
		pkd_kod: tekst(0, 10).optional(),
		pkd_opis: tekst(0, 300).optional(),
		data_zawieszenia: tekst(0, 10).optional(),
		zrodlo: z.enum(['gus', 'recznie'])
	}),
	kontakt: z.object({
		imie: tekst(3, 120),
		stanowisko: tekst(0, 120).optional().default(''),
		// małe litery: limit wniosków na adresata nie może zależeć od wielkości liter
		email: z.string().trim().toLowerCase().email().max(200),
		telefon,
		// pole informacyjne z <input type=date>; zapis polski (01.02.2027) zostawiamy
		// dla opiekuna, nieczytelny zerujemy zamiast blokować wniosek
		start: z
			.string()
			.regex(/^(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})$/)
			.catch('')
	}),
	// tylko zgody z katalogu — nieznany kod to nie jest dane z naszego formularza
	zgody: z.record(
		z.enum(KODY_ZGOD),
		z.object({ wersja: z.string().regex(/^[A-Za-z0-9._-]{1,20}$/, 'nieprawidłowa wersja zgody') })
	),
	skladka_klienta: z.object({ min: z.number(), max: z.number(), szacunek: z.number() }),
	// atrybucja kampanii — pole opcjonalne, nigdy nie blokuje przyjęcia wniosku
	zrodlo_wizyty: z
		.object({
			utm_source: atrybucja,
			utm_medium: atrybucja,
			utm_campaign: atrybucja,
			utm_content: atrybucja,
			utm_term: atrybucja,
			gclid: atrybucja,
			fbclid: atrybucja,
			msclkid: atrybucja,
			wejscie: atrybucja,
			skad: atrybucja,
			ts: z
				.string()
				.max(40)
				.transform((s) => s.replace(/[<>\u0000-\u001f\u007f]/g, ''))
				.optional()
		})
		.strict()
		.nullish()
});

/** Polskie nazwy pól do komunikatu walidacji, który widzi klient. */
const NAZWY_POL: Record<string, string> = {
	'firma.nazwa': 'Nazwa firmy',
	'firma.nip': 'NIP',
	'firma.adres': 'Adres firmy',
	'kontakt.imie': 'Imię i nazwisko',
	'kontakt.stanowisko': 'Stanowisko',
	'kontakt.email': 'E-mail',
	'kontakt.telefon': 'Telefon'
};

/** Komunikat dla klienta z pierwszego błędu walidacji, z nazwą pola, które trzeba poprawić. */
export function komunikatWalidacji(blad: z.ZodError): string {
	const problem = blad.issues[0];
	if (!problem) return 'Popraw dane we wniosku';
	const pole = NAZWY_POL[problem.path.join('.')];
	return pole ? `${pole}: ${problem.message}` : `Popraw dane we wniosku (${problem.message})`;
}
