import * as admin from "firebase-admin";
import {ServiceTask} from "../types";
import {GoogleSheetsProvider} from "../providers/googleSheetsProvider";
import {getServiceConfig} from "../service_config";
import {parseSchoolYear} from "../../modules/equipment/bundle/gear_bundle_service";
import {normNullish} from "../../modules/shared/text_utils";
import {KURSANT_LIMITS, normalizeSheetHeader} from "../../modules/kurs/kurs_zgloszenia";
import {BLACHY_COLLECTION, BlachaDoc, findInRegistry, parseBlacha} from "../../modules/blachy/blachy_registry";
import {ARCHIWUM_DO_ROKU} from "../../modules/blachy/blachy_archiwum_2025";
import {emailConflictMessage, findMemberEmailConflicts} from "../../modules/users/member_email_conflicts";
import {MEMBER_ROLE_KEYS, contributionsIso, isSemesterEndDate, parseContributionsPaidUntil, parseEntryFeeMonth} from "../../modules/users/member_standing";
import {getAppVars, isTestAccount} from "../../modules/setup/app_vars";
import {isProfileComplete} from "../../modules/users/profile_complete";

/**
 * Task: users.syncFieldsFromSheet
 *
 * Port appscriptowego syncUsersToFirestore() w części „pola" (NIE role/status — te robi users.syncRolesFromSheet).
 * Czyta zakładkę members, znajduje users_active po memberId (== kolumna ID),
 * patchuje TYLKO zmienione pola: email, profile.*, admin.*.
 * Jeśli wykryje zmianę roli/statusu (po stronie arkusza) → kolejkuje users.syncRolesFromSheet.
 *
 * Dodatkowo, dla KAŻDEGO wiersza (niezależnie od tego, czy users_active już istnieje),
 * mirroruje rolę/status/rok szkoleniówki do members_roster/{email} — jedyne miejsce
 * po którym registerUserHandler.ts sprawdza uprawnienie do samodzielnej deklaracji
 * "jestem kursantem" PRZED pierwszym zalogowaniem. Zastępuje dawną kolekcję
 * kurs_uczestnicy (arkusz "Szkoleniówka", wygaszony — patrz Audyty/17.08_*).
 */

type Payload = {
  dry?: boolean;
  requestedBy?: string;
  /** Potwierdzone cofnięcia składek (tokeny z details.confirmDuesRollback poprzedniego wywołania). */
  confirmDuesRollback?: string[];
};

export type DuesRollback = {memberId: string; name: string; from: string; to: string; token: string};

/**
 * Wiersze, w których data „Składki" cofa się względem bazy (wcześniejsza) albo znika (pusta),
 * gdy w bazie jest wpis. Token = memberId|z|na — potwierdzenie dotyczy dokładnie tej zmiany.
 */
export function findDuesRollbacks(
  rows: Array<{memberId: string; name: string; skladki: string}>,
  accountsByMemberId: Map<string, any>
): DuesRollback[] {
  const out: DuesRollback[] = [];
  for (const r of rows) {
    if (!r.memberId) continue;
    const u = accountsByMemberId.get(r.memberId);
    const from = contributionsIso(u?.admin?.contributions);
    if (!from) continue;
    const to = contributionsIso(r.skladki);
    if (to && to >= from) continue;
    out.push({memberId: r.memberId, name: r.name, from, to, token: `${r.memberId}|${from}|${to}`});
  }
  return out;
}

/**
 * Kolumna „Składki” ma jeden format wyświetlania: data RRRR-MM-DD (decyzja 14.12.2026).
 * Sync czyta wartości sformatowane, więc inny format komórki (np. dd-mm-yyyy) albo tekst
 * zamiast daty jest widoczny tutaj jako inny wzorzec.
 */
export function isCanonicalDuesDate(raw: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(raw || "").trim());
}

export function duesFormatIssue(memberId: string, name: string, raw: string): string {
  return `#${memberId} ${name}: „Składki" = „${raw}" — inny format daty niż w kolumnie (wymagany RRRR-MM-DD, np. 2027-02-28). ` +
    "Zaznacz komórkę → Format → Liczba → Data niestandardowa → rrrr-mm-dd (albo skopiuj format z sąsiedniej komórki malarzem formatów)";
}

const normalizeHeader = normalizeSheetHeader;

function normalizeBoolish(v: any): boolean {
  if (typeof v === "boolean") return v;
  const s = normNullish(v).toLowerCase();
  if (!s) return false;
  if (s === "true" || s === "tak" || s === "yes" || s === "1") return true;
  return false;
}

