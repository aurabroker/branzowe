import { describe, it, expect } from 'vitest';
import { wartoscPola } from './gus';

/**
 * Odpowiedź BIR to XML zapisany jako tekst wewnątrz koperty SOAP. Po zdjęciu
 * kodowania koperty wartości pól mają jeszcze własne encje XML — np. nazwa
 * spółki „KOWALSKI & SYN” przychodzi jako „KOWALSKI &amp; SYN”.
 */
const wynik = `<root><dane>
<Nazwa>KOWALSKI &amp; SYN "BUD" SP. Z O.O.</Nazwa>
<Ulica>ul. &quot;Nowa&quot;</Ulica>
<Pusta></Pusta>
</dane></root>`;

describe('wartoscPola — dane z GUS', () => {
	it('dekoduje encje wewnątrz wartości, więc & nie trafia do maila jako &amp;', () => {
		expect(wartoscPola(wynik, 'Nazwa')).toBe('KOWALSKI & SYN "BUD" SP. Z O.O.');
		expect(wartoscPola(wynik, 'Ulica')).toBe('ul. "Nowa"');
	});

	it('brak albo pusty element daje undefined', () => {
		expect(wartoscPola(wynik, 'Pusta')).toBeUndefined();
		expect(wartoscPola(wynik, 'Brak')).toBeUndefined();
	});
});
