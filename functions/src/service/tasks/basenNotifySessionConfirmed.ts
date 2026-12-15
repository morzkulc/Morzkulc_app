import * as admin from "firebase-admin";
import {ServiceTask} from "../types";
import {norm} from "../../modules/shared/text_utils";
import {getBasenVars} from "../../modules/basen/basen_service";

type Payload = {
  sessionId: string;
};

const WEEKDAY_IN = ["w niedzielę", "w poniedziałek", "we wtorek", "w środę", "w czwartek", "w piątek", "w sobotę"];
const WEEKDAY = ["niedziela", "poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota"];

/** "2026-12-10" → {date: "10.12.2026", weekday: "środa", weekdayIn: "w środę"}. */
export function formatBasenConfirmDate(iso: string): {date: string; weekday: string; weekdayIn: string} {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
  if (!m) return {date: String(iso || ""), weekday: "", weekdayIn: ""};
  const dow = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return {date: `${m[3]}.${m[2]}.${m[1]}`, weekday: WEEKDAY[dow], weekdayIn: WEEKDAY_IN[dow]};
}

export function buildBasenConfirmedEmail(iso: string, manual = false): {subject: string; body: string} {
  const f = formatBasenConfirmDate(iso);
  return {
    subject: `Basen odbędzie się — ${f.date}`,
    body: [
      `Termin basenowy ${f.date}${f.weekday ? ` (${f.weekday})` : ""} został ${manual ? "uruchomiony ręcznie przez opiekuna basenu" : "automatycznie potwierdzony"}.`,
      "",
      "SMS do ratowników (do skopiowania):",
      "",
      `Będziemy ${f.weekdayIn ? `${f.weekdayIn} ` : ""}${f.date}`,
      "",
      "SKK Morzkulc",
    ].join("\n"),
  };
}

const SLOT_NAMES: Record<string, string> = {H1: "1. godzina", H2: "2. godzina", SAUNA: "sauna"};

/** Mail do zapisanego uczestnika z włączonym powiadomieniem „Basen” (15.12.2026). */
export function buildBasenConfirmedParticipantEmail(iso: string, slots: {label: string; time: string}[]): {subject: string; body: string} {
  const f = formatBasenConfirmDate(iso);
  return {
    subject: `Basen odbędzie się — ${f.date}`,
    body: [
      `Basen ${f.date}${f.weekday ? ` (${f.weekday})` : ""} odbędzie się.`,
      "",
      ...(slots.length ? ["Twoje zapisy:", ...slots.map((x) => `• ${SLOT_NAMES[x.label] || x.label}${x.time ? ` — ${x.time}` : ""}`), ""] : []),
      "Jeśli nie możesz przyjść, zrezygnuj w aplikacji — na Twoje miejsce może wejść osoba z listy rezerwowej.",
      "",
      "Powiadomienia o basenie wyłączysz w profilu aplikacji (Powiadomienia e-mail).",
      "",
      "SKK Morzkulc",
    ].join("\n"),
  };
}

/**
 * Po potwierdzeniu terminu (automat basen.decideSessions albo ręcznie przez opiekuna):
 * 1) mail do obsługi basenu (vars_basen.basen_admin_mail) — informacja dla ratowników
 *    (decyzja 08.12.2026), idempotencja session.confirmNotifiedEmails;
 * 2) mail do zapisanych (aktywne zapisy), którzy włączyli w profilu powiadomienie
 *    profile.notifications.basenStatus (15.12.2026), idempotencja
 *    session.confirmNotifiedParticipants. O odwołaniu zapisani dostają mail zawsze
 *    (basen.notifySessionCancelled) — dotyczy zwrotu godziny.
 */
