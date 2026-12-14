/**
 * Format kolumny „Składki” w arkuszu członków (decyzja 14.12.2026): tylko RRRR-MM-DD;
 * inny format → sync przerwany z instrukcją naprawy.
 */
import {describe, it, expect} from "vitest";
import {isCanonicalDuesDate, duesFormatIssue} from "../src/service/tasks/usersSyncFieldsFromSheet";

describe("format daty „Składki”", () => {
  it("RRRR-MM-DD jest poprawny", () => {
    expect(isCanonicalDuesDate("2027-02-28")).toBe(true);
    expect(isCanonicalDuesDate(" 2026-09-30 ")).toBe(true);
  });

  it("inne formaty są odrzucane", () => {
    for (const v of ["30-09-2024", "28.02.2018", "2024/09/30", "30.09.24", "wrzesień 2024"]) {
      expect(isCanonicalDuesDate(v)).toBe(false);
    }
  });

  it("komunikat błędu podaje wiersz, wartość, wymagany format i sposób naprawy", () => {
    const msg = duesFormatIssue("145", "Jan", "30-09-2024");
    expect(msg).toContain("#145 Jan");
    expect(msg).toContain("„30-09-2024\"");
    expect(msg).toContain("RRRR-MM-DD");
    expect(msg).toContain("Format → Liczba");
  });
});
