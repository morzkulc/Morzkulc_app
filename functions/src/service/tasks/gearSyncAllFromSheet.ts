import * as admin from "firebase-admin";
import {ServiceTask} from "../types";
import {GoogleSheetsProvider} from "../providers/googleSheetsProvider";
import {getServiceConfig} from "../service_config";
import {normNullish} from "../../modules/shared/text_utils";
import {archiveGearPhotos, BucketLike} from "../../modules/equipment/shared/gear_photos_archive";

/**
 * Task: gear.syncAllFromSheet
 *
 * Port appscriptowego sync_kayaks.gs (9 kategorii sprzętu). Czyta zakładki arkusza sprzętu,
 * upsertuje do kolekcji gear_* (zachowując createdAt) i oznacza brakujące jako zezłomowane.
 * Walidacja: prywatne kajaki muszą mieć mail właściciela — inaczej cały sync jest blokowany
 * przed jakimkolwiek zapisem.
 */

type Payload = {
  dry?: boolean;
  limit?: number;
  requestedBy?: string;
};

type GearCategory = {
  key: string;
  label: string;
  collection: string;
  sheetTab: string;
  idHeader: string;
  /**
   * Zakładka sztuk TYMCZASOWO poza klubem (decyzja 07.12.2026, tylko kajaki: prywatne
   * zabrane do domu, basenowe po sezonie). Wiersz przenoszony tam zamiast kasowania:
   * dokument zostaje (isActive=false, outOfClub=true) — ukryty w aplikacji, bez opłat,
   * BEZ złomowania i archiwizacji zdjęć; historia i ID zostają. Powrót = przeniesienie
   * wiersza z powrotem. Skasowanie wiersza (z obu zakładek) = złom, jak dotąd.
   */
  outOfClubTab?: string;
};

export const KAYAKS_OUT_OF_CLUB_TAB = "kajaki poza klubem";

const GEAR_CATEGORIES: GearCategory[] = [
  {key: "kayaks", label: "Kajaki", collection: "gear_kayaks", sheetTab: "kajaki", idHeader: "ID", outOfClubTab: KAYAKS_OUT_OF_CLUB_TAB},
  {key: "paddles", label: "Wiosła", collection: "gear_paddles", sheetTab: "wiosła", idHeader: "ID"},
  {key: "lifejackets", label: "Kamizelki", collection: "gear_lifejackets", sheetTab: "kamizelki", idHeader: "ID"},
  {key: "helmets", label: "Kaski", collection: "gear_helmets", sheetTab: "kaski", idHeader: "ID"},
  {key: "throwbags", label: "Rzutki", collection: "gear_throwbags", sheetTab: "rzutki", idHeader: "ID"},
  {key: "sprayskirts", label: "Fartuchy", collection: "gear_sprayskirts", sheetTab: "fartuchy", idHeader: "ID"},
  {key: "flotationChambers", label: "Komory", collection: "gear_flotation_chambers", sheetTab: "komory", idHeader: "ID"},
  {key: "wetsuits", label: "Kurtki/Pianki", collection: "gear_wetsuits", sheetTab: "kurtki pianki", idHeader: "ID"},
  {key: "miscellaneous", label: "Inne różne", collection: "gear_miscellaneous", sheetTab: "inne różne", idHeader: "Id"},
];

const SCRAP_FIELD_NAME = "gearScrapped";
const SCRAP_AT_FIELD_NAME = "scrappedAt";

// Kategorie terenowe (górskie/nizinne/torowo-morskie) — jedna, spójna kolumna "Typ" w
// arkuszu, wspólna dla kamizelek i wioseł (dla wioseł to przemianowana dawna kolumna
// "Zdjęcie", która nigdzie nie była wykorzystywana w apce). Fartuchy miały ją do
// 17.10.2026 — kolumna usunięta z arkusza, pole czyszczone w syncu. Dopasowanie po
// fragmencie słowa (nie exact-match) — odporne na odmianę przez rodzaj (górski/górska/górskie).
// TABLICA nie pojedyncza wartość: wiosła mogą mieć wartość złożoną typu "Niziny / Góry"
// (sztuka nadaje się do obu terenów) — zwracamy WSZYSTKIE dopasowane kategorie, zawsze w
// tej samej kolejności (mountain, lowland, sea), niezależnie od kolejności słów w arkuszu.
export type TerrainCategory = "mountain" | "lowland" | "sea";

export function normalizeTerrainCategories(raw: any): TerrainCategory[] {
  const s = normNullish(raw).toLowerCase();
  if (!s) return [];
  const out: TerrainCategory[] = [];
  // Krótki rdzeń "gór"/"gor" (nie "górsk") — celowo odporne też na literówki typu
  // przestawienia liter w końcówce (w arkuszu znaleziono "Górksa" zamiast "Górska",
  // 07.09.2026), bez ryzyka kolizji: żadna z pozostałych dwóch kategorii nie
  // zawiera "g" w swojej nazwie ("nizinna", "torowo-morska").
  if (s.includes("gór") || s.includes("gor")) out.push("mountain");
  if (s.includes("nizin")) out.push("lowland");
  if (s.includes("morsk") || s.includes("torow")) out.push("sea");
  return out;
}

function parseBool(v: any): boolean | null {
  const s = normNullish(v).toLowerCase();
  if (!s) return null;
  if (["tak", "t", "yes", "y", "true", "1", "✓", "x"].includes(s)) return true;
  if (["nie", "n", "no", "false", "0"].includes(s)) return false;
  return null;
}

function parseNumber(v: any): number | null {
  const s = normNullish(v).replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isNaN(n) ? null : n;
}

