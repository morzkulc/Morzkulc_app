/* eslint-disable require-jsdoc */
import type {Request, Response} from "express";
import * as logger from "firebase-functions/logger";
import * as admin from "firebase-admin";
import {effectiveRoleKey} from "../modules/users/member_standing";
import {norm} from "../modules/shared/text_utils";
import {todayWarsawIso} from "../modules/shared/date_range_utils";
import {BLACHY_COLLECTION, findInRegistry, personKey} from "../modules/blachy/blachy_registry";
import {
  KANDYDATURY_COLLECTION, NOMINACJE_COLLECTION, OBSZARY, PROG_WYBORU, SEATS,
  candidateKey, canNominateRole, faza, isKapitula, kandydatLabel, validateNominacja,
} from "../modules/blachy/blachy_procedura";
import {
  BlachyContext, castVote, compileKandydatury, enqueueJob, glosowanieDoEff, httpError, listKandydatury, loadBlachyContext,
  otworzGlosowanie, ponowneGlosowanie, stateRef, userName, zamknijGlosowanie,
} from "../modules/blachy/blachy_service";

type TokenCheck =
  | {error: string}
  | {decoded: {uid: string; email?: string}};

export type BlachyApiDeps = {
  db: FirebaseFirestore.Firestore;
  sendPreflight: (req: Request, res: Response) => boolean;
  requireAllowedHost: (req: Request, res: Response) => boolean;
  setCorsHeaders: (req: Request, res: Response) => void;
  corsHandler: any;
  requireIdToken: (req: Request) => Promise<TokenCheck>;
  today?: () => string;
};

/** role = rola efektywna (zawieszony → sympatyk); rawRole = rola z konta (do zgłaszania, regulamin v4 §3 pkt 2). */
type Me = {uid: string; email: string; name: string; role: string; rawRole: string; status: string};

const str = (v: any) => String(v == null ? "" : v).trim();
const ts = () => admin.firestore.FieldValue.serverTimestamp();

/**
 * /api/blachy/* — procedura nadawania Blach (regulamin v4, bez przewodniczącego — wszystko automatycznie):
 *  GET  stan        — faza, terminy, skład Kapituły, moje zgłoszenia, uprawnienia
 *  POST nominacja   — add / update / withdraw (członkowie, także zawieszeni; okno nominacji)
 *  GET  kapitula    — rekomendacje + moje głosowanie; wyniki dopiero po zamknięciu (tylko skład Kapituły)
 *  POST kapitula    — vote / uzasadnienie
 *  GET  zarzad      — wyniki do zatwierdzenia (rola zarząd)
 *  POST zarzad      — approve / return (automatyczne ponowne głosowanie) / accept_manual / announce
 *  GET  przyjecie   — link z maila do wyróżnionego (bez logowania; token)
 */
