/* eslint-disable require-jsdoc */
/* eslint-disable valid-jsdoc */

import type {Request, Response} from "express";
import type * as admin from "firebase-admin";
import {creditOpeningBalance} from "../modules/hours/godzinki_service";
import {getGodzinkiVars} from "../modules/hours/godzinki_vars";
import {getObHours, buildOpeningBalanceAdminPatch, obValueExact, obEmailKey} from "../modules/hours/opening_balance_fields";
import {isProfileComplete} from "../modules/users/profile_complete";
import {getKursWindowEndSuffix} from "../modules/equipment/bundle/gear_bundle_service";
import {resolveBasenAdminGrant} from "../modules/basen/basen_service";
import {isTestAccount, getAppVars} from "../modules/setup/app_vars";
import {isPhoneValid, normalizePhone} from "../modules/users/profile_fields";
import {AgeLimits, birthDateMessage, checkBirthDate} from "../modules/users/birth_date";
import {todayWarsawIso} from "../modules/shared/date_range_utils";
import {duesOverdueReminder} from "../modules/dues/dues_service";
import {effectiveRoleKey, isSuspended} from "../modules/users/member_standing";
import {findActiveKierownikEvents} from "../modules/calendar/events_service";

type TokenCheck =
  | {error: string}
  | {decoded: {uid: string; email?: string; name?: string}};

type SetupApp = {
  modules?: Record<string, any>;
  defaults?: {
    newUserRoleCode?: string;
    newUserStatusCode?: string;
    openingBalanceMemberField?: string;
    openingBalanceMemberRoleCode?: string;
  };
};

export type RegisterUserDeps = {
  db: FirebaseFirestore.Firestore;
  admin: typeof admin;
  sendPreflight: (req: Request, res: Response) => boolean;
  requireAllowedHost: (req: Request, res: Response) => boolean;
  setCorsHeaders: (req: Request, res: Response) => void;
  corsHandler: any;
  requireIdToken: (req: Request) => Promise<TokenCheck>;
  getSetupApp: () => Promise<SetupApp | null>;
  defaultScreenForRoleKey: (roleKey: string) => string;
  computeAllowedActions: (roleKey: string) => string[];

  // ✅ sheets sync (via service_job for retry support)
  enqueueMemberSheetSync: (uid: string) => Promise<void>;

  // Rekoncyliacja grup Workspace (lista@ + roleMappings) po zmianie role_key poza sheet-syncem
  // (dopasowanie do bilansu otwarcia / self-declared kursant) — patrz Audyty/13.08_NAPRAWA_UPRAWNIEŃ_LISTA.MD.
  enqueueWorkspaceGroupsRoleSync: (uid: string, email: string) => Promise<void>;

  memberRoleKeys: string[];
};

type ProfileInput = {
  firstName?: string;
  lastName?: string;
  nickname?: string;
  phone?: string;

  // ✅ NEW
  dateOfBirth?: string; // YYYY-MM-DD
  consentRodo?: boolean;
  consentStatute?: boolean;
  iAmKursant?: boolean;
};

type ValidationResult = {
  ok: boolean;
  fields: Record<string, string>;
};

function normalizeStr(v: any): string {
  return String(v || "").trim();
}

// Klucz do porównań ksywy niewrażliwych na wielkość liter (przechowywany w profile.nicknameLower).
function normalizeNicknameKey(v: any): string {
  return normalizeStr(v).toLowerCase();
}

function normalizeBool(v: any): boolean | undefined {
  if (v === true) return true;
  if (v === false) return false;
  // allow "true"/"false" from some clients
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "true") return true;
    if (s === "false") return false;
  }
  return undefined;
}

/** Job: mail do Zarządu o osobie poniżej pełnoletności (dedup w tasku po dacie urodzenia). */
async function enqueueMinorMemberNotify(db: FirebaseFirestore.Firestore, uid: string): Promise<void> {
  const ref = db.collection("service_jobs").doc();
  const now = new Date();
  await ref.set({id: ref.id, taskId: "users.notifyMinorMember", payload: {uid}, status: "queued", attempts: 0, createdAt: now, updatedAt: now});
}

/** Problem z zapisaną datą urodzenia do pokazania przy starcie aplikacji (null = w porządku / brak daty). */
function birthDateIssueFor(dob: any, todayIso: string, limits: AgeLimits): {code: string; message: string; dateOfBirth: string} | null {
  if (!String(dob || "").trim()) return null;
  const c = checkBirthDate(dob, todayIso, limits);
  return c.ok ? null : {code: c.code, message: birthDateMessage(c.code, limits), dateOfBirth: String(dob)};
}

function readProfileInput(req: Request): ProfileInput {
  const b = (req.body || {}) as any;

  const firstName = normalizeStr(b.firstName);
  const lastName = normalizeStr(b.lastName);
  const nickname = normalizeStr(b.nickname);
  const phone = normalizePhone(b.phone);

  const dateOfBirth = normalizeStr(b.dateOfBirth);
  const consentRodo = normalizeBool(b.consentRodo);
  const consentStatute = normalizeBool(b.consentStatute);
  const iAmKursant = normalizeBool(b.iAmKursant);

  const out: ProfileInput = {};
  if (firstName) out.firstName = firstName;
  if (lastName) out.lastName = lastName;
  if (nickname) out.nickname = nickname;
  if (phone) out.phone = phone;

  // keep date even if empty? no — only if provided
  if (dateOfBirth) out.dateOfBirth = dateOfBirth;
  if (typeof consentRodo === "boolean") out.consentRodo = consentRodo;
  if (typeof consentStatute === "boolean") out.consentStatute = consentStatute;
  if (typeof iAmKursant === "boolean") out.iAmKursant = iAmKursant;

  return out;
}