// dd[.:/-]mm[.:/-]yyyy → Date (dane z Sheets API to stringi). Inaczej null.
// Akceptowany format daty w arkuszu — pokazywany w komunikatach walidacji.
const SHEET_DATE_FORMAT_HINT = "RRRR-MM-DD, np. 2026-06-10";

export function parseSheetDate(v: any): Date | null {
  const s = normNullish(v);
  if (!s) return null;
  let year: number; let month: number; let day: number;
  // ISO: rok 4-cyfrowy pierwszy (jednoznaczne) — np. 2026-06-10
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
  } else {
    // Format zastany: dzień-miesiąc-rok (np. 10.06.2026 / 10-06-2026)
    const m = s.match(/^(\d{1,2})[:./-](\d{1,2})[:./-](\d{4})$/);
    if (!m) return null;
    day = Number(m[1]); month = Number(m[2]); year = Number(m[3]);
  }
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
}

type Row = Record<string, string>;

/** Wartość komórki z traktowaniem placeholderów ("N/A", "-") jako pustej. */
function cleanCell(v: any): string {
  const s = normNullish(v);
  const low = s.toLowerCase();
  if (!s || low === "n/a" || low === "na" || s === "-") return "";
  return s;
}

function isRealRow(key: string, r: Row): boolean {
  switch (key) {
  case "kayaks":
    return Boolean(normNullish(r["Numer Kajaka"]) || normNullish(r["Producent"]) || normNullish(r["Model"]));
  case "paddles":
  case "lifejackets":
  case "helmets":
    return Boolean(normNullish(r["Numer"]) || normNullish(r["Producent"]) || normNullish(r["Model"]));
  case "throwbags":
    return Boolean(normNullish(r["Numer"]) || normNullish(r["Producent"]) || normNullish(r["Uwagi"]));
  case "sprayskirts":
    return Boolean(normNullish(r["Numer"]) || normNullish(r["Producent"]) || normNullish(r["Materiał"]));
  case "flotationChambers":
    return Boolean(normNullish(r["Numer"]) || normNullish(r["Producent"]));
  case "wetsuits":
    return Boolean(normNullish(r["typ"]) || normNullish(r["rozmiar"]));
  case "miscellaneous":
    return Boolean(normNullish(r["Nazwa"]));
  default:
    return false;
  }
}

function buildDoc(key: string, id: string, r: Row, now: any, sheetTab: string): Record<string, any> {
  const base = {
    isActive: true,
    gearScrapped: false,
    outOfClub: false,
    source: {sheetTab, syncedAt: now},
    updatedAt: now,
  };

  switch (key) {
  case "kayaks": {
    const isOperational = parseBool(r["Sprawny?"]);
    return {
      id: String(id),
      number: normNullish(r["Numer Kajaka"]),
      brand: normNullish(r["Producent"]),
      model: normNullish(r["Model"]),
      size: normNullish(r["Rozmiar"]),
      color: normNullish(r["Kolor"]),
      type: normNullish(r["Typ"]),
      liters: parseNumber(r["Litrów"]),
      weightRange: normNullish(r["Zakres wag"]),
      cockpit: normNullish(r["Kokpit"]),
      storedAt: normNullish(r["Składowany"]),
      isOperational,
      isHalfHalf: parseBool(r["Pół na pół?"]),
      isPrivate: parseBool(r["Prywatny?"]),
      isPrivateRentable: parseBool(r["Prywatny do wypożyczenia?"]),
      ownerContact: normNullish(r["kontakt do właściciela"]),
      privateSinceInClub: parseSheetDate(r["od kiedy w klubie (kajaki prywatne)"]),
      notes: normNullish(r["Uwagi"]),
      status: isOperational === false ? "repair" : "available",
      gearCategory: "kayaks",
      gearCategoryDisplay: "Kajaki",
      ...base,
    };
  }
  case "paddles":
    return {
      id: String(id),
      number: normNullish(r["Numer"]),
      brand: normNullish(r["Producent"]),
      model: normNullish(r["Model"]),
      color: normNullish(r["Kolor"]),
      type: normNullish(r["Rodzaj"]),
      terrainCategories: normalizeTerrainCategories(r["Typ"]),
      terrainCategory: admin.firestore.FieldValue.delete(), // sierota po starym (pojedynczym) polu, 07.09.2026
      lengthCm: parseNumber(r["Długość"]),
      featherAngle: normNullish(r["Kąt skrętu"]),
      isBreakdown: parseBool(r["Składane"]),
      isPoolAllowed: parseBool(r["Basen"]),
      notes: normNullish(r["Uwagi"]),
      status: "available",
      gearCategory: "paddles",
      gearCategoryDisplay: "Wiosła",
      ...base,
    };
  case "lifejackets":
    return {
      id: String(id),
      number: normNullish(r["Numer"]),
      brand: normNullish(r["Producent"]),
      model: normNullish(r["Model"]),
      color: normNullish(r["Kolor"]),
      buoyancy: normNullish(r["Wyporność"]),
      type: normNullish(r["Typ"]),
      terrainCategories: normalizeTerrainCategories(r["Typ"]),
      terrainCategory: admin.firestore.FieldValue.delete(), // sierota po starym (pojedynczym) polu, 07.09.2026
      size: normNullish(r["Rozmiar"]),
      isPoolAllowed: parseBool(r["Basen"]),
      notes: normNullish(r["Uwagi"]),
      status: "available",
      gearCategory: "lifejackets",
      gearCategoryDisplay: "Kamizelki",
      ...base,
    };
  case "helmets":
    return {
      id: String(id),
      number: normNullish(r["Numer"]),
      brand: normNullish(r["Producent"]),
      model: normNullish(r["Model"]),
      color: normNullish(r["Kolor"]),
      size: normNullish(r["Rozmiar"]),
      isPoolAllowed: parseBool(r["Basen"]),
      notes: normNullish(r["Uwagi"]),
      status: "available",
      gearCategory: "helmets",
      gearCategoryDisplay: "Kaski",
      ...base,
    };
  case "throwbags":
    return {
      id: String(id),
      number: normNullish(r["Numer"]),
      brand: normNullish(r["Producent"]),
      notes: normNullish(r["Uwagi"]),
      status: "available",
      gearCategory: "throwbags",
      gearCategoryDisplay: "Rzutki",
      ...base,
    };
  case "sprayskirts":
    return {
      id: String(id),
      number: normNullish(r["Numer"]),
      brand: normNullish(r["Producent"]),
      material: normNullish(r["Materiał"]),
      size: normNullish(r["Rozmiar"]),
      tunnelSize: normNullish(r["Rozmiar Komina"]),
      terrainCategories: admin.firestore.FieldValue.delete(), // kolumna "Typ" usunięta z arkusza fartuchów, 17.10.2026
      terrainCategory: admin.firestore.FieldValue.delete(), // sierota po starym (pojedynczym) polu, 07.09.2026
      isPoolAllowed: parseBool(r["Basen"]),
      isLowlandAllowed: parseBool(r["Niziny"]),
      notes: normNullish(r["Uwagi"]),
      status: "available",
      gearCategory: "sprayskirts",
      gearCategoryDisplay: "Fartuchy",
      ...base,
    };
  case "flotationChambers":
    return {
      id: String(id),
      number: normNullish(r["Numer"]),
      brand: normNullish(r["Producent"]),
      color: normNullish(r["Kolor"]),
      assignedToKayak: normNullish(r["Przypisana do kajaka"]),
      notes: normNullish(r["uwagi"]),
      status: "available",
      gearCategory: "flotationChambers",
      gearCategoryDisplay: "Komory",
      ...base,
    };
  case "wetsuits":
    return {
      id: String(id),
      type: normNullish(r["typ"]),
      size: normNullish(r["rozmiar"]),
      color: normNullish(r["kolor"]),
      notes: normNullish(r["uwagi"]),
      status: "available",
      gearCategory: "wetsuits",
      gearCategoryDisplay: "Kurtki/Pianki",
      ...base,
    };
  case "miscellaneous":
    return {
      id: String(id),
      name: normNullish(r["Nazwa"]),
      color: normNullish(r["Kolor"]),
      notes: normNullish(r["Uwagi"]),
      status: "available",
      gearCategory: "miscellaneous",
      gearCategoryDisplay: "Inne różne",
      ...base,
    };
  default:
    throw new Error(`Unsupported gear category: "${key}"`);
  }
}

