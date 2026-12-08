// Dopisuje do zakładki „kajaki poza klubem” (arkusz Sprzęt) wiersze kajaków odtworzone
// z Firestore (gear_kayaks/{id}) — dla kajaków, których wiersze skasowano z arkusza.
// Kolumny dopasowane po nagłówkach zakładki. Decyzja 07.12.2026.
// Domyślnie DRY-RUN.  node --use-system-ca scripts/addKayaksOutOfClubRows.js 57 [--execute]
const fs = require("fs");
for (const line of fs.readFileSync(".env.morzkulc-e9df7", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
}
process.env.GCLOUD_PROJECT = "morzkulc-e9df7";
const admin = require("firebase-admin");
admin.initializeApp({projectId: "morzkulc-e9df7"});
const {getServiceConfig} = require("../lib/service/service_config.js");
const {GoogleSheetsProvider} = require("../lib/service/providers/googleSheetsProvider.js");

const EXECUTE = process.argv.includes("--execute");
const IDS = process.argv.slice(2).filter((a) => /^\d+$/.test(a));
const MAIN = "kajaki";
const DST = "kajaki poza klubem";

// Arkusz trzyma te kolumny jako pola wyboru (TRUE/FALSE) — USER_ENTERED zapisze je jako boolean.
const tak = (v) => (v === true ? "TRUE" : v === false ? "FALSE" : "");
const ddmmyyyy = (t) => {
  if (!t || !t.toDate) return "";
  const d = t.toDate();
  return `${String(d.getUTCDate()).padStart(2, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${d.getUTCFullYear()}`;
};
const COLS = {
  "ID": (k) => k.id, "Numer Kajaka": (k) => k.number, "Producent": (k) => k.brand, "Model": (k) => k.model,
  "Rozmiar": (k) => k.size, "Kolor": (k) => k.color, "Typ": (k) => k.type, "Litrów": (k) => k.liters,
  "Zakres wag": (k) => k.weightRange, "Kokpit": (k) => k.cockpit, "Składowany": (k) => k.storedAt,
  "Sprawny?": (k) => tak(k.isOperational), "Pół na pół?": (k) => tak(k.isHalfHalf), "Prywatny?": (k) => tak(k.isPrivate),
  "Prywatny do wypożyczenia?": (k) => tak(k.isPrivateRentable), "kontakt do właściciela": (k) => k.ownerContact,
  "od kiedy w klubie (kajaki prywatne)": (k) => ddmmyyyy(k.privateSinceInClub), "Uwagi": (k) => k.notes,
};

(async () => {
  if (!IDS.length) throw new Error("Podaj ID kajaków, np. 57");
  const cfg = getServiceConfig();
  const spreadsheetId = cfg.gear.kayaksSpreadsheetId;
  const sheets = await new GoogleSheetsProvider(cfg.workspace.delegatedSubject).getSheetsClient();

  const main = (await sheets.spreadsheets.values.get({spreadsheetId, range: `'${MAIN}'!A1:ZZ500`})).data.values || [];
  const dst = (await sheets.spreadsheets.values.get({spreadsheetId, range: `'${DST}'!A1:ZZ500`})).data.values || [];
  const header = dst[0] || [];
  if (!header.includes("ID")) throw new Error(`Brak nagłówka "ID" w zakładce "${DST}"`);
  const mainIdx = (main[0] || []).indexOf("ID");
  const dstIdx = header.indexOf("ID");
  const iPriv = (main[0] || []).indexOf("Prywatny?");
  console.log("Nagłówki docelowe:", header.join(" | "));
  console.log("Format 'Prywatny?' w zakładce kajaki:", [...new Set(main.slice(1).map((r) => r[iPriv]).filter(Boolean))].join(", "));

  const rows = [];
  for (const id of IDS) {
    if (main.slice(1).some((r) => String(r[mainIdx] || "").trim() === id)) throw new Error(`ID ${id} jest w zakładce "${MAIN}"`);
    if (dst.slice(1).some((r) => String(r[dstIdx] || "").trim() === id)) throw new Error(`ID ${id} już jest w zakładce "${DST}"`);
    const k = (await admin.firestore().collection("gear_kayaks").doc(id).get()).data();
    if (!k) throw new Error(`Brak gear_kayaks/${id}`);
    rows.push(header.map((h) => (COLS[h] ? String(COLS[h](k) ?? "") : "")));
  }
  const unknown = header.filter((h) => h && !COLS[h]);
  if (unknown.length) console.log("Kolumny bez danych w bazie (zostaną puste):", unknown.join(", "));
  rows.forEach((r) => console.log("Wiersz:", header.map((h, i) => `${h}=${r[i]}`).filter((x) => !x.endsWith("=")).join(" | ")));
  if (!EXECUTE) {
    console.log("DRY-RUN — nic nie zapisano.");
    process.exit(0);
  }
  const startRow = Math.max(dst.length, 1) + 1;
  await sheets.spreadsheets.values.update({
    spreadsheetId, range: `'${DST}'!A${startRow}`, valueInputOption: "USER_ENTERED", requestBody: {values: rows},
  });
  console.log(`ZAPISANO ${rows.length} wiersz(e) od wiersza ${startRow}.`);
  process.exit(0);
})().catch((e) => {
  console.error("BŁĄD:", e.message);
  process.exit(1);
});
