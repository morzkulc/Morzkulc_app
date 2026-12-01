// Usuwa jedno zgłoszenie na kurs (np. testowe) — tylko w statusie "nowe" (bez wpisów w members_roster/users_active).
// node --use-system-ca functions/scripts/deleteKursZgloszenie.js <docId>
const admin = require("firebase-admin");
admin.initializeApp({ projectId: "morzkulc-e9df7" });
const db = admin.firestore();
(async () => {
  const id = process.argv[2];
  if (!id) throw new Error("podaj docId");
  const ref = db.collection("kurs_zgloszenia").doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("brak dokumentu " + id);
  const z = snap.data();
  console.log("Znaleziono:", id, "status:", z.status, "demo:", z.demo, "email:", z.email);
  if (z.status !== "nowe") throw new Error("status " + z.status + " — nie usuwam (wymaga obsługi roli/rosteru)");
  await ref.delete();
  console.log("Usunięto. Istnieje po usunięciu:", (await ref.get()).exists);
  console.log("Pozostałe zgłoszenia:", (await db.collection("kurs_zgloszenia").get()).size);
  process.exit(0);
})().catch((e) => { console.error("FAILED:", e.message); process.exit(2); });