function validateIncomingProfile(incoming: ProfileInput, limits: AgeLimits, todayIso: string): ValidationResult {
  const fields: Record<string, string> = {};

  // required strings if ANY profile update is being attempted
  // (we validate only when client sends any of these keys)
  const hasAny =
    "firstName" in incoming ||
    "lastName" in incoming ||
    "nickname" in incoming ||
    "phone" in incoming ||
    "dateOfBirth" in incoming ||
    "consentRodo" in incoming ||
    "consentStatute" in incoming;

  if (!hasAny) return {ok: true, fields};

  const fn = normalizeStr(incoming.firstName);
  const ln = normalizeStr(incoming.lastName);
  const ph = normalizeStr(incoming.phone);
  const dob = normalizeStr(incoming.dateOfBirth);

  // required
  if (!fn) fields.firstName = "required";
  if (!ln) fields.lastName = "required";
  if (!ph) fields.phone = "required";
  if (!dob) fields.dateOfBirth = "required";

  // phone format
  if (ph && !isPhoneValid(ph)) fields.phone = "invalid_format";

  // data urodzenia: format, przyszłość, wiek (min/max z SETUP) — kod „too_young:16” niesie próg do komunikatu
  if (dob) {
    const c = checkBirthDate(dob, todayIso, limits);
    if (!c.ok) {
      fields.dateOfBirth = c.code === "too_young" ? `too_young:${limits.min}` :
        c.code === "too_old" ? `too_old:${limits.max}` : c.code;
    }
  }

  // consents required = true
  if (incoming.consentRodo !== true) fields.consentRodo = "must_be_true";
  if (incoming.consentStatute !== true) fields.consentStatute = "must_be_true";

  return {ok: Object.keys(fields).length === 0, fields};
}

// computeRoleKeyFromOpeningBalance / findOpeningBalance / emailExistsInOtherObRow są
// eksportowane wyłącznie dla testów jednostkowych (test/register_core.test.ts).
export function computeRoleKeyFromOpeningBalance(
  obData: any,
  memberField: string,
  memberRoleCode: string,
  defaultRoleCode: string
): string {
  if (obData && obData[memberField] === true) return memberRoleCode;
  return defaultRoleCode;
}

type OpeningMatch = {
  openingMatch: boolean;
  obData: any;
  matchMethod: "email" | "name" | null;
  obDocId: string | null;
  obEmail: string | null;
  // Snapshot już pobrany przez findOpeningBalance — pozwala emailExistsInOtherObRow
  // reużyć go zamiast robić drugi pełny odczyt tej samej (rosnącej) kolekcji.
  allDocs: FirebaseFirestore.QueryDocumentSnapshot[];
};

export async function findOpeningBalance(
  db: FirebaseFirestore.Firestore,
  email: string,
  firstName?: string,
  lastName?: string
): Promise<OpeningMatch> {
  const snap = await db.collection("users_opening_balance_26").get();

  const normalizedEmail = String(email || "").trim().toLowerCase();
  const normalizedFirst = normalizeStr(firstName).toLowerCase();
  const normalizedLast = normalizeStr(lastName).toLowerCase();

  let nameMatch: OpeningMatch | null = null;

  for (const doc of snap.docs) {
    const data = doc.data() as any;
    const rowEmail = String(obValueExact(data, "e-mail", "email") || "").trim().toLowerCase();

    // 1. Dopasowanie po e-mailu (priorytet) — odczyt nagłówka niewrażliwy na wielkość liter
    if (normalizedEmail && normalizedEmail.includes("@")) {
      if (rowEmail && rowEmail === normalizedEmail) {
        return {openingMatch: true, obData: data, matchMethod: "email", obDocId: doc.id, obEmail: rowEmail, allDocs: snap.docs};
      }
    }

    // 2. Zbierz kandydatów po imieniu i nazwisku (fallback)
    if (!nameMatch && normalizedFirst && normalizedLast) {
      const rowFirst = normalizeStr(obValueExact(data, "imię", "imie") || "").toLowerCase();
      const rowLast = normalizeStr(obValueExact(data, "nazwisko") || "").toLowerCase();
      if (rowFirst && rowLast && rowFirst === normalizedFirst && rowLast === normalizedLast) {
        nameMatch = {openingMatch: true, obData: data, matchMethod: "name", obDocId: doc.id, obEmail: rowEmail || null, allDocs: snap.docs};
      }
    }
  }

  if (nameMatch) return nameMatch;
  return {openingMatch: false, obData: null, matchMethod: null, obDocId: null, obEmail: null, allDocs: snap.docs};
}

/**
 * Czy podany e-mail występuje już w INNYM wierszu bilansu otwarcia (kolizja przy
 * aktualizacji maila po dopasowaniu po nazwisku). exceptDocId pomijamy (to nasz wiersz).
 * Przyjmuje `docs` już pobrane przez findOpeningBalance zamiast robić drugi pełny odczyt
 * tej samej kolekcji.
 */
export async function emailExistsInOtherObRow(
  docs: FirebaseFirestore.QueryDocumentSnapshot[],
  email: string,
  exceptDocId: string | null
): Promise<boolean> {
  const e = String(email || "").trim().toLowerCase();
  if (!e || !e.includes("@")) return false;
  for (const doc of docs) {
    if (exceptDocId && doc.id === exceptDocId) continue;
    const rowEmail = String(obValueExact(doc.data(), "e-mail", "email") || "").trim().toLowerCase();
    if (rowEmail && rowEmail === e) return true;
  }
  return false;
}

/** Aktualizuje pole e-mail w wierszu bilansu otwarcia (po potwierdzeniu przez użytkownika). */
async function updateObEmail(
  db: FirebaseFirestore.Firestore,
  docId: string | null,
  obData: any,
  newEmail: string
): Promise<void> {
  const key = obEmailKey(obData);
  if (!key || !docId) return;
  await db.collection("users_opening_balance_26").doc(docId).update({[key]: String(newEmail || "").trim().toLowerCase()});
}

