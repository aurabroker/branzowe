/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { wyliczSkladke } from '$lib/domena/skladka';
import { ZGODY } from '$lib/domena/zgody';
import { db } from '$lib/serwer/schemat-wniosku';
import { LIMITY } from '$lib/serwer/ochrona';

/**
 * Limity endpointu w warunkach produkcji na Cloudflare Pages: bez limiterów
 * Workers, z bazą, w której zapis jest widoczny dopiero po commicie. Równoległe
 * żądania to dokładnie to, co zrobi skrypt — a nie to, co robi klient.
 */
const S = {
	wiersze: [] as any[],
	zdarzenia: [] as any[],
	rtt: 0,
	nr: 0,
	wyslane: [] as string[]
};
const czekaj = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Opóźnienie sieci z rozrzutem — kolejność zatwierdzeń różna od kolejności wysłania. */
const siec = () => czekaj(Math.random() * S.rtt);
const pole = (w: any, k: string) => {
	const m = k.match(/^(\w+)->>(\w+)$/);
	return m ? w[m[1]]?.[m[2]] : w[k];
};

/** Atrapa klienta PostgREST: odczyt widzi tylko wiersze, których insert już się zakończył. */
function zapytanie(tabela: string) {
	const filtry: ((w: any) => boolean)[] = [];
	let wstaw: any = null;
	const b: any = {
		select: () => b,
		single: () => b,
		gte: (k: string, v: string) => (filtry.push((w) => pole(w, k) >= v), b),
		eq: (k: string, v: string) => (filtry.push((w) => pole(w, k) === v), b),
		insert: (r: any) => ((wstaw = r), b),
		then: async (ok: any) => {
			await siec();
			if (!wstaw) {
				const n = S.wiersze.filter((w) => filtry.every((f) => f(w))).length;
				await siec();
				return ok({ count: n, error: null });
			}
			if (tabela === 'ezb_zdarzenia') {
				S.zdarzenia.push(...wstaw.map((z: any) => ({ ...z, utworzono: new Date().toISOString() })));
				await siec();
				return ok({ error: null });
			}
			const id = `id-${++S.nr}`;
			S.wiersze.push({ ...wstaw, id, utworzono: new Date().toISOString() });
			await siec();
			return ok({ data: { id, nr_wniosku: `EZB-${S.nr}` }, error: null });
		}
	};
	return b;
}
vi.mock('$lib/serwer/supabase', () => ({ supabaseAdmin: () => ({ from: zapytanie }) }));
vi.mock('resend', () => ({
	Resend: class {
		emails = {
			send: async (m: { to: string }) => {
				S.wyslane.push(m.to);
				return { data: { id: 'x' }, error: null };
			}
		};
	}
}));

const { POST } = await import('./+server');

const OPIEKUN = 'opiekun@auraexpert.pl';
const platform = {
	env: {
		SUPABASE_URL: 'https://x.supabase.co',
		SUPABASE_SERVICE_ROLE_KEY: 'k',
		RESEND_API_KEY: 'r',
		MAIL_OD: 'od@auraexpert.pl',
		MAIL_OPIEKUN: OPIEKUN,
		ASSETS: { fetch: async () => new Response('', { status: 404 }) }
	}
};

/** Kolejny poprawny NIP (suma kontrolna), żeby limit na NIP nie mieszał się do testu. */
function nip(i: number): string {
	const wagi = [6, 5, 7, 2, 3, 4, 5, 6, 7];
	for (let n = i; ; n++) {
		const d = String(100000000 + n).slice(-9);
		const s = wagi.reduce((a, x, k) => a + x * +d[k], 0) % 11;
		if (s !== 10) return d + s;
	}
}

function payload(email: string, nipFirmy: string) {
	const w = wyliczSkladke(db, db.branze[0].slug, 0, { medi: [], gd: false, pakiety: {} }, 4, 0.5);
	return {
		branza: db.branze[0].slug,
		wariant: 0,
		rozszerzenia: { medi: [], gd: false, pakiety: {} },
		zalozona_adopcja: 0.5,
		liczba_osob: 4,
		struktura: [{ rok: 1988, plec: 'K', liczba: 4 }],
		firma: { nip: nipFirmy, nazwa: 'Firma ABC', zrodlo: 'recznie' },
		kontakt: { imie: 'Jan Kowal', email, telefon: '123 456 789', start: '' },
		zgody: Object.fromEntries(ZGODY.map((z) => [z.kod, { wersja: z.wersja }])),
		skladka_klienta: { min: w.min, max: w.max, szacunek: w.szacunek },
		zrodlo_wizyty: null
	};
}

