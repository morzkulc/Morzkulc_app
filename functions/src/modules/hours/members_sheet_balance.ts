import {GoogleSheetsProvider} from "../../service/providers/googleSheetsProvider";
import {normalizeSheetHeader} from "../kurs/kurs_zgloszenia";
import {computeBalance, GodzinkiRecord} from "./godzinki_service";

/**
 * Kolumna „Godzinki — saldo z aplikacji (nie edytować)” w arkuszu członków (decyzja 14.12.2026).
 *
 * Godzinki żyją wyłącznie w aplikacji (godzinki_ledger) — arkusz członków tylko WYŚWIETLA
 * bieżące saldo (computeBalance, to samo co /api/godzinki i panel Zarządu). Zapis jednokierunkowy
 * aplikacja → arkusz; sync członków tej kolumny nie czyta. Kolumna rozpoznawana po prefiksie
 * nagłówka „godzinki”.
 */
export const MEMBERS_BALANCE_HEADER = "Godzinki — saldo z aplikacji (nie edytować)";

const LEDGER = "godzinki_ledger";

export function formatBalance(v: number): string {
  const r = Math.round(v * 10) / 10;
  return String(Object.is(r, -0) ? 0 : r);
}

/** Saldo per memberId (konta bez memberId i uid hist_* pominięte). */
export async function balancesByMemberId(db: FirebaseFirestore.Firestore, now: Date = new Date()): Promise<Map<string, number>> {
  const byUid = new Map<string, GodzinkiRecord[]>();
  for (const doc of (await db.collection(LEDGER).get()).docs) {
    const r = doc.data() as GodzinkiRecord;
    const uid = String((r as any)?.uid || "");
    if (!uid || uid.startsWith("hist_")) continue;
    const arr = byUid.get(uid) || [];
    arr.push({...r, id: doc.id} as GodzinkiRecord);
    byUid.set(uid, arr);
  }
  const out = new Map<string, number>();
  for (const d of (await db.collection("users_active").get()).docs) {
    const u = d.data() as any;
    if (u?.memberId == null || String(u.memberId).trim() === "") continue;
    out.set(String(u.memberId), computeBalance(byUid.get(d.id) || [], now));
  }
  return out;
}

export type BalanceCell = {row: number; value: string};

/**
 * Komórki do zapisu: wiersz z ID konta → saldo; wiersz bez konta → puste.
 * Pomija komórki, w których jest już ta sama wartość.
 */
export function buildBalanceCells(
  rows: Array<Record<string, string>>,
  idHeader: string,
  balanceHeader: string,
  balances: Map<string, number>
): BalanceCell[] {
  const cells: BalanceCell[] = [];
  for (const row of rows) {
    const rowNumber = Number(row._rowNumber);
    if (!rowNumber) continue;
    const id = String(row[idHeader] || "").trim();
    const want = id && balances.has(id) ? formatBalance(balances.get(id) as number) : "";
    const have = String(row[balanceHeader] || "").trim().replace(",", ".");
    if (have === want) continue;
    cells.push({row: rowNumber, value: want});
  }
  return cells;
}

export type MembersBalanceResult = {ok: boolean; written: number; message: string};

/** Odświeża kolumnę salda w arkuszu członków. Nie rzuca — błąd zwraca w wyniku. */
export async function writeHoursBalanceToMembersSheet(
  db: FirebaseFirestore.Firestore,
  sheets: GoogleSheetsProvider,
  sheetCfg: {spreadsheetId: string; tabName: string},
  dryRun: boolean
): Promise<MembersBalanceResult> {
  try {
    const table = await sheets.readTableAsObjects(sheetCfg);
    const idHeader = table.headers.find((h) => normalizeSheetHeader(h) === "id") || "";
    const balanceHeader = table.headers.find((h) => normalizeSheetHeader(h).startsWith("godzinki")) || "";
    if (!idHeader || !balanceHeader) {
      return {ok: false, written: 0, message: `Arkusz członków: brak kolumny ID albo „${MEMBERS_BALANCE_HEADER}” — saldo nie odświeżone.`};
    }
    const cells = buildBalanceCells(table.rows, idHeader, balanceHeader, await balancesByMemberId(db));
    if (!dryRun && cells.length) {
      await sheets.writeColumnCells(sheetCfg, balanceHeader, cells.map((c) => ({row: c.row, value: c.value === "" ? "" : Number(c.value)})), "RAW");
    }
    return {ok: true, written: cells.length, message: `Saldo w arkuszu członków odświeżone: ${cells.length} ${dryRun ? "(podgląd)" : "zmienionych"} komórek.`};
  } catch (e: any) {
    return {ok: false, written: 0, message: `Arkusz członków: nie udało się odświeżyć salda — ${e?.message || e}`};
  }
}