async function enqueueKmHistoricalMerge(
  db: FirebaseFirestore.Firestore,
  adminSdk: typeof admin,
  uid: string,
  email: string
): Promise<void> {
  if (!email) return;
  const histUid = `hist_${email}`;
  // Quick probe — is there anything to merge?
  const probe = await db.collection("km_logs").where("uid", "==", histUid).limit(1).get();
  if (probe.empty) return;
  // Enqueue with deterministic job id (idempotent)
  const jobId = `km-hist-merge:${uid}`;
  const jobRef = db.collection("service_jobs").doc(jobId);
  await db.runTransaction(async (tx) => {
    const ex = await tx.get(jobRef);
    if (ex.exists) {
      const s = String((ex.data() as any)?.status || "");
      if (s === "queued" || s === "running" || s === "done") return;
    }
    const now = adminSdk.firestore.Timestamp.now();
    tx.set(jobRef, {
      taskId: "km.mergeHistoricalUser",
      payload: {uid, email, histUid},
      status: "queued",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      nextRunAt: now,
      lockOwner: null,
      lockedUntil: null,
    });
  });
}

async function enqueueGodzinkiHistMerge(
  db: FirebaseFirestore.Firestore,
  adminSdk: typeof admin,
  uid: string,
  email: string
): Promise<void> {
  if (!email) return;
  const histUid = `hist_${email}`;
  // Quick probe — czy są godzinki przejściowe do scalenia?
  const probe = await db.collection("godzinki_ledger").where("uid", "==", histUid).limit(1).get();
  if (probe.empty) return;
  const jobId = `godzinki-hist-merge:${uid}`;
  const jobRef = db.collection("service_jobs").doc(jobId);
  await db.runTransaction(async (tx) => {
    const ex = await tx.get(jobRef);
    if (ex.exists) {
      const s = String((ex.data() as any)?.status || "");
      if (s === "queued" || s === "running" || s === "done") return;
    }
    const now = adminSdk.firestore.Timestamp.now();
    tx.set(jobRef, {
      taskId: "godzinki.mergeHistoricalUser",
      payload: {uid, email, histUid},
      status: "queued",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      nextRunAt: now,
      lockOwner: null,
      lockedUntil: null,
    });
  });
}

/**
 * Zwraca uid właściciela ksywy (profile.nicknameLower), pomijając excludeUid (samego siebie).
 * Porównanie niewrażliwe na wielkość liter — patrz normalizeNicknameKey.
 */
async function findNicknameOwnerUid(
  db: FirebaseFirestore.Firestore,
  nicknameLower: string,
  excludeUid: string
): Promise<string | null> {
  if (!nicknameLower) return null;
  const snap = await db
    .collection("users_active")
    .where("profile.nicknameLower", "==", nicknameLower)
    .limit(5)
    .get();
  const owner = snap.docs.find((d) => d.id !== excludeUid);
  return owner ? owner.id : null;
}

type KursantEligibility =
  | {ok: true; memberId: number | null}
  | {ok: false; code: "kursant_not_found" | "kursant_window_closed"; message: string};

/**
 * Sprawdza, czy dany e-mail może samodzielnie zadeklarować się jako kursant przy
 * rejestracji. Źródło: members_roster/{email} — mirror arkusza "członkowie sympatycy
 * SKK" zasilany przez users.syncFieldsFromSheet (zastępuje dawną kolekcję
 * kurs_uczestnicy, arkusz "Szkoleniówka", wygaszony — patrz Audyty/17.08_*).
 * Wymaga rola=Kursant ORAZ okna szkoleniówki (rok == bieżący rok kalendarzowy, do dnia
 * z setup/vars_members.vars.koniec_kursu — getKursWindowEndSuffix) — ta sama reguła co
 * bramka rezerwacji sprzętu (gear_bundle_service.isFreeRentalExempt), żeby kursant
 * z zeszłego rocznika nie mógł się już zadeklarować po wygaśnięciu okna.
 * Rocznik przyszłoroczny też przechodzi: zapisy (zadatek) ruszają jesienią roku
 * poprzedzającego kurs, a kursant musi mieć aplikację przed zapisami na baseny.
 * memberId z members_roster przechodzi do nowego konta — inaczej membersSyncToSheet
 * nadałby osobie już wpisanej do arkusza drugi numer.
 */
async function resolveKursantEligibility(
  db: FirebaseFirestore.Firestore,
  email: string
): Promise<KursantEligibility> {
  const NOT_FOUND: KursantEligibility = {
    ok: false,
    code: "kursant_not_found",
    message: "Twój adres e-mail nie figuruje na liście kursantów. Jeśli to błąd, skontaktuj się z zarządem: zarzad@morzkulc.pl",
  };

  const rosterSnap = await db.collection("members_roster").doc(email).get();
  if (!rosterSnap.exists) return NOT_FOUND;

  const roster = rosterSnap.data() as any;
  if (String(roster?.rola || "") !== "rola_kursant") return NOT_FOUND;

  const rok = roster?.rokSzkoleniowki;
  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  const windowEndSuffix = await getKursWindowEndSuffix(db);
  const year = now.getUTCFullYear();
  const windowOpen = typeof rok === "number" &&
    (rok > year || (rok === year && todayIso <= `${rok}-${windowEndSuffix}`));
  if (!windowOpen) {
    return {
      ok: false,
      code: "kursant_window_closed",
      message: "Twoje uprawnienia kursanta wygasły z końcem września. Skontaktuj się z zarządem: zarzad@morzkulc.pl",
    };
  }

  const memberId = Number(roster?.memberId);
  return {ok: true, memberId: Number.isFinite(memberId) && memberId > 0 ? memberId : null};
}