export async function handleBlachyApi(req: Request, res: Response, deps: BlachyApiDeps) {
  const {sendPreflight, requireAllowedHost, setCorsHeaders, corsHandler, db} = deps;
  if (sendPreflight(req, res)) return;
  if (!requireAllowedHost(req, res)) return;
  setCorsHeaders(req, res);

  corsHandler(req, res, async () => {
    const route = str(req.path || (req as any).url).split("?")[0].replace(/\/+$/, "").split("/").pop() || "";
    const today = deps.today ? deps.today() : todayWarsawIso();
    try {
      if (route === "przyjecie" && req.method === "GET") {
        await przyjecie(req, res, db);
        return;
      }
      const tokenCheck = await deps.requireIdToken(req);
      if ("error" in tokenCheck) {
        res.status(401).json({error: tokenCheck.error});
        return;
      }
      const uSnap = await db.collection("users_active").doc(tokenCheck.decoded.uid).get();
      const u = (uSnap.data() as any) || {};
      const me: Me = {
        uid: tokenCheck.decoded.uid,
        email: norm(tokenCheck.decoded.email || u.email).toLowerCase(),
        name: userName(u),
        role: effectiveRoleKey(u),
        rawRole: norm(u.role_key),
        status: norm(u.status_key),
      };
      const ctx = await loadBlachyContext(db, today);
      const key = `${req.method} ${route}`;
      if (key === "GET stan") return void res.status(200).json(await stan(db, ctx, me, today));
      if (key === "POST nominacja") return void res.status(200).json(await nominacja(db, ctx, me, today, req.body));
      if (key === "GET kapitula") return void res.status(200).json(await kapitulaGet(db, ctx, me, today));
      if (key === "POST kapitula") return void res.status(200).json(await kapitulaPost(db, ctx, me, today, req.body));
      if (key === "GET zarzad") return void res.status(200).json(await zarzadGet(db, ctx, me, today));
      if (key === "POST zarzad") return void res.status(200).json(await zarzadPost(db, ctx, me, today, req.body));
      res.status(404).json({error: "Not found"});
    } catch (err: any) {
      if (err?.status) {
        res.status(err.status).json({error: err.message, ...(err.fields ? {fields: err.fields} : {})});
        return;
      }
      logger.error("blachyApi failed", {route, message: err?.message, stack: err?.stack});
      res.status(500).json({error: "Server error", message: err?.message || String(err)});
    }
  });
}

const canNominate = (me: Me) => canNominateRole(me.rawRole, me.status);

async function usersByEmail(db: FirebaseFirestore.Firestore) {
  const s = await db.collection("users_active").get();
  const m = new Map<string, any>();
  s.docs.forEach((d) => m.set(norm((d.data() as any).email).toLowerCase(), {uid: d.id, ...(d.data() as any)}));
  return {all: s.docs.map((d) => ({uid: d.id, ...(d.data() as any)})), byEmail: m};
}

async function registry(db: FirebaseFirestore.Firestore) {
  return (await db.collection(BLACHY_COLLECTION).get()).docs.map((d) => ({id: d.id, d: d.data() as any}));
}