type DuplicateIdEntry = {id: string; number: string; model: string; rowNumber: string};

export type DuplicateNumberEntry = {number: string; items: {id: string; model: string; rowNumber: string}[]};

type CatSummary = {
  key: string; label: string; processed: number; upserted: number;
  skippedNoId: number; skippedNotReal: number; scrapped: number;
  sheetRows: number; duplicateId: number; duplicates: DuplicateIdEntry[];
  duplicateNumber: number; duplicateNumbers: DuplicateNumberEntry[];
  newlyScrapped: number;
  outOfClub: number;
  photosArchived: {id: string; number: string; moved: {from: string; to: string}[]}[];
  photosArchiveErrors: {id: string; number: string; message: string}[];
  photosKeptSameModel: {id: string; number: string; activeId: string; model: string}[];
};

// demo = wpis testowy (kopia istniejącej sztuki z dopiskiem "DEMO", np. do testów modułu
// basenowego) — jego numer i zdjęcia należą do prawdziwej sztuki, więc zdjęć nie ruszamy.
export type ExistingGearDoc = {number: string; scrapped: boolean; demo?: boolean; brand?: string; model?: string};
export type ActiveGearItem = {id: string; brand: string; model: string};

const normKey = (s: any) => normNullish(s).toLowerCase().replace(/\s+/g, " ");

export function isDemoGearDoc(x: Record<string, any>): boolean {
  return /demo/i.test(`${x?.brand || ""} ${x?.model || ""}`);
}

/**
 * Które dokumenty złomować: te, których nie ma w arkuszu i które NIE są jeszcze
 * złomowane. Już złomowanych nie ruszamy — wcześniej sync co przebieg nadpisywał
 * im scrappedAt (data złomowania była nieprawdziwa) i archiwizowałby zdjęcia
 * ponownie, zabierając je nowej sztuce o tym samym numerze. Czysta funkcja.
 */
export type ScrapItem = {id: string; number: string; archivePhotos: boolean; sameModelActiveId?: string};

/**
 * activeByNumber (numer lower-case -> aktywna sztuka z arkusza): jeśli pod tym samym
 * numerem jest aktywna sztuka o IDENTYCZNYM producencie i modelu, zdjęć nie ruszamy —
 * to najpewniej ta sama sztuka (usunięty duplikat wiersza / zmienione ID, np. kaski
 * 30–34 → 20–24, 18.10.2026). Zgłaszamy do ręcznej decyzji (sameModelActiveId).
 */
export function planScrap(existing: Map<string, ExistingGearDoc>, sheetIds: Set<string>, activeByNumber: Map<string, ActiveGearItem> = new Map()): {
  toScrap: ScrapItem[];
  alreadyScrapped: number;
} {
  const toScrap: ScrapItem[] = [];
  let alreadyScrapped = 0;
  for (const [id, d] of existing) {
    if (sheetIds.has(id)) continue;
    if (d.scrapped) {
      alreadyScrapped++;
      continue;
    }
    const active = d.number ? activeByNumber.get(d.number.toLowerCase()) : undefined;
    const sameModel = !d.demo && Boolean(active && normKey(active.brand) === normKey(d.brand) && normKey(active.model) === normKey(d.model));
    toScrap.push({
      id, number: d.number, archivePhotos: !d.demo && !sameModel,
      ...(sameModel && active ? {sameModelActiveId: active.id} : {}),
    });
  }
  return {toScrap, alreadyScrapped};
}

