/**
 * 11.12.2026: „brakuje N osób do uruchomienia” (peopleToStart) oraz ważność
 * godzin basenowych bez wpłaty (koniec kolejnego sezonu).
 */
import {describe, it, expect} from "vitest";
import {peopleToStart, sessionLight} from "../src/modules/basen/basen_finance";
import {defaultExtraValidUntil, manualExtraReason} from "../src/modules/basen/basen_godziny_service";

const fv = {koszt_terminu: 600, max_strata_terminu: 150, budzet_sezonu: 1000, nadwyzka_procent: 0, min_wejsc: 0};

describe("basen: peopleToStart", () => {
  it("0, gdy termin już rusza (zielony lub żółty)", () => {
    expect(peopleToStart(10, 0, fv, 35, 20)).toBe(0);
    expect(peopleToStart(-100, 0, fv, 35, 20)).toBe(0);
  });
  it("najmniejsza liczba osób, przy której światło przestaje być czerwone", () => {
    // strata 300, dopuszczalna 150 → brakuje 150 zł → 5 osób po 35 zł
    const n = peopleToStart(-300, -10, fv, 35, 10);
    expect(n).toBe(5);
    expect(sessionLight(-300 + 4 * 35, -10, fv, 14)).toBe("red");
    expect(sessionLight(-300 + 5 * 35, -10, fv, 15)).not.toBe("red");
    // średnia wartość wejścia 24,50 zł → 7 osób (6×24,5=147 < 150)
    expect(peopleToStart(-300, -10, fv, 24.5, 10)).toBe(7);
  });
  it("bezpiecznik liczby wejść: brakuje co najmniej do min_wejsc", () => {
    const f = {...fv, min_wejsc: 8};
    expect(peopleToStart(50, 0, f, 35, 5)).toBe(3); // wynik dodatni, ale 5 < 8
    expect(peopleToStart(-300, -10, f, 35, 1)).toBe(7); // bezpiecznik ważniejszy niż pieniądze (5)
  });
  it("wyczerpany budżet sezonu → trzeba wyjść na zero", () => {
    // sezon −1000 (budżet wyczerpany): każda strata = czerwony → próg = wynik ≥ 0
    expect(peopleToStart(-300, -1000, fv, 35, 10)).toBe(9); // 9×35=315 ≥ 300
  });
  it("null bez ceny", () => {
    expect(peopleToStart(-300, -10, fv, 0, 10)).toBeNull();
  });
});

describe("basen: godziny bez wpłaty — ważność", () => {
  it("domyślnie koniec kolejnego sezonu (+1 rok)", () => {
    expect(defaultExtraValidUntil("2027-03-31")).toBe("2028-03-31");
    expect(defaultExtraValidUntil("2028-02-29")).toBe("2029-02-28");
    expect(defaultExtraValidUntil("")).toBe("");
  });
  it("opis w historii z datą ważności", () => {
    expect(manualExtraReason(4, "Instruktor szkoleniówki", "2028-03-31"))
      .toBe("Ręczne dodanie 4 godzin basenowych — Instruktor szkoleniówki (ważne do 31.03.2028)");
  });
});