export const basenNotifySessionConfirmedTask: ServiceTask<Payload> = {
  id: "basen.notifySessionConfirmed",
  description: "Po potwierdzeniu terminu: e-mail do obsługi basenu (SMS dla ratowników) i do zapisanych z włączonym powiadomieniem.",

  validate: (payload) => {
    if (!payload?.sessionId) throw new Error("Missing sessionId");
  },

  run: async (payload, ctx) => {
    const sessionRef = ctx.firestore.collection("basen_sessions").doc(payload.sessionId);
    const sessionSnap = await sessionRef.get();
    if (!sessionSnap.exists) {
      return {ok: false, message: `Session ${payload.sessionId} not found`};
    }
    const session = sessionSnap.data() as any;
    if (session?.decision?.status !== "confirmed") {
      return {ok: true, message: "skip: session not confirmed"};
    }

    const alreadyNotified: string[] = Array.isArray(session?.confirmNotifiedEmails) ? session.confirmNotifiedEmails : [];
    const vars = await getBasenVars(ctx.firestore);
    const recipients = vars.basen_admin_mail
      .map((e) => norm(e).toLowerCase())
      .filter((e) => e.includes("@") && !alreadyNotified.includes(e));

    const {subject, body} = buildBasenConfirmedEmail(norm(session?.date), session?.decision?.manual === true);

    let sent = 0;
    let errors = 0;
    const sentEmails: string[] = [];
    for (const to of recipients) {
      try {
        await ctx.workspace.sendGenericEmail(to, subject, body);
        sent++;
        sentEmails.push(to);
        ctx.logger.info("basenNotifySessionConfirmed: sent", {to, sessionId: payload.sessionId});
      } catch (e: any) {
        errors++;
        ctx.logger.error("basenNotifySessionConfirmed: send failed", {to, message: e?.message || String(e)});
      }
    }

    if (sentEmails.length) {
      await sessionRef.update({confirmNotifiedEmails: admin.firestore.FieldValue.arrayUnion(...sentEmails)});
    }

    // ── Zapisani z włączonym powiadomieniem ──
    const notifiedUids: string[] = Array.isArray(session?.confirmNotifiedParticipants) ? session.confirmNotifiedParticipants : [];
    const enrSnap = await ctx.firestore.collection("basen_enrollments")
      .where("sessionId", "==", payload.sessionId)
      .where("status", "==", "active")
      .get();
    const slotsByUid = new Map<string, {label: string; time: string}[]>();
    for (const d of enrSnap.docs) {
      const e = d.data() as any;
      const u = norm(e?.userUid);
      if (!u || notifiedUids.includes(u)) continue;
      const list = slotsByUid.get(u) || [];
      list.push({label: norm(e?.slot), time: norm(session?.slots?.[e?.slot]?.timeStart)});
      slotsByUid.set(u, list);
    }
    const order = ["H1", "H2", "SAUNA"];
    let pSent = 0;
    let pErrors = 0;
    const pSentUids: string[] = [];
    for (const [u, slots] of slotsByUid) {
      const userSnap = await ctx.firestore.collection("users_active").doc(u).get();
      const user = userSnap.exists ? (userSnap.data() as any) : null;
      if (user?.profile?.notifications?.basenStatus !== true) continue;
      const to = norm(user?.email).toLowerCase();
      if (!to.includes("@")) continue;
      slots.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
      const mail = buildBasenConfirmedParticipantEmail(norm(session?.date), slots);
      try {
        await ctx.workspace.sendGenericEmail(to, mail.subject, mail.body);
        pSent++;
        pSentUids.push(u);
      } catch (e: any) {
        pErrors++;
        ctx.logger.error("basenNotifySessionConfirmed: participant send failed", {uid: u, message: e?.message || String(e)});
      }
    }
    if (pSentUids.length) {
      await sessionRef.update({confirmNotifiedParticipants: admin.firestore.FieldValue.arrayUnion(...pSentUids)});
    }

    return {
      ok: errors === 0 && pErrors === 0,
      message: `sent=${sent}, errors=${errors}, recipients=${recipients.length}, alreadyNotified=${alreadyNotified.length}, participantsSent=${pSent}, participantErrors=${pErrors}`,
      details: {sent, errors, recipients: recipients.length, alreadyNotified: alreadyNotified.length, participantsSent: pSent, participantErrors: pErrors},
    };
  },
};