// Etykieta "numeru" sztuki różni się między kategoriami (Numer Kajaka / Numer / Nazwa).
function rowNumberLabel(r: Row): string {
  return normNullish(r["Numer Kajaka"]) || normNullish(r["Numer"]) || normNullish(r["Nazwa"]) || "";
}

export type GearRowClassification = {
  toUpsert: {id: string; row: Row}[];
  duplicates: DuplicateIdEntry[];
  skippedNoId: number;
  skippedNotReal: number;
};

/**
 * Klasyfikuje wiersze zakładki sprzętu wg bramek syncu: pusty ID, niekompletny
 * wiersz (isRealRow) oraz DUPLIKAT ID. Duplikat = drugie+ wystąpienie tego samego
 * ID — pomijane (pierwsze zostaje), bo ID jest kluczem dokumentu (col.doc(id)) i
 * drugi wiersz po cichu nadpisałby pierwszy. Czysta funkcja (testowalna).
 */
export function classifyGearRows(key: string, idHeader: string, rows: Row[]): GearRowClassification {
  const seen = new Set<string>();
  const toUpsert: {id: string; row: Row}[] = [];
  const duplicates: DuplicateIdEntry[] = [];
  let skippedNoId = 0;
  let skippedNotReal = 0;

  for (const r of rows) {
    const id = normNullish(r[idHeader]);
    if (!id) {
      skippedNoId++;
      continue;
    }
    if (!isRealRow(key, r)) {
      skippedNotReal++;
      continue;
    }
    if (seen.has(id)) {
      duplicates.push({id, number: rowNumberLabel(r), model: normNullish(r["Model"]), rowNumber: normNullish(r["_rowNumber"])});
      continue;
    }
    seen.add(id);
    toUpsert.push({id, row: r});
  }

  return {toUpsert, duplicates, skippedNoId, skippedNotReal};
}

/**
 * Wykrywa sztuki o RÓŻNYCH ID, ale tym samym numerze widocznym dla użytkownika
 * ("Numer Kajaka"/"Numer"). Nie gubi danych (ID są różne), ale w aplikacji dwie
 * sztuki wyglądają identycznie — np. "wiosło 71" zarezerwowane 2× (06.10.2026:
 * wiosła ID 56 i 57 oba z numerem 71). Dlatego tylko OSTRZEŻENIE, sync nie jest
 * blokowany. Wejście = wiersze po classifyGearRows (każdy wiersz arkusza = aktywna
 * sztuka). "Nazwa" (inne różne) celowo pominięta — nazwy mogą się powtarzać.
 */
export function findDuplicateNumbers(toUpsert: {id: string; row: Row}[]): DuplicateNumberEntry[] {
  const groups = new Map<string, DuplicateNumberEntry>();
  for (const {id, row} of toUpsert) {
    const number = cleanCell(row["Numer Kajaka"]) || cleanCell(row["Numer"]);
    if (!number) continue;
    const key = number.toLowerCase();
    if (!groups.has(key)) groups.set(key, {number, items: []});
    groups.get(key)?.items.push({id, model: normNullish(row["Model"]), rowNumber: normNullish(row["_rowNumber"])});
  }
  return Array.from(groups.values()).filter((g) => g.items.length > 1);
}

// ── Ochrona unikalności ID: zezłomowane ID nie może dostać innej sztuki ───────
// Dokumenty gear_* nigdy nie są kasowane (usunięty wiersz = gearScrapped), więc
// Firestore jest rejestrem WSZYSTKICH kiedykolwiek użytych ID. Historia wypożyczeń,
// przydziały basenowe, ulubione i zgłoszenia uszkodzeń są powiązane z ID — gdyby
// nowa sztuka dostała ID usuniętej, przejęłaby jej historię (analiza 07.12.2026).
// Ta sama sztuka wracająca pod swoim ID (np. prywatny kajak po przerwie) jest OK.

/** Pola identyfikujące sztukę (producent/model itd.) — z wiersza arkusza. */
const IDENTITY_SHEET_COLUMNS: Record<string, string[]> = {
  kayaks: ["Producent", "Model"],
  paddles: ["Producent", "Model"],
  lifejackets: ["Producent", "Model"],
  helmets: ["Producent", "Model"],
  throwbags: ["Producent"],
  sprayskirts: ["Producent"],
  flotationChambers: ["Producent"],
  wetsuits: ["typ"],
  miscellaneous: ["Nazwa"],
};
/** Te same pola — z dokumentu Firestore (nazwy z buildDoc). */
const IDENTITY_DOC_FIELDS: Record<string, string[]> = {
  kayaks: ["brand", "model"],
  paddles: ["brand", "model"],
  lifejackets: ["brand", "model"],
  helmets: ["brand", "model"],
  throwbags: ["brand"],
  sprayskirts: ["brand"],
  flotationChambers: ["brand"],
  wetsuits: ["type"],
  miscellaneous: ["name"],
};

export type GearIdentity = {label: string; key: string};

function identityOf(values: string[]): GearIdentity {
  const parts = values.map((v) => normNullish(v)).filter(Boolean);
  return {
    label: parts.join(" "),
    // porównanie odporne na wielkość liter, spacje i interpunkcję ("Rockstar 3" = "rockstar3")
    key: parts.join("").toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""),
  };
}

export function gearIdentityFromRow(catKey: string, row: Row): GearIdentity {
  return identityOf((IDENTITY_SHEET_COLUMNS[catKey] || []).map((c) => row[c]));
}

