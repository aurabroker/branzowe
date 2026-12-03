import { describe, it, expect, vi } from 'vitest';
import produkty from '$lib/dane/produkty.json';
import type { Produkty } from '$lib/domena/typy';
import { wyliczSkladke } from '$lib/domena/skladka';
import { mailDoKlienta, mailDoOpiekuna, wyslijMaile, type DaneMaila } from './resend';

/** Atrapa Resend: zapisuje adresatów zamiast wysyłać. */
const wyslane: { to: string }[] = [];
vi.mock('resend', () => ({
	Resend: class {
		emails = {
			send: async (m: { to: string }) => {
				wyslane.push(m);
				return { data: { id: 'x' }, error: null };
			}
		};
	}
}));

const db = produkty as unknown as Produkty;

/** Dane maila w kształcie, jaki buduje endpoint — z prawdziwym wyliczeniem z cennika. */
const bazowe = (nadpisz: Partial<DaneMaila> = {}): DaneMaila => ({
	nrWniosku: 'EZB-2026-000123',
	branzaNazwa: db.branze[0].nazwa,
	wariant: 0,
	liczbaOsob: 4,
	kompletny: true,
	firmaNazwa: 'Gabinet sp. z o.o.',
	nip: '5252248481',
	email: 'anna@example.com',
	imie: 'Anna Nowak',
	telefon: '+48 123 456 789',
	wyliczenie: wyliczSkladke(db, db.branze[0].slug, 0, { medi: [], gd: false, pakiety: {} }, 4, 0.5),
	adopcja: 0.5,
	bazaUrl: 'https://ergo.auraexpert.pl',
	...nadpisz
});

describe('maile wniosku — dane z formularza nie są HTML-em', () => {
	it('mail do klienta nie powtarza wolnego tekstu z formularza — adres odbiorcy nie jest potwierdzony', () => {
		const { subject, html } = mailDoKlienta(
			bazowe({
				firmaNazwa: 'Zwrot nadpłaty: wejdź na zly.example',
				imie: 'Pilne zly.example',
				telefon: '+48 999 999 999'
			})
		);
		expect(html).not.toContain('zly.example');
		expect(subject).not.toContain('zly.example');
		expect(html).not.toContain('999 999 999');
	});

	it('mail do klienta nie przenosi znaczników z nazwy firmy ani imienia', () => {
		const { html } = mailDoKlienta(
			bazowe({
				firmaNazwa: '<a href="https://zly.example/login">Zaloguj się do panelu</a>',
				imie: '<img src=x onerror=alert(1)>'
			})
		);
		expect(html).not.toContain('zly.example');
		expect(html).not.toContain('<img src=x');
	});

	it('mail do klienta wskazuje firmę numerem NIP i numerem wniosku', () => {
		const { html } = mailDoKlienta(bazowe());
		expect(html).toContain('NIP 5252248481');
		expect(html).toContain('EZB-2026-000123');
	});

	it('mail do klienta nie przenosi znacznika wstrzykniętego w NIP', () => {
		const { html } = mailDoKlienta(bazowe({ nip: '<b>pilne</b>5252248481' }));
		expect(html).not.toContain('<b>pilne</b>');
	});

	it('mail do opiekuna nie przenosi znaczników z nazwy firmy, imienia i telefonu', () => {
		const { html } = mailDoOpiekuna(
			bazowe({
				firmaNazwa: '<a href="https://zly.example/crm">Zaloguj do CRM</a>',
				imie: '<script>alert(1)</script>',
				telefon: '<i>123</i>'
			})
		);
		expect(html).not.toContain('<a href="https://zly.example');
		expect(html).not.toContain('<script>');
		expect(html).not.toContain('<i>123</i>');
	});

	it('mail do opiekuna nie pozwala adresowi e-mail wyjść z atrybutu href', () => {
		const { html } = mailDoOpiekuna(bazowe({ email: 'a"><script>alert(1)</script>@x.pl' }));
		expect(html).not.toContain('"><script>');
	});

	it('zwykła nazwa z ampersandem i cudzysłowem trafia do maila opiekuna zakodowana, nie ucięta', () => {
		const { html } = mailDoOpiekuna(bazowe({ firmaNazwa: 'Jan & Syn "BUD" sp. z o.o.' }));
		expect(html).toContain('Jan &amp; Syn &quot;BUD&quot; sp. z o.o.');
	});

	it('przy długiej nazwie firmy temat zachowuje branżę i liczbę osób', () => {
		const { subject } = mailDoOpiekuna(bazowe({ firmaNazwa: 'A'.repeat(250) }));
		expect(subject).toContain('4 os.)');
		expect(subject.length).toBeLessThanOrEqual(200);
	});

	it('temat maila do opiekuna jest jedną linią, nawet gdy nazwa firmy zawiera znaki nowej linii', () => {
		const { subject } = mailDoOpiekuna(bazowe({ firmaNazwa: 'ACME\r\nBcc: obcy@zly.example' }));
		expect(subject).not.toMatch(/[\r\n]/);
	});
});

describe('wyslijMaile — tryb bez maila do zgłaszającego', () => {
	const env = {
		RESEND_API_KEY: 'k',
		MAIL_OD: 'od@example.com',
		MAIL_OPIEKUN: 'opiekun@example.com'
	} as unknown as App.Platform['env'];

	it('domyślnie wysyła do klienta i do opiekuna', async () => {
		wyslane.length = 0;
		await wyslijMaile(env, bazowe());
		expect(wyslane.map((m) => m.to).sort()).toEqual(['anna@example.com', 'opiekun@example.com']);
	});

	it('przy wyłączonym mailu do klienta wysyła tylko do opiekuna i mówi mu, co wysłać ręcznie', async () => {
		wyslane.length = 0;
		await wyslijMaile(env, bazowe(), { doKlienta: false });
		expect(wyslane.map((m) => m.to)).toEqual(['opiekun@example.com']);
		expect((wyslane[0] as unknown as { html: string }).html).toContain('NIE został wysłany');
	});
});
