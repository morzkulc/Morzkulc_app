import type {Request, Response} from "express";
import {getGodzinkiVars} from "../modules/hours/godzinki_vars";
import {getAllRecords, computeBalance, computeNextExpiry, computeEarnedTotal, GodzinkiRecord} from "../modules/hours/godzinki_service";
import {computeMemberActivity} from "../modules/hours/member_activity";
import {resolveDateRange} from "../modules/shared/date_range_utils";
import {effectiveRoleKey} from "../modules/users/member_standing";

type TokenCheck =
  | {error: string}
  | {decoded: {uid: string; email?: string}};

export type GetGodzinkiDeps = {
  db: FirebaseFirestore.Firestore;
  sendPreflight: (req: Request, res: Response) => boolean;
  requireAllowedHost: (req: Request, res: Response) => boolean;
  setCorsHeaders: (req: Request, res: Response) => void;
  corsHandler: any;
  requireIdToken: (req: Request) => Promise<TokenCheck>;
  godzinkiRoleKeys: string[];
};

/**
 * Rekordy odrzucone przez zarząd znikają z widoku członka — zgłoszenie
 * użytkownika 23.09.2026. Wcześniej zostawały z approved=false i front
 * renderował je bezterminowo jako „oczekuje", co było mylące. Powód odrzucenia
 * idzie do członka mailem (task godzinki.notifyRejected).
 *
 * UWAGA: filtrujemy wyłącznie listy prezentacyjne (history, recentEarnings).
 * Bilans, wygasanie i suma wypracowanych liczone są nadal ze WSZYSTKICH rekordów
 * (allRecords) — rekord odrzucony ma approved=false, więc computeBalance
 * i computeEarnedTotal i tak liczą z niego zero. Dzięki temu ukrycie w UI jest
 * całkowicie neutralne dla salda.
 */
function isVisibleToMember(r: GodzinkiRecord): boolean {
  return (r as any)?.rejected !== true;
}

function serializeRecord(r: GodzinkiRecord): Record<string, any> {
  const out: Record<string, any> = {
    id: r.id,
    uid: r.uid,
    type: r.type,
    amount: r.amount,
    reason: r.reason,
    submittedBy: r.submittedBy,
    createdAt: r.createdAt && typeof (r.createdAt as any).toDate === "function" ?
      (r.createdAt as any).toDate().toISOString() :
      null,
  };

  if (r.type === "earn") {
    out.remaining = r.remaining ?? 0;
    out.approved = r.approved ?? false;
    out.approvedAt = r.approvedAt && typeof (r.approvedAt as any).toDate === "function" ?
      (r.approvedAt as any).toDate().toISOString() :
      null;
    out.grantedAt = r.grantedAt && typeof (r.grantedAt as any).toDate === "function" ?
      (r.grantedAt as any).toDate().toISOString().slice(0, 10) :
      null;
    out.expiresAt = r.expiresAt && typeof (r.expiresAt as any).toDate === "function" ?
      (r.expiresAt as any).toDate().toISOString().slice(0, 7) : // format MM-YYYY (ISO YYYY-MM)
      null;
  }

  if (r.type === "spend") {
    out.fromEarn = r.fromEarn ?? 0;
    out.overdraft = r.overdraft ?? 0;
    out.reservationId = r.reservationId ?? null;
    out.waived = r.waived === true;
    out.schoolYear = r.schoolYear ?? null;
    out.eventId = r.eventId ?? null;
    out.refunded = r.refunded === true;
    out.refundedAt = r.refundedAt && typeof (r.refundedAt as any).toDate === "function" ?
      (r.refundedAt as any).toDate().toISOString() :
      null;
    // Jawny powód zwrotu (korekta ręczna, np. „błąd aplikacji") — pokazywany przy tagu „zwrócono".
    out.refundReason = r.refundReason ? String(r.refundReason) : null;
  }

  return out;
}

/**
 * GET /api/godzinki
 * Zwraca: balance, nextExpiryMonthYear, recentEarnings, history
 *
 * Query params:
 *   ?view=home   — tylko balance + nextExpiry + recentEarnings (bez pełnej historii)
 *   ?view=full   — pełna historia (domyślnie)
 *   ?view=ranking — „Najbardziej aktywni" za ostatni semestr (jak raport zarządu, bez e-maili);
 *                   tylko role z dostępem do godzinek (godzinkiRoleKeys)
 */
