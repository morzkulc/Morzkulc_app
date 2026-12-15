/**
 * Operacje procedury Blach na Firestore — wspólne dla endpointu /api/blachy/* i tasków blachy.*.
 */
import * as admin from "firebase-admin";
import * as crypto from "crypto";
import {getServiceConfig} from "../../service/service_config";
import {minusDays} from "../shared/date_range_utils";
import {
  BlachyConfig, KANDYDATURY_COLLECTION, NOMINACJE_COLLECTION, PROCEDURA_COLLECTION, PROG_WYBORU, SEATS,
  buildRekomendacja, candidateKey, faza, kandydatLabel, parseBlachyConfig,
} from "./blachy_procedura";
import {DossierItem} from "./blachy_mail";

const str = (v: any) => String(v == null ? "" : v).trim();
const ts = () => admin.firestore.FieldValue.serverTimestamp();

export type BlachyContext = {cfg: BlachyConfig; appUrl: string; regulaminUrl: string; listaEmail: string; vars: Record<string, any>};

export async function loadBlachyContext(db: FirebaseFirestore.Firestore, todayIso: string): Promise<BlachyContext> {
  const snap = await db.collection("setup").doc("vars_members").get();
  const vars = ((snap.data() as any)?.vars || {}) as Record<string, any>;
  return {
    cfg: parseBlachyConfig(vars, todayIso),
    appUrl: str(vars?.link_aplikacji?.value) || "https://app.morzkulc.pl/",
    regulaminUrl: str(vars?.regulaminy?.value) || str(vars?.regulamin_url?.value),
    listaEmail: getServiceConfig().listaGroupEmail,
    vars,
  };
}

export function stateRef(db: FirebaseFirestore.Firestore, rok: number) {
  return db.collection(PROCEDURA_COLLECTION).doc(String(rok));
}

export function userName(u: any): string {
  const p = u?.profile || {};
  const full = [str(p.firstName), str(p.lastName)].filter(Boolean).join(" ");
  const nick = str(p.nickname);
  return full ? (nick ? `${full} „${nick}”` : full) : (nick || str(u?.email) || str(u?.displayName));
}

/**
 * Zbiera zgłoszenia roku w kandydatury (jedna na osobę — klucz z konta albo imienia i nazwiska)
 * i ZAMRAŻA jedną rekomendację na kandydata (bez autorów i liczby zgłoszeń, regulamin v4 §3 pkt 4).
 * Wołane dopiero po zamknięciu nominacji. Idempotentne: dokłada tylko nieprzypisane zgłoszenia.
 */
export async function compileKandydatury(db: FirebaseFirestore.Firestore, rok: number): Promise<number> {
  const noms = await db.collection(NOMINACJE_COLLECTION).where("rok", "==", rok).get();
  let added = 0;
  for (const d of noms.docs) {
    const n = d.data() as any;
    if (n.status !== "zlozona" || n.kandydaturaId) continue;
    const key = str(n.candidateKey) || candidateKey(n.kandydat || {});
    const id = `${rok}_${key}`;
    const ref = db.collection(KANDYDATURY_COLLECTION).doc(id);
    const ex = await ref.get();
    if (ex.exists) {
      const ids: string[] = ((ex.data() as any)?.nominacjeIds || []);
      await ref.update({nominacjeIds: [...ids, d.id], rekomendacja: null, updatedAt: ts()});
    } else {
      await ref.set({
        rok, key, kandydat: n.kandydat || {}, label: kandydatLabel(n.kandydat || {}),
        nominacjeIds: [d.id], status: "zgloszona", glosujacy: {}, oddali: [], rekomendacja: null,
        decyzja: null, wynik: null, uzasadnienieKapituly: "", przyjecie: null,
        createdAt: ts(), updatedAt: ts(),
      });
    }
    await d.ref.update({kandydaturaId: id});
    added++;
  }
  for (const k of await listKandydatury(db, rok)) {
    if (k.rekomendacja) continue;
    const ns = await Promise.all((k.nominacjeIds || []).map((nid: string) => db.collection(NOMINACJE_COLLECTION).doc(nid).get()));
    await k.ref.update({rekomendacja: buildRekomendacja(ns.filter((x) => x.exists).map((x) => x.data() as any)), updatedAt: ts()});
  }
  return added;
}

export async function listKandydatury(db: FirebaseFirestore.Firestore, rok: number) {
  const s = await db.collection(KANDYDATURY_COLLECTION).where("rok", "==", rok).get();
  return s.docs.map((d) => ({id: d.id, ref: d.ref, ...(d.data() as any)}))
    .sort((a, b) => str(a.label).localeCompare(str(b.label), "pl"));
}

