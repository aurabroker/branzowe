import { describe, it, expect } from 'vitest';
import { komunikatBleduWysylki } from './komunikat';

describe('komunikatBleduWysylki — co widzi klient, gdy wniosek nie przejdzie', () => {
	it('pokazuje treść komunikatu serwera, a nie surowy JSON', () => {
		expect(
			komunikatBleduWysylki(
				429,
				'{"message":"Z tego adresu e-mail wpłynęło już dziś kilka wniosków"}'
			)
		).toBe('Z tego adresu e-mail wpłynęło już dziś kilka wniosków');
	});

	it('przy błędzie bez czytelnej treści daje ogólną prośbę o ponowienie', () => {
		expect(komunikatBleduWysylki(502, '<html>Bad gateway</html>')).toBe(
			'Nie udało się wysłać wniosku. Spróbuj ponownie za chwilę.'
		);
	});
});
