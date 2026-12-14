/**
 * 14.12.2026: (1) kolumna „Godzinki — saldo z aplikacji” w arkuszu członków (aplikacja → arkusz),
 * (2) ręczne powiązanie konta z wierszem bilansu otwarcia po ID (opening.reconcile, payload.obId).
 */
import {describe, it, expect} from "vitest";
import {FakeFirestore, ts} from "./helpers/fake_firestore";
import {balancesByMemberId, buildBalanceCells, formatBalance, writeHoursBalanceToMembersSheet} from "../src/modules/hours/members_sheet_balance";
import {reconcileOpeningBalanceTask} from "../src/service/tasks/reconcileOpeningBalance";

const FUTURE = ts("2030-01-01T00:00:00Z");
const logger = {info: () => undefined, warn: () => undefined, error: () => undefined};
const ctx = (db: FakeFirestore) => ({firestore: db as any, now: new Date(), dryRun: false, workspace: {} as any, config: {} as any, logger});

describe("saldo godzinek w arkuszu członków", () => {
  const ledger = [
    {_docId: "e1", uid: "u1", type: "earn", approved: true, amount: 10, remaining: 10, expiresAt: FUTURE},
    {_docId: "e2", uid: "u1", type: "earn", approved: true, amount: 2.5, remaining: 2.5, expiresAt: FUTURE},
    {_docId: "s1", uid: "u2", type: "spend", overdraft: 4, refunded: false},
    {_docId: "h1", uid: "hist_x@x.pl", type: "earn", approved: true, amount: 99, remaining: 99, expiresAt: FUTURE},
  ];
  const users = [
    {_docId: "u1", memberId: 1, email: "a@x.pl"},
    {_docId: "u2", memberId: 2, email: "b@x.pl"},
    {_docId: "u3", memberId: 3, email: "c@x.pl"},
    {_docId: "u4", email: "bez-id@x.pl"},
  ];

  it("saldo per memberId = computeBalance; hist_* i konta bez ID pominięte", async () => {
    const db = new FakeFirestore({godzinki_ledger: ledger, users_active: users});
    const m = await balancesByMemberId(db as any, new Date("2026-12-14T00:00:00Z"));
    expect(Object.fromEntries(m)).toEqual({"1": 12.5, "2": -4, "3": 0});
  });

  it("komórki: wiersz z kontem → saldo, bez konta → puste, niezmienione pominięte", () => {
    const rows = [
      {"_rowNumber": "2", "ID": "1", "G": "5"},
      {"_rowNumber": "3", "ID": "2", "G": "-4"},
      {"_rowNumber": "4", "ID": "3", "G": ""},
      {"_rowNumber": "5", "ID": "77", "G": "30"},
      {"_rowNumber": "6", "ID": "", "G": ""},
    ];
    const cells = buildBalanceCells(rows, "ID", "G", new Map([["1", 12.5], ["2", -4], ["3", 0]]));
    expect(cells).toEqual([{row: 2, value: "12.5"}, {row: 4, value: "0"}, {row: 5, value: ""}]);
    expect(formatBalance(-0.04)).toBe("0");
  });

  it("brak kolumny godzinek → ok:false z komunikatem, bez zapisu", async () => {
    const db = new FakeFirestore({godzinki_ledger: ledger, users_active: users});
    const writes: any[] = [];
    const sheets: any = {
      readTableAsObjects: async () => ({headers: ["ID", "składki"], rows: [{_rowNumber: "2", ID: "1", składki: ""}]}),
      writeColumnCells: async (...a: any[]) => writes.push(a),
    };
    const r = await writeHoursBalanceToMembersSheet(db as any, sheets, {spreadsheetId: "s", tabName: "t"}, false);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/saldo z aplikacji/);
    expect(writes).toHaveLength(0);
  });

  it("zapis: jedna operacja na kolumnie, liczby (nie tekst)", async () => {
    const db = new FakeFirestore({godzinki_ledger: ledger, users_active: users});
    const writes: any[] = [];
    const H = "Godzinki — saldo z aplikacji (nie edytować)";
    const sheets: any = {
      readTableAsObjects: async () => ({headers: ["ID", H], rows: [{"_rowNumber": "2", "ID": "1", [H]: "3"}, {"_rowNumber": "3", "ID": "2", [H]: "-4"}]}),
      writeColumnCells: async (...a: any[]) => writes.push(a),
    };
    const r = await writeHoursBalanceToMembersSheet(db as any, sheets, {spreadsheetId: "s", tabName: "t"}, false);
    expect(r).toMatchObject({ok: true, written: 1});
    expect(writes).toHaveLength(1);
    expect(writes[0][1]).toBe(H);
    expect(writes[0][2]).toEqual([{row: 2, value: 12.5}]);
  });
});

