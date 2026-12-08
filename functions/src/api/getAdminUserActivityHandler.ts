/* eslint-disable require-jsdoc */
/* eslint-disable valid-jsdoc */

import type {Request, Response} from "express";
import * as logger from "firebase-functions/logger";
import {getAllRecords, computeBalance, computeNextExpiry} from "../modules/hours/godzinki_service";
import {normNullish} from "../modules/shared/text_utils";
import {resolveDateRange} from "../modules/shared/date_range_utils";
import {fullName, nickname} from "../modules/shared/user_display";
import {effectiveRoleKey} from "../modules/users/member_standing";

type TokenCheck =
  | {error: string}
  | {decoded: {uid: string; email?: string; name?: string}};

export type GetAdminUserActivityDeps = {
  db: FirebaseFirestore.Firestore;
  sendPreflight: (req: Request, res: Response) => boolean;
  requireAllowedHost: (req: Request, res: Response) => boolean;
  setCorsHeaders: (req: Request, res: Response) => void;
  corsHandler: any;
  requireIdToken: (req: Request) => Promise<TokenCheck>;
  adminRoleKeys: string[];
};

/** Dopasowanie użytkownika do frazy (substring po e-mailu, imieniu, nazwisku, ksywie, „imię nazwisko"). */
function matchesQuery(u: any, qLower: string): boolean {
  const p = u?.profile || {};
  const hay = [normNullish(u?.email), normNullish(p.firstName), normNullish(p.lastName), normNullish(p.nickname), fullName(u)]
    .join(" ").toLowerCase();
  return hay.includes(qLower);
}
function tsIso(v: any): string | null {
  return (v && typeof v.toDate === "function") ? v.toDate().toISOString() : null;
}

/** Serializacja rekordu godzinki_ledger do postaci jak w widoku historii w aplikacji. */
function serialize(r: any): any {
  const out: any = {id: r.id, type: r.type, amount: r.amount, reason: normNullish(r.reason), createdAt: tsIso(r.createdAt)};
  if (r.type === "earn") {
    out.approved = r.approved ?? false;
    out.grantedAt = (r.grantedAt && r.grantedAt.toDate) ? r.grantedAt.toDate().toISOString().slice(0, 10) : null;
    out.expiresAt = (r.expiresAt && r.expiresAt.toDate) ? r.expiresAt.toDate().toISOString().slice(0, 7) : null;
    out.remaining = r.remaining ?? 0;
  }
  if (r.type === "spend") {
    out.overdraft = r.overdraft ?? 0;
    out.fromEarn = r.fromEarn ?? 0;
    out.waived = r.waived === true;
    out.schoolYear = r.schoolYear ?? null;
    out.refunded = r.refunded === true;
    out.refundedAt = tsIso(r.refundedAt);
    out.refundReason = r.refundReason ? String(r.refundReason) : null;
  }
  return out;
}

export async function handleGetAdminUserActivity(req: Request, res: Response, deps: GetAdminUserActivityDeps) {
  const {sendPreflight, requireAllowedHost, setCorsHeaders, corsHandler, requireIdToken, db, adminRoleKeys} = deps;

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
      const userSnap = await db.collection("users_active").doc(uid).get();
      const roleKey = effectiveRoleKey(userSnap.data());
      if (!adminRoleKeys.includes(roleKey)) {
        res.status(403).json({error: "Forbidden"});
        return;
      }

      const query = normNullish((req.query.query as string) || (req.query.email as string));
      if (!query) {
        res.status(400).json({error: "Podaj e-mail, nazwisko lub ksywę użytkownika."});
        return;
      }

      const range = normNullish((req.query.range as string) || "semester").toLowerCase();
      const rr = resolveDateRange(range, (req.query.from as string) || "", (req.query.to as string) || "", {
        defaultKey: "semester",
      });
      if (!rr.ok) {
        res.status(400).json({error: rr.message});
        return;
      }
      const {from, to, key} = rr;

      // Rozwiązanie użytkownika: pełny e-mail (dokładnie, 1 read) albo fraza (substring
      // po e-mailu/imieniu/nazwisku/ksywie — skan ~44 dokumentów, filtr w pamięci).
      const qLower = query.toLowerCase();
      let targetDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
      if (qLower.includes("@")) {
        const exact = await db.collection("users_active").where("email", "==", qLower).limit(1).get();
        if (!exact.empty) targetDoc = exact.docs[0];
      }
      if (!targetDoc) {
        const all = await db.collection("users_active").get();
        const matches = all.docs.filter((d) => matchesQuery(d.data(), qLower));
        if (matches.length === 0) {
          res.status(200).json({ok: true, found: false, message: `Nie znaleziono użytkownika dla „${query}".`});
          return;
        }
        if (matches.length > 1) {
          const candidates = matches.slice(0, 12).map((d) => {
            const x = d.data() as any;
            return {name: fullName(x), nick: nickname(x), email: normNullish(x.email)};
          }).sort((a, b) => a.name.localeCompare(b.name, "pl"));
          res.status(200).json({ok: true, found: false, candidates, message: `Pasuje ${matches.length} osób — doprecyzuj lub wybierz.`});
          return;
        }
        targetDoc = matches[0];
      }

      const targetUid = targetDoc.id;
      const targetData = targetDoc.data() as any;

      const records = await getAllRecords(db, targetUid);
      const now = new Date();
      const balance = computeBalance(records, now);
      const nextExpiry = computeNextExpiry(records, now);
      const nextExpiryMonthYear = nextExpiry ?
        String(nextExpiry.getMonth() + 1).padStart(2, "0") + "-" + nextExpiry.getFullYear() : null;

      // Saldo liczymy ze WSZYSTKICH rekordów (jak w profilu); historia ograniczona zakresem
      // po dacie wpisu (createdAt) — tej samej, którą pokazuje widok historii w aplikacji.
      const history = records
        .map(serialize)
        .filter((r) => {
          const d = r.createdAt ? String(r.createdAt).slice(0, 10) : "";
          return d && d >= from && d <= to;
        })
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

      res.status(200).json({
        ok: true,
        found: true,
        user: {name: fullName(targetData), email: normNullish(targetData.email)},
        range: {key, from, to},
        balance,
        nextExpiryMonthYear,
        count: history.length,
        history,
      });
    } catch (err: any) {
      logger.error("getAdminUserActivity failed", {message: err?.message, stack: err?.stack});
      res.status(500).json({error: "Server error", message: err?.message || String(err)});
    }
  });
}