export function gearIdentityFromDoc(catKey: string, doc: any): GearIdentity {
  return identityOf((IDENTITY_DOC_FIELDS[catKey] || []).map((f) => doc?.[f]));
}

export type ScrappedGearDoc = {identity: GearIdentity; scrappedAtIso: string};

export type ReusedIdError = {
  category: string;
  id: string;
  rowNumber: string;
  sheetItem: string;
  previousItem: string;
  scrappedAtIso: string;
  nextFreeId: string;
};

/**
 * Wiersze arkusza, których ID należało do USUNIĘTEJ (zezłomowanej) sztuki innego
 * producenta/modelu → ponowne użycie ID. Gdy którakolwiek strona nie ma danych
 * identyfikujących, nie da się rozstrzygnąć — przepuszczamy (brak fałszywych blokad).
 * Czysta funkcja (testowalna).
 */
export function findReusedScrappedIds(
  cat: {key: string; label: string},
  toUpsert: {id: string; row: Row}[],
  scrappedById: Map<string, ScrappedGearDoc>,
  nextFreeId: string
): ReusedIdError[] {
  const out: ReusedIdError[] = [];
  for (const {id, row} of toUpsert) {
    const prev = scrappedById.get(id);
    if (!prev || !prev.identity.key) continue;
    const now = gearIdentityFromRow(cat.key, row);
    if (!now.key || now.key === prev.identity.key) continue;
    out.push({
      category: cat.label,
      id,
      rowNumber: normNullish(row["_rowNumber"]),
      sheetItem: now.label,
      previousItem: prev.identity.label,
      scrappedAtIso: prev.scrappedAtIso,
      nextFreeId,
    });
  }
  return out;
}

/**
 * Najbliższe wolne ID = (największe liczbowe ID z bazy — łącznie z usuniętymi — i z arkusza) + 1.
 * Luk po usuniętych sztukach celowo NIE wypełniamy: każde ID jest użyte najwyżej raz.
 */
export function computeNextFreeId(...idSources: Iterable<string>[]): string {
  let max = 0;
  for (const src of idSources) {
    for (const raw of src) {
      const id = normNullish(raw);
      if (/^\d+$/.test(id)) max = Math.max(max, Number(id));
    }
  }
  return String(max + 1);
}

/** Odczyt zakładki „poza klubem”. Brak zakładki = błąd (inaczej sync zezłomowałby jej sztuki). */
async function readOutOfClubTable(sheets: GoogleSheetsProvider, spreadsheetId: string, cat: GearCategory): Promise<{headers: string[]; rows: Row[]} | null> {
  if (!cat.outOfClubTab) return null;
  let table;
  try {
    table = await sheets.readTableAsObjects({spreadsheetId, tabName: cat.outOfClubTab});
  } catch (e: any) {
    throw new Error(`Nie można odczytać zakładki "${cat.outOfClubTab}": ${e?.message || e}`);
  }
  if (table.rows.length && !table.headers.includes(cat.idHeader)) {
    throw new Error(`Brak kolumny "${cat.idHeader}" w zakładce "${cat.outOfClubTab}"`);
  }
  return table;
}

/**
 * ID obecne jednocześnie w zakładce głównej i „poza klubem” — ten sam klucz
 * dokumentu, więc jedna z sztuk nadpisałaby drugą. Czysta funkcja (testowalna).
 */
export function findCrossTabDuplicateIds(mainIds: Iterable<string>, outOfClub: {id: string; row: Row}[]): {id: string; rowNumber: string}[] {
  const main = new Set(mainIds);
  return outOfClub.filter((x) => main.has(x.id)).map((x) => ({id: x.id, rowNumber: normNullish(x.row["_rowNumber"])}));
}