/**
 * Tolerancyjne parsowanie liczby z komórki arkusza. Sheets API (`values.get` bez
 * `valueRenderOption`) zwraca domyślnie FORMATTED_VALUE — czyli DOKŁADNIE to, co
 * widać w komórce, nie surową liczbę. Komórka z formatowaniem walutowym (np. opłata
 * za kurs wpisana jako 2300 z formatem PLN) przychodzi więc jako string typu
 * "2 300,00 zł", nie "2300". Usuwamy wszystko poza cyframi/przecinkiem/kropką/minusem
 * (waluta, spacje tysięcy — zwykłe i twarde), a przecinek dziesiętny (notacja PL)
 * zamieniamy na kropkę.
 */
function toNumberOrNull(v: any): number | null {
  const raw = normNullish(v);
  if (!raw) return null;
  let s = raw.replace(/[^\d,.-]/g, "");
  if (!s) return null;
  if (s.includes(",") && s.includes(".")) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (s.includes(",")) {
    s = s.replace(",", ".");
  }
  const n = Number(s);
  return isFinite(n) ? n : null;
}

function normalizeDateString(v: any): string {
  const s = normNullish(v);
  if (!s) return "";
  // DD.MM.YYYY → YYYY-MM-DD (FORMATTED_VALUE z arkusza)
  const m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return s;
}

function mapRoleDisplayToKey(label: string): string {
  const s = normNullish(label).toLowerCase();
  if (s === "zarząd" || s === "zarzad") return "rola_zarzad";
  if (s === "kr") return "rola_kr";
  if (s === "członek" || s === "czlonek") return "rola_czlonek";
  if (s === "kandydat") return "rola_kandydat";
  if (s === "sympatyk") return "rola_sympatyk";
  if (s === "kursant") return "rola_kursant";
  return "";
}

function mapStatusDisplayToKey(label: string): string {
  const s = normNullish(label).toLowerCase();
  if (s === "aktywny") return "status_aktywny";
  if (s === "zawieszony") return "status_zawieszony";
  if (s === "skreślony" || s === "skreslony") return "status_skreslony";
  if (s === "oczekujący" || s === "oczekujacy") return "status_pending";
  return "";
}

function headerMap(headers: string[]): Record<string, string> {
  const m: Record<string, string> = {};
  for (const raw of headers) m[normalizeHeader(raw)] = raw;
  return m;
}

