/**
 * Kodowanie wartości wstawianych do HTML-a maili.
 *
 * Każda wartość pochodząca z formularza (nazwa firmy, imię, NIP, e-mail,
 * telefon) trafia do maila wyłącznie przez `esc`. Bez tego dowolny znacznik
 * wpisany w formularz stawał się częścią wiadomości wysyłanej z naszej domeny.
 */
export function esc(v: unknown): string {
	return String(v ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** Temat maila: jedna linia bez znaków sterujących, o ograniczonej długości. */
export function jednaLinia(v: unknown, max = 200): string {
	return String(v ?? '')
		.replace(/[\s\u0000-\u001f\u007f]+/g, ' ')
		.trim()
		.slice(0, max);
}
