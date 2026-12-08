/**
 * Testy jednostkowe TS dla czystych funkcji wyceny wypożyczeń i opłaty magazynowej.
 * Część adresowania ryzyka D1 (testy wykonują kod produkcyjny, nie lustra).
 *
 * Uruchamianie: npm --prefix functions run test
 */
import {describe, it, expect} from "vitest";
import {quoteKayaksCostHours} from "../src/modules/hours/hours_quote";
import {GearVars} from "../src/modules/setup/setup_gear_vars";
import {daysOnWaterInclusive} from "../src/modules/calendar/calendar_utils";
import {firstChargeableMonth, isChargeableThisMonth, isStorageChargeEligible, toYearMonth} from "../src/service/tasks/gearPrivateStorage";
import {classifyGearRows, computeNextFreeId, findCrossTabDuplicateIds, findDuplicateNumbers, findReusedScrappedIds, gearIdentityFromDoc, parseSheetDate, ScrappedGearDoc} from "../src/service/tasks/gearSyncAllFromSheet";

function vars(overrides: Partial<GearVars> = {}): GearVars {
  return {
    offsetDays: 1,
    hoursPerKayakPerDay: 10,
    boardDoesNotPay: false,
    hoursPerPrivateKayakPerMonth: 5,
    maxWeeksByRole: {},
    maxItemsByRole: {},
    ...overrides,
  };
}

describe("daysOnWaterInclusive", () => {
  it("ten sam dzień = 1 dzień", () => {
    expect(daysOnWaterInclusive("2026-06-01", "2026-06-01")).toBe(1);
  });

  it("zakres liczony inclusive", () => {
    expect(daysOnWaterInclusive("2026-06-01", "2026-06-03")).toBe(3);
  });

  it("odwrócony zakres = 0", () => {
    expect(daysOnWaterInclusive("2026-06-03", "2026-06-01")).toBe(0);
  });
});

describe("quoteKayaksCostHours", () => {
  it("koszt = dni × kajaki × stawka", () => {
    expect(quoteKayaksCostHours(vars(), "rola_czlonek", "2026-06-01", "2026-06-03", 2)).toBe(60);
  });

  it("zero kajaków = 0", () => {
    expect(quoteKayaksCostHours(vars(), "rola_czlonek", "2026-06-01", "2026-06-03", 0)).toBe(0);
  });

  it("zarząd/KR: quoteKayaksCostHours zawsze liczy realny koszt — zwolnienie (waived) obsługuje gear_bundle_service, nie ta funkcja", () => {
    expect(quoteKayaksCostHours(vars({boardDoesNotPay: true}), "rola_zarzad", "2026-06-01", "2026-06-02", 1)).toBe(20);
    expect(quoteKayaksCostHours(vars({boardDoesNotPay: true}), "rola_kr", "2026-06-01", "2026-06-02", 1)).toBe(20);
    expect(quoteKayaksCostHours(vars({boardDoesNotPay: false}), "rola_zarzad", "2026-06-01", "2026-06-02", 1)).toBe(20);
  });

  it("członek płaci niezależnie od boardDoesNotPay", () => {
    expect(quoteKayaksCostHours(vars({boardDoesNotPay: true}), "rola_czlonek", "2026-06-01", "2026-06-02", 1)).toBe(20);
  });

  it("odwrócony zakres dat = 0 (nie ujemny)", () => {
    expect(quoteKayaksCostHours(vars(), "rola_czlonek", "2026-06-03", "2026-06-01", 1)).toBe(0);
  });
});

describe("firstChargeableMonth / isChargeableThisMonth", () => {
  it("wejście w środku miesiąca → pierwszy pełny miesiąc to następny", () => {
    expect(firstChargeableMonth("2025-03-02")).toBe("2025-04");
  });

  it("wejście 1. dnia miesiąca → ten miesiąc też nie jest pełny", () => {
    expect(firstChargeableMonth("2025-03-01")).toBe("2025-04");
  });

  it("grudzień → rollover roku", () => {
    expect(firstChargeableMonth("2025-12-15")).toBe("2026-01");
  });

  it("brak/zła data → null", () => {
    expect(firstChargeableMonth("")).toBeNull();
    expect(firstChargeableMonth("nie-data")).toBeNull();
  });

  it("granica naliczalności", () => {
    expect(isChargeableThisMonth("2025-03-02", "2025-03")).toBe(false);
    expect(isChargeableThisMonth("2025-03-02", "2025-04")).toBe(true);
    expect(isChargeableThisMonth("2025-03-02", "2026-01")).toBe(true);
  });
});

