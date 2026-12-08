// Zwrot opłaty za przechowywanie prywatnego kajaka naliczonej po jego zabraniu z klubu
// (błąd aplikacji: gear.chargePrivateStorage nie pomijał zezłomowanych kajaków — naprawione 07.12.2026).
//
// Dla wskazanego rekordu gear_storage_charges/{kayakId}_{YYYY-MM}:
//   1) przywraca godzinki do oryginalnych pul FIFO (earnDeductions), overdraft wraca przez refunded=true,
//   2) oznacza spend jako refunded=true + refundReason (widoczne w historii: „zwrócono DD-MM-RRRR — <powód>”),
//   3) oznacza rekord opłaty status="refunded" (nie będzie ponawiany).
// Wszystko w jednej transakcji. Domyślnie DRY-RUN.
//
//   node --use-system-ca scripts/refundScrappedKayakStorageCharge.js 57_2026-12 [--execute]
const admin = require("firebase-admin");
admin.initializeApp({projectId: "morzkulc-e9df7"});
const db = admin.firestore();

const EXECUTE = process.argv.includes("--execute");
const CHARGE_ID = process.argv.slice(2).find((a) => /^.+_\d{4}-\d{2}$/.test(a));
const REASON = "błąd aplikacji — kajaka nie było już w klubie";

(async () => {
  if (!CHARGE_ID) throw new Error("Podaj id rekordu, np. 57_2026-12");
  console.log(EXECUTE ? "=== WYKONANIE ===" : "=== DRY-RUN (dodaj --execute) ===", CHARGE_ID);
  const chargeRef = db.collection("gear_storage_charges").doc(CHARGE_ID);

  await db.runTransaction(async (tx) => {
    const charge = await tx.get(chargeRef);
    if (!charge.exists) throw new Error("Brak rekordu opłaty");
    const c = charge.data();
    if (c.status !== "charged") throw new Error(`Status opłaty = ${c.status} (oczekiwano charged)`);
    const kayak = await tx.get(db.collection("gear_kayaks").doc(String(c.kayakId)));
    const k = kayak.data() || {};
    if (k.gearScrapped !== true) throw new Error("Kajak NIE jest zezłomowany — zwrot nie dotyczy");
    const scrappedAt = k.scrappedAt.toDate();
    const monthStart = new Date(`${c.billingMonth}-01T00:00:00+01:00`);
    if (scrappedAt >= monthStart) throw new Error(`Kajak zezłomowany ${scrappedAt.toISOString()} — po początku miesiąca ${c.billingMonth}`);

    const spends = await tx.get(db.collection("godzinki_ledger")
      .where("uid", "==", c.uid).where("type", "==", "spend"));
    const chargedAt = c.chargedAt.toMillis();
    const candidates = spends.docs.filter((d) => {
      const s = d.data();
      return s.refunded !== true && s.reason === "opłata za kajak prywatny w klubie" &&
        Number(s.amount) === Number(c.hoursCharged) &&
        Math.abs(s.createdAt.toMillis() - chargedAt) < 60_000;
    });
    if (candidates.length !== 1) throw new Error(`Znaleziono ${candidates.length} pasujących wpisów spend (oczekiwano 1)`);
    const spendDoc = candidates[0];
    const s = spendDoc.data();

    const restores = [];
    for (const ded of s.earnDeductions || []) {
      const ref = db.collection("godzinki_ledger").doc(ded.earnId);
      const p = (await tx.get(ref)).data();
      if (!p) throw new Error(`Brak puli ${ded.earnId}`);
      if (p.expiresAt.toDate() <= new Date()) throw new Error(`Pula ${ded.earnId} wygasła`);
      restores.push({ref, from: Number(p.remaining || 0), to: Number(p.remaining || 0) + Number(ded.amount)});
    }

    console.log("Kajak:", c.kayakId, k.brand, k.model, "| zezłomowany:", scrappedAt.toISOString());
    console.log("Opłata:", c.billingMonth, c.hoursCharged, "h, uid", c.uid, c.ownerContact);
    console.log("Spend:", spendDoc.id, "fromEarn", s.fromEarn, "overdraft", s.overdraft);
    restores.forEach((r) => console.log("Pula:", r.ref.id, r.from, "→", r.to));
    console.log("Powód zwrotu:", REASON);
    if (!EXECUTE) return;

    const now = admin.firestore.FieldValue.serverTimestamp();
    restores.forEach((r) => tx.update(r.ref, {remaining: r.to, updatedAt: now}));
    tx.update(spendDoc.ref, {refunded: true, refundedAt: now, refundReason: REASON, refundedBy: "admin-script", updatedAt: now});
    tx.update(chargeRef, {status: "refunded", refundedAt: now, refundReason: REASON, updatedAt: now});
  });
  console.log(EXECUTE ? "ZAPISANO." : "Nic nie zapisano.");
  process.exit(0);
})().catch((e) => { console.error("BŁĄD:", e.message); process.exit(1); });
