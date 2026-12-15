/**
 * Treść maili procedury Blach. Każda funkcja zwraca {subject, text, html} dla sendGenericEmailHtml.
 * Tajność (regulamin v4 §3 pkt 4, §7): na listę dyskusyjną trafiają wyłącznie wyróżnieni — nigdy nazwiska ani liczba kandydatów;
 * Kapituła dostaje jedną rekomendację na kandydata — bez autorów i liczby zgłoszeń.
 */
import {esc} from "../kurs/kurs_zgloszenia_mail";
import {BlachyConfig, OBSZARY, PROG_WYBORU, Rekomendacja, SEATS} from "./blachy_procedura";

export type Mail = {subject: string; text: string; html: string};

const MIESIACE = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];
export function dataPL(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${Number(m[3])} ${MIESIACE[Number(m[2]) - 1]} ${m[1]}` : iso;
}

function build(subject: string, paras: string[], footer = "Zarząd SKK Morzkulc"): Mail {
  const text = [...paras, "", footer].join("\n\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111">${
    paras.map((p) => `<p style="margin:0 0 12px">${esc(p).replace(/\n/g, "<br>")}</p>`).join("")
  }<p style="margin:16px 0 0;color:#555">${esc(footer)}</p></div>`;
  return {subject, text, html};
}

export function mailOtwarcie(cfg: BlachyConfig, appUrl: string, regulaminUrl: string): Mail {
  return build(`Blachy Klubowe ${cfg.rok}: zgłaszanie kandydatów do ${dataPL(cfg.nominacjeDo)}`, [
    `Rozpoczynamy coroczną procedurę nadawania Blach Klubowych. Do ${dataPL(cfg.nominacjeDo)} każdy członek Klubu (także zawieszony) może zgłosić kandydata.`,
    "Kandydatem może być obecny lub były członek Morzkulca albo osoba spoza Klubu, która ma zasługi dla Morzkulca. Nie można zgłosić siebie ani osoby, która ma już Blachę.",
    `Zgłoszenie zawiera opis konkretnych zasług i uzasadnienie. Oceniamy: ${OBSZARY.join(", ").toLowerCase()}. Zgłoszenia na tę samą osobę łączymy w jedną rekomendację bez autorów: Kapituła nie wie, ile ich było ani kto je złożył. Liczy się treść. Lista kandydatów jest tajna: ogłaszamy wyłącznie wyróżnionych.`,
    `Formularz: aplikacja klubowa → Klub → Blachy (${appUrl}).`,
    ...(regulaminUrl ? [`Regulamin: ${regulaminUrl}`] : []),
    `Harmonogram: nominacje do ${dataPL(cfg.nominacjeDo)}, głosowanie Kapituły ${dataPL(cfg.glosowanieOd)} – ${dataPL(cfg.glosowanieDo)}, zatwierdzenie przez Zarząd do ${dataPL(cfg.zatwierdzenieDo)}.`,
  ]);
}

export function mailPrzypomnienie(cfg: BlachyConfig, appUrl: string): Mail {
  return build(`Blachy Klubowe ${cfg.rok}: zgłoszenia jeszcze do ${dataPL(cfg.nominacjeDo)}`, [
    `Przypominamy: zgłoszenia kandydatów do Blach Klubowych przyjmujemy do ${dataPL(cfg.nominacjeDo)}.`,
    `Formularz: aplikacja klubowa → Klub → Blachy (${appUrl}).`,
  ]);
}

export function mailZamkniecie(cfg: BlachyConfig): Mail {
  return build(`Blachy Klubowe ${cfg.rok}: nominacje zamknięte`, [
    "Przyjmowanie zgłoszeń do Blach Klubowych zakończone. Rekomendacje trafiły do Kapituły Blach.",
    `Kapituła głosuje do ${dataPL(cfg.glosowanieDo)}, a Zarząd zatwierdza wyniki do ${dataPL(cfg.zatwierdzenieDo)}. Wyniki ogłosimy po zatwierdzeniu.`,
  ]);
}

export type DossierItem = {label: string; spozaKlubu: boolean; rekomendacja: Rekomendacja};

