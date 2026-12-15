/**
 * Procedura nadawania Blach v4 (14.12.2026): konfiguracja z SETUP (5 e-maili Kapituły), nominacje (także zawieszeni),
 * jedna rekomendacja na kandydata (bez autorów i liczby zgłoszeń), automatyczne głosowanie (komplet albo termin,
 * brak głosu = NIE), przypomnienie, Zarząd (zatwierdzenie / zwrot → ponowne głosowanie), przyjęcie, ogłoszenie.
 */
import {describe, it, expect} from "vitest";
import {FakeFirestore} from "./helpers/fake_firestore";
import {
  parseBlachyConfig, faza, candidateKey, validateNominacja, nextNumer, canEditRegistry, buildRekomendacja, canNominateRole,
} from "../src/modules/blachy/blachy_procedura";
import {handleBlachyApi} from "../src/api/blachyApiHandler";
import {blachyAnnounceTask, blachyDailyTask, blachyRequestAcceptanceTask} from "../src/service/tasks/blachyProcedura";

const K = ["k1@x.pl", "k2@x.pl", "k3@x.pl", "k4@x.pl", "k5@x.pl"];

function vars(over: Record<string, string> = {}) {
  const v: Record<string, {value: string}> = {
    blachy_procedura: {value: "TRUE"},
    blachy_nominacje_od: {value: "01.09"},
    blachy_nominacje_do: {value: "30.09"},
    blachy_glosowanie_od: {value: "05.10"},
    blachy_glosowanie_do: {value: "20.10"},
    blachy_kapitula: {value: K.join(", ")},
    link_aplikacji: {value: "https://app.morzkulc.pl/"},
  };
  for (const [k, val] of Object.entries(over)) v[k] = {value: val};
  return v;
}

function user(uid: string, email: string, role = "rola_czlonek", first = uid, last = "Nowak", status = "status_aktywny") {
  return {_docId: uid, email, role_key: role, status_key: status, profile: {firstName: first, lastName: last}};
}

function seed(extra: Record<string, any[]> = {}, v = vars()) {
  const users = [
    user("ala", "ala@x.pl"), user("bob", "bob@x.pl", "rola_czlonek", "Bob", "Kowal"), user("sym", "sym@x.pl", "rola_sympatyk"),
    user("zar", "zar@x.pl", "rola_zarzad"), user("zaw", "zaw@x.pl", "rola_czlonek", "Zawieszony", "Kowal", "status_zawieszony"),
    user("kan", "kan@x.pl", "rola_kandydat", "Kandyd", "At"),
    ...K.map((e, i) => user(`k${i + 1}`, e, "rola_czlonek", `K${i + 1}`)),
  ];
  return new FakeFirestore({setup: [{_docId: "vars_members", vars: v}], users_active: users, ...extra});
}

function mkRes() {
  const out: any = {status: 0, body: null, html: ""};
  const res: any = {
    setHeader: () => res,
    type: () => res,
    status(c: number) {
      out.status = c;
      return res;
    },
    json(b: any) {
      out.body = b;
      return res;
    },
    send(h: string) {
      out.html = h;
      return res;
    },
  };
  return {res, out};
}

async function api(db: FakeFirestore, uid: string | null, method: string, route: string, body: any = {}, today = "2026-09-10", query: any = {}) {
  const {res, out} = mkRes();
  let pending: Promise<void> = Promise.resolve();
  const email = uid ? ((db.dump("users_active") as any[]).find((u) => u._docId === uid || u.uid === uid)?.email) : undefined;
  await handleBlachyApi({method, path: `/api/blachy/${route}`, headers: {}, body, query} as any, res, {
    db: db as any, sendPreflight: () => false, requireAllowedHost: () => true, setCorsHeaders: () => undefined,
    corsHandler: (_q: any, _s: any, f: any) => {
      pending = f();
    },
    requireIdToken: async () => (uid ? {decoded: {uid, email}} : {error: "no token"}),
    today: () => today,
  });
  await pending;
  return out;
}