async function syncCategory(
  firestore: FirebaseFirestore.Firestore,
  sheets: GoogleSheetsProvider,
  spreadsheetId: string,
  cat: GearCategory,
  now: any,
  dryRun: boolean,
  limit: number | null,
  logger: {info: (...a: any[]) => void; warn: (...a: any[]) => void},
  bucket: BucketLike
): Promise<CatSummary> {
  let table;
  try {
    table = await sheets.readTableAsObjects({spreadsheetId, tabName: cat.sheetTab});
  } catch (e: any) {
    throw new Error(`Nie można odczytać zakładki "${cat.sheetTab}": ${e?.message || e}`);
  }

  if (!table.headers.includes(cat.idHeader)) {
    throw new Error(`Brak kolumny "${cat.idHeader}" w zakładce "${cat.sheetTab}"`);
  }

  const rows = limit ? table.rows.slice(0, limit) : table.rows;
  const col = firestore.collection(cat.collection);

  // Jedno czytanie istniejących dokumentów — do zachowania createdAt (nowe dok.) i do
  // złomowania (numer = katalog zdjęć w Storage).
  const existingSnap = await col.select("number", "brand", "model", SCRAP_FIELD_NAME).get();
  const existing = new Map<string, ExistingGearDoc>(existingSnap.docs.map((d) => {
    const x = d.data() || {};
    return [d.id, {number: normNullish(x.number), scrapped: x[SCRAP_FIELD_NAME] === true, demo: isDemoGearDoc(x), brand: normNullish(x.brand), model: normNullish(x.model)}];
  }));

  // Bramki wierszy (pusty ID / niekompletny / duplikat ID) — czysta, testowalna logika.
  const {toUpsert, duplicates, skippedNoId, skippedNotReal} = classifyGearRows(cat.key, cat.idHeader, rows);
  const duplicateId = duplicates.length;
  const duplicateNumbers = findDuplicateNumbers(toUpsert);
  const duplicateNumber = duplicateNumbers.length;
  // Zakładka „poza klubem” (kajaki): duplikaty wewnątrz niej i z zakładką główną
  // blokuje walidacja w run(), tu tylko pomijamy na wszelki wypadek.
  const outTable = await readOutOfClubTable(sheets, spreadsheetId, cat);
  const mainIds = new Set<string>(toUpsert.map((x) => x.id));
  const outRows = outTable ? classifyGearRows(cat.key, cat.idHeader, outTable.rows).toUpsert.filter((x) => !mainIds.has(x.id)) : [];
  const sheetIds = new Set<string>([...mainIds, ...outRows.map((x) => x.id)]);

  let processed = 0;
  let upserted = 0;
  const activeByNumber = new Map<string, ActiveGearItem>();

  // Zapisy wsadowe (limit Firestore: 500 op/batch → flush co 400).
  let batch = firestore.batch();
  let ops = 0;
  const flush = async () => {
    if (ops > 0) {
      await batch.commit();
      batch = firestore.batch();
      ops = 0;
    }
  };

  for (const {id, row} of toUpsert) {
    const doc = buildDoc(cat.key, id, row, now, cat.sheetTab);
    const nr = normNullish(doc.number).toLowerCase();
    if (nr && !activeByNumber.has(nr)) activeByNumber.set(nr, {id, brand: normNullish(doc.brand), model: normNullish(doc.model)});
    processed++;
    upserted++;

    if (dryRun) continue;

    const data = existing.has(id) ? doc : {...doc, createdAt: now};
    batch.set(col.doc(id), data, {merge: true});
    ops++;
    if (ops >= 400) await flush();
  }

  // Sztuki poza klubem: pełne dane z wiersza, ale nieaktywne (ukryte, bez opłat).
  for (const {id, row} of outRows) {
    processed++;
    upserted++;
    if (dryRun) continue;
    const doc = {
      ...buildDoc(cat.key, id, row, now, cat.outOfClubTab as string),
      isActive: false,
      outOfClub: true,
      status: "outOfClub",
    };
    const data = existing.has(id) ? doc : {...doc, createdAt: now};
    batch.set(col.doc(id), data, {merge: true});
    ops++;
    if (ops >= 400) await flush();
  }
  if (!dryRun) await flush();

  // Scrapping: dokumenty w kolekcji, których nie ma już w arkuszu. `scrapped` liczy
  // wszystkie (jak dotąd, dla raportu), zapis i archiwizacja zdjęć tylko dla świeżo złomowanych.
  const {toScrap, alreadyScrapped} = planScrap(existing, sheetIds, activeByNumber);
  const scrapped = toScrap.length + alreadyScrapped;
  const photosArchived: CatSummary["photosArchived"] = [];
  const photosArchiveErrors: CatSummary["photosArchiveErrors"] = [];
  const photosKeptSameModel: CatSummary["photosKeptSameModel"] = [];
  const dateIso = new Date().toISOString().slice(0, 10);
  let sbatch = firestore.batch();
  let sops = 0;
  const sflush = async () => {
    if (sops > 0) {
      await sbatch.commit();
      sbatch = firestore.batch();
      sops = 0;
    }
  };

  for (const {id, number, archivePhotos, sameModelActiveId} of toScrap) {
    if (sameModelActiveId) {
      const a = activeByNumber.get(number.toLowerCase());
      photosKeptSameModel.push({id, number, activeId: sameModelActiveId, model: [a?.brand, a?.model].filter(Boolean).join(" ")});
    }
    // Zdjęcia są pod NUMEREM — bez archiwizacji nowa sztuka o tym samym numerze
    // pokazywałaby zdjęcia złomowanej. Błąd Storage nie blokuje syncu.
    let movedTo: string[] = [];
    try {
      const {moved} = !archivePhotos ? {moved: []} : await archiveGearPhotos({bucket, categoryKey: cat.key, id, number, dateIso, dryRun});
      if (moved.length) {
        photosArchived.push({id, number, moved});
        movedTo = moved.map((m) => m.to);
      }
    } catch (e: any) {
      const message = e?.message || String(e);
      photosArchiveErrors.push({id, number, message});
      logger.warn("gearSyncAll: archiwizacja zdjęć nieudana", {key: cat.key, id, number, message});
    }
    if (dryRun) continue;
    sbatch.update(col.doc(id), {
      [SCRAP_FIELD_NAME]: true,
      [SCRAP_AT_FIELD_NAME]: now,
      updatedAt: now,
      status: "scrapped",
      isActive: false,
      ...(movedTo.length ? {photosArchivedTo: movedTo} : {}),
    });
    sops++;
    if (sops >= 400) await sflush();
  }
  if (!dryRun) await sflush();

  const newlyScrapped = toScrap.length;
  logger.info("gearSyncAll: category done", {key: cat.key, processed, upserted, scrapped, newlyScrapped, photosArchived: photosArchived.length, photosArchiveErrors: photosArchiveErrors.length, photosKeptSameModel: photosKeptSameModel.length, skippedNoId, skippedNotReal, duplicateId, duplicateNumber, dryRun});
  return {key: cat.key, label: cat.label, processed, upserted, skippedNoId, skippedNotReal, scrapped, sheetRows: rows.length, duplicateId, duplicates, duplicateNumber, duplicateNumbers, newlyScrapped, outOfClub: outRows.length, photosArchived, photosArchiveErrors, photosKeptSameModel};
}

