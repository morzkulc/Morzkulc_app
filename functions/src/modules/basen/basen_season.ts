import * as admin from "firebase-admin";
import {
  BasenEnrollment, BasenSession, BasenSessionDecision, BasenSessionFinal, BasenVars, ClientError,
  isSessionCancelled, listSeasonSessions, sessionDecisionMs, todayIso,
} from "./basen_service";
import {FinanceVars, Light, SessionBreakdown, sessionLossLimit, avgEntryValuePln, sessionBreakdown, peopleToStart, round2, seasonOf, sessionLight, sessionMoney} from "./basen_finance";

/**
 * Sezon basenowy w jednym miejscu: status i wynik każdego terminu, wynik netto
 * sezonu i światło dla terminów jeszcze nierozstrzygniętych. Wołane przez
 * basen.decideSessions (decyzja 30 h przed) i GET /api/basen/sessions.
 */

export type SessionOutcome = "planned" | "confirmed" | "held" | "cancelled";

export interface SeasonSessionRow {
  id: string;
  date: string;
  outcome: SessionOutcome;
  cancelReason: "frekwencja" | "admin" | null;
  zapisy: number; // uczestnicy H1+H2 bez instruktorów (oficjalny próg dla członków)
  zapisyH1: number;
  zapisyH2: number;
  sauna: number;
  entries: number; // płatne godziny basenowe (z sauną i spóźnionymi rezygnacjami bez zwrotu)
  valuePln: number;
  costPln: number;
  resultPln: number;
  light: Light | null; // tylko planned — prognoza decyzji
  peopleToStart: number | null; // tylko planned — ile osób brakuje, żeby termin ruszył (0 = rusza)
  decisionAtMs: number;
  kurs: boolean; // termin z pulą kursancką — opłacany przez kurs, poza wynikiem sezonu
  payment: {status: "invoice" | "cash"; date: string | null} | null; // rozliczenie z basenem; null = do rozliczenia
}

export interface SeasonSummary {
  key: string;
  netPln: number; // wynik netto: odbyte + potwierdzone terminy
  avgEntryPln: number; // średnia wartość wejścia w sezonie (szacunek „brakuje N osób”)
  budgetPln: number;
  budgetLeftPln: number; // zapas straty: budżet + wynik netto
  held: number;
  confirmed: number;
  planned: number;
  cancelledLow: number;
  cancelledAdmin: number;
}

export function financeVars(vars: BasenVars): FinanceVars {
  return {
    koszt_terminu: vars.basen_koszt_terminu,
    max_strata_terminu: vars.basen_max_strata_terminu,
    budzet_sezonu: vars.basen_budzet_sezonu,
    nadwyzka_procent: vars.basen_nadwyzka_procent,
    min_wejsc: vars.basen_min_wejsc,
  };
}

/** Termin, którego wynik trzeba liczyć z zapisów: nieodwołany i jeszcze bez `final`. */
function needsEnrollments(s: BasenSession): boolean {
  return !isSessionCancelled(s) && !s.final;
}

/**
 * Zapisy tylko terminów nierozliczonych (nadchodzące + odbyte przed nocną finalizacją).
 * Odbyte mają wynik w `session.final`, odwołane nie potrzebują zapisów — bez tego każde
 * otwarcie modułu czytało wszystkie zapisy sezonu (perf 01.11.2026, W2).
 */
export async function loadSeasonEnrollments(db: FirebaseFirestore.Firestore, sessions: BasenSession[]): Promise<BasenEnrollment[]> {
  const needed = sessions.filter(needsEnrollments);
  if (!needed.length) return [];
  // sessionId = data terminu (createSession) — zakres po sessionId = zakres dat.
  const first = needed[0].id;
  const last = needed[needed.length - 1].id;
  const snap = await db.collection("basen_enrollments")
    .where("sessionId", ">=", first)
    .where("sessionId", "<=", last)
    .get();
  return snap.docs.map((d) => ({id: d.id, ...d.data()} as BasenEnrollment));
}

