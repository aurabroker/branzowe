import { Resend } from 'resend';
import type { Produkty } from '$lib/domena/typy';
import { formatujZl, RZYMSKIE, type Wyliczenie } from '$lib/domena/skladka';
import { esc, jednaLinia } from './html';

export interface DaneMaila {
	nrWniosku: string;
	branzaNazwa: string;
	wariant: number;
	liczbaOsob: number;
	kompletny: boolean;
	firmaNazwa: string;
	nip: string;
	email: string;
	imie: string;
	telefon: string;
	wyliczenie: Wyliczenie;
	adopcja: number;
	/** bazowy origin serwisu (np. https://ergo.auraexpert.pl) — do linków w mailu */
	bazaUrl: string;
	/** załączniki (base64): RODO, informacja o dystrybutorze, ew. arkusz struktury */
	zalaczniki?: { filename: string; content: string }[];
	/** mail do klienta pominięty (limit) — opiekun musi wysłać dokumenty ręcznie */
	bezMailaDoKlienta?: boolean;
}

const stopka = `<p style="color:#8a8a8a;font-size:12px;margin-top:28px">
Materiał informacyjny — nie jest ofertą w rozumieniu art. 66 k.c. Wiążące są wyłącznie OWU:
EZwB 01/25, MA 01/25, GD-GZ 01/25. Ubezpieczyciel: Sopockie Towarzystwo Ubezpieczeń na Życie ERGO Hestia S.A.</p>`;

function wierszeSkladki(d: DaneMaila): string {
	const w = d.wyliczenie;
	let h = `<tr><td style="padding:6px 0;color:#4a4a4a">Pakiet główny (${esc(d.branzaNazwa)} · Wariant ${RZYMSKIE[d.wariant]}) × ${d.liczbaOsob} os.</td><td align="right"><b>${formatujZl(w.min)} / mies.</b></td></tr>`;
	for (const o of w.opcje) {
		h += `<tr><td style="padding:6px 0;color:#4a4a4a">${esc(o.nazwa)}</td><td align="right">${formatujZl(o.skladka)} / os.</td></tr>`;
	}
	if (w.opcje.length) {
		h += `<tr><td style="padding:6px 0;color:#4a4a4a">Szacunek przy ${Math.round(d.adopcja * 100)}% adopcji rozszerzeń</td><td align="right"><b>≈ ${formatujZl(w.szacunek)} / mies.</b></td></tr>
<tr><td style="padding:6px 0;color:#4a4a4a">Widełki (0–100% adopcji)</td><td align="right">${formatujZl(w.min)} – ${formatujZl(w.max)}</td></tr>`;
	}
	return h;
}

/** Sekcja z linkami do Kart Produktu (PDF) oraz do zakładki Dokumenty z OWU. */
function dokumentyProduktowe(baza: string): string {
	const b = esc(baza.replace(/\/$/, ''));
	return `<p style="font-size:14px;margin-top:20px"><b>Dokumenty produktowe</b></p>
<p style="font-size:14px;line-height:1.7">Karty Produktu (PDF):
<a href="${b}/dokumenty/karta-produktu-ergo-zycie-w-biznesie.pdf" style="color:#C11F31">ERGO Życie w Biznesie</a> ·
<a href="${b}/dokumenty/karta-produktu-medi-opieka.pdf" style="color:#C11F31">Medi Opieka</a> ·
<a href="${b}/dokumenty/karta-produktu-global-doctors.pdf" style="color:#C11F31">Global Doctors</a>.<br>
Pełne Ogólne Warunki Ubezpieczenia (OWU) znajdziesz w zakładce
<a href="${b}/dokumenty" style="color:#C11F31">Dokumenty</a>.</p>`;
}

