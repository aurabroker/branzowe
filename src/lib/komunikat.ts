/**
 * Komunikat dla klienta, gdy wysłanie wniosku się nie uda. Serwer zwraca
 * czytelną treść w polu message (błędy SvelteKit) albo blad (409 — zmiana
 * cennika); pokazujemy ją zamiast surowego JSON-a.
 */
const OGOLNY = 'Nie udało się wysłać wniosku. Spróbuj ponownie za chwilę.';

export function komunikatBleduWysylki(_status: number, tekst: string): string {
	try {
		const dane = JSON.parse(tekst) as { message?: unknown; blad?: unknown };
		const tresc = typeof dane.message === 'string' ? dane.message : dane.blad;
		if (typeof tresc === 'string' && tresc.trim()) return tresc.trim().slice(0, 300);
	} catch {
		// nie JSON — np. strona błędu bramy
	}
	return OGOLNY;
}
