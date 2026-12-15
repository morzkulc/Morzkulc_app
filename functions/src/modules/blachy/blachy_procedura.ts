/**
 * Procedura nadawania Blach (regulamin v4, 14.12.2026): konfiguracja z SETUP (Vars_CZLONKOWIE →
 * setup/vars_members), fazy roku, Kapituła (5 e-maili z listy, bez zastępców i przewodniczącego),
 * klucze kandydatów, jedna rekomendacja na kandydata (bez autorów i liczby zgłoszeń).
 *
 * Kolekcje:
 *  - blachy_procedura/{rok}         — stan roku: znaczniki maili, otwarcie/wyniki głosowania, zwrot/zatwierdzenie Zarządu, ogłoszenie, protokół,
 *  - blachy_nominacje/{id}          — zgłoszenia (tajne: widzi je tylko autor; Kapituła dostaje wyłącznie rekomendację),
 *  - blachy_kandydatury/{rok}_{key} — zgłoszenia zebrane per kandydat, zamrożona rekomendacja, głosowanie,
 *  - blachy_kandydatury/{id}/tajne/wynik — WYŁĄCZNIE sumy TAK/NIE (bez powiązania osoba↔głos).
 */
import {minusDays} from "../shared/date_range_utils";
import {MEMBER_ROLE_KEYS} from "../users/member_standing";
import {personKey} from "./blachy_registry";
import {ARCHIWUM_MAX_NR} from "./blachy_archiwum_2025";

export const PROCEDURA_COLLECTION = "blachy_procedura";
export const NOMINACJE_COLLECTION = "blachy_nominacje";
export const KANDYDATURY_COLLECTION = "blachy_kandydatury";

/** §2 pkt 1 — obszary zasług (równorzędne). */
export const OBSZARY = [
  "Działalność organizacyjna",
  "Działalność szkoleniowa",
  "Budowanie społeczności",
  "Rozwój kajakarstwa",
  "Współpraca międzyklubowa",
];

/** Zgłaszają członkowie Klubu (członek, kandydat, Zarząd, KR) — także zawieszeni (regulamin v4 §3 pkt 2). */
export const NOMINUJACE_STATUSY = ["status_aktywny", "status_zawieszony"];

/** Uprawnienie do zgłaszania liczone z SUROWEJ roli (effectiveRoleKey robi z zawieszonego sympatyka). */
export function canNominateRole(roleKey: string, statusKey: string): boolean {
  return MEMBER_ROLE_KEYS.includes(str(roleKey)) && NOMINUJACE_STATUSY.includes(str(statusKey));
}

/** Numeracja nowych blach: kolejne po archiwum klubowym (00–39 → od 40). */
export const PIERWSZY_NUMER = ARCHIWUM_MAX_NR + 1;

/**
 * Po tylu dniach od ogłoszenia (termin na zastrzeżenia do KR, §6 pkt 3) usuwamy wszystkie dane o
 * zgłoszonych — nominacje, kandydatury, sumy głosów (§6 pkt 2). Zostają tylko wyróżnieni w Rejestrze.
 */
export const DNI_DO_USUNIECIA = 14;

/** Kapituła liczy dokładnie 5 osób; Blachę daje co najmniej 4 TAK. Brak głosu = NIE. */
export const SEATS = 5;
export const PROG_WYBORU = 4;

export type BlachyConfig = {
  wlaczona: boolean;
  edycjaZarzad: boolean;
  rok: number;
  nominacjeOd: string;
  nominacjeDo: string;
  glosowanieOd: string;
  glosowanieDo: string;
  zatwierdzenieDo: string;
  przypomnienieDni: number;
  /** Ile dni przed końcem okna głosowania przypomnienie do Kapituły (lista osób bez kompletu głosów). */
  przypomnienieGlosowaniaDni: number;
  /** Długość ponownego głosowania po zwrocie przez Zarząd. */
  ponowneDni: number;
  /** E-maile Kapituły w kolejności z SETUP (indeks + 1 = numer miejsca w zapisie „oddali”). */
  kapitula: string[];
  /** Dokładnie 5 różnych, poprawnych e-maili — inaczej głosowanie się nie otwiera. */
  kapitulaOk: boolean;
};

const str = (v: any) => String(v == null ? "" : v).trim();
const email = (v: any) => str(v).toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const posInt = (v: any, def: number) => {
  const n = Number(str(v));
  return Number.isInteger(n) && n > 0 ? n : def;
};

