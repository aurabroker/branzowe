import { describe, it, expect, vi } from 'vitest';
import {
	zaufanePochodzenie,
	zObcejStrony,
	kluczAdresata,
	kluczIp,
	wLimicie,
	ocenLimityDobowe,
	czytajJsonZLimitem,
	skrotIp,
	LIMITY,
	type Limiter
} from './ochrona';

const zadanie = (naglowki: Record<string, string>, adres = 'https://branzowe2.aurabroker.workers.dev/api/wnioski') =>
	new Request(adres, { method: 'POST', headers: naglowki, body: '{}' });

describe('zaufanePochodzenie — POST tylko z własnej strony', () => {
	const url = new URL('https://branzowe2.aurabroker.workers.dev/api/wnioski');

	it('przepuszcza żądanie z Origin równym hostowi Workera', () => {
		expect(zaufanePochodzenie(zadanie({ origin: 'https://branzowe2.aurabroker.workers.dev' }), url)).toBe(true);
	});

	it('przepuszcza żądanie z kanonicznej domeny serwisu', () => {
		expect(zaufanePochodzenie(zadanie({ origin: 'https://ergo.auraexpert.pl' }), url)).toBe(true);
	});

	it('odrzuca żądanie z obcej strony', () => {
		expect(zaufanePochodzenie(zadanie({ origin: 'https://zly.example' }), url)).toBe(false);
	});

	it('odrzuca żądanie, które przeglądarka oznaczyła jako cross-site', () => {
		expect(
			zaufanePochodzenie(
				zadanie({ origin: 'https://branzowe2.aurabroker.workers.dev', 'sec-fetch-site': 'cross-site' }),
				url
			)
		).toBe(false);
	});

	it('przepuszcza żądanie bez nagłówka Origin — skrypt i tak go podrobi, a rzadka przeglądarka straciłaby wniosek', () => {
		expect(zaufanePochodzenie(zadanie({}), url)).toBe(true);
	});

	it('odrzuca nagłówek Origin, który nie jest adresem', () => {
		expect(zaufanePochodzenie(zadanie({ origin: 'null' }), url)).toBe(false);
	});
});

describe('zObcejStrony — GET /api/gus', () => {
	const get = (naglowki: Record<string, string>) =>
		new Request('https://branzowe2.aurabroker.workers.dev/api/gus?nip=5252248481', { headers: naglowki });

	it('rozpoznaje żądanie wywołane przez obcą stronę', () => {
		expect(zObcejStrony(get({ 'sec-fetch-site': 'cross-site' }))).toBe(true);
	});

	it('nie blokuje własnej strony', () => {
		expect(zObcejStrony(get({ 'sec-fetch-site': 'same-origin' }))).toBe(false);
	});

	it('nie blokuje starszej przeglądarki, która nagłówka nie wysyła', () => {
		expect(zObcejStrony(get({}))).toBe(false);
	});
});

describe('kluczAdresata — jeden licznik na jedną skrzynkę', () => {
	it('ignoruje wielkość liter', () => {
		expect(kluczAdresata('Anna@Example.COM')).toBe('anna@example.com');
	});

	it('ignoruje dopisek po plusie', () => {
		expect(kluczAdresata('ofiara+17@example.com')).toBe('ofiara@example.com');
	});
});

describe('kluczIp', () => {
	it('zwraca adres IPv4 bez zmian', () => {
		expect(kluczIp(zadanie({ 'cf-connecting-ip': '203.0.113.7' }))).toBe('203.0.113.7');
	});

	it('skraca IPv6 do prefiksu /64, bo jeden klient ma ich całą pulę', () => {
		expect(kluczIp(zadanie({ 'cf-connecting-ip': '2001:db8:1:2:aaaa:bbbb:cccc:dddd' }))).toBe('2001:db8:1:2');
	});

	it('daje stały klucz, gdy nagłówka brak', () => {
		expect(kluczIp(zadanie({}))).toBe('brak-ip');
	});
});

describe('wLimicie', () => {
	const limiter = (wynik: () => Promise<{ success: boolean }>): Limiter => ({ limit: wynik });

	it('przepuszcza, gdy limiter mówi success', async () => {
		expect(await wLimicie(limiter(async () => ({ success: true })), 'k')).toBe(true);
	});

	it('blokuje, gdy limiter mówi, że limit przekroczony', async () => {
		expect(await wLimicie(limiter(async () => ({ success: false })), 'k')).toBe(false);
	});

	it('przepuszcza bez zgłaszania błędu, gdy platforma nie daje limitera (Cloudflare Pages)', async () => {
		const blad = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			expect(await wLimicie(undefined, 'k')).toBe(true);
			expect(blad).not.toHaveBeenCalled();
		} finally {
			blad.mockRestore();
		}
	});

	it('przepuszcza przy awarii samego limitera — drugą linią jest limit dobowy w bazie', async () => {
		const zepsuty = limiter(async () => {
			throw new Error('awaria platformy');
		});
		expect(await wLimicie(zepsuty, 'k')).toBe(true);
	});
});