function activeParticipants(list: BasenEnrollment[], slot: string): number {
  return list.filter((e) => e.slot === slot && e.status === "active" && e.type !== "instructor").length;
}

export function computeSeason(
  sessions: BasenSession[],
  enrollments: BasenEnrollment[],
  vars: BasenVars,
  today: string = todayIso()
): {rows: SeasonSessionRow[]; summary: SeasonSummary} {
  const bySession = new Map<string, BasenEnrollment[]>();
  for (const e of enrollments) {
    const list = bySession.get(e.sessionId) || [];
    list.push(e);
    bySession.set(e.sessionId, list);
  }

  const rows: SeasonSessionRow[] = sessions.map((s) => {
    const list = bySession.get(s.id) || [];
    const cancelled = isSessionCancelled(s);
    const fin = !cancelled ? s.final : undefined;
    const costPln = Number(s.costPln ?? vars.basen_koszt_terminu);
    const money = cancelled ? {entries: 0, valuePln: 0, costPln: 0, resultPln: 0} :
      fin ? {entries: fin.entries, valuePln: fin.valuePln, costPln: fin.costPln, resultPln: fin.resultPln} :
        sessionMoney(list, costPln);
    let outcome: SessionOutcome;
    if (cancelled) outcome = "cancelled";
    else if (s.date < today) outcome = "held";
    else if (s.decision?.status === "confirmed") outcome = "confirmed";
    else outcome = "planned";
    const zapisyH1 = cancelled ? 0 : fin ? fin.zapisyH1 : activeParticipants(list, "H1");
    const zapisyH2 = cancelled ? 0 : fin ? fin.zapisyH2 : activeParticipants(list, "H2");
    return {
      id: s.id,
      date: s.date,
      outcome,
      cancelReason: cancelled ? (s.cancelReason || "admin") : null,
      // Odwołany z braku frekwencji: liczba zapisów z chwili decyzji.
      zapisy: cancelled ? Number(s.decision?.zapisy || 0) : zapisyH1 + zapisyH2,
      zapisyH1,
      zapisyH2,
      sauna: cancelled ? 0 : fin ? fin.sauna : activeParticipants(list, "SAUNA"),
      ...money,
      light: null,
      peopleToStart: null,
      decisionAtMs: sessionDecisionMs(s, vars.basen_okno_anulowania_h),
      kurs: Object.values(s.slots || {}).some((sl) => sl?.reservedSpots?.restrictedToKursant === true),
      payment: s.payment?.status ? {status: s.payment.status, date: s.payment.date || null} : null,
    };
  });

  const counted = rows.filter((r) => !r.kurs && (r.outcome === "held" || r.outcome === "confirmed"));
  const netPln = round2(counted.reduce((sum, r) => sum + r.resultPln, 0));
  const fv = financeVars(vars);
  const avgEntryPln = avgEntryValuePln(rows.filter((r) => !r.kurs && r.outcome !== "cancelled"), vars.basen_cena_za_godzine);
  for (const r of rows) {
    if (r.outcome !== "planned") continue;
    r.light = r.kurs ? "green" : sessionLight(r.resultPln, netPln, fv, r.zapisy);
    r.peopleToStart = r.kurs ? 0 : peopleToStart(r.resultPln, netPln, fv, avgEntryPln, r.zapisy);
  }

  const key = seasonOf(today).key;
  return {
    rows,
    summary: {
      key,
      netPln,
      avgEntryPln,
      budgetPln: vars.basen_budzet_sezonu,
      // Ile straty sezon jeszcze zniesie (reguła: wynik sezonu ≥ −budżet); nadwyżka go powiększa.
      budgetLeftPln: round2(vars.basen_budzet_sezonu + netPln),
      held: rows.filter((r) => r.outcome === "held").length,
      confirmed: rows.filter((r) => r.outcome === "confirmed").length,
      planned: rows.filter((r) => r.outcome === "planned").length,
      cancelledLow: rows.filter((r) => r.outcome === "cancelled" && r.cancelReason === "frekwencja").length,
      cancelledAdmin: rows.filter((r) => r.outcome === "cancelled" && r.cancelReason !== "frekwencja").length,
    },
  };
}

