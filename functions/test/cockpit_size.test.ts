/**
 * Rozmiar kokpitu / fartucha wg rozmiarówki PeakUK (Freestyle / Key / Big / Huge) —
 * czysta funkcja frontendu public/core/cockpit_size.js, pokazywana w szczegółach
 * kajaka i na karcie fartucha. Migracja z Palm R2–R6: 14.12.2026.
 */
import {describe, it, expect} from "vitest";
import {DECK_ORDER, cockpitFittingDecks, formatCockpitSize, formatSprayskirtSize, sizeKeyOf, sprayskirtAlsoFits, sprayskirtFitsCockpit} from "../../public/core/cockpit_size.js";

describe("formatCockpitSize (kokpit → deck PeakUK)", () => {
  it("małe kokpity creek → Freestyle (Key za duży: obwód poniżej zakresu)", () => {
    expect(formatCockpitSize("86x48")).toBe("Freestyle (86x48)");
    expect(formatCockpitSize("85x48")).toBe("Freestyle (85x48)");
    expect(formatCockpitSize("86x46")).toBe("Freestyle (86x46)");
  });

  it("Lettmann Machete/Rocky 92x50 → Big (Key wykluczony długością 92)", () => {
    expect(formatCockpitSize("92x50")).toBe("Big (92x50)");
    expect(cockpitFittingDecks("92x50")).toEqual(["Big"]);
  });

  it("Dagger MX 89x48 → tylko Key (Big za duży); Antix 89x52 → Key lub Big", () => {
    expect(formatCockpitSize("89x48")).toBe("Key (89x48)");
    expect(cockpitFittingDecks("89x48")).toEqual(["Key"]);
    expect(formatCockpitSize("89x52")).toBe("Key (89x52)");
    expect(cockpitFittingDecks("89x52")).toEqual(["Key", "Big"]);
  });

  it("kokpity 93 → Big", () => {
    expect(formatCockpitSize("93x50")).toBe("Big (93x50)");
    expect(formatCockpitSize("93x51")).toBe("Big (93x51)");
  });

  it("żaden deck nie spełnia obu warunków → rozmiar po długości", () => {
    expect(formatCockpitSize("88x47")).toBe("Key (88x47)");
    expect(cockpitFittingDecks("88x47")).toEqual(["Key"]);
    expect(formatCockpitSize("89x45")).toBe("Key (89x45)");
    expect(formatCockpitSize("82x44")).toBe("Freestyle (82x44)");
  });

  it("poza tabelą: poniżej → Freestyle, powyżej → Huge", () => {
    expect(formatCockpitSize("76x44")).toBe("Freestyle (76x44)");
    expect(formatCockpitSize("110x60")).toBe("Huge (110x60)");
    expect(formatCockpitSize("97x55")).toBe("Huge (97x55)");
  });

  it("zapis wymiaru: spacje, X, ×", () => {
    expect(formatCockpitSize("92 x 50")).toBe("Big (92x50)");
    expect(formatCockpitSize("86X48")).toBe("Freestyle (86x48)");
    expect(formatCockpitSize("86×48")).toBe("Freestyle (86x48)");
  });

  it("brak / nieczytelny wymiar", () => {
    expect(formatCockpitSize("")).toBe("brak danych");
    expect(formatCockpitSize(undefined)).toBe("brak danych");
    expect(formatCockpitSize("regulowany")).toBe("regulowany");
    expect(cockpitFittingDecks("")).toEqual([]);
    expect(cockpitFittingDecks("regulowany")).toEqual([]);
  });
});

describe("formatSprayskirtSize (fartuch: wymiar na płasko albo nazwa z metki)", () => {
  it("wymiar na płasko → deck PeakUK", () => {
    expect(formatSprayskirtSize("70X44")).toBe("Freestyle (70x44)");
    expect(formatSprayskirtSize("81X50")).toBe("Big (81x50)");
    expect(formatSprayskirtSize("82X55")).toBe("Huge (82x55)");
  });

  it("nazwa z metki → wprost ten deck", () => {
    expect(formatSprayskirtSize("Big")).toBe("Big");
    expect(formatSprayskirtSize("bigdeck")).toBe("Big");
    expect(formatSprayskirtSize("keyhole")).toBe("Key");
    expect(formatSprayskirtSize("Key")).toBe("Key");
    expect(formatSprayskirtSize("Super big")).toBe("Huge");
    expect(formatSprayskirtSize("Huge")).toBe("Huge");
    expect(formatSprayskirtSize("Freestyle")).toBe("Freestyle");
    expect(formatSprayskirtSize("small")).toBe("Freestyle");
  });

  it("inny tekst bez zmian, pusty → brak danych", () => {
    expect(formatSprayskirtSize("regulowany")).toBe("regulowany");
    expect(formatSprayskirtSize("")).toBe("brak danych");
  });

  it("pasuje też: decki, na które fartuch trzyma wg reguły 83–100%", () => {
    expect(sprayskirtAlsoFits("75X48")).toEqual(["Key", "Big", "Huge"]);
    expect(sprayskirtAlsoFits("70X44")).toEqual([]);
    expect(sprayskirtAlsoFits("Big")).toEqual([]);
    expect(sprayskirtAlsoFits("regulowany")).toEqual([]);
  });
});

describe("sizeKeyOf / DECK_ORDER", () => {
  it("klucz z etykiety", () => {
    expect(sizeKeyOf("Key (89x48)")).toBe("Key");
    expect(sizeKeyOf("Big")).toBe("Big");
    expect(sizeKeyOf("regulowany")).toBe("");
    expect(sizeKeyOf("brak danych")).toBe("");
  });

  it("kolejność od najmniejszego", () => {
    expect(DECK_ORDER).toEqual(["Freestyle", "Key", "Big", "Huge"]);
  });
});

describe("sprayskirtFitsCockpit (obwód elipsy 83–100%, przymiarka 28.10.2026)", () => {
  it("testy TAK", () => {
    expect(sprayskirtFitsCockpit("70X40", "81x46")).toBe(true); // T3
    expect(sprayskirtFitsCockpit("65X49", "89x45")).toBe(true); // T13
    expect(sprayskirtFitsCockpit("76X46", "86x50")).toBe(true); // T14
    expect(sprayskirtFitsCockpit("82X55", "86x50")).toBe(true); // T15
  });

  it("testy NIE", () => {
    expect(sprayskirtFitsCockpit("65X49", "92x52")).toBe(false); // T6
    expect(sprayskirtFitsCockpit("70X40", "88x48")).toBe(false); // T1
  });

  it("za duży / brak danych", () => {
    expect(sprayskirtFitsCockpit("82X55", "76x44")).toBe(false);
    expect(sprayskirtFitsCockpit("regulowany", "86x50")).toBe(false);
    expect(sprayskirtFitsCockpit("76X46", "")).toBe(false);
  });
});
