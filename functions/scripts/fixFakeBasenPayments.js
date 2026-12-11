// Korekta fikcyjnych płatności za godziny basenowe (decyzja użytkownika 11.12.2026).
// 1) Joanna Chyła: wpis admin_add z zamówienia JPEGPT (1 h, 35 zł, bez realnej wpłaty) → manual_extra (0 zł).
//    Saldo bez zmian; przeliczenie FIFO wartości jej zapisów (booking_block.valuePln + basen_enrollments.valuePln).
// 2) Mateusz Gordziej: usunięcie wpisu manual_extra 2 h (godziny się nie należą; brak zapisów).
// Domyślnie DRY-RUN.  node --use-system-ca scripts/fixFakeBasenPayments.js [--execute]
process.env.GCLOUD_PROJECT = "morzkulc-e9df7";
const admin = require("firebase-admin");
admin.initializeApp({projectId: "morzkulc-e9df7"});
const {nextEntryValuePln} = require("../lib/modules/basen/basen_finance.js");

const EXECUTE = process.argv.includes("--execute");
const db = admin.firestore();
const L = "basen_godziny_ledger";

const JOANNA = {uid: "eVFLt2oFFrVZssO1c52EdXQquDQ2", fakeLedgerId: "FED2xJejfyUPs0Hth6K9", orderId: "jPegpTJ3Q1EgV8PVtd41"};
const GORDZIEJ = {uid: "k6Skv4NOjAYBAiI90drpbFVVUIS2", ledgerId: "ZpU6Mr1Cmx4CQaLbCnju"};
const NOTE = "korekta 11.12.2026: wpis był zapisany jako płatność, a wpłaty nie było";

const ms = (r) => (r.createdAt && r.createdAt.toMillis ? r.createdAt.toMillis() : 0);

(async () => {
  // ── 1) Joanna ──
  const fakeRef = db.collection(L).doc(JOANNA.fakeLedgerId);
  const fake = (await fakeRef.get()).data();
  if (!fake || fake.uid !== JOANNA.uid || fake.type !== "admin_add" || fake.amount !== 1 || fake.orderId !== JOANNA.orderId) {
    throw new Error(`Joanna: wpis ${JOANNA.fakeLedgerId} nie wygląda jak oczekiwany: ${JSON.stringify(fake)}`);
  }
  const converted = {
    type: "manual_extra",
    unitPricePln: 0,
    amountPln: admin.firestore.FieldValue.delete(),
    product: admin.firestore.FieldValue.delete(),
    reason: `Ręczne dodanie 1 godziny basenowej — zamówienie JPEGPT (${NOTE})`,
    correctedFrom: {type: "admin_add", product: fake.product, unitPricePln: fake.unitPricePln, amountPln: fake.amountPln, reason: fake.reason},
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  // FIFO po korekcie: wartość każdej blokady = wartość następnego wejścia przy rekordach sprzed niej.
  const all = (await db.collection(L).where("uid", "==", JOANNA.uid).get()).docs.map((d) => ({id: d.id, ...d.data()}));
  const after = all.map((r) => (r.id === JOANNA.fakeLedgerId ? {...r, type: "manual_extra", unitPricePln: 0} : r));
  const blocks = after.filter((r) => r.type === "booking_block").sort((a, b) => ms(a) - ms(b) || a.id.localeCompare(b.id));
  const valueChanges = [];
  for (const b of blocks) {
    const before = after.filter((r) => ms(r) < ms(b) || (ms(r) === ms(b) && r.id < b.id) ).filter((r) => r.id !== b.id);
    const v = nextEntryValuePln(before, 35);
    if (Number(b.valuePln) !== v) valueChanges.push({ledgerId: b.id, enrollmentId: b.enrollmentId, sessionId: b.sessionId, from: b.valuePln, to: v});
  }
  console.log("Joanna: admin_add 1 h 35 zł → manual_extra 0 zł");
  console.log("Joanna: zmiany wartości zapisów:", valueChanges.length ? JSON.stringify(valueChanges) : "brak");
  for (const c of valueChanges) {
    const s = (await db.collection("basen_sessions").doc(c.sessionId).get()).data() || {};
    console.log(`  termin ${c.sessionId}: final=${s.final ? "TAK" : "nie"} decision=${s.decision ? s.decision.status : "brak"}`);
    if (s.final) throw new Error(`Termin ${c.sessionId} już rozliczony (final) — wymaga osobnej korekty`);
  }

  // ── 2) Gordziej ──
  const gRef = db.collection(L).doc(GORDZIEJ.ledgerId);
  const g = (await gRef.get()).data();
  if (!g || g.uid !== GORDZIEJ.uid || g.type !== "manual_extra" || g.amount !== 2) throw new Error(`Gordziej: nieoczekiwany wpis ${JSON.stringify(g)}`);
  const gAll = (await db.collection(L).where("uid", "==", GORDZIEJ.uid).get()).docs.map((d) => d.data());
  const gBalanceAfter = gAll.reduce((s, r) => s + (Number(r.amount) || 0), 0) - 2;
  console.log(`Gordziej: usunięcie manual_extra 2 h; saldo po: ${gBalanceAfter} h`);
  if (gBalanceAfter < 0) throw new Error("Gordziej: saldo po usunięciu byłoby ujemne — wykorzystał godziny");

  if (!EXECUTE) {
    console.log("DRY-RUN — nic nie zapisano.");
    process.exit(0);
  }

  const batch = db.batch();
  batch.update(fakeRef, converted);
  for (const c of valueChanges) {
    batch.update(db.collection(L).doc(c.ledgerId), {valuePln: c.to});
    if (c.enrollmentId) batch.update(db.collection("basen_enrollments").doc(c.enrollmentId), {valuePln: c.to});
  }
  batch.update(db.collection("basen_orders").doc(JOANNA.orderId), {adminNote: NOTE, updatedAt: admin.firestore.FieldValue.serverTimestamp()});
  batch.delete(gRef);
  await batch.commit();
  console.log("ZAPISANO.");
  process.exit(0);
})().catch((e) => {
  console.error("BŁĄD:", e.message);
  process.exit(1);
});