/**
 * Zapisuje wynik odbytych terminów (data < dziś, nieodwołane, bez `final`) na dokumencie
 * terminu. Po dacie terminu zapisy się nie zmieniają, więc wynik jest ostateczny.
 * Wołane przez codzienne zadanie basen.grantInstructorRewards. Zwraca liczbę terminów.
 */
export async function finalizePastSessions(db: FirebaseFirestore.Firestore, vars: BasenVars, today: string = todayIso()): Promise<number> {
  const snap = await db.collection("basen_sessions").where("date", "<", today).get();
  const pending = snap.docs
    .map((d) => ({id: d.id, ...d.data()} as BasenSession))
    .filter(needsEnrollments);
  let done = 0;
  for (const s of pending) {
    const eSnap = await db.collection("basen_enrollments").where("sessionId", "==", s.id).get();
    const list = eSnap.docs.map((d) => ({id: d.id, ...d.data()} as BasenEnrollment));
    const money = sessionMoney(list, Number(s.costPln ?? vars.basen_koszt_terminu));
    const final: BasenSessionFinal = {
      zapisyH1: activeParticipants(list, "H1"),
      zapisyH2: activeParticipants(list, "H2"),
      sauna: activeParticipants(list, "SAUNA"),
      ...money,
    };
    await db.collection("basen_sessions").doc(s.id).update({final, updatedAt: admin.firestore.FieldValue.serverTimestamp()});
    done++;
  }
  return done;
}

// ─── Panel opiekuna basenu: szczegóły terminu + ręczne uruchomienie (15.12.2026) ───

export interface SessionManageView {
  id: string;
  date: string;
  outcome: SessionOutcome;
  cancelReason: "frekwencja" | "admin" | null;
  decision: {status: string; manual: boolean; light: string | null} | null;
  zapisy: number;
  breakdown: SessionBreakdown;
  entries: number;
  valuePln: number;
  costPln: number;
  resultPln: number;
  doplataPln: number; // ile dokłada Klub (0 przy wyniku ≥ 0)
  light: Light | null; // prognoza automatu (tylko planned)
  season: {netPln: number; budgetPln: number; budgetLeftPln: number};
  prices: {jednorazowe: number; karnet5: number; karnet10: number};
  rules: {minWejsc: number; lossLimitPln: number}; // bezpiecznik i limit straty przy obecnym wyniku sezonu
  canConfirm: boolean;
  canCancel: boolean;
}

function entryPrices(vars: BasenVars) {
  return {
    jednorazowe: vars.basen_cena_za_godzine,
    karnet5: round2(vars.basen_cena_karnet_5 / 5),
    karnet10: round2(vars.basen_cena_karnet_10 / 10),
  };
}

/**
 * Szczegóły terminu dla opiekuna: z czego składa się przychód (pełne / karnet 5 / karnet 10 /
 * darmowe), dopłata i budżet sezonu. Odwołany termin: zapisy są już anulowane (zwrot),
 * więc podział pokazuje stan z chwili decyzji tylko w sumie (decision.valuePln).
 */