function ctx(db: FakeFirestore) {
  const mails: Array<{to: string; subject: string; text: string}> = [];
  const workspace: any = {
    sendGenericEmailHtml: async (to: string, subject: string, text: string) => {
      mails.push({to, subject, text});
    },
  };
  const logger = {info: () => undefined, warn: () => undefined, error: () => undefined};
  return {c: {firestore: db as any, now: new Date(), dryRun: false, workspace, config: {} as any, logger}, mails};
}

const nom = (kandydat: any) => ({action: "add", data: {kandydat, obszary: ["Budowanie społeczności", "x"],
  zaslugi: "Organizuje wyjazdy od dziesięciu lat.", uzasadnienie: "Buduje społeczność klubu od lat."}});

describe("konfiguracja i reguły", () => {
  it("terminy z SETUP + domyślne; fazy (lektura między nominacjami a głosowaniem); Kapituła = 5 e-maili", () => {
    const cfg = parseBlachyConfig(vars(), "2026-05-01");
    expect([cfg.nominacjeOd, cfg.nominacjeDo, cfg.glosowanieOd, cfg.glosowanieDo]).toEqual(["2026-09-01", "2026-09-30", "2026-10-05", "2026-10-20"]);
    expect([cfg.przypomnienieGlosowaniaDni, cfg.ponowneDni]).toEqual([3, 7]);
    expect(cfg.kapitula).toEqual(K);
    expect(cfg.kapitulaOk).toBe(true);
    expect(faza(cfg, "2026-08-31")).toBe("przed");
    expect(faza(cfg, "2026-09-30")).toBe("nominacje");
    expect(faza(cfg, "2026-10-01")).toBe("lektura");
    expect(faza(cfg, "2026-10-05")).toBe("glosowanie");
    expect(faza(cfg, "2026-10-21")).toBe("zatwierdzenie");
    expect(parseBlachyConfig(vars({blachy_kapitula: K.slice(0, 4).join(",")}), "2026-05-01").kapitulaOk).toBe(false);
    expect(parseBlachyConfig(vars({blachy_kapitula: [...K.slice(0, 4), K[0]].join(";")}), "2026-05-01").kapitulaOk).toBe(false);
    expect(parseBlachyConfig(vars({blachy_kapitula: [...K.slice(0, 4), "zly-mail"].join(" ")}), "2026-05-01").kapitulaOk).toBe(false);
    expect(faza(parseBlachyConfig(vars({blachy_procedura: "FALSE"}), "2026-09-10"), "2026-09-10")).toBe("wylaczona");
    expect(canEditRegistry(cfg, "zar@x.pl", true)).toBe(true);
    expect(canEditRegistry(parseBlachyConfig(vars({blachy_edycja_zarzad: "FALSE"}), "2026-09-10"), K[2], false)).toBe(true);
  });

  it("zgłaszają członkowie, kandydaci, Zarząd, KR — także zawieszeni; nie sympatyk, kursant, pending", () => {
    expect(canNominateRole("rola_czlonek", "status_zawieszony")).toBe(true);
    expect(canNominateRole("rola_kandydat", "status_aktywny")).toBe(true);
    expect(canNominateRole("rola_sympatyk", "status_aktywny")).toBe(false);
    expect(canNominateRole("rola_kursant", "status_aktywny")).toBe(false);
    expect(canNominateRole("rola_czlonek", "status_pending")).toBe(false);
  });

  it("klucz kandydata, walidacja (spoza listy: imię i nazwisko wymagane), numeracja od 40", () => {
    expect(candidateKey({uid: "abc"})).toBe("u_abc");
    expect(candidateKey({imie: "Łukasz", nazwisko: "Opałka"})).toBe("n_lukasz_opalka");
    expect(candidateKey({imie: "łukasz ", nazwisko: " OPAŁKA"})).toBe("n_lukasz_opalka");
    expect(validateNominacja({kandydat: {ksywa: "Szczur"}, zaslugi: "x".repeat(30), uzasadnienie: "y".repeat(30)}).ok).toBe(false);
    expect(validateNominacja({kandydat: {}, zaslugi: "krótko", uzasadnienie: ""}).ok).toBe(false);
    expect(nextNumer([null, undefined])).toBe(40);
    expect(nextNumer([42, 50, null])).toBe(51);
  });

  it("rekomendacja: suma obszarów bez liczników, akapity bez autorów, duplikaty raz", () => {
    const r = buildRekomendacja([
      {obszary: ["Budowanie społeczności"], zaslugi: "Prowadzi spływy.\n\nUczy eskimosa.", uzasadnienie: "Serce klubu."},
      {obszary: ["Działalność szkoleniowa", "Budowanie społeczności"], zaslugi: "prowadzi  spływy", uzasadnienie: "Wzór dla młodych."},
    ], () => 0.5);
    expect(r.obszary).toEqual(["Działalność szkoleniowa", "Budowanie społeczności"]);
    expect(r.zaslugi.split("\n\n").sort()).toEqual(["Prowadzi spływy.", "Uczy eskimosa."]);
    expect(r.uzasadnienie.split("\n\n").sort()).toEqual(["Serce klubu.", "Wzór dla młodych."]);
  });
});

