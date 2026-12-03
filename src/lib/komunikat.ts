/**
 * Komunikat dla klienta, gdy wysłanie wniosku się nie uda. Serwer zwraca
 * czytelną treść w polu message (błędy SvelteKit) albo blad (409 — zmiana
 * cennika); pokazujemy ją zamiast surowego JSON-a. Błędy serwera (5xx),
 * strony błędów bramy i błędy sieci dostają komunikat ogólny z kontaktem.
 * Formularz poprzedza go nagłówkiem „Nie udało się wysłać wniosku.”.
 */
export const OGOLNY = 'Spróbuj ponownie za chwilę albo napisz: zgloszenie@auraexpert.pl.';

export function komunikatBleduWysylki(status: number, tekst: string): string {
	if (status >= 500) return OGOLNY;
	try {
		const dane = JSON.parse(tekst) as { message?: unknown; blad?: unknown };
		const tresc = typeof dane.message === 'string' ? dane.message : dane.blad;
		if (typeof tresc === 'string' && tresc.trim() && tresc.trim() !== 'Internal Error') {
			return tresc.trim().slice(0, 300);
		}
	} catch {
		// nie JSON — np. strona błędu bramy
	}
	return OGOLNY;
}
