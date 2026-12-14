// 14.12.2026: usuwa nieużywane pole admin.hours z users_active.
// Było kopią kolumny „Godzinki” z arkusza członków / bilansu otwarcia; saldo = godzinki_ledger,
// arkusz tylko je wyświetla (modules/hours/members_sheet_balance.ts). Nic go nie czyta.
// node --use-system-ca functions/scripts/removeAdminHours.js [--apply]
const admin = require("firebase-admin");

const APPLY = process.argv.includes("--apply");

(async () => {
  admin.initializeApp({projectId: "morzkulc-e9df7"});
  const db = admin.firestore();
  const docs = (await db.collection("users_active").get()).docs.filter((d) => (d.data().admin || {}).hours !== undefined);
  console.log(`konta z admin.hours: ${docs.length}`);
  if (!APPLY) {
    console.log("(podgląd — uruchom z --apply)");
    process.exit(0);
  }
  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    for (const d of docs.slice(i, i + 400)) batch.update(d.ref, {"admin.hours": admin.firestore.FieldValue.delete()});
    await batch.commit();
  }
  const left = (await db.collection("users_active").get()).docs.filter((d) => (d.data().admin || {}).hours !== undefined).length;
  console.log(`usunięto; pozostało z polem: ${left}`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