describe("nominacje", () => {
  it("członek zgłasza (dane z konta) + mail; zawieszony i kandydat też; sympatyk 403; poza oknem 409", async () => {
    const db = seed();
    const r = await api(db, "ala", "POST", "nominacja", nom({uid: "bob", imie: "Podróba"}));
    expect(r.status).toBe(200);
    const n = (db.dump("blachy_nominacje") as any[])[0];
    expect(n).toMatchObject({rok: 2026, autorEmail: "ala@x.pl", candidateKey: "u_bob", status: "zlozona", obszary: ["Budowanie społeczności"]});
    expect(n.kandydat).toMatchObject({imie: "Bob", nazwisko: "Kowal", email: "bob@x.pl"});
    expect((db.dump("service_jobs") as any[]).map((j) => j.taskId)).toEqual(["blachy.nominacjaMail"]);
    expect((await api(db, "zaw", "POST", "nominacja", nom({uid: "bob"}))).status).toBe(200);
    expect((await api(db, "kan", "POST", "nominacja", nom({uid: "bob"}))).status).toBe(200);
    expect((await api(db, "zaw", "GET", "stan")).body.canNominate).toBe(true);
    expect((await api(db, "sym", "POST", "nominacja", nom({uid: "bob"}))).status).toBe(403);
    expect((await api(db, "ala", "POST", "nominacja", nom({uid: "bob"}), "2026-10-01")).status).toBe(409);
  });

  it("blokady: siebie, osoba z Blachą, osoba z kontem wpisana ręcznie; moje zgłoszenia + wycofanie", async () => {
    const db = seed({blachy: [{_docId: "bo_1", imie: "Bob", nazwisko: "Kowal", email: "bob@x.pl"}]});
    expect((await api(db, "ala", "POST", "nominacja", nom({uid: "ala"}))).body.error).toMatch(/samego siebie/);
    expect((await api(db, "ala", "POST", "nominacja", nom({uid: "bob"}))).body.error).toMatch(/ma już Blachę/);
    expect((await api(db, "ala", "POST", "nominacja", nom({imie: "kandyd", nazwisko: "AT"}))).body.error).toMatch(/wybierz ją z listy/);
    const ok = await api(db, "ala", "POST", "nominacja", nom({imie: "Jan", nazwisko: "Obcy", klub: "KK Wiking"}));
    expect(ok.status).toBe(200);
    const st = await api(db, "ala", "GET", "stan");
    expect(st.body.moje.map((m: any) => m.label)).toEqual(["Jan Obcy (KK Wiking)"]);
    expect(st.body.kapitula).toEqual(["K1 Nowak", "K2 Nowak", "K3 Nowak", "K4 Nowak", "K5 Nowak"]);
    await api(db, "ala", "POST", "nominacja", {action: "withdraw", id: ok.body.id});
    expect((await api(db, "ala", "GET", "stan")).body.moje).toEqual([]);
  });
});

async function closedWithTwoCandidates() {
  const db = seed();
  await api(db, "ala", "POST", "nominacja", nom({uid: "bob"}));
  await api(db, "zaw", "POST", "nominacja", {action: "add", data: {kandydat: {uid: "bob"}, obszary: ["Działalność szkoleniowa"],
    zaslugi: "Uczy nowych ludzi od lat.", uzasadnienie: "Najlepszy instruktor klubu."}});
  await api(db, "ala", "POST", "nominacja", nom({uid: "sym"}));
  return db;
}