export async function buildSessionManageView(
  db: FirebaseFirestore.Firestore, vars: BasenVars, sessionId: string, today: string = todayIso()
): Promise<SessionManageView> {
  const sessions = await listSeasonSessions(db);
  const s = sessions.find((x) => x.id === sessionId);
  if (!s) throw new ClientError("Termin nie istnieje.");
  const enrollments = await loadSeasonEnrollments(db, sessions);
  const {rows, summary} = computeSeason(sessions, enrollments, vars, today);
  const row = rows.find((r) => r.id === sessionId);
  if (!row) throw new ClientError("Termin nie istnieje.");

  const prices = entryPrices(vars);
  let list = enrollments.filter((e) => e.sessionId === sessionId);
  if (!list.length && s.final) {
    // Odbyty i sfinalizowany — zapisy nie są w zakresie loadSeasonEnrollments.
    const snap = await db.collection("basen_enrollments").where("sessionId", "==", sessionId).get();
    list = snap.docs.map((d) => ({id: d.id, ...d.data()} as BasenEnrollment));
  }
  const cancelled = row.outcome === "cancelled";
  const money = cancelled && s.decision ?
    {entries: s.decision.entries, valuePln: s.decision.valuePln, costPln: s.decision.costPln, resultPln: s.decision.resultPln} :
    {entries: row.entries, valuePln: row.valuePln, costPln: row.costPln, resultPln: row.resultPln};
  const breakdown = sessionBreakdown(cancelled ? [] : list, prices);

  return {
    id: s.id,
    date: s.date,
    outcome: row.outcome,
    cancelReason: row.cancelReason,
    decision: s.decision ? {status: s.decision.status, manual: s.decision.manual === true, light: s.decision.light || null} : null,
    zapisy: row.zapisy,
    breakdown,
    ...money,
    doplataPln: round2(Math.max(0, -money.resultPln)),
    light: row.light,
    season: {netPln: summary.netPln, budgetPln: summary.budgetPln, budgetLeftPln: summary.budgetLeftPln},
    prices,
    rules: {minWejsc: vars.basen_min_wejsc, lossLimitPln: sessionLossLimit(summary.netPln, financeVars(vars))},
    canConfirm: !cancelled && s.date >= today && !s.decision,
    canCancel: !cancelled && s.date >= today,
  };
}

/**
 * Ręczne uruchomienie terminu przez opiekuna — niezależnie od wyniku i budżetu.
 * Tylko przed decyzją (decyzja 15.12.2026: odwołanego terminu nie przywracamy —
 * zapisy są anulowane, a godziny zwrócone). Automat (basen.decideSessions) pomija
 * terminy z decyzją, więc ręczna decyzja jest ostateczna; odwołać nadal można.
 */
export async function confirmSessionManually(
  db: FirebaseFirestore.Firestore, vars: BasenVars, sessionId: string, performedBy: string, today: string = todayIso()
): Promise<BasenSessionDecision> {
  const sessions = await listSeasonSessions(db);
  const s = sessions.find((x) => x.id === sessionId);
  if (!s) throw new ClientError("Termin nie istnieje.");
  if (isSessionCancelled(s)) throw new ClientError("Termin jest odwołany — nie można go uruchomić.");
  if (s.date < today) throw new ClientError("Termin już minął.");
  if (s.decision) throw new ClientError("Termin ma już decyzję (potwierdzony).");

  const enrollments = await loadSeasonEnrollments(db, sessions);
  const {rows, summary} = computeSeason(sessions, enrollments, vars, today);
  const row = rows.find((r) => r.id === sessionId);
  if (!row) throw new ClientError("Termin nie istnieje.");

  const decision: BasenSessionDecision = {
    status: "confirmed",
    at: admin.firestore.FieldValue.serverTimestamp(),
    zapisy: row.zapisy,
    entries: row.entries,
    valuePln: row.valuePln,
    costPln: row.costPln,
    resultPln: row.resultPln,
    seasonNetPln: summary.netPln,
    light: row.light || "green",
    manual: true,
    by: performedBy,
  };
  const ref = db.collection("basen_sessions").doc(sessionId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.data() as BasenSession | undefined;
    if (!cur) throw new ClientError("Termin nie istnieje.");
    if (cur.decision) throw new ClientError("Termin ma już decyzję (potwierdzony).");
    if (isSessionCancelled(cur)) throw new ClientError("Termin jest odwołany — nie można go uruchomić.");
    tx.update(ref, {decision, updatedAt: admin.firestore.FieldValue.serverTimestamp()});
  });
  return decision;
}