/** Treść zestawienia dla Kapituły: wyłącznie zamrożone rekomendacje (bez autorów i liczby zgłoszeń). */
export async function buildDossier(db: FirebaseFirestore.Firestore, rok: number): Promise<DossierItem[]> {
  return (await listKandydatury(db, rok)).map((k) => ({
    label: str(k.label),
    spozaKlubu: !str(k.kandydat?.uid),
    rekomendacja: k.rekomendacja || {obszary: [], zaslugi: "", uzasadnienie: ""},
  }));
}

/** Efektywny koniec okna głosowania: ponowne głosowanie po zwrocie przez Zarząd albo termin z SETUP. */
export function glosowanieDoEff(cfg: BlachyConfig, st: any): string {
  return str(st?.ponowne?.do) || cfg.glosowanieDo;
}

/** Miejsca w głosowaniu: „1”…„5” → e-mail (kolejność z SETUP). W „oddali” zapisujemy tylko numer miejsca. */
function glosujacyMap(cfg: BlachyConfig): Record<string, string> {
  const m: Record<string, string> = {};
  cfg.kapitula.forEach((e, i) => (m[String(i + 1)] = e));
  return m;
}

function openFields(cfg: BlachyConfig) {
  return {status: "otwarte", glosujacy: glosujacyMap(cfg), oddali: [], wynik: null, decyzja: null, updatedAt: ts()};
}

/**
 * Otwiera głosowanie nad WSZYSTKIMI kandydaturami — automatycznie, raz, w oknie z SETUP.
 * Bez poprawnej Kapituły (5 e-maili) nic się nie otwiera.
 */
export async function otworzGlosowanie(db: FirebaseFirestore.Firestore, cfg: BlachyConfig, today: string): Promise<boolean> {
  if (!cfg.kapitulaOk || faza(cfg, today) !== "glosowanie") return false;
  const sRef = stateRef(db, cfg.rok);
  const st = (await sRef.get()).data() as any || {};
  if (st.glosowanieOtwarteAt) return false;
  await compileKandydatury(db, cfg.rok);
  for (const k of await listKandydatury(db, cfg.rok)) {
    if (k.status !== "zgloszona") continue;
    await k.ref.collection("tajne").doc("wynik").set({tak: 0, nie: 0});
    await k.ref.update(openFields(cfg));
  }
  await sRef.set({glosowanieOtwarteAt: ts()}, {merge: true});
  return true;
}

/**
 * Tajny głos (§5). W jednej transakcji: dopisanie NUMERU MIEJSCA do „oddali" i zwiększenie sumy
 * TAK/NIE w osobnym dokumencie. Nie powstaje żaden zapis łączący osobę z głosem. Głosu nie można zmienić.
 */
export async function castVote(db: FirebaseFirestore.Firestore, kandId: string, voterEmail: string, glos: "tak" | "nie") {
  const ref = db.collection(KANDYDATURY_COLLECTION).doc(kandId);
  const tallyRef = ref.collection("tajne").doc("wynik");
  return db.runTransaction(async (tx) => {
    const [s, t] = await Promise.all([tx.get(ref), tx.get(tallyRef)]);
    const k = s.data() as any;
    if (!s.exists || k.status !== "otwarte") throw httpError(409, "Głosowanie nie jest otwarte");
    const seat = Object.entries(k.glosujacy || {}).find(([, e]) => str(e) === str(voterEmail).toLowerCase())?.[0];
    if (!seat) throw httpError(403, "Nie głosujesz w tej sprawie");
    const oddali: string[] = k.oddali || [];
    if (oddali.includes(seat)) throw httpError(409, "Głos już oddany");
    const tally = {tak: Number((t.data() as any)?.tak || 0), nie: Number((t.data() as any)?.nie || 0)};
    tally[glos] += 1;
    tx.set(tallyRef, tally);
    tx.update(ref, {oddali: [...oddali, seat], updatedAt: ts()});
    return {ok: true};
  });
}

/** E-maile osób z Kapituły, które nie oddały jeszcze wszystkich głosów (w otwartych kandydaturach). */
export function brakujacyGlosujacy(kands: any[]): string[] {
  const out = new Set<string>();
  for (const k of kands) {
    if (k.status !== "otwarte") continue;
    for (const [seat, e] of Object.entries(k.glosujacy || {})) {
      if (!(k.oddali || []).includes(seat)) out.add(str(e));
    }
  }
  return [...out];
}