const vote = (db: FakeFirestore, uid: string, id: string, glos: string, today = "2026-10-06") =>
  api(db, uid, "POST", "kapitula", {action: "vote", id, glos}, today);

describe("Kapituła: rekomendacje i automatyczne głosowanie", () => {
  it("rekomendacja bez autorów i liczby zgłoszeń; tylko skład Kapituły; przed oknem bez głosowania", async () => {
    const db = await closedWithTwoCandidates();
    expect((await api(db, "ala", "GET", "kapitula", {}, "2026-10-01")).status).toBe(403);
    const r = await api(db, "k3", "GET", "kapitula", {}, "2026-10-01");
    expect(r.status).toBe(200);
    expect(r.body.glosowanie).toBe(false);
    const bob = r.body.kandydatury.find((k: any) => k.label === "Bob Kowal");
    expect(bob.rekomendacja.obszary).toEqual(["Działalność szkoleniowa", "Budowanie społeczności"]);
    expect(bob.rekomendacja.zaslugi).toMatch(/Uczy nowych/);
    expect(bob.rekomendacja.zaslugi).toMatch(/Organizuje wyjazdy/);
    const json = JSON.stringify(r.body);
    expect(json).not.toMatch(/ala@x\.pl|zaw@x\.pl|Zawieszony|nominacje|autor/);
    expect(bob.mogeGlosowac).toBe(false);
  });

  it("okno otwiera się samo; panel „do zagłosowania”; brak wyników cząstkowych; komplet → wyniki naraz; brak zapisu osoba↔głos", async () => {
    const db = await closedWithTwoCandidates();
    const g = await api(db, "k1", "GET", "kapitula", {}, "2026-10-05");
    expect([g.body.glosowanie, g.body.doZaglosowania, g.body.otwarte]).toEqual([true, 2, 2]);
    const [bob, sym] = ["2026_u_bob", "2026_u_sym"];
    expect((await vote(db, "ala", bob, "tak")).status).toBe(403);
    for (const k of ["k1", "k2", "k3", "k4", "k5"]) {
      expect((await vote(db, k, bob, k === "k5" ? "nie" : "tak")).status).toBe(200);
    }
    expect((await vote(db, "k1", bob, "tak")).status).toBe(409);
    const mid = await api(db, "k1", "GET", "kapitula", {}, "2026-10-06");
    expect(mid.body.doZaglosowania).toBe(1);
    expect(mid.body.wyniki).toBe(false);
    expect(mid.body.kandydatury.every((k: any) => k.wynik === null && k.decyzja === null)).toBe(true);
    for (const k of ["k1", "k2", "k3", "k4", "k5"]) await vote(db, k, sym, k === "k1" ? "tak" : "nie");
    const end = await api(db, "k2", "GET", "kapitula", {}, "2026-10-06");
    expect(end.body.wyniki).toBe(true);
    const b = end.body.kandydatury.find((k: any) => k.id === bob);
    expect([b.status, b.decyzja, b.wynik]).toEqual(["zakonczone", "wybrany", {tak: 4, nie: 1, brak: 0}]);
    expect(b.uzasadnienieKapituly).toMatch(/Najlepszy instruktor|Buduje społeczność/);
    expect(end.body.kandydatury.find((k: any) => k.id === sym).decyzja).toBe("niewybrany");
    const docs = db.dump("blachy_kandydatury") as any[];
    expect(JSON.stringify(docs.map((d) => d.oddali))).not.toMatch(/@/);
    expect(JSON.stringify(db.dump(`blachy_kandydatury/${bob}/tajne`))).not.toMatch(/@/);
  });

  it("po terminie: brak głosu = NIE, głosowanie zamknięte; niepoprawna Kapituła → nic się nie otwiera", async () => {
    const db = await closedWithTwoCandidates();
    await api(db, "k1", "GET", "kapitula", {}, "2026-10-05");
    for (const k of ["k1", "k2", "k3", "k4"]) await vote(db, k, "2026_u_bob", "tak");
    expect((await vote(db, "k5", "2026_u_bob", "tak", "2026-10-21")).body.error).toMatch(/zakończone/);
    const r = await api(db, "k1", "GET", "kapitula", {}, "2026-10-21");
    const bob = r.body.kandydatury.find((k: any) => k.id === "2026_u_bob");
    const sym = r.body.kandydatury.find((k: any) => k.id === "2026_u_sym");
    expect([bob.decyzja, bob.wynik]).toEqual(["wybrany", {tak: 4, nie: 0, brak: 1}]);
    expect([sym.decyzja, sym.wynik]).toEqual(["niewybrany", {tak: 0, nie: 0, brak: 5}]);

    const bad = await closedWithTwoCandidates();
    await bad.collection("setup").doc("vars_members").set({vars: vars({blachy_kapitula: K.slice(0, 4).join(",")})});
    const rb = await api(bad, "k1", "GET", "kapitula", {}, "2026-10-06");
    expect([rb.body.kapitulaOk, rb.body.glosowanie]).toEqual([false, false]);
  });
});