// ── stan ────────────────────────────────────────────────────────────────────
async function stan(db: FirebaseFirestore.Firestore, ctx: BlachyContext, me: Me, today: string) {
  const {cfg} = ctx;
  const f = faza(cfg, today);
  const users = await usersByEmail(db);
  const nameOf = (e: string) => (e ? (users.byEmail.get(e) ? userName(users.byEmail.get(e)) : e) : "");
  const st = (await stateRef(db, cfg.rok).get()).data() as any || {};
  const moje = cfg.wlaczona ? (await db.collection(NOMINACJE_COLLECTION).where("autorUid", "==", me.uid).get()).docs
    .map((d) => ({id: d.id, ...(d.data() as any)}))
    .filter((n) => n.rok === cfg.rok && n.status !== "wycofana")
    .map((n) => ({id: n.id, kandydat: n.kandydat, label: kandydatLabel(n.kandydat || {}), obszary: n.obszary || [],
      zaslugi: n.zaslugi, uzasadnienie: n.uzasadnienie, status: n.status})) : [];

  let osoby: Array<{uid: string; label: string; hasBlacha: boolean}> | undefined;
  if (f === "nominacje" && canNominate(me)) {
    const reg = await registry(db);
    osoby = users.all
      .filter((u) => u.uid !== me.uid && userName(u))
      .map((u) => ({
        uid: u.uid, label: userName(u),
        hasBlacha: Boolean(findInRegistry(reg, {email: norm(u.email).toLowerCase(), memberId: u.memberId ?? null,
          imie: str(u.profile?.firstName), nazwisko: str(u.profile?.lastName)})),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "pl"));
  }

  return {
    ok: true, rok: cfg.rok, faza: f, wlaczona: cfg.wlaczona,
    terminy: {nominacjeOd: cfg.nominacjeOd, nominacjeDo: cfg.nominacjeDo, glosowanieOd: cfg.glosowanieOd,
      glosowanieDo: glosowanieDoEff(cfg, st), zatwierdzenieDo: cfg.zatwierdzenieDo},
    ponowne: Boolean(st.ponowne?.do) && !st.wynikiAt,
    kapitula: cfg.kapitula.map(nameOf),
    obszary: OBSZARY,
    canNominate: f === "nominacje" && canNominate(me),
    isKapitula: isKapitula(cfg, me.email),
    kapitulaOk: cfg.kapitulaOk,
    isZarzad: me.role === "rola_zarzad",
    ogloszono: Boolean(st.ogloszenieAt),
    moje,
    ...(osoby ? {osoby} : {}),
  };
}

// ── nominacje (§3) ──────────────────────────────────────────────────────────
async function nominacja(db: FirebaseFirestore.Firestore, ctx: BlachyContext, me: Me, today: string, body: any) {
  const {cfg} = ctx;
  if (faza(cfg, today) !== "nominacje") throw httpError(409, "Nominacje są zamknięte");
  if (!canNominate(me)) throw httpError(403, "Kandydatów zgłaszają członkowie Klubu");
  const action = norm(body?.action);
  const col = db.collection(NOMINACJE_COLLECTION);

  if (action === "withdraw" || action === "update") {
    const ref = col.doc(str(body?.id));
    const s = await ref.get();
    const n = s.data() as any;
    if (!s.exists || n.autorUid !== me.uid || n.status !== "zlozona") throw httpError(404, "Nie ma takiego zgłoszenia");
    if (action === "withdraw") {
      await ref.update({status: "wycofana", updatedAt: ts()});
      return {ok: true};
    }
  }
  if (action !== "add" && action !== "update") throw httpError(400, "Nieznana akcja");

  const v = validateNominacja(body?.data);
  if (!v.ok) throw Object.assign(httpError(400, "Popraw pola"), {fields: v.fields});
  const kandydat = {...v.data.kandydat};
  let memberId: number | null = null;
  if (kandydat.uid) {
    const us = await db.collection("users_active").doc(kandydat.uid).get();
    if (!us.exists) throw httpError(400, "Nie ma takiej osoby");
    const u = us.data() as any;
    kandydat.imie = str(u.profile?.firstName);
    kandydat.nazwisko = str(u.profile?.lastName);
    kandydat.ksywa = str(u.profile?.nickname);
    kandydat.email = norm(u.email).toLowerCase();
    kandydat.klub = "";
    memberId = u.memberId ?? null;
  }
  if (kandydat.uid === me.uid || (kandydat.email && kandydat.email === me.email)) throw httpError(409, "Nie można zgłosić samego siebie (§3 pkt 2)");
  if (!kandydat.uid) {
    // Osoba z kontem tylko z listy — inaczej zgłoszenia na nią nie połączą się automatycznie.
    const pk = personKey(kandydat.imie, kandydat.nazwisko);
    const users = (await db.collection("users_active").get()).docs.map((d) => d.data() as any);
    if (users.some((u) => personKey(str(u.profile?.firstName), str(u.profile?.lastName)) === pk)) {
      throw httpError(409, "Ta osoba ma konto w aplikacji: wybierz ją z listy");
    }
  }
  const hit = findInRegistry(await registry(db), {email: kandydat.email, memberId, imie: kandydat.imie, nazwisko: kandydat.nazwisko});
  if (hit) throw httpError(409, "Ta osoba ma już Blachę Klubową (Rejestr Blach)");

  const doc = {
    rok: cfg.rok, kandydat, candidateKey: candidateKey(kandydat), obszary: v.data.obszary,
    zaslugi: v.data.zaslugi, uzasadnienie: v.data.uzasadnienie, updatedAt: ts(),
  };
  if (action === "update") {
    await col.doc(str(body?.id)).update(doc);
    return {ok: true, id: str(body?.id)};
  }
  const ref = col.doc();
  await ref.set({...doc, autorUid: me.uid, autorEmail: me.email, autorName: me.name, status: "zlozona", createdAt: ts()});
  await enqueueJob(db, "blachy.nominacjaMail", {id: ref.id});
  return {ok: true, id: ref.id};
}

// ── Kapituła (§4–§5) ────────────────────────────────────────────────────────
function requireKapitula(ctx: BlachyContext, me: Me) {
  if (!isKapitula(ctx.cfg, me.email)) throw httpError(403, "Tylko dla składu Kapituły");
}

/** Wszystko automatycznie: otwarcie w oknie z SETUP, zamknięcie przy komplecie albo po terminie. */
async function syncGlosowanie(db: FirebaseFirestore.Firestore, ctx: BlachyContext, today: string) {
  await otworzGlosowanie(db, ctx.cfg, today);
  await zamknijGlosowanie(db, ctx.cfg, today);
}

async function kapitulaGet(db: FirebaseFirestore.Firestore, ctx: BlachyContext, me: Me, today: string) {
  requireKapitula(ctx, me);
  const {cfg} = ctx;
  const f = faza(cfg, today);
  if (f !== "przed" && f !== "nominacje" && f !== "wylaczona") {
    await compileKandydatury(db, cfg.rok);
    await syncGlosowanie(db, ctx, today);
  }
  const st = (await stateRef(db, cfg.rok).get()).data() as any || {};
  const wyniki = Boolean(st.wynikiAt);
  const kands = await listKandydatury(db, cfg.rok);
  const mySeat = (k: any) => Object.entries(k.glosujacy || {}).find(([, e]) => e === me.email)?.[0] || null;
  const otwarte = kands.filter((k) => k.status === "otwarte");
  const doZaglosowania = otwarte.filter((k) => {
    const s = mySeat(k);
    return s && !(k.oddali || []).includes(s);
  }).length;
  return {
    ok: true, rok: cfg.rok, faza: f, seats: SEATS, prog: PROG_WYBORU,
    kapitulaOk: cfg.kapitulaOk,
    glosowanieOd: cfg.glosowanieOd, glosowanieDo: glosowanieDoEff(cfg, st),
    glosowanie: otwarte.length > 0, wyniki, doZaglosowania, otwarte: otwarte.length,
    zwrot: st.zwrot?.powod || null, zatwierdzono: Boolean(st.zatwierdzenie), ogloszono: Boolean(st.ogloszenieAt),
    // Bez liczby zgłoszeń, autorów i postępu innych osób — tylko rekomendacja i MÓJ głos.
    kandydatury: kands.map((k) => {
      const s = mySeat(k);
      return {
        id: k.id, label: k.label, spozaKlubu: !str(k.kandydat?.uid), status: k.status,
        rekomendacja: k.rekomendacja || null,
        mogeGlosowac: k.status === "otwarte" && Boolean(s) && !(k.oddali || []).includes(s as string),
        oddalemJa: Boolean(s && (k.oddali || []).includes(s)),
        wynik: wyniki && k.status === "zakonczone" ? k.wynik : null,
        decyzja: wyniki && k.status === "zakonczone" ? k.decyzja : null,
        uzasadnienieKapituly: wyniki ? str(k.uzasadnienieKapituly) : "",
        przyjecie: k.przyjecie?.status || null,
      };
    }),
  };
}

async function kapitulaPost(db: FirebaseFirestore.Firestore, ctx: BlachyContext, me: Me, today: string, body: any) {
  requireKapitula(ctx, me);
  const {cfg} = ctx;
  const action = norm(body?.action);
  const ref = db.collection(KANDYDATURY_COLLECTION).doc(str(body?.id));
  const snap = await ref.get();
  if (!snap.exists) throw httpError(404, "Nie ma takiej kandydatury");
  const k = snap.data() as any;
  if (k.rok !== cfg.rok) throw httpError(409, "Kandydatura z innego roku");
  const st = (await stateRef(db, cfg.rok).get()).data() as any || {};

  if (action === "vote") {
    const glos = norm(body?.glos);
    if (glos !== "tak" && glos !== "nie") throw httpError(400, "Głos: tak albo nie");
    if (today > glosowanieDoEff(cfg, st)) throw httpError(409, "Głosowanie zakończone");
    await castVote(db, ref.id, me.email, glos);
    await zamknijGlosowanie(db, cfg, today);
    return {ok: true};
  }
  if (action === "uzasadnienie") {
    if (!st.wynikiAt || k.decyzja !== "wybrany") throw httpError(409, "Uzasadnienie dotyczy kandydatów wybranych, po zakończeniu głosowania");
    if (st.zatwierdzenie) throw httpError(409, "Wyniki są już zatwierdzone przez Zarząd");
    await ref.update({uzasadnienieKapituly: str(body?.text).slice(0, 4000), updatedAt: ts()});
    return {ok: true};
  }
  throw httpError(400, "Nieznana akcja");
}

// ── Zarząd (§5 pkt 5, 7) ────────────────────────────────────────────────────
async function zarzadGet(db: FirebaseFirestore.Firestore, ctx: BlachyContext, me: Me, today: string) {
  if (me.role !== "rola_zarzad") throw httpError(403, "Tylko Zarząd");
  const {cfg} = ctx;
  await syncGlosowanie(db, ctx, today);
  const st = (await stateRef(db, cfg.rok).get()).data() as any || {};
  const kands = await listKandydatury(db, cfg.rok);
  return {
    ok: true, rok: cfg.rok,
    // Bez liczby kandydatur (tajna, §7): tylko czy głosowanie się skończyło i kogo wybrano.
    gotowe: gotowe(st, kands, cfg.glosowanieDo, today),
    // Zarząd widzi wyłącznie wybranych (reszta jest tajna, §7).
    wybrani: (st.wynikiAt ? kands : []).filter((k) => k.decyzja === "wybrany").map((k) => ({
      id: k.id, label: k.label, uzasadnienie: str(k.uzasadnienieKapituly), przyjecie: k.przyjecie?.status || null,
      maMail: Boolean(str(k.kandydat?.email)),
    })),
    zatwierdzenie: st.zatwierdzenie ? {uchwala: st.zatwierdzenie.uchwala, przez: st.zatwierdzenie.by} : null,
    zwrot: st.zwrot?.powod || null,
    ogloszono: Boolean(st.ogloszenieAt),
  };
}

/** Głosowanie zakończone (wyniki odsłonięte) albo nie było kandydatów, a okno minęło. */
function gotowe(st: any, kands: any[], glosowanieDo: string, today: string): boolean {
  return Boolean(st.wynikiAt) || (!kands.length && today > glosowanieDo);
}

async function zarzadPost(db: FirebaseFirestore.Firestore, ctx: BlachyContext, me: Me, today: string, body: any) {
  if (me.role !== "rola_zarzad") throw httpError(403, "Tylko Zarząd");
  const {cfg} = ctx;
  const sRef = stateRef(db, cfg.rok);
  const st = (await sRef.get()).data() as any || {};
  if (st.ogloszenieAt) throw httpError(409, "Wyniki już ogłoszone");
  const kands = await listKandydatury(db, cfg.rok);
  const wybrani = kands.filter((k) => k.decyzja === "wybrany");
  const action = norm(body?.action);

  if (action === "approve") {
    if (!gotowe(st, kands, cfg.glosowanieDo, today)) throw httpError(409, "Kapituła nie zakończyła głosowania");
    if (wybrani.some((k) => !str(k.uzasadnienieKapituly))) throw httpError(409, "Kapituła nie dodała uzasadnień dla wszystkich wybranych");
    const uchwala = str(body?.uchwala).slice(0, 200);
    if (!uchwala) throw httpError(400, "Podaj numer / datę uchwały");
    await sRef.set({zatwierdzenie: {uchwala, by: me.email, at: ts()}, zwrot: admin.firestore.FieldValue.delete()}, {merge: true});
    await enqueueJob(db, "blachy.requestAcceptance", {rok: cfg.rok});
    return {ok: true};
  }
  if (action === "return") {
    const powod = str(body?.powod).slice(0, 2000);
    if (!powod) throw httpError(400, "Podaj, który przepis regulaminu został naruszony");
    if (!st.wynikiAt) throw httpError(409, "Zwrot możliwy po zakończeniu głosowania Kapituły");
    // Zarząd zna tylko wybranych — może wskazać ich albo (pusta lista) zwrócić całe głosowanie.
    const ids = (Array.isArray(body?.ids) ? body.ids : []).map(str).filter((id: string) => wybrani.some((w) => w.id === id));
    const n = await ponowneGlosowanie(db, cfg, today, ids);
    await sRef.set({zwrot: {powod, by: me.email, at: ts()}, zatwierdzenie: admin.firestore.FieldValue.delete()}, {merge: true});
    return {ok: true, ponowne: n};
  }
  if (action === "accept_manual") {
    const k = wybrani.find((x) => x.id === str(body?.id));
    const status = norm(body?.status);
    if (!k || !st.zatwierdzenie || (status !== "przyjeta" && status !== "odmowa")) throw httpError(409, "Nie można zmienić statusu przyjęcia");
    await k.ref.update({"przyjecie.status": status, "przyjecie.recznie": me.email, "updatedAt": ts()});
    return {ok: true};
  }
  if (action === "announce") {
    if (!st.zatwierdzenie) throw httpError(409, "Najpierw zatwierdź wyniki uchwałą");
    if (wybrani.some((k) => !["przyjeta", "odmowa"].includes(k.przyjecie?.status))) throw httpError(409, "Czekamy na potwierdzenie przyjęcia przez wszystkich wyróżnionych");
    await sRef.set({ogloszenieZlecone: ts()}, {merge: true});
    await enqueueJob(db, "blachy.announce", {rok: cfg.rok});
    return {ok: true};
  }
  throw httpError(400, "Nieznana akcja");
}

// ── Potwierdzenie przyjęcia (link z maila, bez logowania) ───────────────────

async function przyjecie(req: Request, res: Response, db: FirebaseFirestore.Firestore) {
  const token = str(req.query?.t);
  const decyzja = norm(req.query?.d) === "nie" ? "odmowa" : "przyjeta";
  const page = (msg: string) => res.status(200).type("html").send(
    "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>SKK Morzkulc</title>" +
    `<div style="font-family:Arial,sans-serif;max-width:560px;margin:60px auto;padding:0 16px;font-size:17px;line-height:1.5">${msg}</div>`);
  if (!/^[a-f0-9]{48}$/.test(token)) return void page("Nieprawidłowy link.");
  const q = await db.collection(KANDYDATURY_COLLECTION).where("przyjecie.token", "==", token).limit(1).get();
  if (q.empty) return void page("Link wygasł albo jest nieprawidłowy.");
  const ref = q.docs[0].ref;
  const k = q.docs[0].data() as any;
  if (k.przyjecie?.status !== "oczekuje") return void page("Odpowiedź została już zapisana. Dziękujemy.");
  await ref.update({"przyjecie.status": decyzja, "przyjecie.at": ts()});
  page(decyzja === "przyjeta" ?
    "Dziękujemy. Potwierdzenie przyjęcia Blachy Klubowej Morzkulca zostało zapisane. Do ogłoszenia prosimy o zachowanie tej informacji dla siebie." :
    "Dziękujemy za odpowiedź. Zapisaliśmy, że nie przyjmujesz wyróżnienia.");
}
