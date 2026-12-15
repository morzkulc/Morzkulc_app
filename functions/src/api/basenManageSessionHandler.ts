import type {Request, Response} from "express";
import * as admin from "firebase-admin";
import {ClientError, getBasenVars, resolveBasenAdminGrant} from "../modules/basen/basen_service";
import {buildSessionManageView, confirmSessionManually} from "../modules/basen/basen_season";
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

/**
 * Panel opiekuna basenu — termin (15.12.2026). Ten sam dostęp co „Anuluj basen”:
 * zarząd/KR albo opiekun basenu (resolveBasenAdminGrant).
 * GET  /api/basen/sessions/manage?sessionId=… — podział wpływów, dopłata, budżet sezonu.
 * POST /api/basen/sessions/manage {sessionId, action:"confirm"} — ręczne uruchomienie
 *      (niezależnie od wyniku; tylko przed decyzją) + mail do obsługi i zapisanych.
 */
export async function handleBasenManageSession(req: Request, res: Response, deps: Deps): Promise<void> {
  if (deps.sendPreflight(req, res)) return;
  if (!deps.requireAllowedHost(req, res)) return;
  deps.setCorsHeaders(req, res);

  deps.corsHandler(req, res, async () => {
    if (req.method !== "GET" && req.method !== "POST") {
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
      const userSnap = await deps.db.collection("users_active").doc(uid).get();
      if (!userSnap.exists) {
        res.status(403).json({error: "User not found"});
        return;
      }
      const userData = userSnap.data() as any;
      if (!deps.adminRoleKeys.includes(effectiveRoleKey(userData)) && !(await resolveBasenAdminGrant(deps.db, String(userData?.email || "")))) {
        res.status(403).json({error: "Brak uprawnień. Wymagana rola: zarząd/KR lub opiekun basenowy."});
        return;
      }

      const vars = await getBasenVars(deps.db);
      if (req.method === "GET") {
        const sessionId = String(req.query?.sessionId || "").trim();
        if (!sessionId) {
          res.status(400).json({error: "Brakuje sessionId."});
          return;
        }
        res.status(200).json({ok: true, view: await buildSessionManageView(deps.db, vars, sessionId)});
        return;
      }

      const body = req.body || {};
      const sessionId = String(body.sessionId || "").trim();
      if (!sessionId) {
        res.status(400).json({error: "Brakuje sessionId."});
        return;
      }
      if (body.action !== "confirm") {
        res.status(400).json({error: "Nieznana akcja."});
        return;
      }
      await confirmSessionManually(deps.db, vars, sessionId, uid);

      // Mail do obsługi (SMS dla ratowników) i do zapisanych z włączonym powiadomieniem.
      const jobRef = deps.db.collection("service_jobs").doc();
      await jobRef.set({
        id: jobRef.id,
        taskId: "basen.notifySessionConfirmed",
        payload: {sessionId},
        status: "queued",
        attempts: 0,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      res.status(200).json({ok: true});
    } catch (err) {
      const msg = (err as {message?: string})?.message || String(err);
      res.status(err instanceof ClientError ? 400 : 500).json({error: msg});
    }
  });
}