/** Skraca tekst do max znaków, dopisując wielokropek. */
function skroc(v: string, max: number): string {
	return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

/**
 * Mail na adres wpisany w formularzu. Adresu nikt nie potwierdził, więc mail
 * nie powtarza żadnego wolnego tekstu z formularza (imienia, nazwy firmy,
 * telefonu): inaczej obcy mógłby wysłać z naszej domeny dowolną treść, np.
 * „wejdź na zly.example”, a programy pocztowe zamieniają taką domenę w link.
 * Zostają tylko dane z naszego katalogu i liczby: NIP, branża, składka.
 */
export function mailDoKlienta(d: DaneMaila): { subject: string; html: string } {
	return {
		subject: jednaLinia(`Wniosek ${d.nrWniosku} przyjęty — ERGO Życie w Biznesie`),
		html: `<div style="font-family:Roboto,Arial,sans-serif;max-width:640px;margin:0 auto;color:#1a1a1a">
<div style="border-bottom:3px solid #C11F31;padding:18px 0"><b style="color:#C11F31;font-size:22px">ERGO</b> <span style="letter-spacing:2px;color:#4a4a4a">HESTIA</span></div>
<h2 style="font-weight:900">Dziękujemy — wniosek ${esc(d.nrWniosku)} jest u nas</h2>
<p>Dzień dobry,</p>
<p>przyjęliśmy wniosek o grupowe ubezpieczenie na życie <b>ERGO Życie w Biznesie</b> dla firmy
o NIP ${esc(d.nip)}. Opiekun odezwie się w ciągu jednego dnia roboczego.</p>
<table width="100%" style="border-top:1px solid #dedede;border-bottom:1px solid #dedede;font-size:14px">${wierszeSkladki(d)}</table>
${
	d.kompletny
		? `<p style="background:#E7F5EC;padding:12px 16px;font-size:14px"><b>Wniosek jest kompletny.</b> Strukturę wiekową już mamy — nie musisz nic odsyłać.</p>`
		: `<p style="background:#FFF6E6;padding:12px 16px;font-size:14px"><b>Do wystawienia polisy potrzebujemy jeszcze struktury wiekowej zespołu.</b> W załączniku jest arkusz <b>lista-ubezpieczonych.xlsx</b> — wypełnij go i odeślij odpowiedzią na tę wiadomość. Składka się nie zmieni.</p>`
}
<p style="font-size:14px">Ostateczna składka za rozszerzenia wyjdzie po zebraniu deklaracji od pracowników —
każdy sam wskaże, które rozszerzenia bierze.</p>
${dokumentyProduktowe(d.bazaUrl)}
<p style="font-size:13px;color:#4a4a4a">W załącznikach przekazujemy informację o przetwarzaniu danych osobowych (RODO)
oraz informację o dystrybutorze ubezpieczeń.</p>
${stopka}</div>`
	};
}

export function mailDoOpiekuna(d: DaneMaila): { subject: string; html: string } {
	return {
		subject: jednaLinia(
			`Nowy wniosek ${d.nrWniosku}: ${skroc(jednaLinia(d.firmaNazwa), 120)} (${d.branzaNazwa}, ${d.liczbaOsob} os.)`
		),
		html: `<div style="font-family:Roboto,Arial,sans-serif;max-width:640px;color:#1a1a1a">
<h2>Nowy wniosek ${esc(d.nrWniosku)}</h2>
${
	d.bezMailaDoKlienta
		? `<p style="background:#FFF6E6;padding:12px 16px;font-size:14px"><b>Mail do klienta NIE został wysłany</b> (przekroczony limit wysyłki). Wyślij klientowi ręcznie informację RODO, informację o dystrybutorze${d.kompletny ? '' : ' i arkusz struktury wiekowej'}.</p>`
		: ''
}
<table style="font-size:14px">
<tr><td style="padding:4px 16px 4px 0;color:#4a4a4a">Firma</td><td><b>${esc(d.firmaNazwa)}</b> · NIP ${esc(d.nip)}</td></tr>
<tr><td style="padding:4px 16px 4px 0;color:#4a4a4a">Program</td><td>${esc(d.branzaNazwa)} · Wariant ${RZYMSKIE[d.wariant]}</td></tr>
<tr><td style="padding:4px 16px 4px 0;color:#4a4a4a">Osób</td><td>${d.liczbaOsob}</td></tr>
<tr><td style="padding:4px 16px 4px 0;color:#4a4a4a">Struktura wiekowa</td><td>${d.kompletny ? 'podana w kreatorze (wniosek kompletny)' : 'BRAK — klient odeśle arkusz'}</td></tr>
<tr><td style="padding:4px 16px 4px 0;color:#4a4a4a">Koszt pewny</td><td>${formatujZl(d.wyliczenie.min)} / mies.</td></tr>
<tr><td style="padding:4px 16px 4px 0;color:#4a4a4a">Widełki</td><td>${formatujZl(d.wyliczenie.min)} – ${formatujZl(d.wyliczenie.max)} / mies.</td></tr>
<tr><td style="padding:4px 16px 4px 0;color:#4a4a4a">Kontakt</td><td>${esc(d.imie)} · <a href="mailto:${esc(d.email)}">${esc(d.email)}</a> · ${esc(d.telefon)}</td></tr>
</table></div>`
	};
}

/**
 * Wysyła oba maile. Błąd wysyłki NIE przerywa zapisu wniosku —
 * zwracamy listę błędów do zalogowania w tabeli zdarzenia.
 */
export async function wyslijMaile(
	env: App.Platform['env'],
	d: DaneMaila,
	opcje: { doKlienta: boolean } = { doKlienta: true }
): Promise<{ blad: string; adresat: string }[]> {
	const resend = new Resend(env.RESEND_API_KEY);
	const bledy: { blad: string; adresat: string }[] = [];
	const opiekun = mailDoOpiekuna({ ...d, bezMailaDoKlienta: !opcje.doKlienta });

	const wysylki: { adresat: string; obietnica: ReturnType<typeof resend.emails.send> }[] = [];
	if (opcje.doKlienta) {
		wysylki.push({
			adresat: d.email,
			obietnica: resend.emails.send({
				from: env.MAIL_OD,
				to: d.email,
				replyTo: env.MAIL_OPIEKUN,
				...mailDoKlienta(d),
				...(d.zalaczniki?.length ? { attachments: d.zalaczniki } : {})
			})
		});
	}
	wysylki.push({
		adresat: env.MAIL_OPIEKUN,
		obietnica: resend.emails.send({
			from: env.MAIL_OD,
			to: env.MAIL_OPIEKUN,
			replyTo: d.email,
			...opiekun
		})
	});

	const wyniki = await Promise.allSettled(wysylki.map((w) => w.obietnica));
	wyniki.forEach((w, i) => {
		const adresat = wysylki[i].adresat;
		if (w.status === 'rejected') bledy.push({ adresat, blad: String(w.reason) });
		else if (w.value.error) bledy.push({ adresat, blad: w.value.error.message });
	});
	return bledy;
}

// eksport typu Produkty używany przez endpoint do przeliczeń
export type { Produkty };