describe("opening.reconcile — ręczne powiązanie po ID bilansu", () => {
  const obRow = (id: number, first: string, last: string, email: string, hours: any) => ({
    "_docId": email, "ID": id, "Imię": first, "Nazwisko": last, "e-mail": email,
    "Godzinki Bilans otwarcia01.04.2026": hours, "członek stowarzyszenia": true,
  });
  const seed = (extraUsers: any[] = []) => new FakeFirestore({
    users_opening_balance_26: [obRow(54, "Dariusz", "Staniszewski", "darek@stary.pl", 16), obRow(162, "Jagoda", "Modrakowska", "jagoda@stary.pl", "")],
    users_active: [
      {_docId: "uD", email: "darek@nowy.pl", memberId: 150, profile: {firstName: "Darek", lastName: "Staniszewski"}},
      {_docId: "uJ", email: "jagoda@nowy.pl", memberId: 145, profile: {firstName: "Jagoda", lastName: "Koberstein"}},
      ...extraUsers,
    ],
  });
  const pools = (db: FakeFirestore, uid: string) => (db.dump("godzinki_ledger") as any[]).filter((l) => l.uid === uid && l.approvedBy === "opening_balance");

  it("bez obId: inny mail i inna forma imienia → brak dopasowania (jak dotąd)", async () => {
    const db = seed();
    const r = await reconcileOpeningBalanceTask.run({email: "darek@nowy.pl"}, ctx(db));
    expect(r.ok).toBe(true);
    expect((r.details as any).matched).toBe(0);
  });

  it("obId łączy mimo innego maila i imienia: pula 16 h, mail w bilansie → mail z aplikacji", async () => {
    const db = seed();
    const r = await reconcileOpeningBalanceTask.run({email: "darek@nowy.pl", obId: "54"}, ctx(db));
    expect(r.ok).toBe(true);
    expect(r.details).toMatchObject({matched: 1, hoursCreated: 1, emailUpdated: 1, obId: "54", obName: "Dariusz Staniszewski", obHours: 16});
    expect(pools(db, "uD").map((p) => p.amount)).toEqual([16]);
    const u = (db.dump("users_active") as any[]).find((x) => x.email === "darek@nowy.pl");
    expect(u).toMatchObject({openingMatch: true, openingMatchMethod: "manual"});
    expect(u.admin?.hours).toBeUndefined();
    expect((db.dump("users_opening_balance_26") as any[]).find((o) => o.ID === 54)["e-mail"]).toBe("darek@nowy.pl");
  });

  it("obId z 0 h: powiązanie bez puli", async () => {
    const db = seed();
    const r = await reconcileOpeningBalanceTask.run({email: "jagoda@nowy.pl", obId: 162}, ctx(db));
    expect(r.ok).toBe(true);
    expect(r.details).toMatchObject({matched: 1, hoursCreated: 0});
    expect(pools(db, "uJ")).toHaveLength(0);
  });

  it("obId nieistniejący / nie-liczba / bez maila → błąd bez zapisów", async () => {
    const db = seed();
    expect((await reconcileOpeningBalanceTask.run({email: "darek@nowy.pl", obId: "999"}, ctx(db))).message).toMatch(/Nie ma wiersza bilansu otwarcia o ID 999/);
    expect((await reconcileOpeningBalanceTask.run({email: "darek@nowy.pl", obId: "5a"}, ctx(db))).ok).toBe(false);
    expect((await reconcileOpeningBalanceTask.run({obId: "54"}, ctx(db))).ok).toBe(false);
    expect(db.dump("godzinki_ledger")).toHaveLength(0);
  });

  it("wiersz już powiązany z innym kontem → błąd z nazwą konta, bez zapisów", async () => {
    const db = seed([{_docId: "uX", email: "inny@x.pl", profile: {firstName: "Inny", lastName: "Ktoś"}, openingBalance: {ID: 54}}]);
    const r = await reconcileOpeningBalanceTask.run({email: "darek@nowy.pl", obId: "54"}, ctx(db));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/już powiązany z kontem: Inny Ktoś/);
    expect(db.dump("godzinki_ledger")).toHaveLength(0);
  });

  it("kolizja maila: mail z aplikacji jest już w innym wierszu bilansu → mail nie nadpisany", async () => {
    const db = seed();
    await (db as any).collection("users_opening_balance_26").doc("darek@nowy.pl").set(obRow(300, "Darek", "Inny", "darek@nowy.pl", 0));
    const r = await reconcileOpeningBalanceTask.run({email: "darek@nowy.pl", obId: "54"}, ctx(db));
    expect(r.details).toMatchObject({emailUpdated: 0, emailUpdateSkipped: 1});
    expect((db.dump("users_opening_balance_26") as any[]).find((o) => o.ID === 54)["e-mail"]).toBe("darek@stary.pl");
  });
});