describe("isStorageChargeEligible", () => {
  const base = {isPrivate: true, storedAt: "Klub", isPrivateRentable: false, isHalfHalf: false, isActive: true};

  it("prywatny kajak w klubie → naliczamy", () => {
    expect(isStorageChargeEligible(base)).toBe(true);
    expect(isStorageChargeEligible({...base, storedAt: undefined, storage: "KLUB"})).toBe(true);
  });

  it("kajak usunięty z arkusza (zezłomowany) → NIE naliczamy (incydent 01.12.2026)", () => {
    expect(isStorageChargeEligible({...base, gearScrapped: true, isActive: false, status: "scrapped"})).toBe(false);
    expect(isStorageChargeEligible({...base, gearScrapped: true})).toBe(false);
    expect(isStorageChargeEligible({...base, isActive: false})).toBe(false);
  });

  it("basen / wypożyczalny / pół na pół → NIE naliczamy", () => {
    expect(isStorageChargeEligible({...base, storedAt: "Basen"})).toBe(false);
    expect(isStorageChargeEligible({...base, isPrivateRentable: true})).toBe(false);
    expect(isStorageChargeEligible({...base, isHalfHalf: true})).toBe(false);
  });
});

describe("toYearMonth", () => {
  it("formatuje YYYY-MM w UTC", () => {
    expect(toYearMonth(new Date("2026-06-01T02:00:00Z"))).toBe("2026-06");
    expect(toYearMonth(new Date("2026-01-31T23:59:59Z"))).toBe("2026-01");
  });
});

describe("parseSheetDate — akceptuje ISO i DD-MM-YYYY", () => {
  const ymd = (d: Date | null) =>
    d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : null;

  it("ISO YYYY-MM-DD", () => {
    expect(ymd(parseSheetDate("2026-06-10"))).toBe("2026-06-10");
  });
  it("DD-MM-YYYY (format zastany)", () => {
    expect(ymd(parseSheetDate("10-06-2026"))).toBe("2026-06-10");
    expect(ymd(parseSheetDate("10.06.2026"))).toBe("2026-06-10");
  });
  it("puste / niepoprawne → null", () => {
    expect(parseSheetDate("")).toBeNull();
    expect(parseSheetDate("N/A")).toBeNull();
    expect(parseSheetDate("2026/06/10")).toBeNull();
    expect(parseSheetDate("2026-13-10")).toBeNull(); // miesiąc 13
  });
});

describe("classifyGearRows — bramki syncu sprzętu (duplikat ID / pusty ID / niekompletny)", () => {
  const mkRow = (id: string, numer: string, producent: string, model: string, rowNumber?: string) => ({
    "ID": id, "Numer Kajaka": numer, "Producent": producent, "Model": model,
    ...(rowNumber ? {"_rowNumber": rowNumber} : {}),
  });

  it("duplikat ID: pierwsze wystąpienie zostaje, drugie raportowane (realny scenariusz ID 32)", () => {
    const rows = [
      mkRow("31", "40", "Old Town", "Guide 160"),
      mkRow("32", "41", "Rainbow Kayaks", "Apache 16", "34"),
      mkRow("33", "42", "Rainbow Kayaks", "Apache"),
      mkRow("32", "45", "Eskimo", "Diablo 2", "35"),
    ];
    const res = classifyGearRows("kayaks", "ID", rows);
    expect(res.toUpsert.map((x) => x.id)).toEqual(["31", "32", "33"]);
    // doc 32 zachowuje PIERWSZY wiersz (Rainbow Apache 16), nie Eskimo
    expect(res.toUpsert.find((x) => x.id === "32")?.row["Producent"]).toBe("Rainbow Kayaks");
    expect(res.duplicates).toHaveLength(1);
    expect(res.duplicates[0]).toMatchObject({id: "32", number: "45", model: "Diablo 2", rowNumber: "35"});
    expect(res.skippedNoId).toBe(0);
    expect(res.skippedNotReal).toBe(0);
  });

  it("pusty ID → skippedNoId", () => {
    const res = classifyGearRows("kayaks", "ID", [mkRow("", "9", "Eskimo", "Speedo")]);
    expect(res.toUpsert).toHaveLength(0);
    expect(res.skippedNoId).toBe(1);
  });

  it("niekompletny wiersz (brak Numer/Producent/Model) → skippedNotReal", () => {
    const res = classifyGearRows("kayaks", "ID", [mkRow("99", "", "", "")]);
    expect(res.toUpsert).toHaveLength(0);
    expect(res.skippedNotReal).toBe(1);
  });

  it("same unikalne, kompletne wiersze → wszystkie do zapisu", () => {
    const rows = [mkRow("1", "2", "Wave sport", "Diesel 80"), mkRow("2", "3", "Eskimo", "Kendo")];
    const res = classifyGearRows("kayaks", "ID", rows);
    expect(res.toUpsert).toHaveLength(2);
    expect(res.duplicates).toHaveLength(0);
  });
});