describe('ocenLimityDobowe', () => {
	const zero = { ogolem: 0, email: 0, nip: 0, ip: 0 };
	const PRZYJETY = { blokada: null, mailDoKlienta: true };

	it('przepuszcza przy zwykłym ruchu i wysyła mail do klienta', () => {
		expect(ocenLimityDobowe({ ...zero, ogolem: 3 })).toEqual(PRZYJETY);
	});

	it('blokuje kolejny wniosek z tego samego adresu IP w ciągu godziny', () => {
		expect(ocenLimityDobowe({ ...zero, ip: LIMITY.ipNaGodzine }).blokada).toBe('ip');
	});

	it('ponad limitem na e-mail przyjmuje wniosek, ale bez maila do zgłaszającego', () => {
		expect(ocenLimityDobowe({ ...zero, email: LIMITY.emailBezMaila })).toEqual({
			blokada: null,
			mailDoKlienta: false
		});
	});

	it('ponad limitem na NIP przyjmuje wniosek, ale bez maila do zgłaszającego', () => {
		expect(ocenLimityDobowe({ ...zero, nip: LIMITY.nipBezMaila })).toEqual({
			blokada: null,
			mailDoKlienta: false
		});
	});

	it('po przekroczeniu progu ogólnego przyjmuje wniosek, ale bez maila do zgłaszającego', () => {
		expect(ocenLimityDobowe({ ...zero, ogolem: LIMITY.ogolemBezMaila })).toEqual({
			blokada: null,
			mailDoKlienta: false
		});
	});

	it('zatrzymuje przyjmowanie dopiero po twardym limicie, który chroni bazę', () => {
		expect(ocenLimityDobowe({ ...zero, ogolem: LIMITY.ogolemBlokada }).blokada).toBe('ogolem');
	});

	it('twardy limit wymaga wielu adresów IP — z jednego nie da się go nabić w godzinę', () => {
		expect(LIMITY.ogolemBlokada / LIMITY.ipNaGodzine).toBeGreaterThanOrEqual(50);
	});

	it('przepuszcza, gdy liczników nie udało się odczytać — awaria bazy nie może gubić wniosków', () => {
		expect(ocenLimityDobowe({ ogolem: null, email: null, nip: null, ip: null })).toEqual(PRZYJETY);
	});
});

describe('skrotIp — adres IP w bazie tylko jako skrót z kluczem', () => {
	it('daje 32 znaki szesnastkowe, ten sam dla tego samego adresu i klucza', async () => {
		const a = await skrotIp('203.0.113.7', 'klucz');
		expect(a).toMatch(/^[0-9a-f]{32}$/);
		expect(await skrotIp('203.0.113.7', 'klucz')).toBe(a);
	});

	it('nie zawiera adresu i zmienia się z kluczem — bez klucza nie da się go odwrócić', async () => {
		const a = await skrotIp('203.0.113.7', 'klucz');
		expect(a).not.toContain('203');
		expect(await skrotIp('203.0.113.7', 'inny-klucz')).not.toBe(a);
	});
});

describe('czytajJsonZLimitem', () => {
	const post = (body: string, naglowki: Record<string, string> = {}) =>
		new Request('https://x.example/api/wnioski', { method: 'POST', headers: naglowki, body });

	it('zwraca sparsowany JSON', async () => {
		expect(await czytajJsonZLimitem(post('{"a":1}'), 1000)).toEqual({ ok: true, dane: { a: 1 } });
	});

	it('odrzuca ciało dłuższe niż limit', async () => {
		const wynik = await czytajJsonZLimitem(post(JSON.stringify({ a: 'x'.repeat(2000) })), 1000);
		expect(wynik).toEqual({ ok: false, powod: 'za-duze' });
	});

	it('odrzuca żądanie, które samo deklaruje rozmiar ponad limit', async () => {
		const wynik = await czytajJsonZLimitem(post('{}', { 'content-length': '999999' }), 1000);
		expect(wynik).toEqual({ ok: false, powod: 'za-duze' });
	});

	it('odrzuca tekst, który nie jest JSON-em', async () => {
		expect(await czytajJsonZLimitem(post('to nie json'), 1000)).toEqual({ ok: false, powod: 'zly-json' });
	});
});
