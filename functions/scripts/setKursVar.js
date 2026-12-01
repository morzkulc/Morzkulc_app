// Ustawia zmienną w App_SETUP/Vars_KURS (kolumna A = klucz, B = wartość).
// node --use-system-ca functions/scripts/setKursVar.js            -> tylko odczyt
// node --use-system-ca functions/scripts/setKursVar.js KEY VALUE  -> zapis
const { google } = require("googleapis");

const SPREADSHEET_ID = "17hQBG_BBwzFf-tbhuKPzaAjEeP9d3pMIivQX_K-LnBA";
const TAB_NAME = "Vars_KURS";

async function signJwtWithIamCredentials(serviceAccountEmail, payload) {
  const auth = await google.auth.getClient({ scopes: ["https://www.googleapis.com/auth/iam"] });
  const iam = google.iamcredentials({ version: "v1", auth });
  const res = await iam.projects.serviceAccounts.signJwt({
    name: "projects/-/serviceAccounts/" + serviceAccountEmail,
    requestBody: { payload: JSON.stringify(payload) },
  });
  return res.data.signedJwt;
}
async function exchangeJwtForAccessToken(assertion) {
  const body = new URLSearchParams();
  body.set("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer");
  body.set("assertion", assertion);
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body,
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error("token exchange failed: " + resp.status + " " + text);
  return JSON.parse(text).access_token;
}
async function getDelegatedSheetsClient() {
  const sa = "workspace-bot@morzkulc-e9df7.iam.gserviceaccount.com";
  const sub = "admin@morzkulc.pl";
  const scopes = ["https://www.googleapis.com/auth/spreadsheets"];
  const iat = Math.floor(Date.now() / 1000);
  const jwtPayload = { iss: sa, sub, scope: scopes.join(" "), aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 };
  const signedJwt = await signJwtWithIamCredentials(sa, jwtPayload);
  const accessToken = await exchangeJwtForAccessToken(signedJwt);
  const oauth2 = new google.auth.OAuth2();
  oauth2.setCredentials({ access_token: accessToken });
  return google.sheets({ version: "v4", auth: oauth2 });
}

(async () => {
  const [key, value] = process.argv.slice(2);
  const sheets = await getDelegatedSheetsClient();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: `'${TAB_NAME}'!A1:C80` });
  const rows = res.data.values || [];
  rows.forEach((r, i) => { if (/zapis|status|link/i.test(r[0] || "")) console.log(i + 1, JSON.stringify(r)); });
  if (!key) process.exit(0);
  const idx = rows.findIndex((r) => (r[0] || "").trim() === key);
  if (idx < 0) throw new Error("brak klucza " + key);
  const range = `'${TAB_NAME}'!B${idx + 1}`;
  console.log("PRZED:", rows[idx][1]);
  await sheets.spreadsheets.values.update({ spreadsheetId: SPREADSHEET_ID, range, valueInputOption: "RAW", requestBody: { values: [[value]] } });
  const after = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range });
  console.log("PO:", after.data.values);
  process.exit(0);
})().catch((e) => { console.error("FAILED:", e.message); process.exit(2); });
