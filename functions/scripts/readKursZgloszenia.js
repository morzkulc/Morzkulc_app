// Odczyt najnowszych zgłoszeń na kurs (tylko odczyt).
// node --use-system-ca functions/scripts/readKursZgloszenia.js [limit]
const admin = require("firebase-admin");
admin.initializeApp({ projectId: "morzkulc-e9df7" });
const db = admin.firestore();
(async () => {
  const lim = Number(process.argv[2] || 5);
  const snap = await db.collection("kurs_zgloszenia").get();
  const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const ts = (v) => (v && v.toDate ? v.toDate().toISOString() : v || "");
  docs.sort((a, b) => String(ts(b.createdAt)).localeCompare(String(ts(a.createdAt))));
  console.log("Łącznie zgłoszeń:", docs.length);
  for (const z of docs.slice(0, lim)) {
    const f = z.form || {};
    console.log(JSON.stringify({ id: z.id, edycja: z.edycja, status: z.status, demo: z.demo, createdAt: ts(z.createdAt),
      imie: f.imie, nazwisko: f.nazwisko, email: z.email || f.email, dataUrodzenia: f.dataUrodzenia, przelew: z.przelew,
      fields: Object.keys(f).length, keys: Object.keys(z) }));
  }
  for (const z of docs.slice(0, lim)) console.log("lista:", z.listaPrzyZgloszeniu, "notify:", JSON.stringify(z.notify));
  const jobs = await db.collection("service_jobs").where("taskId", "==", "kurs.notifyZgloszenie").get();
  jobs.docs.forEach((j) => { const x = j.data(); console.log("job", j.id, x.status, x.attempts, ts(x.createdAt), JSON.stringify(x.result || x.lastError || "").slice(0, 400)); });
  process.exit(0);
})().catch((e) => { console.error("FAILED:", e.message); process.exit(2); });
