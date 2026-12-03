import { describe, it, expect } from 'vitest';
import { komunikatBleduWysylki, OGOLNY } from './komunikat';

describe('komunikatBleduWysylki — co widzi klient, gdy wniosek nie przejdzie', () => {
	it('pokazuje treść komunikatu serwera, a nie surowy JSON', () => {
		expect(komunikatBleduWysylki(429, '{"message":"Z tego adresu wpłynęło już kilka wniosków"}')).toBe(
			'Z tego adresu wpłynęło już kilka wniosków'
		);
	});

	it('przy 409 pokazuje treść z pola blad', () => {
		expect(komunikatBleduWysylki(409, '{"blad":"Cennik się zmienił — odśwież stronę"}')).toBe(
			'Cennik się zmienił — odśwież stronę'
		);
	});

	it('przy stronie błędu bramy daje ogólną prośbę z kontaktem', () => {
		expect(komunikatBleduWysylki(502, '<html>Bad gateway</html>')).toBe(OGOLNY);
	});

	it('nie pokazuje angielskiego „Internal Error” z błędu serwera', () => {
		expect(komunikatBleduWysylki(500, '{"message":"Internal Error"}')).toBe(OGOLNY);
	});

	it('ogólny komunikat nie powtarza nagłówka „Nie udało się wysłać wniosku” i podaje kontakt', () => {
		expect(OGOLNY.startsWith('Nie udało się wysłać')).toBe(false);
		expect(OGOLNY).toContain('zgloszenie@auraexpert.pl');
	});
});