function getPath(obj: any, path: string): any {
  let cur = obj;
  for (const p of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}

function valuesEqual(next: any, current: any): boolean {
  if (typeof next === "boolean" || typeof current === "boolean") {
    return Boolean(next) === Boolean(current);
  }
  const a = next === null || next === undefined ? "" : String(next).trim();
  const b = current === null || current === undefined ? "" : String(current).trim();
  return a === b;
}

export const usersSyncFieldsFromSheetTask: ServiceTask<Payload> = {
  id: "users.syncFieldsFromSheet",
  description: "Sync pól profilu/admin z arkusza members → users_active (po memberId). Nie rusza roli/statusu; kolejkuje users.syncRolesFromSheet przy ich zmianie.",

  validate: (_payload) => {
    // no required fields
  },

  run: async (payload, ctx) => {
    const {firestore, logger} = ctx;
    const cfg = getServiceConfig();
    const dryRun = ctx.dryRun || Boolean(payload?.dry);
    const who = normNullish(payload?.requestedBy).toLowerCase();

    const spreadsheetId = cfg.sheets.membersSpreadsheetId;
    const tabName = cfg.sheets.membersTabName;

    logger.info("usersSyncFieldsFromSheet: start", {spreadsheetId, tabName, dryRun, who});

    const sheets = new GoogleSheetsProvider(cfg.workspace.delegatedSubject);
    const table = await sheets.readTableAsObjects({spreadsheetId, tabName});
    const hmap = headerMap(table.headers);

    const required = [
      "id", "ksywa", "imie", "nazwisko", "telefon", "e_mail", "data_urodzenia",
      "rok_szkoleniowki", "klucze_do_siedziby", "rola", "status",
      "blacha", "uwagi", "zgody_rodo", "skladki",
    ];
    // „Godzinki” NIE jest czytana (14.12.2026): saldo żyje w aplikacji, kolumna to tylko podgląd
    // zapisywany przez godzinki.syncFromSheet (modules/hours/members_sheet_balance.ts).
    // Kolumna wpisowego: „Wpisowe (mm.yyyy)” (od 02.11.2026; dawniej „wpisowe rok”) — po prefiksie nagłówka.
    const feeKey = Object.keys(hmap).find((k) => k.startsWith("wpisowe")) || "";
    const missing = [...required.filter((h) => !(h in hmap)), ...(feeKey ? [] : ["wpisowe_(mm.yyyy)"])];
    if (missing.length) {
      throw new Error(`Users sheet headers mismatch. Missing: ${JSON.stringify(missing)} Found: ${JSON.stringify(Object.keys(hmap))}`);
    }
    const g = (row: Record<string, string>, normKey: string): string => normNullish(row[hmap[normKey]] ?? "");

    // ── WYMUSZENIE KOMPLETU DANYCH: każdy kandydat musi mieć opiekuna stażu ──
    // Walidacja pre-flight (przed jakimkolwiek zapisem). Jeśli choć jeden kandydat
    // w arkuszu ma puste pole „opiekun stażu" → sync PRZERWANY (zero zapisów),
    // z czytelną listą braków. Cel: zmusić zarząd do uzupełnienia kompletu informacji.
    // Działa tylko gdy kolumna „opiekun stażu" istnieje (po jej dodaniu przez zarząd);
    // jej brak nie blokuje pozostałych synców.
    if ("opiekun_stazu" in hmap) {
      const missingMentor: string[] = [];
      for (const row of table.rows) {
        if (mapRoleDisplayToKey(g(row, "rola")) !== "rola_kandydat") continue;
        const memberIdRaw = g(row, "id");
        if (!memberIdRaw) continue; // wiersz bez ID — pomijany też w głównej pętli
        if (g(row, "opiekun_stazu")) continue; // ma opiekuna — ok
        const name = g(row, "ksywa") ||
          `${g(row, "imie")} ${g(row, "nazwisko")}`.trim() ||
          g(row, "e_mail") || "(bez nazwy)";
        missingMentor.push(`#${memberIdRaw} ${name}`);
      }

      if (missingMentor.length) {
        const MAX_LIST = 20;
        const shown = missingMentor.slice(0, MAX_LIST);
        const extra = missingMentor.length - shown.length;
        const lines = shown.map((s) => `• ${s}`).join("\n") +
          (extra > 0 ? `\n• …i ${extra} więcej` : "");
        const message =
          "Synchronizacja przerwana — uzupełnij kolumnę „opiekun stażu\".\n" +
          `Kandydaci bez opiekuna stażu (${missingMentor.length}):\n${lines}\n` +
          "Wpisz opiekuna stażu dla każdego kandydata i ponów synchronizację.";
        logger.error("usersSyncFieldsFromSheet: ABORT — kandydaci bez opiekuna stażu", {count: missingMentor.length});
        return {
          ok: false,
          message,
          details: {validationError: true, missingMentorCount: missingMentor.length, missingMentor},
        };
      }
    }

    // ── WYMUSZENIE KOMPLETU DANYCH KURSANTA: rok szkoleniówki, PESEL, waga, wzrost,
    // opłata za kurs muszą być wypełnione i poprawne dla KAŻDEGO wiersza z rolą
    // "Kursant". Walidacja pre-flight (przed jakimkolwiek zapisem) — sync PRZERWANY
    // (zero zapisów), jeśli choć jeden kursant ma brakujące/błędne dane, z czytelną
    // listą KTÓRE kolumny są błędne dla KTÓREJ osoby. Kolumny pesel/waga/wzrost/
    // oplata_za_kurs są sprawdzane TYLKO gdy istnieją w arkuszu (opcjonalne, wzorem
    // „opiekun stażu" powyżej); rok_szkoleniowki jest zawsze wymagana kolumna
    // (patrz `required` powyżej), więc sprawdzamy tu tylko czy WARTOŚĆ w komórce jest
    // poprawna dla kursanta.
    {
      const kursantIssues: string[] = [];
      for (const row of table.rows) {
        if (mapRoleDisplayToKey(g(row, "rola")) !== "rola_kursant") continue;
        const memberIdRaw = g(row, "id");
        if (!memberIdRaw) continue; // wiersz bez ID — pomijany też w głównej pętli

        const problems: string[] = [];

        if (parseSchoolYear(g(row, "rok_szkoleniowki")) === null) {
          problems.push("rok szkoleniówki (puste albo nie da się rozpoznać roku)");
        }

        // Kursant bez PESEL (obcokrajowiec): wystarczy numer w kolumnie „Dokument tożsamości”.
        const hasDokument = "dokument_tozsamosci" in hmap && g(row, "dokument_tozsamosci") !== "";
        if ("pesel" in hmap && !(g(row, "pesel") === "" && hasDokument)) {
          const pesel = g(row, "pesel");
          if (!/^\d{11}$/.test(pesel)) {
            problems.push(
              pesel ?
                "PESEL (musi mieć dokładnie 11 cyfr — sprawdź, czy komórka nie jest sformatowana jako liczba, bo traci wiodące zero)" :
                "PESEL (puste — przy braku PESEL wpisz numer w kolumnie „Dokument tożsamości”)"
            );
          }
        }

        if ("waga" in hmap) {
          const waga = toNumberOrNull(g(row, "waga"));
          if (waga === null || waga < KURSANT_LIMITS.wagaMin || waga > KURSANT_LIMITS.wagaMax) {
            problems.push("waga (puste albo poza zakresem 30–250 kg)");
          }
        }

        if ("wzrost" in hmap) {
          const wzrost = toNumberOrNull(g(row, "wzrost"));
          if (wzrost === null || wzrost < KURSANT_LIMITS.wzrostMin || wzrost > KURSANT_LIMITS.wzrostMax) {
            problems.push("wzrost (puste albo poza zakresem 100–230 cm)");
          }
        }

        if ("oplata_za_kurs" in hmap) {
          const oplata = toNumberOrNull(g(row, "oplata_za_kurs"));
          if (oplata === null || oplata <= 0) {
            problems.push("opłata za kurs (puste albo niedodatnie)");
          }
        }

        if (problems.length) {
          const name = g(row, "ksywa") ||
            `${g(row, "imie")} ${g(row, "nazwisko")}`.trim() ||
            g(row, "e_mail") || "(bez nazwy)";
          kursantIssues.push(`#${memberIdRaw} ${name}: ${problems.join("; ")}`);
        }
      }

      if (kursantIssues.length) {
        const MAX_LIST = 20;
        const shown = kursantIssues.slice(0, MAX_LIST);
        const extra = kursantIssues.length - shown.length;
        const lines = shown.map((s) => `• ${s}`).join("\n") +
          (extra > 0 ? `\n• …i ${extra} więcej` : "");
        const message =
          "Synchronizacja przerwana — kursanci z brakującymi lub błędnymi danymi.\n" +
          `Wiersze z problemami (${kursantIssues.length}):\n${lines}\n` +
          "Popraw wskazane kolumny dla każdej osoby i ponów synchronizację.";
        logger.error("usersSyncFieldsFromSheet: ABORT — kursanci z niekompletnymi/błędnymi danymi", {count: kursantIssues.length});
        return {
          ok: false,
          message,
          details: {validationError: true, kursantIssuesCount: kursantIssues.length, kursantIssues},
        };
      }
    }

    // ── SKŁADKI I ID (decyzja 01.11.2026): arkusz jest jedynym źródłem „składki opłacone do",
    // więc każdy członek musi mieć ID (po nim łączymy wiersz z kontem), data musi być czytelna
    // dla aplikacji, a każde konto członka musi mieć swój wiersz. Inaczej sync PRZERWANY, zero zapisów.
    {
      const issues: string[] = [];
      // Data „Składki" musi być końcem semestru z SETUP (decyzja 02.11.2026) — inna wartość to błąd wpisu.
      const {semesterEnds} = await getAppVars(firestore);
      if (semesterEnds.length === 0) {
        issues.push("SETUP (Vars_MEMBERS): brak semestr_1_stop / semestr_2_stop w formacie mm-dd — nie da się sprawdzić dat składek");
      }
      const sheetEmailsWithId = new Set<string>();
      for (const row of table.rows) {
        const roleKey = mapRoleDisplayToKey(g(row, "rola"));
        const memberIdRaw = g(row, "id");
        const name = g(row, "ksywa") || `${g(row, "imie")} ${g(row, "nazwisko")}`.trim() || g(row, "e_mail") || "(bez nazwy)";
        if (!memberIdRaw) {
          if (MEMBER_ROLE_KEYS.includes(roleKey)) issues.push(`${name} (${g(row, "rola")}): brak ID w arkuszu`);
          continue;
        }
        if (g(row, "e_mail")) sheetEmailsWithId.add(g(row, "e_mail").toLowerCase());
        const skladki = g(row, "skladki");
        const wpisowe = g(row, feeKey);
        if (wpisowe && !parseEntryFeeMonth(wpisowe)) {
          issues.push(`#${memberIdRaw} ${name}: „Wpisowe" = „${wpisowe}" — wpisz miesiąc wpłaty jako MM.RRRR (np. 08.2026)`);
        }
        if (skladki && !parseContributionsPaidUntil(skladki)) {
          issues.push(`#${memberIdRaw} ${name}: „Składki" = „${skladki}" — wpisz istniejącą datę jako RRRR-MM-DD (np. 2027-02-28)`);
        } else if (skladki && !isCanonicalDuesDate(skladki)) {
          issues.push(duesFormatIssue(memberIdRaw, name, skladki));
        } else if (skladki && semesterEnds.length && !isSemesterEndDate(skladki, semesterEnds)) {
          issues.push(`#${memberIdRaw} ${name}: „Składki" = „${skladki}" — to nie jest koniec semestru z SETUP (${semesterEnds.join(" / ")})`);
        }
      }
      // Konta członków w aplikacji bez ID: łączymy je z wierszem po e-mailu (główna pętla) —
      // jeśli e-maila nie ma w arkuszu, nie da się zaktualizować ich składek.
      const orphanSnap = await firestore.collection("users_active").where("role_key", "in", MEMBER_ROLE_KEYS).get();
      for (const d of orphanSnap.docs) {
        const u = d.data() as any;
        if (u?.memberId) continue;
        // Niedokończona rejestracja nie blokuje syncu — obsługuje ją users.incompleteRegistration
        // (przypomnienie i usunięcie konta). Blokuje tylko konto z dokończoną rejestracją bez wiersza.
        if (!isProfileComplete(u?.profile)) continue;
        const email = String(u?.email || "").toLowerCase();
        if (email && sheetEmailsWithId.has(email)) continue;
        if (await isTestAccount(firestore, email)) continue;
        const who = `${u?.profile?.firstName || ""} ${u?.profile?.lastName || ""}`.trim() || u?.displayName || "(bez nazwy)";
        issues.push(`${who} <${email || "brak e-maila"}>: konto członka w aplikacji bez ID — wpisz ten e-mail w jego wierszu arkusza (kolumna E-mail)`);
      }
      if (issues.length) {
        const MAX_LIST = 25;
        const shown = issues.slice(0, MAX_LIST).map((s) => `• ${s}`).join("\n") +
          (issues.length > MAX_LIST ? `\n• …i ${issues.length - MAX_LIST} więcej` : "");
        const message =
          "Synchronizacja przerwana — dane członków niekompletne (ID / składki).\n" +
          `Do poprawienia w arkuszu (${issues.length}):\n${shown}\n` +
          "Popraw wskazane wiersze i ponów synchronizację.";
        logger.error("usersSyncFieldsFromSheet: ABORT — ID/składki", {count: issues.length, issues});
        return {ok: false, message, details: {validationError: true, duesIssuesCount: issues.length, duesIssues: issues}};
      }
    }

    // ── COFNIĘCIE SKŁADEK (decyzja 02.11.2026): data „Składki" wcześniejsza niż w bazie albo
    // usunięta, gdy w bazie jest wpis — może być celowa, ale nie musi. Sync PRZERWANY bez zapisów,
    // dopóki osoba uruchamiająca sync nie potwierdzi dokładnie tych zmian (confirmDuesRollback).
    // Sync nocny nie potwierdza, więc czeka na decyzję człowieka.
    {
      const byMemberId = new Map<string, any>();
      for (const d of (await firestore.collection("users_active").get()).docs) {
        const u = d.data() as any;
        if (u?.memberId != null) byMemberId.set(String(u.memberId), u);
      }
      const rollbacks = findDuesRollbacks(
        table.rows.map((row) => ({
          memberId: g(row, "id"),
          name: g(row, "ksywa") || `${g(row, "imie")} ${g(row, "nazwisko")}`.trim() || g(row, "e_mail") || "(bez nazwy)",
          skladki: g(row, "skladki"),
        })),
        byMemberId
      );
      const confirmed = new Set((Array.isArray(payload?.confirmDuesRollback) ? payload.confirmDuesRollback : []).map(String));
      const unconfirmed = rollbacks.filter((r) => !confirmed.has(r.token));
      if (unconfirmed.length) {
        const MAX_LIST = 25;
        const shown = rollbacks.slice(0, MAX_LIST).map((r) =>
          `• #${r.memberId} ${r.name}: ${r.from} → ${r.to || "(puste)"}`).join("\n") +
          (rollbacks.length > MAX_LIST ? `\n• …i ${rollbacks.length - MAX_LIST} więcej` : "");
        const message =
          "Uwaga — synchronizacja cofnie albo usunie datę opłaconych składek.\n" +
          `Zmiany (${rollbacks.length}):\n${shown}\n` +
          "Jeśli to celowe (np. korekta błędnego wpisu), potwierdź. Jeśli nie — popraw arkusz i ponów synchronizację.";
        logger.warn("usersSyncFieldsFromSheet: STOP — cofnięcie składek wymaga potwierdzenia", {count: rollbacks.length, rollbacks});
        return {
          ok: false,
          message,
          details: {validationError: true, needsConfirmation: true, duesRollbacks: rollbacks, confirmDuesRollback: rollbacks.map((r) => r.token)},
        };
      }
      if (rollbacks.length) {
        logger.warn("usersSyncFieldsFromSheet: cofnięcie składek potwierdzone", {who, rollbacks});
      }
    }

    // ── WYMUSZENIE UNIKALNOŚCI E-MAILA (incydent 30.10.2026, patrz member_email_conflicts.ts):
    // ten sam adres w dwóch wierszach albo adres należący w aplikacji do konta innego
    // członka → sync PRZERWANY, zero zapisów.
    {
      const sheetRows = table.rows
        .filter((row) => g(row, "id"))
        .map((row) => ({
          memberId: g(row, "id"),
          email: g(row, "e_mail"),
          name: `${g(row, "imie")} ${g(row, "nazwisko")}`.trim() || g(row, "ksywa"),
        }));
      const accountsSnap = await firestore.collection("users_active").get();
      const accounts = accountsSnap.docs.map((d) => {
        const u = d.data() as any;
        return {
          memberId: u?.memberId != null ? String(u.memberId) : null,
          email: String(u?.email || ""),
          name: `${u?.profile?.firstName || ""} ${u?.profile?.lastName || ""}`.trim(),
        };
      });
      const conflicts = findMemberEmailConflicts(sheetRows, accounts);
      if (conflicts.length) {
        logger.error("usersSyncFieldsFromSheet: ABORT — konflikt adresów e-mail", {count: conflicts.length, conflicts});
        return {ok: false, message: emailConflictMessage(conflicts), details: {validationError: true, emailConflicts: conflicts}};
      }
    }

    // ── WYMUSZENIE UNIKALNOŚCI KSYWY: sync przerywany, jeśli arkusz zawiera dwie
    // osoby z tą samą ksywą (porównanie case-insensitive). Spójne z walidacją
    // unikalności przy rejestracji w aplikacji (patrz registerUserHandler.ts,
    // profile.nicknameLower). Puste ksywy są pomijane — pole jest opcjonalne.
    {
      const byNicknameLower = new Map<string, string[]>();
      for (const row of table.rows) {
        const memberIdRaw = g(row, "id");
        if (!memberIdRaw) continue;
        const nicknameRaw = g(row, "ksywa");
        if (!nicknameRaw) continue;
        const nicknameLower = nicknameRaw.toLowerCase();
        const list = byNicknameLower.get(nicknameLower) || [];
        list.push(`#${memberIdRaw} ${nicknameRaw}`);
        byNicknameLower.set(nicknameLower, list);
      }

      const duplicates = [...byNicknameLower.entries()].filter(([, list]) => list.length > 1);
      if (duplicates.length) {
        const MAX_LIST = 20;
        const shown = duplicates.slice(0, MAX_LIST);
        const extra = duplicates.length - shown.length;
        const lines = shown.map(([, list]) => `• ${list.join(" ↔ ")}`).join("\n") +
          (extra > 0 ? `\n• …i ${extra} więcej` : "");
        const message =
          "Synchronizacja przerwana — w arkuszu są duplikaty ksywy.\n" +
          `Zduplikowane ksywy (${duplicates.length}):\n${lines}\n` +
          "Popraw ksywy tak, aby każda była unikalna, i ponów synchronizację.";
        logger.error("usersSyncFieldsFromSheet: ABORT — zduplikowane ksywy w arkuszu", {duplicateCount: duplicates.length});
        return {
          ok: false,
          message,
          details: {
            validationError: true,
            duplicateNicknameCount: duplicates.length,
            duplicateNicknames: duplicates.map(([nicknameLower, list]) => ({nicknameLower, rows: list})),
          },
        };
      }
    }

    let found = 0;
    let patched = 0;
    let unchanged = 0;
    let notFound = 0;
    let skipped = 0;
    let roleStatusChanged = 0;
    let rosterUpserted = 0;
    let linkedByEmail = 0;
    const now = new Date().toISOString();
    const registry: Array<{id: string; d: Partial<BlachaDoc>}> =
      (await firestore.collection(BLACHY_COLLECTION).get()).docs.map((d) => ({id: d.id, d: d.data() as Partial<BlachaDoc>}));
    const blachyAdded: string[] = [];

    for (const row of table.rows) {
      const memberIdRaw = g(row, "id");
      if (!memberIdRaw) {
        skipped++;
        continue;
      }
      const memberId = Number(memberIdRaw);
      if (!isFinite(memberId)) {
        logger.warn("usersSyncFieldsFromSheet: invalid memberId — skip", {memberIdRaw});
        skipped++;
        continue;
      }

      const roleKey = mapRoleDisplayToKey(g(row, "rola"));
      const statusKey = mapStatusDisplayToKey(g(row, "status"));
      if (!roleKey || !statusKey) {
        logger.warn("usersSyncFieldsFromSheet: unknown role/status — skip row", {memberId, rola: g(row, "rola"), status: g(row, "status")});
        skipped++;
        continue;
      }

      const rowEmail = g(row, "e_mail").toLowerCase();

      // Rejestr Blach: kolumna „blacha" DOPISUJE osobę do rejestru (niezależnie od tego, czy ma konto).
      // Nigdy nie usuwa ani nie zmienia istniejącego wpisu — blacha jest trwała (regulamin § 1 pkt 5),
      // a pusta komórka nie może jej skasować (błąd z 11.08: admin.badge nadpisywane pustką).
      // Blachy do ARCHIWUM_DO_ROKU (i bez roku) są wyłącznie w archiwum klubowym — arkusz ich nie dopisuje.
      const blacha = parseBlacha(g(row, "blacha"));
      if (blacha.has && blacha.rok != null && blacha.rok > ARCHIWUM_DO_ROKU) {
        const who = {email: rowEmail, memberId, imie: g(row, "imie"), nazwisko: g(row, "nazwisko")};
        if (!findInRegistry(registry, who)) {
          const id = `m_${memberId}`;
          const doc = {
            imie: who.imie, nazwisko: who.nazwisko, ksywa: g(row, "ksywa"), rok: blacha.rok, nr: null,
            honorowa: false, data: null, miejsce: "", okazja: "",
            uzasadnienie: "", klub: "", zalozycielska: "", sp: false, email: rowEmail, memberId,
            zrodlo: "arkusz_czlonkow" as const,
          };
          if (!dryRun) {
            await firestore.collection(BLACHY_COLLECTION).doc(id).set({
              ...doc, createdAt: now, updatedAt: now, updatedBy: who.email ? `sheet:${who.email}` : "sheet",
            });
          }
          registry.push({id, d: doc});
          blachyAdded.push(`${who.imie} ${who.nazwisko}`.trim());
        }
      }

      // Mirror KAŻDEGO wiersza (niezależnie od tego, czy users_active już istnieje) do
      // members_roster/{email} — jedyne źródło, po którym registerUserHandler.ts sprawdza
      // uprawnienie do samodzielnej deklaracji "jestem kursantem" PRZED pierwszym
      // zalogowaniem (gdy users_active jeszcze nie istnieje, więc dopasowanie po memberId
      // poniżej by tego wiersza nie objęło). Zastępuje dawną kolekcję kurs_uczestnicy.
      if (rowEmail && !dryRun) {
        await firestore.collection("members_roster").doc(rowEmail).set({
          email: rowEmail,
          rola: roleKey,
          status: statusKey,
          rokSzkoleniowki: parseSchoolYear(g(row, "rok_szkoleniowki")),
          memberId,
          updatedAt: now,
        });
        rosterUpserted++;
      }

      const sheetUser = {
        email: rowEmail,
        profile: {
          nickname: g(row, "ksywa"),
          firstName: g(row, "imie"),
          lastName: g(row, "nazwisko"),
          phone: g(row, "telefon"),
          dateOfBirth: normalizeDateString(g(row, "data_urodzenia")),
          consentRodo: normalizeBoolish(g(row, "zgody_rodo")),
        },
        admin: {
          schoolYear: g(row, "rok_szkoleniowki"),
          entryFee: g(row, feeKey),
          hasClubKeys: normalizeBoolish(g(row, "klucze_do_siedziby")),
          notes: g(row, "uwagi"),
          contributions: g(row, "skladki"),
        },
      };

      let snap = await firestore.collection("users_active").where("memberId", "==", memberId).limit(1).get();
      if (snap.empty && rowEmail) {
        // Konto członka bez ID (np. z bilansu otwarcia, bez uzupełnionego profilu) — łączymy po e-mailu.
        const byEmail = await firestore.collection("users_active").where("email", "==", rowEmail).limit(1).get();
        if (!byEmail.empty && !(byEmail.docs[0].data() as any)?.memberId) {
          if (!dryRun) await byEmail.docs[0].ref.update({memberId, updatedAt: admin.firestore.FieldValue.serverTimestamp()});
          logger.info("usersSyncFieldsFromSheet: linked account to memberId by email", {memberId});
          linkedByEmail++;
          snap = byEmail;
        }
      }
      if (snap.empty) {
        notFound++;
        continue;
      }
      found++;
      const doc = snap.docs[0];
      const data = doc.data() as any;

      // Diff pól (bez role_key/status_key)
      const candidates: Array<[string, any]> = [
        ["email", sheetUser.email],
        ["profile.nickname", sheetUser.profile.nickname],
        ["profile.firstName", sheetUser.profile.firstName],
        ["profile.lastName", sheetUser.profile.lastName],
        ["profile.phone", sheetUser.profile.phone],
        ["profile.dateOfBirth", sheetUser.profile.dateOfBirth],
        ["profile.consentRodo", sheetUser.profile.consentRodo],
        ["admin.schoolYear", sheetUser.admin.schoolYear],
        ["admin.entryFee", sheetUser.admin.entryFee],
        ["admin.hasClubKeys", sheetUser.admin.hasClubKeys],
        ["admin.notes", sheetUser.admin.notes],
        ["admin.contributions", sheetUser.admin.contributions],
      ];

      // Opiekun stażu — OPCJONALNA kolumna „opiekun stażu" (nagłówek znormalizowany
      // „opiekun_stazu"). Patchujemy admin.mentor TYLKO gdy kolumna istnieje w arkuszu;
      // jej brak nie może nadpisać istniejącej wartości pustym stringiem.
      if ("opiekun_stazu" in hmap) {
        candidates.push(["admin.mentor", g(row, "opiekun_stazu")]);
      }

      // Dostęp akademik — OPCJONALNA kolumna (moduł Klub, klucze). Wzorem „opiekun stażu":
      // patchujemy TYLKO gdy kolumna istnieje w arkuszu; jej brak nie może nadpisać wartości.
      if ("dostep_akademik" in hmap) {
        candidates.push(["admin.hasAkademikAccess", normalizeBoolish(g(row, "dostep_akademik"))]);
      }

      // Instruktor basenowy — OPCJONALNA kolumna „Instruktor (basen)" (moduł Basen; do 30.10.2026 „Instruktor (kadra)").
      // Wzorem „opiekun stażu": patchujemy TYLKO gdy kolumna istnieje w arkuszu.
      if ("instruktor_basen" in hmap) {
        candidates.push(["admin.basenInstructor", normalizeBoolish(g(row, "instruktor_basen"))]);
      }

      // Dane kursowe (PESEL/waga/wzrost/opłata) — OPCJONALNE kolumny przejęte z dawnego
      // arkusza "Szkoleniówka" (kolekcja kurs_uczestnicy, wygaszona). Wzorem powyższych:
      // patchujemy TYLKO gdy kolumna istnieje w arkuszu.
      if ("pesel" in hmap) {
        candidates.push(["admin.pesel", g(row, "pesel")]);
      }
      if ("waga" in hmap) {
        candidates.push(["admin.weight", toNumberOrNull(g(row, "waga"))]);
      }
      if ("wzrost" in hmap) {
        candidates.push(["admin.height", toNumberOrNull(g(row, "wzrost"))]);
      }
      if ("oplata_za_kurs" in hmap) {
        candidates.push(["admin.courseFee", toNumberOrNull(g(row, "oplata_za_kurs"))]);
      }

      const patch: Record<string, any> = {};
      for (const [path, nextVal] of candidates) {
        if (!valuesEqual(nextVal, getPath(data, path))) {
          patch[path] = nextVal;
        }
      }

      // Miesiąc wpłaty wpisowego wprost z kolumny „Wpisowe (mm.yyyy)” (walidacja wyżej) → "YYYY-MM".
      const feeMonth = parseEntryFeeMonth(sheetUser.admin.entryFee);
      if (!valuesEqual(feeMonth, getPath(data, "admin.entryFeePaidAt"))) patch["admin.entryFeePaidAt"] = feeMonth;
      // Dawne pole (sam rok, do 02.11.2026) — zastąpione przez admin.entryFee.
      if (getPath(data, "admin.entryFeeYear") !== undefined) patch["admin.entryFeeYear"] = admin.firestore.FieldValue.delete();

      // Wykryj zmianę roli/statusu (faktyczny sync robi users.syncRolesFromSheet)
      const roleChanged = roleKey !== normNullish(data?.role_key);
      const statusChanged = statusKey !== normNullish(data?.status_key);
      if (roleChanged || statusChanged) roleStatusChanged++;

      const changedPaths = Object.keys(patch);
      if (!changedPaths.length) {
        unchanged++;
        continue;
      }

      if (dryRun) {
        logger.info("usersSyncFieldsFromSheet: [DRY RUN] would patch", {memberId, changedPaths});
        patched++;
        continue;
      }

      patch.updatedAt = now;
      patch.updatedBy = who;
      await doc.ref.update(patch);
      patched++;
      logger.info("usersSyncFieldsFromSheet: patched", {memberId, changedPaths});

      // Zmiana „Dostęp akademik" (nadanie lub cofnięcie) → e-mail do użytkownika.
      // Kolejkowane (service_jobs), nie wysyłane inline — błąd wysyłki nie może
      // przerwać ani spowolnić reszty synchronizacji członków.
      if ("admin.hasAkademikAccess" in patch) {
        const granted = Boolean(patch["admin.hasAkademikAccess"]);
        const name = sheetUser.profile.nickname ||
          [sheetUser.profile.firstName, sheetUser.profile.lastName].filter(Boolean).join(" ").trim();
        const targetEmail = sheetUser.email || normNullish(data?.email);
        if (targetEmail) {
          const jobRef = firestore.collection("service_jobs").doc();
          await jobRef.set({
            id: jobRef.id,
            taskId: "users.notifyAkademikAccessChanged",
            payload: {uid: doc.id, email: targetEmail, name, granted},
            status: "queued",
            attempts: 0,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
          logger.info("usersSyncFieldsFromSheet: enqueued akademik access notify", {memberId, granted});
        }
      }
    }

    // Zmiana roli/statusu → wyzwól sync ról (rekonsyliacja grup itd.)
    if (roleStatusChanged > 0 && !dryRun) {
      const jobId = `users-role-sync:${Date.now()}`;
      await firestore.collection("service_jobs").doc(jobId).set({
        id: jobId,
        taskId: "users.syncRolesFromSheet",
        payload: {},
        status: "queued",
        attempts: 0,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      logger.info("usersSyncFieldsFromSheet: enqueued users.syncRolesFromSheet", {roleStatusChanged});
    }

    const details = {found, patched, unchanged, notFound, skipped, roleStatusChanged, rosterUpserted, linkedByEmail, blachyAdded, dryRun};
    logger.info("usersSyncFieldsFromSheet: done", details);

    return {
      ok: true,
      message: `Users fields synced: found=${found}, patched=${patched}, unchanged=${unchanged}, notFound=${notFound}, skipped=${skipped}, roleStatusChanged=${roleStatusChanged}, rosterUpserted=${rosterUpserted}, blachyAdded=${blachyAdded.length}`,
      details,
    };
  },
};