type Szkoleniowiec = {name: string; email: string};

/**
 * Rozwiązuje aktualnego szkoleniowca (opiekun stażu #1) do nazwy + kontaktu funkcyjnego.
 *
 * Źródło operatora: service_state/function_roles.szkoleniowiec.{email,mailbox}
 * (ustawiane przez users.syncFunctionRolesFromSetup). Fallback: setup/vars_members.vars.szkoleniowiec.value.
 * Kontakt zawsze przez skrzynkę funkcyjną (mailbox), nie prywatny adres operatora.
 * Wywoływać TYLKO dla kandydata (ogranicza odczyty Firestore).
 */
async function resolveSzkoleniowiec(db: FirebaseFirestore.Firestore): Promise<Szkoleniowiec> {
  const FALLBACK_MAILBOX = "szkoleniowiec@morzkulc.pl";
  let operatorEmail = "";
  let mailbox = FALLBACK_MAILBOX;

  try {
    // Oba dokumenty czytane równolegle: vars_members służy tylko jako fallback,
    // ale pobranie go „na zapas" kosztuje jeden równoległy odczyt zamiast
    // drugiego round-tripu w najczęstszym przypadku braku operatora.
    const [stateSnap, varsSnap] = await Promise.all([
      db.collection("service_state").doc("function_roles").get(),
      db.collection("setup").doc("vars_members").get(),
    ]);
    const szk = stateSnap.exists ? (stateSnap.data() as any)?.szkoleniowiec : null;
    operatorEmail = String(szk?.email || "").trim().toLowerCase();
    mailbox = String(szk?.mailbox || "").trim() || FALLBACK_MAILBOX;

    // Fallback do setup vars, gdy stan funkcyjny nie zna jeszcze operatora.
    if (!operatorEmail) {
      const raw = varsSnap.exists ? (varsSnap.data() as any)?.vars?.szkoleniowiec?.value : null;
      const fromVars = String(raw || "").trim().toLowerCase();
      if (fromVars && fromVars.includes("@") && !fromVars.includes(",") && !fromVars.includes(";")) {
        operatorEmail = fromVars;
      }
    }
  } catch {
    // brak stanu/uprawnień — zwracamy samą skrzynkę funkcyjną poniżej
  }

  if (!operatorEmail) return {name: "Szkoleniowiec SKK", email: mailbox};

  try {
    const userSnap = await db.collection("users_active").where("email", "==", operatorEmail).limit(1).get();
    if (!userSnap.empty) {
      const u = userSnap.docs[0].data() as any;
      const fullName = `${String(u?.profile?.firstName || "").trim()} ${String(u?.profile?.lastName || "").trim()}`.trim();
      const name = fullName || String(u?.displayName || "").trim() || "Szkoleniowiec SKK";
      return {name, email: mailbox};
    }
  } catch {
    // nie udało się rozwiązać nazwy — fallback poniżej
  }

  return {name: "Szkoleniowiec SKK", email: mailbox};
}

type KierownikSummary = {
  isActiveKierownik: boolean;
  activeKierownikEvents: Array<{id: string; startDate: string; endDate: string; name: string}>;
};

/**
 * Imprezy klubowe, dla których uid jest AKTUALNIE aktywnym kierownikiem
 * (zatwierdzone, jeszcze niezakończone) — steruje widocznością checkboxa
 * "Rezerwuję na imprezę klubową" w module Sprzęt. Może być więcej niż jedna
 * naraz (ta sama osoba może pomagać przy kilku imprezach) — front pokazuje
 * wybór, gdy lista ma >1 pozycję (patrz gear_module.js). Nazwa imprezy dla
 * INNYCH użytkowników przeglądających sprzęt (np. "Impreza klubowa: {nazwa} —
 * kierownik: X") dociera OSOBNĄ ścieżką — getKayakReservationsHandler.ts batch-
 * fetchuje ją po eventId zapisanym na samej rezerwacji.
 * Wołane TYLKO dla ról z memberRoleKeys (ogranicza odczyty Firestore).
 */
async function resolveKierownikSummary(
  db: FirebaseFirestore.Firestore,
  uid: string,
  roleKey: string,
  memberRoleKeys: string[]
): Promise<KierownikSummary> {
  if (!memberRoleKeys.includes(roleKey)) {
    return {isActiveKierownik: false, activeKierownikEvents: []};
  }
  const events = await findActiveKierownikEvents(db, uid);
  if (!events.length) return {isActiveKierownik: false, activeKierownikEvents: []};
  return {
    isActiveKierownik: true,
    activeKierownikEvents: events.map((e) => ({id: e.id, startDate: e.startDate, endDate: e.endDate, name: e.name})),
  };
}