export const gearSyncAllFromSheetTask: ServiceTask<Payload> = {
  id: "gear.syncAllFromSheet",
  description: "Sync całego sprzętu (9 kategorii) z arkusza do Firestore gear_* (upsert + złomowanie brakujących).",

  validate: (_payload) => {
    // no required fields
  },

  run: async (payload, ctx) => {
    const cfg = getServiceConfig();
    const firestore = ctx.firestore;
    const dryRun = ctx.dryRun || Boolean(payload?.dry);
    const limit = payload?.limit ? Number(payload.limit) : null;
    const spreadsheetId = cfg.gear.kayaksSpreadsheetId;
    const now = admin.firestore.FieldValue.serverTimestamp();

    ctx.logger.info("gearSyncAll: start", {spreadsheetId, dryRun, limit});

    const sheets = new GoogleSheetsProvider(cfg.workspace.delegatedSubject);

    // ── Walidacja PRZED jakimkolwiek zapisem (atomowo) ──────────────────────────
    // (a) Duplikaty ID w DOWOLNEJ kategorii — ID jest kluczem dokumentu (col.doc(id)),
    //     więc duplikat = cicha utrata sztuki. Błąd krytyczny → blokuje cały sync.
    // (b) Prywatne kajaki: mail właściciela + data wejścia do klubu (do naliczania opłat).
    const kayakCat = GEAR_CATEGORIES.find((c) => c.key === "kayaks");
    if (!kayakCat) throw new Error("Brak konfiguracji kategorii kayaks");

    // (c) ID usuniętej (zezłomowanej) sztuki użyte dla INNEJ sztuki → blokada
    //     (nowa sztuka przejęłaby historię starej). Przy okazji liczymy najbliższe wolne ID.
    const duplicateIdErrors: {category: string; id: string; rowNumber: string}[] = [];
    const reusedIdErrors: ReusedIdError[] = [];
    const nextFreeIds: {key: string; label: string; nextFreeId: string}[] = [];
    let kayakTable: {headers: string[]; rows: Row[]} | null = null;
    for (const cat of GEAR_CATEGORIES) {
      let table;
      try {
        table = await sheets.readTableAsObjects({spreadsheetId, tabName: cat.sheetTab});
      } catch (e: any) {
        throw new Error(`Nie można odczytać zakładki "${cat.sheetTab}": ${e?.message || e}`);
      }
      if (cat.key === "kayaks") kayakTable = table;
      if (!table.headers.includes(cat.idHeader)) continue; // brak kolumny ID — syncCategory zgłosi to później
      const {toUpsert, duplicates} = classifyGearRows(cat.key, cat.idHeader, table.rows);
      for (const d of duplicates) {
        duplicateIdErrors.push({category: cat.label, id: d.id, rowNumber: d.rowNumber});
      }
      const outTable = await readOutOfClubTable(sheets, spreadsheetId, cat);
      const outClass = outTable ? classifyGearRows(cat.key, cat.idHeader, outTable.rows) : null;
      if (outClass) {
        const outLabel = `${cat.label} (${cat.outOfClubTab})`;
        for (const d of outClass.duplicates) {
          duplicateIdErrors.push({category: outLabel, id: d.id, rowNumber: d.rowNumber});
        }
        for (const d of findCrossTabDuplicateIds(toUpsert.map((x) => x.id), outClass.toUpsert)) {
          duplicateIdErrors.push({category: `${outLabel} — to ID jest też w zakładce „${cat.sheetTab}”`, id: d.id, rowNumber: d.rowNumber});
        }
      }

      const existingSnap = await firestore.collection(cat.collection)
        .select(...IDENTITY_DOC_FIELDS[cat.key], SCRAP_FIELD_NAME, SCRAP_AT_FIELD_NAME).get();
      const scrappedById = new Map<string, ScrappedGearDoc>();
      for (const d of existingSnap.docs) {
        const x = d.data() || {};
        if (x[SCRAP_FIELD_NAME] !== true) continue;
        const at = x[SCRAP_AT_FIELD_NAME];
        const scrappedAtIso = at && typeof at.toDate === "function" ? at.toDate().toISOString().slice(0, 10) : "";
        scrappedById.set(d.id, {identity: gearIdentityFromDoc(cat.key, x), scrappedAtIso});
      }
      // Tylko wiersze z realną sztuką — puste wiersze z wpisanym z góry ID (przygotowane
      // pod nowe sztuki) nie „zajmują” ID; najbliższe wolne = pierwszy taki wiersz.
      const nextFreeId = computeNextFreeId(
        existingSnap.docs.map((d) => d.id),
        toUpsert.map((x) => x.id),
        (outClass?.toUpsert || []).map((x) => x.id),
      );
      nextFreeIds.push({key: cat.key, label: cat.label, nextFreeId});
      reusedIdErrors.push(...findReusedScrappedIds(cat, [...toUpsert, ...(outClass?.toUpsert || [])], scrappedById, nextFreeId));
    }
    const nextFreeIdsText = nextFreeIds.map((n) => `${n.label} ${n.nextFreeId}`).join(" · ");

    const privateIssues: {id: string; reason: string}[] = [];
    for (const r of (kayakTable?.rows || [])) {
      if (parseBool(r["Prywatny?"]) !== true) continue;
      const idCol = cleanCell(r["ID"]);
      const numCol = cleanCell(r["Numer Kajaka"]);
      const rowNum = normNullish(r["_rowNumber"]);
      const label = `ID ${idCol || "?"}${numCol ? ` / nr ${numCol}` : ""}${rowNum ? `, wiersz ${rowNum}` : ""}`;
      const owner = normNullish(r["kontakt do właściciela"]);
      if (!owner || !owner.includes("@")) {
        privateIssues.push({id: label, reason: "brak maila właściciela"});
        continue;
      }
      const storage = normNullish(r["Składowany"]).toLowerCase();
      const rentable = parseBool(r["Prywatny do wypożyczenia?"]) === true;
      if (storage === "klub" && !rentable && parseSheetDate(r["od kiedy w klubie (kajaki prywatne)"]) === null) {
        privateIssues.push({id: label, reason: `brak/niepoprawna data 'od kiedy w klubie' — wpisz w formacie ${SHEET_DATE_FORMAT_HINT}`});
      }
    }

    if (duplicateIdErrors.length > 0 || privateIssues.length > 0 || reusedIdErrors.length > 0) {
      const parts: string[] = [];
      if (reusedIdErrors.length) {
        parts.push("ID usuniętej sztuki użyte dla innej: " + reusedIdErrors.map((e) =>
          `${e.category} ID ${e.id}${e.rowNumber ? ` (wiersz ${e.rowNumber})` : ""} — w arkuszu „${e.sheetItem}”, a to ID należało do „${e.previousItem}”` +
          `${e.scrappedAtIso ? ` (usunięty ${e.scrappedAtIso})` : ""}; nadaj nowe ID: ${e.nextFreeId}`).join("; "));
      }
      if (duplicateIdErrors.length) {
        parts.push("zduplikowane ID: " + duplicateIdErrors.map((d) => `${d.category} ID ${d.id}${d.rowNumber ? ` (wiersz ${d.rowNumber})` : ""}`).join("; "));
      }
      if (privateIssues.length) {
        parts.push("prywatne kajaki: " + privateIssues.map((i) => `${i.id} — ${i.reason}`).join("; "));
      }
      const msg = `Sync zablokowany — ${parts.join(" | ")}. Popraw arkusz i uruchom ponownie.\n\nNajbliższe wolne ID: ${nextFreeIdsText}.`;
      ctx.logger.warn("gearSyncAll: validation error", {duplicateIdErrors, privateIssues, reusedIdErrors});
      if (!dryRun) {
        try {
          await firestore.collection("service_reports").doc("gearSync").set({
            ranAt: now,
            ranBy: normNullish(payload?.requestedBy) || "system",
            hasWarnings: true,
            blocked: true,
            privateKayakErrors: privateIssues,
            duplicateIdErrors,
            reusedIdErrors,
            nextFreeIds,
            totals: {},
            perCategory: [],
          });
        } catch (e: any) {
          ctx.logger.warn("gearSyncAll: nie udało się zapisać raportu walidacji", {message: e?.message || String(e)});
        }
      }
      return {ok: true, message: msg, details: {validationError: true, duplicateIdErrors, privateIssues, reusedIdErrors, nextFreeIds, dryRun}};
    }

    const bucket = admin.storage().bucket() as unknown as BucketLike;
    const summaries: CatSummary[] = [];
    for (const cat of GEAR_CATEGORIES) {
      const s = await syncCategory(firestore, sheets, spreadsheetId, cat, now, dryRun, limit, ctx.logger, bucket);
      summaries.push(s);
    }

    const total = summaries.reduce(
      (acc, s) => ({
        processed: acc.processed + s.processed,
        upserted: acc.upserted + s.upserted,
        skippedNoId: acc.skippedNoId + s.skippedNoId,
        skippedNotReal: acc.skippedNotReal + s.skippedNotReal,
        scrapped: acc.scrapped + s.scrapped,
        sheetRows: acc.sheetRows + s.sheetRows,
        duplicateId: acc.duplicateId + s.duplicateId,
        duplicateNumber: acc.duplicateNumber + s.duplicateNumber,
        outOfClub: acc.outOfClub + s.outOfClub,
      }),
      {processed: 0, upserted: 0, skippedNoId: 0, skippedNotReal: 0, scrapped: 0, sheetRows: 0, duplicateId: 0, duplicateNumber: 0, outOfClub: 0}
    );

    ctx.logger.info("gearSyncAll: done", {...total, dryRun});

    // Trwały raport dla panelu zarządu — duplikat ID nie jest wykrywalny po fakcie
    // w Firestore (kolaps do jednego dokumentu), więc utrwalamy go tu, w momencie odczytu arkusza.
    // Tylko realny przebieg (nie dry-run) odświeża raport.
    if (!dryRun) {
      const hasWarnings = summaries.some((s) => s.duplicateId > 0 || s.duplicateNumber > 0 || s.skippedNoId > 0 || s.skippedNotReal > 0 || s.photosKeptSameModel.length > 0 || s.photosArchiveErrors.length > 0);
      try {
        await firestore.collection("service_reports").doc("gearSync").set({
          ranAt: now,
          ranBy: normNullish(payload?.requestedBy) || "system",
          hasWarnings,
          nextFreeIds,
          totals: {
            sheetRows: total.sheetRows,
            upserted: total.upserted,
            duplicateId: total.duplicateId,
            duplicateNumber: total.duplicateNumber,
            skippedNoId: total.skippedNoId,
            skippedNotReal: total.skippedNotReal,
            scrapped: total.scrapped,
          },
          perCategory: summaries.map((s) => ({
            key: s.key,
            label: s.label,
            sheetRows: s.sheetRows,
            upserted: s.upserted,
            duplicateId: s.duplicateId,
            duplicates: s.duplicates,
            duplicateNumber: s.duplicateNumber,
            duplicateNumbers: s.duplicateNumbers,
            skippedNoId: s.skippedNoId,
            skippedNotReal: s.skippedNotReal,
            scrapped: s.scrapped,
            newlyScrapped: s.newlyScrapped,
            photosArchived: s.photosArchived,
            photosArchiveErrors: s.photosArchiveErrors,
            photosKeptSameModel: s.photosKeptSameModel,
          })),
        });
      } catch (e: any) {
        ctx.logger.warn("gearSyncAll: nie udało się zapisać raportu service_reports/gearSync", {message: e?.message || String(e)});
      }
    }

    return {
      ok: true,
      message: `Gear sync done: upserted=${total.upserted}, scrapped=${total.scrapped}, duplicateId=${total.duplicateId}, dryRun=${dryRun}`,
      details: {...total, dryRun, perCategory: summaries, nextFreeIds},
    };
  },
};
