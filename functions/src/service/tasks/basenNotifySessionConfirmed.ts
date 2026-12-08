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

export function buildBasenConfirmedEmail(iso: string): {subject: string; body: string} {
  const f = formatBasenConfirmDate(iso);
  return {
    subject: `Basen odbędzie się — ${f.date}`,
    body: [
      `Termin basenowy ${f.date}${f.weekday ? ` (${f.weekday})` : ""} został automatycznie potwierdzony.`,
      "",
      "SMS do ratowników (do skopiowania):",
      "",
      `Będziemy ${f.weekdayIn ? `${f.weekdayIn} ` : ""}${f.date}`,
      "",
      "SKK Morzkulc",
    ].join("\n"),
  };
}

/**
 * Mail do obsługi basenu (vars_basen.basen_admin_mail) po AUTOMATYCZNYM potwierdzeniu terminu
 * przez basen.decideSessions — żeby informacja trafiła do ratowników (decyzja 08.12.2026).
 * Idempotencja: session.confirmNotifiedEmails.
 */
export const basenNotifySessionConfirmedTask: ServiceTask<Payload> = {
  id: "basen.notifySessionConfirmed",
  description: "Wysyła e-mail do obsługi basenu po automatycznym potwierdzeniu terminu (z treścią SMS do ratowników).",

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

    const {subject, body} = buildBasenConfirmedEmail(norm(session?.date));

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

    return {
      ok: errors === 0,
      message: `sent=${sent}, errors=${errors}, recipients=${recipients.length}, alreadyNotified=${alreadyNotified.length}`,
      details: {sent, errors, recipients: recipients.length, alreadyNotified: alreadyNotified.length},
    };
  },
};
