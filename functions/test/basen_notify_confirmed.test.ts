/**
 * Mail do obsługi basenu po automatycznym potwierdzeniu terminu (08.12.2026).
 */
import {describe, it, expect} from "vitest";
import {buildBasenConfirmedEmail, formatBasenConfirmDate} from "../src/service/tasks/basenNotifySessionConfirmed";

describe("basen: mail o potwierdzeniu terminu", () => {
  it("formatuje datę i dzień tygodnia", () => {
    expect(formatBasenConfirmDate("2026-12-09")).toEqual({date: "09.12.2026", weekday: "środa", weekdayIn: "w środę"});
    expect(formatBasenConfirmDate("2026-12-08").weekdayIn).toBe("we wtorek");
    expect(formatBasenConfirmDate("2026-12-13").weekdayIn).toBe("w niedzielę");
  });

  it("temat i SMS do skopiowania", () => {
    const m = buildBasenConfirmedEmail("2026-12-09");
    expect(m.subject).toBe("Basen odbędzie się — 09.12.2026");
    expect(m.body).toContain("Termin basenowy 09.12.2026 (środa) został automatycznie potwierdzony.");
    expect(m.body).toContain("\nBędziemy w środę 09.12.2026\n");
  });
});