/** „a@x.pl, b@x.pl; c@x.pl” → lista e-maili (małe litery, bez pustych). */
export function parseKapitula(raw: any): {list: string[]; ok: boolean} {
  const list = str(raw).split(/[\s,;]+/).map(email).filter(Boolean);
  const ok = list.length === SEATS && new Set(list).size === SEATS && list.every((e) => EMAIL_RE.test(e));
  return {list, ok};
}
const bool = (v: any) => ["true", "tak", "1", "yes"].includes(str(v).toLowerCase());

/** „09-01" / „01.09" / „2027-09-01" → „{rok}-09-01"; inaczej "". */
export function dayOfYear(raw: any, rok: number): string {
  const s = str(raw);
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return `${rok}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${rok}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  m = /^(\d{1,2})\.(\d{1,2})\.?$/.exec(s);
  if (m) return `${rok}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return "";
}

/** Konfiguracja z setup/vars_members.vars (zmienne blachy_*). Brakujące terminy = harmonogram regulaminu §3 pkt 1, §5 pkt 8. */
export function parseBlachyConfig(vars: Record<string, any> | null | undefined, todayIso: string): BlachyConfig {
  const v = (k: string) => vars?.[k]?.value;
  const rok = Number(todayIso.slice(0, 4));
  const d = (k: string, def: string) => dayOfYear(v(k), rok) || `${rok}-${def}`;
  const kap = parseKapitula(v("blachy_kapitula"));
  return {
    wlaczona: bool(v("blachy_procedura")),
    // Brak zmiennej = Zarząd/KR edytują Rejestr (okres uzupełniania danych); FALSE = tylko Kapituła.
    edycjaZarzad: str(v("blachy_edycja_zarzad")) === "" ? true : bool(v("blachy_edycja_zarzad")),
    rok,
    nominacjeOd: d("blachy_nominacje_od", "09-01"),
    nominacjeDo: d("blachy_nominacje_do", "09-30"),
    glosowanieOd: d("blachy_glosowanie_od", "10-01"),
    glosowanieDo: d("blachy_glosowanie_do", "10-31"),
    zatwierdzenieDo: d("blachy_zatwierdzenie_do", "11-15"),
    przypomnienieDni: posInt(v("blachy_przypomnienie_dni"), 7),
    przypomnienieGlosowaniaDni: posInt(v("blachy_glosowanie_przypomnienie_dni"), 3),
    ponowneDni: posInt(v("blachy_glosowanie_ponowne_dni"), 7),
    kapitula: kap.list,
    kapitulaOk: kap.ok,
  };
}

/** lektura = po zamknięciu nominacji, przed otwarciem głosowania (Kapituła czyta rekomendacje). */
export type Faza = "wylaczona" | "przed" | "nominacje" | "lektura" | "glosowanie" | "zatwierdzenie" | "po";

export function faza(cfg: BlachyConfig, todayIso: string): Faza {
  if (!cfg.wlaczona) return "wylaczona";
  if (todayIso < cfg.nominacjeOd) return "przed";
  if (todayIso <= cfg.nominacjeDo) return "nominacje";
  if (todayIso < cfg.glosowanieOd) return "lektura";
  if (todayIso <= cfg.glosowanieDo) return "glosowanie";
  if (todayIso <= cfg.zatwierdzenieDo) return "zatwierdzenie";
  return "po";
}

export function dzienPrzypomnienia(cfg: BlachyConfig): string {
  return minusDays(cfg.nominacjeDo, cfg.przypomnienieDni);
}

/** Dzień przypomnienia o głosowaniu: N dni przed końcem (efektywnego) okna. */
export function dzienPrzypomnieniaGlosowania(cfg: BlachyConfig, glosowanieDo: string): string {
  return minusDays(glosowanieDo, cfg.przypomnienieGlosowaniaDni);
}

export function kapitulaEmails(cfg: BlachyConfig): string[] {
  return [...new Set(cfg.kapitula)];
}

export function isKapitula(cfg: BlachyConfig, mail: string): boolean {
  return Boolean(mail) && cfg.kapitula.includes(email(mail));
}

/** Kto edytuje Rejestr Blach: Kapituła zawsze; Zarząd/KR tylko przy blachy_edycja_zarzad ≠ FALSE (uzupełnianie danych). */
export function canEditRegistry(cfg: BlachyConfig, mail: string, isAdminRole: boolean): boolean {
  return isKapitula(cfg, mail) || (isAdminRole && cfg.edycjaZarzad);
}