let licznikIp = 0;
/** Każde żądanie z innego adresu IP — skrypt z pulą adresów. */
async function wyslij(email: string, nipFirmy = nip(1), ip = `198.51.100.${++licznikIp % 250}`) {
	const url = new URL('https://ergo.auraexpert.pl/api/wnioski');
	const request = new Request(url, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			origin: 'https://ergo.auraexpert.pl',
			'cf-connecting-ip': ip
		},
		body: JSON.stringify(payload(email, nipFirmy))
	});
	try {
		return (await POST({ request, platform, url, fetch } as any)).status;
	} catch (e: any) {
		return e?.status ?? -1;
	}
}

const doKlientow = () => S.wyslane.filter((to) => to !== OPIEKUN);
const zasiej = (n: number) => {
	for (let i = 0; i < n; i++) {
		S.wiersze.push({
			kontakt: { email: `stary${i}@x.pl`, email_klucz: `stary${i}@x.pl` },
			firma: { nip: nip(90000 + i) },
			utworzono: new Date().toISOString()
		});
	}
};

beforeEach(() => {
	S.wiersze = [];
	S.zdarzenia = [];
	S.nr = 0;
	S.wyslane = [];
	S.rtt = 30;
});

describe('POST /api/wnioski — limit maili na adresata przy równoległych żądaniach', () => {
	it('20 równoległych wniosków na ten sam adres: przyjęte wszystkie, mail do adresata najwyżej 3 razy', async () => {
		const statusy = await Promise.all(
			Array.from({ length: 20 }, (_, i) => wyslij('ofiara@example.com', nip(i)))
		);
		expect(statusy.every((s) => s === 201)).toBe(true);
		expect(doKlientow().length).toBeLessThanOrEqual(LIMITY.emailBezMaila);
	});

	it('dopiski po plusie nie dają osobnych liczników — to ta sama skrzynka', async () => {
		await Promise.all(
			Array.from({ length: 10 }, (_, i) => wyslij(`ofiara+${i}@example.com`, nip(i)))
		);
		expect(doKlientow().length).toBeLessThanOrEqual(LIMITY.emailBezMaila);
	});

	it('kropki w adresie Gmaila nie dają osobnych liczników', async () => {
		const warianty = ['o.fiara', 'of.iara', 'ofi.ara', 'ofia.ra', 'o.f.iara', 'ofiar.a'];
		await Promise.all(warianty.map((lok, i) => wyslij(`${lok}@gmail.com`, nip(i))));
		expect(doKlientow().length).toBeLessThanOrEqual(LIMITY.emailBezMaila);
	});

	it('kolejne wnioski jeden po drugim: pierwsze trzy z mailem, czwarty przyjęty bez maila', async () => {
		const statusy: number[] = [];
		for (let i = 0; i < 4; i++) statusy.push(await wyslij('anna@example.com', nip(i)));
		expect(statusy).toEqual([201, 201, 201, 201]);
		expect(doKlientow()).toEqual(['anna@example.com', 'anna@example.com', 'anna@example.com']);
		expect(S.zdarzenia.filter((z) => z.typ === 'mail_klienta_pominiety')).toHaveLength(1);
	});

	it('próg dzienny maili ogółem trzyma przy równoległych żądaniach na różne adresy', async () => {
		zasiej(LIMITY.ogolemBezMaila - 1);
		await Promise.all(Array.from({ length: 30 }, (_, i) => wyslij(`k${i}@example.com`, nip(i))));
		expect(doKlientow().length).toBeLessThanOrEqual(1);
	});

	it('opiekun dostaje każdy przyjęty wniosek, także ten bez maila do klienta', async () => {
		await Promise.all(Array.from({ length: 6 }, (_, i) => wyslij('ofiara@example.com', nip(i))));
		expect(S.wyslane.filter((to) => to === OPIEKUN)).toHaveLength(6);
	});
});