export async function handleGetGodzinki(req: Request, res: Response, deps: GetGodzinkiDeps) {
  const {db, sendPreflight, requireAllowedHost, setCorsHeaders, corsHandler, requireIdToken, godzinkiRoleKeys} = deps;

  if (sendPreflight(req, res)) return;
  if (!requireAllowedHost(req, res)) return;
  setCorsHeaders(req, res);

  corsHandler(req, res, async () => {
    try {
      if (req.method !== "GET") {
        res.status(405).json({error: "Method not allowed"});
        return;
      }

      const tokenCheck = await requireIdToken(req);
      if ("error" in tokenCheck) {
        res.status(401).json({error: tokenCheck.error});
        return;
      }

      const uid = tokenCheck.decoded.uid;
      const view = String(req.query?.view || "full").trim().toLowerCase();
      const now = new Date();

      if (view === "ranking") {
        const userSnap = await db.collection("users_active").doc(uid).get();
        const roleKey = effectiveRoleKey(userSnap.data());
        if (!godzinkiRoleKeys.includes(roleKey)) {
          res.status(403).json({error: "Forbidden"});
          return;
        }
        const rr = resolveDateRange("semester", "", "", {defaultKey: "semester"});
        if (!rr.ok) throw new Error(rr.message);
        const rows = await computeMemberActivity(db, rr.from, rr.to);
        res.status(200).json({
          ok: true,
          range: {key: rr.key, from: rr.from, to: rr.to},
          // Bez e-maili i uid innych członków — tylko to, co widać w tabeli.
          rows: rows.map((r) => ({
            rank: r.rank,
            name: r.userName || r.userNick,
            hours: r.hours,
            isMe: r.userUid === uid,
          })),
        });
        return;
      }

      if (view === "home") {
        // Dla widoku home potrzebujemy wszystkich rekordów (earn+spend+purchase) do poprawnego
        // obliczenia salda i daty wygaśnięcia. recentEarnings budujemy z tych rekordów in-memory.
        const [vars, allRecords] = await Promise.all([
          getGodzinkiVars(db),
          getAllRecords(db, uid),
        ]);

        const balance = computeBalance(allRecords, now);
        const nextExpiry = computeNextExpiry(allRecords, now);
        const nextExpiryMonthYear = nextExpiry ?
          String(nextExpiry.getMonth() + 1).padStart(2, "0") + "-" + nextExpiry.getFullYear() :
          null;

        const recentEarnings = allRecords
          .filter((r) => r.type === "earn" && isVisibleToMember(r))
          .sort((a, b) => {
            const aTs = (a.createdAt as any)?.toMillis?.() ?? 0;
            const bTs = (b.createdAt as any)?.toMillis?.() ?? 0;
            return bTs - aTs;
          })
          .slice(0, 5);

        res.status(200).json({
          ok: true,
          balance,
          nextExpiryMonthYear,
          negativeBalanceLimit: vars.negativeBalanceLimit,
          // Suma wypracowanych godzinek (kumulacyjnie, niezależnie od salda) — progres stażu kandydata.
          earnedApprovedTotal: computeEarnedTotal(allRecords),
          recentEarnings: recentEarnings.map(serializeRecord),
          history: [],
        });
        return;
      }

      // view === "full"
      // Bilans i wygasanie liczymy ze WSZYSTKICH rekordów (bez limitu) — inaczej przy >200 wpisach
      // stare pule earn wypadałyby z okna i bilans byłby zaniżony.
      // Historia do wyświetlenia jest ograniczona do 200 najnowszych rekordów.
      // Drugie zapytanie (getHistory: where uid==X, orderBy, limit 200) zwracało
      // PODZBIÓR pierwszego (getAllRecords: where uid==X, bez limitu). Sortowanie
      // i przycięcie w pamięci daje ten sam wynik za jedno zapytanie i połowę
      // odczytanych dokumentów — tak jak już było robione dla recentEarnings.
      const [vars, allRecords] = await Promise.all([
        getGodzinkiVars(db),
        getAllRecords(db, uid),
      ]);

      const history = allRecords
        .slice()
        .sort((a, b) => {
          const aTs = (a.createdAt as any)?.toMillis?.() ?? 0;
          const bTs = (b.createdAt as any)?.toMillis?.() ?? 0;
          return bTs - aTs;
        })
        .slice(0, 200);

      const balance = computeBalance(allRecords, now);
      const nextExpiry = computeNextExpiry(allRecords, now);

      // recentEarnings budujemy in-memory z allRecords — tak samo jak widok home
      // (D4: wcześniej osobne zapytanie getRecentEarnings dublowało tę logikę).
      const recentEarnings = allRecords
        .filter((r) => r.type === "earn" && isVisibleToMember(r))
        .sort((a, b) => {
          const aTs = (a.createdAt as any)?.toMillis?.() ?? 0;
          const bTs = (b.createdAt as any)?.toMillis?.() ?? 0;
          return bTs - aTs;
        })
        .slice(0, 5);

      const nextExpiryMonthYear = nextExpiry ?
        String(nextExpiry.getMonth() + 1).padStart(2, "0") + "-" + nextExpiry.getFullYear() :
        null;

      res.status(200).json({
        ok: true,
        balance,
        nextExpiryMonthYear,
        negativeBalanceLimit: vars.negativeBalanceLimit,
        // Suma wypracowanych godzinek (kumulacyjnie, niezależnie od salda) — progres stażu kandydata.
        earnedApprovedTotal: computeEarnedTotal(allRecords),
        recentEarnings: recentEarnings.map(serializeRecord),
        history: history.filter(isVisibleToMember).map(serializeRecord),
      });
    } catch (err: any) {
      res.status(500).json({error: "Server error", message: err?.message || String(err)});
    }
  });
}