/** Jedno zestawienie dla Kapituły: kandydat = jedna rekomendacja (bez autorów i liczby zgłoszeń, §3 pkt 4). */
export function mailDossier(cfg: BlachyConfig, items: DossierItem[], appUrl: string): Mail {
  const subject = `Blachy Klubowe ${cfg.rok}: rekomendacje kandydatów dla Kapituły`;
  const intro = [
    `Nominacje zamknięte ${dataPL(cfg.nominacjeDo)}. Poniżej rekomendacje kandydatów: zgłoszenia na tę samą osobę są połączone w jeden tekst, bez autorów.`,
    `Głosowanie w aplikacji: ${dataPL(cfg.glosowanieOd)} – ${dataPL(cfg.glosowanieDo)}. Każdy z Was głosuje TAK albo NIE na każdego kandydata. Brak głosu do końca okna liczy się jako NIE. Blacha: co najmniej ${PROG_WYBORU} głosy TAK z ${SEATS}. Wyniki zobaczycie po zakończeniu głosowania, bez informacji, kto jak głosował.`,
    `Panel Kapituły: aplikacja → Klub → Blachy (${appUrl}). Treść jest tajna.`,
  ];
  if (!items.length) intro.splice(0, 1, `Nominacje zamknięte ${dataPL(cfg.nominacjeDo)}. W tym roku nie zgłoszono kandydatów.`);
  const textItems = items.map((it, i) => [
    `${i + 1}. ${it.label}${it.spozaKlubu ? " — osoba spoza listy członków" : ""}`,
    ...(it.rekomendacja.obszary.length ? [`   Obszary: ${it.rekomendacja.obszary.join(", ")}`] : []),
    `   Zasługi:\n${it.rekomendacja.zaslugi}`,
    `   Uzasadnienie:\n${it.rekomendacja.uzasadnienie}`,
  ].join("\n\n"));
  const text = [...intro, "", ...textItems, "", "Zarząd SKK Morzkulc (wiadomość automatyczna)"].join("\n\n");
  const br = (t: string) => esc(t).replace(/\n/g, "<br>");
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111">${
    intro.map((p) => `<p style="margin:0 0 10px">${esc(p)}</p>`).join("")}${
    items.map((it, i) => `<h3 style="margin:22px 0 6px;font-size:17px">${i + 1}. ${esc(it.label)}${
      it.spozaKlubu ? " <span style=\"color:#777;font-weight:normal\">— osoba spoza listy członków</span>" : ""}</h3>${
      it.rekomendacja.obszary.length ? `<div style="color:#555;font-size:13px">Obszary: ${esc(it.rekomendacja.obszary.join(", "))}</div>` : ""}
      <div><b>Zasługi:</b><br>${br(it.rekomendacja.zaslugi)}</div>
      <div style="margin-top:8px"><b>Uzasadnienie:</b><br>${br(it.rekomendacja.uzasadnienie)}</div>`).join("")
  }<p style="margin:16px 0 0;color:#555">Zarząd SKK Morzkulc (wiadomość automatyczna)</p></div>`;
  return {subject, text, html};
}

/** Przypomnienie do każdej osoby z Kapituły: kto jeszcze nie oddał wszystkich głosów (bez kandydatów i wyników). */
export function mailPrzypomnienieGlosowania(rok: number, glosowanieDo: string, brakujacy: string[], appUrl: string): Mail {
  return build(`Blachy Klubowe ${rok}: głosowanie Kapituły kończy się ${dataPL(glosowanieDo)}`, [
    `Głosowanie Kapituły Blach trwa do ${dataPL(glosowanieDo)}. Brak głosu do końca okna liczy się jako NIE.`,
    `Nie oddali jeszcze wszystkich głosów: ${brakujacy.join(", ")}.`,
    `Panel Kapituły: aplikacja → Klub → Blachy (${appUrl}).`,
  ], "SKK Morzkulc (wiadomość automatyczna)");
}

export function mailNominacjaPotwierdzenie(rok: number, kandydat: string, nominacjeDo: string): Mail {
  return build(`Blachy Klubowe ${rok}: przyjęliśmy Twoje zgłoszenie`, [
    `Dziękujemy. Twoje zgłoszenie kandydatury: ${kandydat} zostało zapisane.`,
    `Do ${dataPL(nominacjeDo)} możesz je poprawić albo wycofać w aplikacji (Klub → Blachy). Potem trafi do Kapituły Blach jako część jednej rekomendacji kandydata, bez Twojego nazwiska.`,
    "Zgłoszenie jest tajne. Po zakończeniu procedury dostaniesz informację o jego rozpatrzeniu.",
  ]);
}

export function mailPrzyjecie(rok: number, kandydat: string, linkTak: string, linkNie: string): Mail {
  const subject = `Blacha Klubowa Morzkulca ${rok}`;
  const paras = [
    `${kandydat}, Kapituła Blach wybrała Cię do nadania Blachy Klubowej Morzkulca, a Zarząd zatwierdził tę decyzję.`,
    "Zanim ogłosimy wyróżnienie, prosimy o potwierdzenie, że je przyjmujesz (regulamin §6 pkt 2).",
    `Przyjmuję: ${linkTak}`,
    `Nie przyjmuję: ${linkNie}`,
    "Do czasu ogłoszenia prosimy o zachowanie tej informacji dla siebie.",
  ];
  const m = build(subject, paras);
  m.html = m.html
    .replace(esc(`Przyjmuję: ${linkTak}`), `<a href="${esc(linkTak)}" style="display:inline-block;padding:10px 18px;background:#1a7f37;color:#fff;border-radius:8px;text-decoration:none">Przyjmuję Blachę</a>`)
    .replace(esc(`Nie przyjmuję: ${linkNie}`), `<a href="${esc(linkNie)}" style="color:#555">Nie przyjmuję</a>`);
  return m;
}

export type Laureat = {label: string; uzasadnienie: string; nr: number | null};

export function mailOgloszenie(rok: number, laureaci: Laureat[], appUrl: string): Mail {
  const lista = laureaci.length ?
    laureaci.map((l) => `${l.label}${l.nr != null ? ` — Blacha nr ${l.nr}` : ""}\nUzasadnienie: ${l.uzasadnienie}`) :
    ["W tym roku Blacha nie została przyznana."];
  return build(`Blachy Klubowe ${rok}: wyniki`, [
    `Procedura nadawania Blach Klubowych ${rok} zakończona.`,
    ...(laureaci.length ? [`Wyróżnieni (${laureaci.length}):`] : []),
    ...lista,
    `Rejestr Blach: aplikacja → Klub → Blachy (${appUrl}). Uroczyste blachowanie ogłosimy osobno.`,
  ]);
}

export function mailRozpatrzona(rok: number, kandydat: string): Mail {
  return build(`Blachy Klubowe ${rok}: Twoje zgłoszenie zostało rozpatrzone`, [
    `Kapituła Blach rozpatrzyła zgłoszoną przez Ciebie kandydaturę: ${kandydat}. Wyniki procedury zostały ogłoszone na liście klubowej.`,
    "Zastrzeżenia dotyczące przestrzegania procedury możesz zgłosić Komisji Rewizyjnej w ciągu 14 dni (regulamin §7 pkt 3). KR ocenia wyłącznie zgodność procedury z regulaminem. Po tym terminie dane zgłoszenia zostaną usunięte.",
  ]);
}