/**
 * Klucz kandydata — automatyczne łączenie zgłoszeń: konto w aplikacji albo imię+nazwisko
 * bez wielkości liter i polskich znaków (osoby spoza listy kont; imię i nazwisko wymagane).
 */
export function candidateKey(k: {uid?: string; imie?: string; nazwisko?: string}): string {
  if (str(k.uid)) return `u_${str(k.uid)}`;
  return `n_${personKey(str(k.imie), str(k.nazwisko)).replace(/[^a-z0-9|]+/g, "-").replace(/\|/g, "_")}`;
}

export type Kandydat = {uid: string; imie: string; nazwisko: string; ksywa: string; klub: string; email: string};

export type NominacjaInput = {kandydat: Kandydat; obszary: string[]; zaslugi: string; uzasadnienie: string};

/** Walidacja formularza zgłoszenia (§3 pkt 3). */
export function validateNominacja(body: any):
  {ok: true; data: NominacjaInput} | {ok: false; fields: Record<string, string>} {
  const f: Record<string, string> = {};
  const k = body?.kandydat || {};
  const kandydat: Kandydat = {
    uid: str(k.uid).slice(0, 128),
    imie: str(k.imie).slice(0, 80),
    nazwisko: str(k.nazwisko).slice(0, 80),
    ksywa: str(k.ksywa).slice(0, 80),
    klub: str(k.klub).slice(0, 120),
    email: email(k.email).slice(0, 160),
  };
  if (!kandydat.uid && !(kandydat.imie && kandydat.nazwisko)) f.kandydat = "Wybierz osobę z listy albo podaj imię i nazwisko";
  if (kandydat.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(kandydat.email)) f.email = "Niepoprawny e-mail kandydata";
  const obszary = (Array.isArray(body?.obszary) ? body.obszary : []).map(str).filter((o: string) => OBSZARY.includes(o));
  const zaslugi = str(body?.zaslugi).slice(0, 8000);
  const uzasadnienie = str(body?.uzasadnienie).slice(0, 8000);
  if (zaslugi.length < 20) f.zaslugi = "Opisz konkretne zasługi kandydata (min. 20 znaków)";
  if (uzasadnienie.length < 20) f.uzasadnienie = "Uzasadnij nominację (min. 20 znaków)";
  if (Object.keys(f).length) return {ok: false, fields: f};
  return {ok: true, data: {kandydat, obszary: [...new Set<string>(obszary)], zaslugi, uzasadnienie}};
}

export function kandydatLabel(k: Partial<Kandydat>): string {
  const full = [str(k.imie), str(k.nazwisko)].filter(Boolean).join(" ");
  const ks = str(k.ksywa);
  const base = full ? (ks ? `${full} „${ks}”` : full) : ks;
  return str(k.klub) ? `${base} (${str(k.klub)})` : base;
}

export type Rekomendacja = {obszary: string[]; zaslugi: string; uzasadnienie: string};

const akapity = (t: string) => str(t).split(/\n\s*\n|\r?\n/).map((x) => x.trim()).filter(Boolean);
const normAkapit = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function shuffle<T>(a: T[], rnd: () => number): T[] {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Jedna rekomendacja na kandydata (regulamin v4 §3 pkt 4): obszary jako suma zbiorów (bez liczników),
 * zasługi i uzasadnienie jako jeden tekst z akapitów wszystkich zgłoszeń — w losowej kolejności,
 * bez autorów i separatorów, identyczne akapity raz. Kapituła nie pozna liczby zgłoszeń ani autorów.
 */
export function buildRekomendacja(
  noms: Array<{obszary?: string[]; zaslugi?: string; uzasadnienie?: string}>, rnd: () => number = Math.random,
): Rekomendacja {
  const set = new Set(noms.flatMap((n) => n.obszary || []));
  const merge = (pick: (n: any) => string) => {
    const seen = new Set<string>();
    const all: string[] = [];
    for (const n of noms) {
      for (const p of akapity(pick(n))) {
        const k = normAkapit(p);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        all.push(p);
      }
    }
    return shuffle(all, rnd).join("\n\n");
  };
  return {
    obszary: OBSZARY.filter((o) => set.has(o)),
    zaslugi: merge((n) => n.zaslugi),
    uzasadnienie: merge((n) => n.uzasadnienie),
  };
}

/** Następny numer Blachy: max(numer ostatniej z archiwum, największy numer w Rejestrze) + 1. */
export function nextNumer(nrs: Array<number | null | undefined>): number {
  const max = Math.max(PIERWSZY_NUMER - 1, ...nrs.filter((n): n is number => typeof n === "number"));
  return max + 1;
}
