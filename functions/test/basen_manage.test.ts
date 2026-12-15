/**
 * 15.12.2026: panel opiekuna basenu (podział wpływów terminu, ręczne uruchomienie),
 * średnia wartość wejścia do „brakuje N osób”, powiadomienie zapisanych o potwierdzeniu.
 * PRODUKCYJNY kod basen_finance.ts / basen_season.ts / zadań na fake Firestore.
 */
import {describe, it, expect} from "vitest";
import {FakeFirestore} from "./helpers/fake_firestore";
import {avgEntryValuePln, entrySource, sessionBreakdown, warsawTodayIso} from "../src/modules/basen/basen_finance";
import {enrollInSlot, getBasenVars} from "../src/modules/basen/basen_service";
import {buildSessionManageView, confirmSessionManually} from "../src/modules/basen/basen_season";
import {basenDecideSessionsTask} from "../src/service/tasks/basenDecideSessions";
import {basenNotifySessionConfirmedTask, buildBasenConfirmedParticipantEmail} from "../src/service/tasks/basenNotifySessionConfirmed";

const PRICES = {jednorazowe: 35, karnet5: 28, karnet10: 24.5};

function session(date: string, over: any = {}) {
  return {
    _docId: date, id: date, date, notes: "", costPln: 350,
    slots: {
      H1: {timeStart: "23:00", timeEnd: "23:00", capacity: 10, enrolledCount: 0, status: "open"},
      H2: {timeStart: "23:45", timeEnd: "23:45", capacity: 10, enrolledCount: 0, status: "open"},
    },
    ...over,
  };
}
function credit(uid: string, n: number, price: number, type = "admin_add") {
  return {uid, type, amount: n, unitPricePln: price, createdAt: new Date("2026-10-01")};
}
async function enroll(db: any, sessionId: string, uid: string, slot: "H1" | "H2" = "H1") {
  return enrollInSlot(db, {sessionId, slot, uid, email: `${uid}@x.pl`, displayName: uid, mode: "regular", isKursant: false, vars: await getBasenVars(db)});
}
const logger = {info: () => undefined, warn: () => undefined, error: () => undefined};

describe("basen: podział wpływów i średnia wartość wejścia", () => {
  it("źródło wejścia po wartości", () => {
    expect(entrySource(35, PRICES)).toBe("pelne");
    expect(entrySource(28, PRICES)).toBe("karnet5");
    expect(entrySource(24.5, PRICES)).toBe("karnet10");
    expect(entrySource(0, PRICES)).toBe("darmowe");
    expect(entrySource(30, PRICES)).toBe("inne");
  });

  it("termin 15.12.2026: 2×35 + 28 + 3×24,5 + 3×0 = 171,50 zł; instruktor i rezygnacja ze zwrotem poza wynikiem", () => {
    const e = (valuePln: number, over: any = {}) => ({sessionId: "s", slot: "H1", type: "regular", status: "active", valuePln, ...over});
    const b = sessionBreakdown([
      e(35), e(35), e(28), e(24.5), e(24.5), e(24.5), e(0), e(0), e(0),
      e(0, {type: "instructor", chargedGodziny: false}),
      e(24.5, {status: "cancelled"}),
    ], PRICES);
    expect(b.pelne).toEqual({count: 2, pln: 70});
    expect(b.karnet5).toEqual({count: 1, pln: 28});
    expect(b.karnet10).toEqual({count: 3, pln: 73.5});
    expect(b.darmowe).toEqual({count: 3, pln: 0});
    expect(b.inne.count).toBe(0);
  });

  it("średnia wartość wejścia: suma / liczba; brak wejść → fallback", () => {
    expect(avgEntryValuePln([{entries: 9, valuePln: 171.5}, {entries: 1, valuePln: 35}], 35)).toBe(20.65);
    expect(avgEntryValuePln([], 35)).toBe(35);
    expect(avgEntryValuePln([{entries: 3, valuePln: 0}], 35)).toBe(35);
  });
});