describe("findDuplicateNumbers — różne ID, ten sam numer (ostrzeżenie, nie blokada)", () => {
  const paddle = (id: string, numer: string, model: string, rowNumber = "") => ({
    id, row: {"ID": id, "Numer": numer, "Model": model, "_rowNumber": rowNumber} as Record<string, string>,
  });

  it("realny scenariusz 06.10: wiosła ID 56 i 57 oba nr 71 → jedna grupa", () => {
    const res = findDuplicateNumbers([
      paddle("55", "70", "RAPA CARBON"),
      paddle("56", "71", "RAPA CARBON", "58"),
      paddle("57", "71", "RAPA CARBON", "59"),
      paddle("58", "73", "RAPA CARBON"),
    ]);
    expect(res).toEqual([{number: "71", items: [
      {id: "56", model: "RAPA CARBON", rowNumber: "58"},
      {id: "57", model: "RAPA CARBON", rowNumber: "59"},
    ]}]);
  });

  it("porównanie bez wielkości liter i spacji; kolumna 'Numer Kajaka' dla kajaków", () => {
    const res = findDuplicateNumbers([
      {id: "1", row: {"Numer Kajaka": "P10 "}},
      {id: "2", row: {"Numer Kajaka": "p10"}},
    ]);
    expect(res).toHaveLength(1);
    expect(res[0].items.map((x) => x.id)).toEqual(["1", "2"]);
  });

  it("pusty numer / placeholder i unikalne numery → brak ostrzeżeń", () => {
    const res = findDuplicateNumbers([
      paddle("1", "", "A"), paddle("2", "", "B"),
      paddle("3", "N/A", "C"), paddle("4", "-", "D"),
      paddle("5", "10", "E"), paddle("6", "11", "F"),
    ]);
    expect(res).toEqual([]);
  });
});

describe("findReusedScrappedIds — ID usuniętej sztuki nie może dostać innej sztuki (07.12.2026)", () => {
  const kayaks = {key: "kayaks", label: "Kajaki"};
  const scrapped = new Map<string, ScrappedGearDoc>([
    ["57", {identity: gearIdentityFromDoc("kayaks", {brand: "Eskimo", model: "Diablo"}), scrappedAtIso: "2026-11-20"}],
    ["60", {identity: gearIdentityFromDoc("kayaks", {brand: "", model: ""}), scrappedAtIso: "2026-11-20"}],
  ]);
  const row = (id: string, brand: string, model: string, rowNumber = "12") =>
    ({id, row: {"ID": id, "Producent": brand, "Model": model, "_rowNumber": rowNumber}});

  it("ta sama sztuka wraca pod swoim ID → OK (wielkość liter/spacje bez znaczenia)", () => {
    expect(findReusedScrappedIds(kayaks, [row("57", "eskimo", " Diablo ")], scrapped, "70")).toEqual([]);
  });

  it("inna sztuka pod ID usuniętej → błąd z podpowiedzią wolnego ID", () => {
    const out = findReusedScrappedIds(kayaks, [row("57", "Pyranha", "Burn")], scrapped, "70");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({id: "57", sheetItem: "Pyranha Burn", previousItem: "Eskimo Diablo", scrappedAtIso: "2026-11-20", nextFreeId: "70", rowNumber: "12"});
  });

  it("ID aktywnej sztuki (nie usuniętej) → nie dotyczy", () => {
    expect(findReusedScrappedIds(kayaks, [row("10", "Pyranha", "Burn")], scrapped, "70")).toEqual([]);
  });

  it("brak danych identyfikujących po którejś stronie → nie blokujemy", () => {
    expect(findReusedScrappedIds(kayaks, [row("60", "Pyranha", "Burn")], scrapped, "70")).toEqual([]);
    expect(findReusedScrappedIds(kayaks, [row("57", "", "")], scrapped, "70")).toEqual([]);
  });

  it("kategoria bez modelu (Inne różne) porównuje po nazwie", () => {
    const misc = {key: "miscellaneous", label: "Inne różne"};
    const m = new Map<string, ScrappedGearDoc>([["3", {identity: gearIdentityFromDoc("miscellaneous", {name: "Pompka"}), scrappedAtIso: ""}]]);
    expect(findReusedScrappedIds(misc, [{id: "3", row: {"Id": "3", "Nazwa": "Pompka"}}], m, "4")).toEqual([]);
    expect(findReusedScrappedIds(misc, [{id: "3", row: {"Id": "3", "Nazwa": "Linka"}}], m, "4")).toHaveLength(1);
  });
});

describe("computeNextFreeId — najwyższe użyte ID (także usunięte) + 1, bez wypełniania luk", () => {
  it("bierze maksimum z bazy i z arkusza", () => {
    expect(computeNextFreeId(["1", "2", "69"], ["5", "70"])).toBe("71");
    expect(computeNextFreeId(["1", "69"], ["5"])).toBe("70");
  });
  it("luki po usuniętych nie są wypełniane", () => {
    expect(computeNextFreeId(["1", "3"], ["1"])).toBe("4");
  });
  it("pusta kategoria → 1; nieliczbowe i puste ID ignorowane", () => {
    expect(computeNextFreeId([], [])).toBe("1");
    expect(computeNextFreeId(["abc", ""], [" 7 "])).toBe("8");
  });
});

describe("findCrossTabDuplicateIds — to samo ID w „kajaki” i „kajaki poza klubem”", () => {
  it("wykrywa ID obecne w obu zakładkach", () => {
    const out = [{id: "57", row: {"ID": "57", "_rowNumber": "2"}}, {id: "64", row: {"ID": "64", "_rowNumber": "3"}}];
    expect(findCrossTabDuplicateIds(["1", "64"], out)).toEqual([{id: "64", rowNumber: "3"}]);
    expect(findCrossTabDuplicateIds(["1"], out)).toEqual([]);
  });
});
