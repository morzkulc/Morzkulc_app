import type {Request, Response} from "express";
import {resolveBasenAdminGrant, getBasenVars} from "../modules/basen/basen_service";
import {listPendingOrders} from "../modules/basen/basen_orders";
import {computeBasenGodzinyBalance, BasenGodzinyRecord, defaultExtraValidUntil} from "../modules/basen/basen_godziny_service";
import {normNullish} from "../modules/shared/text_utils";
import {fullName, nickname, isRegistered} from "../modules/shared/user_display";
import {effectiveRoleKey} from "../modules/users/member_standing";

type Deps = {
  db: FirebaseFirestore.Firestore;
  sendPreflight: (req: Request, res: Response) => boolean;
  requireAllowedHost: (req: Request, res: Response) => boolean;
  setCorsHeaders: (req: Request, res: Response) => void;
  corsHandler: (req: Request, res: Response, next: () => void) => void;
  requireIdToken: (req: Request) => Promise<{error: string} | {decoded: any}>;
  adminRoleKeys: string[];
};

// Widoczni są tylko userzy AKTYWNI w ostatnich 4 miesiącach (zapis na basen — dowolna
// data sesji od cutoff wzwyż, czyli też wszystkie PRZYSZŁE — albo wpis w godziny_ledger
// od cutoff) — reszta jest w klubie, ale nieaktywna w basenie, więc admin i tak by ich
// szukał ręcznie; krótsza lista = mniej odczytów users_active (odczytujemy tylko
// aktywnych, nie całą kolekcję).
const ACTIVE_WINDOW_MONTHS = 4;

/**
 * GET /api/basen/admin/godziny/users
 * Lista AKTYWNYCH (ostatnie 4 miesiące — zapis na basen albo ruch na koncie godzin)
 * userów z saldem godzin basenowych. Wyszukiwanie po mailu/nazwisku/ksywce odbywa się
 * po stronie klienta spośród tej listy.
 * ?scope=all — wszyscy zarejestrowani użytkownicy (bez sald), do ręcznego dodania godzinek.
 */
export async function handleGetBasenAdminGodzinyUsers(req: Request, res: Response, deps: Deps): Promise<void> {
  if (deps.sendPreflight(req, res)) return;
  if (!deps.requireAllowedHost(req, res)) return;
  deps.setCorsHeaders(req, res);

  deps.corsHandler(req, res, async () => {
    if (req.method !== "GET") {
      res.status(405).json({error: "Method not allowed"});
      return;
    }

    try {
      const tokenCheck = await deps.requireIdToken(req);
      if ("error" in tokenCheck) {
        res.status(401).json({error: tokenCheck.error});
        return;
      }

      const uid = tokenCheck.decoded.uid;
      const adminSnap = await deps.db.collection("users_active").doc(uid).get();
      if (!adminSnap.exists) {
        res.status(403).json({error: "User not found"});
        return;
      }

      const adminData = adminSnap.data() as any;
      const adminRoleKey = effectiveRoleKey(adminData);
      const adminEmail = String(adminData?.email || "");
      if (!deps.adminRoleKeys.includes(adminRoleKey) && !(await resolveBasenAdminGrant(deps.db, adminEmail))) {
        res.status(403).json({error: "Brak uprawnień. Wymagana rola: zarząd/KR lub opiekun basenowy."});
        return;
      }

      // ?scope=all — wszyscy zarejestrowani (wyszukiwarka „Dopisz godzinki”), bez sald basenowych.
      if (String(req.query?.scope || "") === "all") {
        const allSnap = await deps.db.collection("users_active").get();
        const all = allSnap.docs
          .filter((d) => isRegistered(d.data()))
          .map((d) => {
            const u = d.data() as any;
            return {userUid: d.id, userName: fullName(u), userNick: nickname(u), userEmail: normNullish(u?.email)};
          });
        all.sort((x, y) => x.userName.localeCompare(y.userName, "pl"));
        res.status(200).json({ok: true, rows: all});
        return;
      }

      const cutoff = new Date();
      cutoff.setMonth(cutoff.getMonth() - ACTIVE_WINDOW_MONTHS);
      const cutoffMs = cutoff.getTime();
      const cutoffSessionId = cutoff.toISOString().slice(0, 10); // basen_enrollments.sessionId = data sesji (YYYY-MM-DD)

      const [ledgerSnap, recentEnrollSnap] = await Promise.all([
        // Cała historia — potrzebna do POPRAWNEGO salda (godziny nie wygasają, nie da się
        // go policzyć tylko z ostatnich 4 miesięcy), ale nie każdy z niej jest "aktywny".
        deps.db.collection("basen_godziny_ledger").get(),
        deps.db.collection("basen_enrollments").where("sessionId", ">=", cutoffSessionId).get(),
      ]);

      const recsByUid = new Map<string, BasenGodzinyRecord[]>();
      const activeUids = new Set<string>();
      ledgerSnap.forEach((doc) => {
        const r = doc.data() as any;
        const ruid = normNullish(r.uid);
        if (!ruid) return;
        const arr = recsByUid.get(ruid);
        if (arr) arr.push(r as BasenGodzinyRecord);
        else recsByUid.set(ruid, [r as BasenGodzinyRecord]);
        const createdMs = r.createdAt?.toMillis?.() ?? 0;
        if (createdMs >= cutoffMs) activeUids.add(ruid);
      });
      recentEnrollSnap.forEach((doc) => {
        const enrollUid = normNullish((doc.data() as any)?.userUid);
        if (enrollUid) activeUids.add(enrollUid);
      });

      // Tylko aktywni userzy odczytywani z users_active (nie cała kolekcja) — jeśli ktoś
      // spoza tej listy potrzebuje zarządzania godzinami, admin szuka go inaczej.
      const activeUserRefs = Array.from(activeUids).map((activeUid) => deps.db.collection("users_active").doc(activeUid));
      const activeUserDocs = activeUserRefs.length ? await deps.db.getAll(...activeUserRefs) : [];

      const rows = activeUserDocs
        .filter((d) => d.exists && isRegistered(d.data()))
        .map((d) => {
          const u = d.data() as any;
          return {
            userUid: d.id,
            userName: fullName(u),
            userNick: nickname(u),
            userEmail: normNullish(u?.email),
            roleKey: normNullish(u?.role_key),
            balance: computeBasenGodzinyBalance(recsByUid.get(d.id) || []),
          };
        });

      rows.sort((a, b) => a.userName.localeCompare(b.userName, "pl"));

      // Cennik do formularza „Dopisz godziny basenowe" (kwota wpłaty do sprawdzenia przez obsługę)
      // + zamówienia czekające na potwierdzenie wpłaty.
      const [vars, pendingOrders] = await Promise.all([getBasenVars(deps.db), listPendingOrders(deps.db)]);
      res.status(200).json({
        ok: true,
        rows,
        pendingOrders,
        pricing: {
          jednorazowe: vars.basen_cena_za_godzine,
          karnet5: vars.basen_cena_karnet_5,
          karnet10: vars.basen_cena_karnet_10,
          karnet5Godzinki: vars.basen_karnet_5_godzinki,
          karnet10Godzinki: vars.basen_karnet_10_godzinki,
        },
        // Domyślna ważność godzin bez wpłaty — koniec kolejnego sezonu (11.12.2026).
        extraValidUntil: defaultExtraValidUntil(vars.basen_koniec_sezonu),
      });
    } catch (err) {
      const e = err as {message?: string};
      res.status(500).json({error: "Server error", message: e?.message || String(err)});
    }
  });
}