describe("basen: ręczne uruchomienie terminu przez opiekuna", () => {
  it("termin z dużą stratą przy sezonie na minusie: automat by odwołał, ręcznie uruchomiony zostaje", async () => {
    const d = warsawTodayIso();
    const past = "2026-07-02";
    const db = new FakeFirestore({
      basen_sessions: [
        session(past, {final: {zapisyH1: 0, zapisyH2: 0, sauna: 0, entries: 0, valuePln: 0, costPln: 100, resultPln: -100}}),
        session(d),
      ],
      basen_godziny_ledger: [credit("a", 1, 35), credit("b", 1, 0, "manual_extra")],
    }).asDb();
    await enroll(db, d, "a");
    await enroll(db, d, "b", "H2");
    const vars = await getBasenVars(db);

    const before = await buildSessionManageView(db, vars, d, d);
    expect(before).toMatchObject({
      entries: 2, valuePln: 35, costPln: 350, resultPln: -315, doplataPln: 315, light: "red",
      canConfirm: true, canCancel: true, decision: null,
    });
    expect(before.breakdown.pelne).toEqual({count: 1, pln: 35});
    expect(before.breakdown.darmowe).toEqual({count: 1, pln: 0});
    expect(before.season.netPln).toBe(-100);

    await confirmSessionManually(db, vars, d, "opiekun-uid", d);
    const s = (await db.collection("basen_sessions").doc(d).get()).data() as any;
    expect(s.decision).toMatchObject({status: "confirmed", manual: true, by: "opiekun-uid", resultPln: -315});

    // Automat pomija termin z decyzją — nie odwołuje.
    const r = await basenDecideSessionsTask.run({} as any, {firestore: db, now: new Date(), dryRun: false, logger} as any);
    expect(r.details).toMatchObject({confirmed: [], cancelled: []});

    await expect(confirmSessionManually(db, vars, d, "opiekun-uid", d)).rejects.toThrow(/ma już decyzję/);
    const after = await buildSessionManageView(db, vars, d, d);
    expect(after).toMatchObject({canConfirm: false, canCancel: true, decision: {status: "confirmed", manual: true}});
  });

  it("odwołanego i minionego terminu nie da się uruchomić", async () => {
    const d = warsawTodayIso();
    const db = new FakeFirestore({
      basen_sessions: [
        session(d, {cancelReason: "frekwencja", slots: {H1: {timeStart: "23:00", timeEnd: "23:00", capacity: 10, enrolledCount: 0, status: "cancelled"}}}),
        session("2026-07-03"),
      ],
    }).asDb();
    const vars = await getBasenVars(db);
    await expect(confirmSessionManually(db, vars, d, "u", d)).rejects.toThrow(/odwołany/);
    await expect(confirmSessionManually(db, vars, "2026-07-03", "u", d)).rejects.toThrow(/minął/);
    await expect(confirmSessionManually(db, vars, "2099-01-01", "u", d)).rejects.toThrow(/nie istnieje/);
  });
});

describe("basen: powiadomienie zapisanych o potwierdzeniu", () => {
  it("mail tylko do zapisanych z włączonym basenStatus, raz (idempotencja), z godzinami zapisów", async () => {
    const d = warsawTodayIso();
    const db = new FakeFirestore({
      basen_sessions: [session(d, {decision: {status: "confirmed", manual: true}})],
      basen_godziny_ledger: [credit("a", 2, 35), credit("b", 1, 35), credit("c", 1, 35)],
      users_active: [
        {_docId: "a", email: "a@x.pl", profile: {notifications: {basenStatus: true}}},
        {_docId: "b", email: "b@x.pl", profile: {notifications: {basenStatus: false}}},
        {_docId: "c", email: "c@x.pl"},
      ],
      setup: [{_docId: "vars_basen", vars: {basen_admin_mail: {value: "obsluga@x.pl"}}}],
    }).asDb();
    await enroll(db, d, "a", "H2");
    await enroll(db, d, "a", "H1");
    await enroll(db, d, "b");
    await enroll(db, d, "c");

    const sent: {to: string; subject: string; body: string}[] = [];
    const ctx = {firestore: db, logger, workspace: {sendGenericEmail: async (to: string, subject: string, body: string) => {
      sent.push({to, subject, body});
    }}} as any;
    await basenNotifySessionConfirmedTask.run({sessionId: d}, ctx);
    const participants = sent.filter((m) => m.to !== "obsluga@x.pl");
    expect(participants.map((m) => m.to)).toEqual(["a@x.pl"]);
    expect(participants[0].body).toMatch(/1\. godzina — 23:00[\s\S]*2\. godzina — 23:45/);
    const admins = sent.filter((m) => m.to === "obsluga@x.pl");
    expect(admins.length).toBe(1);
    expect(admins[0].body).toMatch(/uruchomiony ręcznie/);

    sent.length = 0;
    await basenNotifySessionConfirmedTask.run({sessionId: d}, ctx);
    expect(sent).toEqual([]);
  });

  it("treść maila do uczestnika", () => {
    const m = buildBasenConfirmedParticipantEmail("2026-12-15", [{label: "H1", time: "21:00"}]);
    expect(m.subject).toBe("Basen odbędzie się — 15.12.2026");
    expect(m.body).toContain("Basen 15.12.2026 (wtorek) odbędzie się.");
    expect(m.body).toContain("• 1. godzina — 21:00");
  });
});