/**
 * Zamknięcie głosowania (§5): gdy oddano komplet głosów na wszystkich kandydatów albo minął koniec
 * okna. Brak głosu = NIE. Wyniki odsłaniają się naraz dla wszystkich kandydatów (znacznik wynikiAt).
 * Uzasadnienie wybranych wstępnie = rekomendacja (Kapituła może je poprawić).
 */
export async function zamknijGlosowanie(db: FirebaseFirestore.Firestore, cfg: BlachyConfig, today: string): Promise<boolean> {
  const sRef = stateRef(db, cfg.rok);
  const st = (await sRef.get()).data() as any || {};
  const otwarte = (await listKandydatury(db, cfg.rok)).filter((k) => k.status === "otwarte");
  if (!otwarte.length) return false;
  const miejsc = (k: any) => Object.keys(k.glosujacy || {}).length || SEATS;
  const komplet = otwarte.every((k) => (k.oddali || []).length >= miejsc(k));
  if (!komplet && today <= glosowanieDoEff(cfg, st)) return false;
  for (const k of otwarte) {
    const t = (await k.ref.collection("tajne").doc("wynik").get()).data() as any || {};
    const tak = Number(t.tak || 0);
    const nie = Number(t.nie || 0);
    const brak = Math.max(0, miejsc(k) - (k.oddali || []).length);
    const decyzja = tak >= PROG_WYBORU ? "wybrany" : "niewybrany";
    await k.ref.update({
      status: "zakonczone", wynik: {tak, nie, brak}, decyzja,
      uzasadnienieKapituly: decyzja === "wybrany" ? (str(k.uzasadnienieKapituly) || str(k.rekomendacja?.uzasadnienie)) : "",
      updatedAt: ts(),
    });
  }
  await sRef.set({wynikiAt: ts()}, {merge: true});
  return true;
}

/**
 * Zwrot przez Zarząd (regulamin v4 §6 pkt 1): automatyczne ponowne głosowanie nad wskazanymi
 * kandydatami (pusta lista = wszyscy) przez `ponowneDni` dni od dziś, na tych samych zasadach.
 */
export async function ponowneGlosowanie(db: FirebaseFirestore.Firestore, cfg: BlachyConfig, today: string, ids: string[]): Promise<number> {
  if (!cfg.kapitulaOk) throw httpError(409, "Skład Kapituły w SETUP jest niepoprawny (potrzeba 5 e-maili)");
  const kands = (await listKandydatury(db, cfg.rok)).filter((k) => k.status === "zakonczone");
  const cel = ids.length ? kands.filter((k) => ids.includes(k.id)) : kands;
  if (!cel.length) throw httpError(400, "Wskaż kandydatów do ponownego głosowania");
  for (const k of cel) {
    await k.ref.collection("tajne").doc("wynik").set({tak: 0, nie: 0});
    await k.ref.update({...openFields(cfg), uzasadnienieKapituly: "", przyjecie: null});
  }
  await stateRef(db, cfg.rok).set({
    ponowne: {od: today, do: minusDays(today, -(cfg.ponowneDni - 1))},
    wynikiAt: admin.firestore.FieldValue.delete(),
  }, {merge: true});
  return cel.length;
}

/** §6 pkt 2: po terminie na zastrzeżenia usuwamy nominacje, kandydatury i sumy; zostają wyróżnieni (Rejestr + protokół). */
export async function purgeRok(db: FirebaseFirestore.Firestore, rok: number): Promise<{nominacje: number; kandydatury: number}> {
  const noms = await db.collection(NOMINACJE_COLLECTION).where("rok", "==", rok).get();
  for (const d of noms.docs) await d.ref.delete();
  const kands = await db.collection(KANDYDATURY_COLLECTION).where("rok", "==", rok).get();
  for (const d of kands.docs) {
    await d.ref.collection("tajne").doc("wynik").delete();
    await d.ref.delete();
  }
  return {nominacje: noms.size, kandydatury: kands.size};
}

/** Token linku „Przyjmuję / Nie przyjmuję" w mailu do wyróżnionego (48 znaków hex). */
export function acceptanceToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

export function httpError(status: number, message: string): Error & {status: number} {
  const e = new Error(message) as Error & {status: number};
  e.status = status;
  return e;
}

export function enqueueJob(db: FirebaseFirestore.Firestore, taskId: string, payload: Record<string, any>) {
  const ref = db.collection("service_jobs").doc();
  return ref.set({
    id: ref.id, taskId, payload, status: "queued", attempts: 0,
    createdAt: ts(), updatedAt: ts(), nextRunAt: admin.firestore.Timestamp.now(),
  });
}