export async function handleRegisterUser(req: Request, res: Response, deps: RegisterUserDeps) {
  const {
    db,
    admin,
    sendPreflight,
    requireAllowedHost,
    setCorsHeaders,
    corsHandler,
    requireIdToken,
    getSetupApp,
    defaultScreenForRoleKey,
    enqueueMemberSheetSync,
    enqueueWorkspaceGroupsRoleSync,
  } = deps;

  if (sendPreflight(req, res)) return;
  if (!requireAllowedHost(req, res)) return;

  setCorsHeaders(req, res);

  corsHandler(req, res, async () => {
    try {
      if (req.method !== "POST") {
        res.status(405).json({error: "Method not allowed"});
        return;
      }

      const tokenCheck = await requireIdToken(req);
      if ("error" in tokenCheck) {
        res.status(401).json({error: tokenCheck.error});
        return;
      }

      const decoded = tokenCheck.decoded;
      const uid = decoded.uid;
      const userRef = db.collection("users_active").doc(uid);

      // Trzy niezależne odczyty równolegle (wcześniej jeden po drugim) — /api/register
      // jest pierwszym żądaniem przy każdym otwarciu aplikacji i blokuje cały ekran.
      const [setupApp, godzinkiVars, existing] = await Promise.all([
        getSetupApp(),
        getGodzinkiVars(db),
        userRef.get(),
      ]);
      const setupDefaults = setupApp?.defaults || {};
      const newUserRoleCode = normalizeStr(setupDefaults.newUserRoleCode) || "rola_sympatyk";
      const newUserStatusCode = normalizeStr(setupDefaults.newUserStatusCode) || "status_aktywny";
      const obMemberField = normalizeStr(setupDefaults.openingBalanceMemberField) || "członek stowarzyszenia";
      const obMemberRoleCode = normalizeStr(setupDefaults.openingBalanceMemberRoleCode) || "rola_czlonek";
      // Godzinki z bilansu otwarcia wygasają wg setup/vars_godzinki.data_wygasniecia_bilansu_otwarcia
      // (wymóg biznesowy, domyślnie 30.06.2029)
      const OB_HOURS_EXPIRES_AT = godzinkiVars.obHoursExpiresAt;

      const email = String(decoded.email || "").trim().toLowerCase();
      const displayName = String(decoded.name || "").trim();

      const incomingProfile = readProfileInput(req);

      // Potwierdzenie aktualizacji maila w bilansie otwarcia (dopasowanie po imieniu+nazwisku).
      const confirmOpeningEmailUpdate = normalizeBool((req.body as any)?.confirmOpeningEmailUpdate) === true;
      // Flagi odpowiedzi dla flow potwierdzenia (Problem 1).
      let openingNameMatchPendingConfirm = false;
      let obEmailForConfirm: string | null = null;
      let openingEmailCollision = false;

      // ✅ validate if client attempts profile update
      const appVars = await getAppVars(db);
      const ageLimits = appVars.ageLimits;
      // Staż kandydacki (od miesiąca wpisowego): min. okres + wymagane godzinki — z SETUP.
      const staz = {minMonths: appVars.candidateMinMonths, targetHours: appVars.candidateTargetHours};
      const todayIso = todayWarsawIso();
      const validation = validateIncomingProfile(incomingProfile, ageLimits, todayIso);
      if (!validation.ok) {
        res.status(400).json({
          ok: false,
          code: "validation_failed",
          fields: validation.fields,
        });
        return;
      }

      // ✅ ksywa musi być unikalna (case-insensitive) — nie chcemy dwóch osób z tą samą ksywą
      if (incomingProfile.nickname) {
        const nicknameLower = normalizeNicknameKey(incomingProfile.nickname);
        const takenBy = await findNicknameOwnerUid(db, nicknameLower, uid);
        if (takenBy) {
          res.status(400).json({
            ok: false,
            code: "validation_failed",
            fields: {nickname: "taken"},
          });
          return;
        }
      }

      // =========================
      // EXISTING USER
      // =========================
      if (existing.exists) {
        const data = existing.data() || {};
        let roleKey = String((data as any).role_key || newUserRoleCode);
        const statusKey = String((data as any).status_key || newUserStatusCode);

        // Jednorazowy fallback po imieniu+nazwisku (tylko gdy nie ma jeszcze trafienia z BO26)
        //
        // Sondowanie to PEŁNY odczyt kolekcji users_opening_balance_26 (bez where,
        // bez limitu). Dla kont, które nigdy się nie dopasują — sympatycy, kursanci,
        // każdy kto dołączył po migracji — warunek `!openingMatch` jest prawdziwy
        // NA ZAWSZE, więc ten skan wykonywał się przy KAŻDYM otwarciu aplikacji.
        //
        // Znacznik z TTL 24 h: sondujemy najwyżej raz na dobę na konto. Świadoma
        // konsekwencja: wiersz dopisany do bilansu otwarcia po nieudanym sondowaniu
        // zostanie podchwycony przy następnym logowaniu po upływie doby, a nie
        // natychmiast. Zmiana imienia/nazwiska resetuje znacznik (patrz niżej).
        const OB_PROBE_TTL_MS = 24 * 60 * 60 * 1000;
        const probeAtRaw = (data as any)?.service?.openingBalanceNameProbeAt;
        const probeAtMs = probeAtRaw && typeof probeAtRaw.toMillis === "function" ? probeAtRaw.toMillis() : 0;
        const probedName = String((data as any)?.service?.openingBalanceNameProbeFor || "");
        const currentName = `${normalizeStr(incomingProfile.firstName)}|${normalizeStr(incomingProfile.lastName)}`.toLowerCase();
        const probeStillFresh = probeAtMs > 0 &&
          Date.now() - probeAtMs < OB_PROBE_TTL_MS &&
          probedName === currentName;

        if (
          !(data as any).openingMatch &&
          !probeStillFresh &&
          incomingProfile.firstName &&
          incomingProfile.lastName
        ) {
          const nameFound = await findOpeningBalance(
            db,
            email,
            incomingProfile.firstName,
            incomingProfile.lastName
          );
          if (nameFound.openingMatch && nameFound.obData) {
            // Dopasowanie po imieniu+nazwisku (mail nieznaleziony) wymaga potwierdzenia
            // użytkownika i aktualizacji maila w bilansie otwarcia (Problem 1).
            const needsConfirm = nameFound.matchMethod === "name";
            let applyMatch = !needsConfirm;

            if (needsConfirm) {
              if (!confirmOpeningEmailUpdate) {
                // Wstrzymaj — front pokaże osobny krok potwierdzenia.
                openingNameMatchPendingConfirm = true;
                obEmailForConfirm = nameFound.obEmail;
              } else if (await emailExistsInOtherObRow(nameFound.allDocs, email, nameFound.obDocId)) {
                // Kolizja: mail loginu istnieje w innym wierszu bilansu — nie nadpisujemy.
                openingEmailCollision = true;
              } else {
                await updateObEmail(db, nameFound.obDocId, nameFound.obData, email);
                applyMatch = true;
              }
            }

            if (applyMatch) {
              roleKey = computeRoleKeyFromOpeningBalance(nameFound.obData, obMemberField, obMemberRoleCode, newUserRoleCode);
              const adminPatch = buildOpeningBalanceAdminPatch(nameFound.obData);
              await userRef.set(
                {
                  role_key: roleKey,
                  openingMatch: true,
                  openingMatchMethod: nameFound.matchMethod,
                  openingBalance: nameFound.obData,
                  openingMatchedAt: admin.firestore.FieldValue.serverTimestamp(),
                  ...(adminPatch ? {admin: adminPatch} : {}),
                  updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                },
                {merge: true}
              );
              // Kredytuj godzinki z bilansu otwarcia (fire-and-forget, idempotentne przez marker)
              const obHours = getObHours(nameFound.obData);
              if (obHours !== 0 && !data.service?.openingBalanceHoursCredited) {
                creditOpeningBalance(db, uid, obHours, OB_HOURS_EXPIRES_AT)
                  .then(() => userRef.set({service: {openingBalanceHoursCredited: true}}, {merge: true}))
                  .catch((e: any) => console.error("creditOpeningBalance (existing user) failed", {uid, message: e?.message}));
              }
              // Rola zmieniła się poza sheet-syncem (dopasowanie do bilansu otwarcia) — zsynchronizuj
              // grupy Workspace (lista@ itd.), inaczej rola w grupie zostaje trwale nieaktualna.
              enqueueWorkspaceGroupsRoleSync(uid, email)
                .catch((e: any) => console.error("enqueueWorkspaceGroupsRoleSync (opening balance match) failed", {uid, message: e?.message}));
            }
          } else {
            // Nie znaleziono — zapamiętaj, żeby nie skanować całej kolekcji przy
            // każdym otwarciu aplikacji. Znacznik niesie też imię i nazwisko,
            // dla których sondowaliśmy: ich zmiana unieważnia go natychmiast.
            userRef.set(
              {
                service: {
                  openingBalanceNameProbeAt: admin.firestore.FieldValue.serverTimestamp(),
                  openingBalanceNameProbeFor: currentName,
                },
              },
              {merge: true}
            ).catch((e: any) => console.error("openingBalanceNameProbe marker failed", {uid, message: e?.message}));
          }
        }

        // Jeśli użytkownik zaznaczył "jestem kursantem" i nie ma jeszcze wyższej roli
        if (incomingProfile.iAmKursant === true && roleKey === newUserRoleCode) {
          const eligibility = await resolveKursantEligibility(db, email);
          if (!eligibility.ok) {
            res.status(403).json({ok: false, code: eligibility.code, message: eligibility.message});
            return;
          }
          roleKey = "rola_kursant";
          await userRef.set(
            {
              role_key: roleKey,
              kursantSelfDeclared: true,
              kursantSelfDeclaredAt: admin.firestore.FieldValue.serverTimestamp(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            {merge: true}
          );
          // Rola zmieniła się poza sheet-syncem (self-declared kursant) — zsynchronizuj grupy
          // Workspace (usuwa z lista@, bo kursant nie ma tam dostępu).
          enqueueWorkspaceGroupsRoleSync(uid, email)
            .catch((e: any) => console.error("enqueueWorkspaceGroupsRoleSync (self-declared kursant) failed", {uid, message: e?.message}));
        }

        let profileComplete = isProfileComplete((data as any).profile);

        // jeśli front wysłał profil → dopisz profile.* (merge)
        if (Object.keys(incomingProfile).length > 0) {
          const nowTs = admin.firestore.FieldValue.serverTimestamp();

          // consent timestamps: only when true is submitted
          const consentPatch: any = {};
          if (incomingProfile.consentRodo === true) consentPatch.rodoAcceptedAt = nowTs;
          if (incomingProfile.consentStatute === true) consentPatch.statuteAcceptedAt = nowTs;

          await userRef.set(
            {
              profile: {
                ...(data as any).profile,
                ...incomingProfile,
                ...(incomingProfile.nickname ?
                  {nicknameLower: normalizeNicknameKey(incomingProfile.nickname)} :
                  {}),
                consents: {
                  ...((data as any).profile?.consents || {}),
                  ...consentPatch,
                },
                updatedAt: nowTs,
              },
              updatedAt: nowTs,
            },
            {merge: true}
          );

          if (incomingProfile.dateOfBirth && checkBirthDate(incomingProfile.dateOfBirth, todayIso, ageLimits).code === "minor") {
            await enqueueMinorMemberNotify(db, uid);
          }

          // recompute completeness on merged profile
          profileComplete = isProfileComplete({
            ...((data as any).profile || {}),
            ...incomingProfile,
          });

          // jeśli po tym profilu jest komplet → sync do arkusza (await gwarantuje zapis joba przed odpowiedzią)
          if (profileComplete) {
            await enqueueMemberSheetSync(uid).catch((sheetErr: any) => {
              console.error("enqueueMemberSheetSync failed (existing user)", {
                uid,
                message: sheetErr?.message || String(sheetErr),
              });
            });
          }
        }

        const mergedProfile = {
          ...((data as any).profile || {}),
          ...(Object.keys(incomingProfile).length > 0 ? incomingProfile : {}),
        };

        // Jednorazowo: scal historyczne km_logs jeśli nie zrobiono jeszcze
        const existingData = data as any;
        if (email && !existingData.service?.kmHistMergedFrom && !existingData.service?.kmHistMergeEnqueued) {
          userRef.set({service: {kmHistMergeEnqueued: true}}, {merge: true}).catch(() => {/* fire-and-forget */});
          enqueueKmHistoricalMerge(db, admin, uid, email)
            .catch((e: any) => console.error("enqueueKmHistoricalMerge (existing user) failed", {uid, message: e?.message}));
        }

        // Jednorazowo: scal przejściowe godzinki spod hist_{email} jeśli nie zrobiono jeszcze
        if (email && !existingData.service?.godzinkiHistMergedFrom && !existingData.service?.godzinkiHistMergeEnqueued) {
          userRef.set({service: {godzinkiHistMergeEnqueued: true}}, {merge: true}).catch(() => {/* fire-and-forget */});
          enqueueGodzinkiHistMerge(db, admin, uid, email)
            .catch((e: any) => console.error("enqueueGodzinkiHistMerge (existing user) failed", {uid, message: e?.message}));
        }

        // Opiekunowie stażu kandydata: #2 z arkusza (admin.mentor), #1 = aktualny
        // szkoleniowiec (rozwiązywany tylko dla kandydata — ogranicza odczyty).
        // Trzy niezależne odczyty równolegle — wcześniej czekały jeden na drugi,
        // a /api/register jest pierwszym żądaniem przy każdym otwarciu aplikacji.
        // Zawieszony: uprawnienia jak sympatyk (role_key w bazie zostaje prawdziwa — patrz effectiveRoleKey).
        const suspended = isSuspended({status_key: statusKey});
        const accessRoleKey = effectiveRoleKey({role_key: roleKey, status_key: statusKey});
        const [szkoleniowiec, kierownikSummary, isBasenAdmin, testAccount, duesReminder] = await Promise.all([
          roleKey === "rola_kandydat" ? resolveSzkoleniowiec(db) : Promise.resolve(null),
          resolveKierownikSummary(db, uid, accessRoleKey, deps.memberRoleKeys),
          resolveBasenAdminGrant(db, email),
          isTestAccount(db, email),
          // Pop-up „zalegasz ze składkami” — tylko przypomnienie; błąd SETUP nie może blokować startu.
          getAppVars(db).then((vars) => duesOverdueReminder({...data, role_key: roleKey, status_key: statusKey}, vars)).catch(() => null),
        ]);

        const allowedActions = deps.computeAllowedActions(accessRoleKey);
        if (isBasenAdmin && !suspended) {
          if (!allowedActions.includes("basen.admin")) allowedActions.push("basen.admin");
        }

        res.status(200).json({
          ok: true,
          existed: true,
          uid,
          email: (data as any).email || email,
          // role_key = rola do uprawnień w UI (zawieszony → sympatyk); prawdziwa w member_role_key.
          role_key: accessRoleKey,
          member_role_key: roleKey,
          suspended,
          status_key: statusKey,
          screen: defaultScreenForRoleKey(accessRoleKey),
          allowed_actions: allowedActions,
          setupMissing: !setupApp,
          openingMatch: Boolean((data as any).openingMatch),
          profileComplete,
          nickname: normalizeStr(mergedProfile.nickname) || null,
          firstName: normalizeStr(mergedProfile.firstName) || null,
          contributionsPaidUntil: (data as any).admin?.contributions ?? null,
          entryFeePaidAt: (data as any).admin?.entryFeePaidAt ?? null,
          staz,
          mentor: (data as any).admin?.mentor ?? null,
          basenInstructor: (data as any).admin?.basenInstructor === true,
          szkoleniowiec,
          isActiveKierownik: kierownikSummary.isActiveKierownik,
          activeKierownikEvents: kierownikSummary.activeKierownikEvents,
          openingNameMatchPendingConfirm,
          obEmail: obEmailForConfirm,
          openingEmailCollision,
          // Konto testowe (konta_testowe w Vars_MEMBERS) — przełącznik roli w aplikacji.
          isTestAccount: testAccount,
          duesReminder,
          // Zapisana data urodzenia niepoprawna (np. < 16 lat, > 100 lat) → pop-up przy starcie + przejście do poprawienia.
          birthDateIssue: birthDateIssueFor(profileComplete ? (data as any).profile?.dateOfBirth : "", todayIso, ageLimits),
        });
        return;
      }

      // =========================
      // NEW USER (BOOTSTRAP FROM BO26)
      // =========================
      const found: OpeningMatch = incomingProfile.iAmKursant === true ?
        {openingMatch: false, obData: null, matchMethod: null, obDocId: null, obEmail: null, allDocs: []} :
        await findOpeningBalance(db, email, incomingProfile.firstName, incomingProfile.lastName);

      let roleKey: string = newUserRoleCode;
      let applyOpeningMatch = false;
      let kursantMemberId: number | null = null;
      if (incomingProfile.iAmKursant === true) {
        const eligibility = await resolveKursantEligibility(db, email);
        if (!eligibility.ok) {
          res.status(403).json({ok: false, code: eligibility.code, message: eligibility.message});
          return;
        }
        roleKey = "rola_kursant";
        kursantMemberId = eligibility.memberId;
      } else if (found.openingMatch && found.obData) {
        if (found.matchMethod === "name") {
          // Dopasowanie po imieniu+nazwisku (mail nieznaleziony) wymaga potwierdzenia (Problem 1).
          if (!confirmOpeningEmailUpdate) {
            openingNameMatchPendingConfirm = true;
            obEmailForConfirm = found.obEmail;
          } else if (await emailExistsInOtherObRow(found.allDocs, email, found.obDocId)) {
            openingEmailCollision = true;
          } else {
            await updateObEmail(db, found.obDocId, found.obData, email);
            applyOpeningMatch = true;
          }
        } else {
          applyOpeningMatch = true; // dopasowanie po mailu — bez potwierdzenia
        }
        if (applyOpeningMatch) {
          roleKey = computeRoleKeyFromOpeningBalance(found.obData, obMemberField, obMemberRoleCode, newUserRoleCode);
        }
      }

      const statusKey = newUserStatusCode;
      const openingMatch = applyOpeningMatch;

      const docToCreate: any = {
        uid,
        email,
        displayName,
        role_key: roleKey,
        status_key: statusKey,
        openingMatch,
        firstLoginAt: admin.firestore.FieldValue.serverTimestamp(),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      if (openingMatch && found.obData) {
        docToCreate.openingMatchMethod = found.matchMethod;
        docToCreate.openingBalance = found.obData;
        docToCreate.openingMatchedAt = admin.firestore.FieldValue.serverTimestamp();
        const adminPatch = buildOpeningBalanceAdminPatch(found.obData);
        if (adminPatch) docToCreate.admin = adminPatch;
      }

      if (incomingProfile.iAmKursant === true) {
        docToCreate.kursantSelfDeclared = true;
        docToCreate.kursantSelfDeclaredAt = admin.firestore.FieldValue.serverTimestamp();
        if (kursantMemberId) docToCreate.memberId = kursantMemberId;
      }

      if (Object.keys(incomingProfile).length > 0) {
        const nowTs = admin.firestore.FieldValue.serverTimestamp();

        const consentPatch: any = {};
        if (incomingProfile.consentRodo === true) consentPatch.rodoAcceptedAt = nowTs;
        if (incomingProfile.consentStatute === true) consentPatch.statuteAcceptedAt = nowTs;

        docToCreate.profile = {
          ...incomingProfile,
          ...(incomingProfile.nickname ?
            {nicknameLower: normalizeNicknameKey(incomingProfile.nickname)} :
            {}),
          consents: {
            ...consentPatch,
          },
          createdAt: nowTs,
          updatedAt: nowTs,
        };
      }

      await userRef.set(docToCreate);

      // Kredytuj godzinki z bilansu otwarcia (fire-and-forget, idempotentne przez marker)
      if (openingMatch && found.obData) {
        const obHours = getObHours(found.obData);
        if (obHours !== 0) {
          creditOpeningBalance(db, uid, obHours, OB_HOURS_EXPIRES_AT)
            .then(() => userRef.set({service: {openingBalanceHoursCredited: true}}, {merge: true}))
            .catch((e: any) => console.error("creditOpeningBalance (new user) failed", {uid, message: e?.message}));
        }
      }

      // Fire-and-forget: scal historyczne km_logs jeśli istnieją
      enqueueKmHistoricalMerge(db, admin, uid, email)
        .catch((e: any) => console.error("enqueueKmHistoricalMerge (new user) failed", {uid, message: e?.message}));

      // Fire-and-forget: scal przejściowe godzinki spod hist_{email} jeśli istnieją
      enqueueGodzinkiHistMerge(db, admin, uid, email)
        .catch((e: any) => console.error("enqueueGodzinkiHistMerge (new user) failed", {uid, message: e?.message}));

      const profileComplete = isProfileComplete(incomingProfile);
      if (incomingProfile.dateOfBirth && checkBirthDate(incomingProfile.dateOfBirth, todayIso, ageLimits).code === "minor") {
        await enqueueMinorMemberNotify(db, uid);
      }

      // jeśli user już podał komplet profilu → sync do arkusza (await gwarantuje zapis joba przed odpowiedzią)
      if (profileComplete) {
        await enqueueMemberSheetSync(uid).catch((sheetErr: any) => {
          console.error("enqueueMemberSheetSync failed (new user)", {
            uid,
            message: sheetErr?.message || String(sheetErr),
          });
        });
      }

      // Opiekunowie stażu (jak w gałęzi istniejącego usera). Nowy kandydat zwykle nie ma
      // jeszcze admin.mentor (trafia syncem z arkusza) — wtedy null.
      const [szkoleniowiec, isBasenAdmin, testAccount] = await Promise.all([
        roleKey === "rola_kandydat" ? resolveSzkoleniowiec(db) : Promise.resolve(null),
        resolveBasenAdminGrant(db, email),
        isTestAccount(db, email),
      ]);

      const allowedActions = deps.computeAllowedActions(roleKey);
      if (isBasenAdmin) {
        if (!allowedActions.includes("basen.admin")) allowedActions.push("basen.admin");
      }

      res.status(200).json({
        ok: true,
        existed: false,
        uid,
        email,
        role_key: roleKey,
        status_key: statusKey,
        screen: defaultScreenForRoleKey(roleKey),
        allowed_actions: allowedActions,
        setupMissing: !setupApp,
        openingMatch,
        profileComplete,
        nickname: normalizeStr(incomingProfile.nickname) || null,
        firstName: normalizeStr(incomingProfile.firstName) || null,
        contributionsPaidUntil: docToCreate.admin?.contributions ?? null,
        entryFeePaidAt: docToCreate.admin?.entryFeePaidAt ?? null,
        staz,
        mentor: docToCreate.admin?.mentor ?? null,
        basenInstructor: docToCreate.admin?.basenInstructor === true,
        szkoleniowiec,
        // Nowo utworzony users_active nie mógł wcześniej zostać wskazany jako
        // kierownik (resolveKierownikCandidate wymaga istniejącego dokumentu) —
        // brak dodatkowego odczytu Firestore, zawsze false/[] przy pierwszym logowaniu.
        isActiveKierownik: false,
        activeKierownikEvents: [],
        openingNameMatchPendingConfirm,
        obEmail: obEmailForConfirm,
        openingEmailCollision,
        isTestAccount: testAccount,
      });
    } catch (err: any) {
      res.status(500).json({error: "Server error", message: err?.message || String(err)});
    }
  });
}