async function allVoted(db: FakeFirestore, today = "2026-10-06") {
  await api(db, "k1", "GET", "kapitula", {}, "2026-10-05");
  for (const k of ["k1", "k2", "k3", "k4", "k5"]) {
    await vote(db, k, "2026_u_bob", "tak", today);
    await vote(db, k, "2026_u_sym", "nie", today);
  }
}

describe("Zarząd, przyjęcie, ogłoszenie, sprzątanie", () => {
  it("pełny przebieg: zatwierdzenie → link przyjęcia → ogłoszenie (Rejestr nr 40, lista, zgłaszający)", async () => {
    const db = await closedWithTwoCandidates();
    expect((await api(db, "zar", "GET", "zarzad", {}, "2026-10-06")).body.gotowe).toBe(false);
    await allVoted(db);
    await api(db, "k3", "POST", "kapitula", {action: "uzasadnienie", id: "2026_u_bob", text: "Wieloletni organizator wypraw."}, "2026-10-21");
    expect((await api(db, "ala", "POST", "zarzad", {action: "approve", uchwala: "x"}, "2026-11-01")).status).toBe(403);
    const z = await api(db, "zar", "GET", "zarzad", {}, "2026-11-01");
    expect(z.body.wybrani.map((w: any) => w.label)).toEqual(["Bob Kowal"]);
    expect(z.body.gotowe).toBe(true);
    expect((await api(db, "zar", "POST", "zarzad", {action: "approve", uchwala: "12/2026"}, "2026-11-01")).status).toBe(200);
    expect((await api(db, "k3", "POST", "kapitula", {action: "uzasadnienie", id: "2026_u_bob", text: "zmiana"}, "2026-11-02")).status).toBe(409);

    const {c, mails} = ctx(db);
    await blachyRequestAcceptanceTask.run({rok: 2026}, c);
    expect(mails.map((m) => m.to)).toEqual(["bob@x.pl"]);
    const token = /t=([a-f0-9]{48})/.exec(mails[0].text)?.[1];
    expect((await api(db, "zar", "POST", "zarzad", {action: "announce"}, "2026-11-02")).body.error).toMatch(/potwierdzenie/);
    const page = await api(db, null, "GET", "przyjecie", {}, "2026-11-02", {t: token, d: "tak"});
    expect(page.html).toMatch(/Dziękujemy/);

    expect((await api(db, "zar", "POST", "zarzad", {action: "announce"}, "2026-11-02")).status).toBe(200);
    mails.length = 0;
    const res = await blachyAnnounceTask.run({rok: 2026}, c);
    expect(res.ok).toBe(true);
    const reg = (db.dump("blachy") as any[]).find((b) => b.zrodlo === "procedura");
    expect(reg).toMatchObject({imie: "Bob", nazwisko: "Kowal", rok: 2026, nr: 40, uzasadnienie: "Wieloletni organizator wypraw."});
    const lista = mails.find((m) => m.to === "lista@morzkulc.pl");
    expect(lista?.text).toMatch(/Bob Kowal/);
    expect(lista?.text).not.toMatch(/sym/);
    expect(mails.filter((m) => m.subject.includes("rozpatrzone")).map((m) => m.to).sort()).toEqual(["ala@x.pl", "ala@x.pl", "zaw@x.pl"]);
  });

  it("zwrot przez Zarząd → automatyczne ponowne głosowanie nad wskazanymi (7 dni), wyniki znów ukryte", async () => {
    const db = await closedWithTwoCandidates();
    expect((await api(db, "zar", "POST", "zarzad", {action: "return", powod: "x"}, "2026-10-06")).status).toBe(409);
    await allVoted(db);
    const r = await api(db, "zar", "POST", "zarzad", {action: "return", powod: "§5 — błąd", ids: ["2026_u_bob", "2026_u_sym"]}, "2026-11-01");
    expect([r.status, r.body.ponowne]).toEqual([200, 1]);
    const k = await api(db, "k1", "GET", "kapitula", {}, "2026-11-01");
    expect([k.body.wyniki, k.body.glosowanieDo, k.body.doZaglosowania, k.body.zwrot]).toEqual([false, "2026-11-07", 1, "§5 — błąd"]);
    expect(k.body.kandydatury.every((x: any) => x.wynik === null)).toBe(true);
    for (const v of ["k1", "k2", "k3", "k4", "k5"]) await vote(db, v, "2026_u_bob", "nie", "2026-11-02");
    const end = await api(db, "k1", "GET", "kapitula", {}, "2026-11-02");
    expect(end.body.wyniki).toBe(true);
    expect(end.body.kandydatury.find((x: any) => x.id === "2026_u_bob").decyzja).toBe("niewybrany");
    expect((await api(db, "zar", "GET", "zarzad", {}, "2026-11-02")).body.wybrani).toEqual([]);
  });

  it("zadanie dzienne: otwarcie nominacji raz, przypomnienie, rekomendacje (1 mail na osobę), głosowanie, przypomnienie z brakującymi, zamknięcie", async () => {
    const db = await closedWithTwoCandidates();
    const {c, mails} = ctx(db);
    await blachyDailyTask.run({today: "2026-09-01"}, c);
    await blachyDailyTask.run({today: "2026-09-02"}, c);
    expect(mails.filter((m) => m.to === "lista@morzkulc.pl").map((m) => m.subject)).toEqual(["Blachy Klubowe 2026: zgłaszanie kandydatów do 30 września 2026"]);
    await blachyDailyTask.run({today: "2026-09-23"}, c);
    expect(mails.at(-1)?.subject).toMatch(/jeszcze do/);
    mails.length = 0;
    await blachyDailyTask.run({today: "2026-10-01"}, c);
    const dossier = mails.filter((m) => m.subject.includes("rekomendacje"));
    expect(dossier.map((m) => m.to).sort()).toEqual([...K].sort());
    expect(dossier[0].text).toMatch(/Bob Kowal/);
    expect(dossier[0].text).not.toMatch(/ala@x\.pl|zaw@x\.pl|zgłoszeń:|Zgłasza/);
    expect(mails.find((m) => m.to === "lista@morzkulc.pl")?.text).not.toMatch(/Bob/);

    await blachyDailyTask.run({today: "2026-10-05"}, c);
    expect((db.dump("blachy_kandydatury") as any[]).every((k) => k.status === "otwarte")).toBe(true);
    for (const k of ["k1", "k2", "k3", "k4", "k5"]) await vote(db, k, "2026_u_bob", "tak");
    await vote(db, "k1", "2026_u_sym", "tak");
    mails.length = 0;
    await blachyDailyTask.run({today: "2026-10-16"}, c);
    expect(mails).toHaveLength(0);
    await blachyDailyTask.run({today: "2026-10-17"}, c);
    expect(mails.map((m) => m.to).sort()).toEqual([...K].sort());
    expect(mails[0].text).toMatch(/K2 Nowak, K3 Nowak, K4 Nowak, K5 Nowak/);
    expect(mails[0].text).not.toMatch(/K1 Nowak|Bob|sym/);
    mails.length = 0;
    await blachyDailyTask.run({today: "2026-10-18"}, c);
    expect(mails).toHaveLength(0);
    await blachyDailyTask.run({today: "2026-10-21"}, c);
    const sym = (db.dump("blachy_kandydatury") as any[]).find((k) => k.key === "u_sym");
    expect([sym.decyzja, sym.wynik]).toEqual(["niewybrany", {tak: 1, nie: 0, brak: 4}]);
  });
});
