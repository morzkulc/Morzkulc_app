// Rozmiar kokpitu / fartucha wg rozmiarówki PeakUK (Freestyle / Key / Big / Huge).
// Wejście = "dł x szer" w cm (np. "88x45", "92 x 50") — kolumna "Kokpit" kajaków
// albo "Rozmiar" fartuchów (wymiar na płasko albo sama nazwa, np. "Big").
// Czysta funkcja — testy: functions/test/cockpit_size.test.ts.
//
// 14.12.2026: zamiast kodów Palma R2–R6 (użytkownicy posługują się nazwami
// z metek PeakUK). Źródło tabeli: peakuk.com, Whitewater Deck (Sizing).

// Zakresy KOKPITU (cm), na które producent przewiduje dany deck. Zakresy się
// nakładają. Nasze kajaki są węższe niż tabela, więc szerokość rozstrzyga obwód
// elipsy (perimeterMin/Max liczone z narożników tabeli), a długość ogranicza rozmiar
// od góry: [lengthMin, lengthMax) — Machete/Rocky 92x50 (Lettmann: deck Bighole,
// zgłoszenie użytkownika: Key nie wchodzi) mają tylko Big.
const DECK_SIZES = [
  { key: "Freestyle", lengthMin: 82, lengthMax: 88, widthMin: 47, widthMax: 51 },
  { key: "Key", lengthMin: 86, lengthMax: 92, widthMin: 51, widthMax: 55 },
  { key: "Big", lengthMin: 89, lengthMax: 95, widthMin: 51, widthMax: 55 },
  { key: "Huge", lengthMin: 94, lengthMax: 100, widthMin: 53, widthMax: 57 }
].map((s) => {
  const perimeterMin = ellipsePerimeter({ length: s.lengthMin, width: s.widthMin });
  const perimeterMax = ellipsePerimeter({ length: s.lengthMax, width: s.widthMax });
  return { ...s, perimeterMin, perimeterMax, perimeterMid: (perimeterMin + perimeterMax) / 2 };
});

/** Rozmiary w kolejności od najmniejszego (filtry, legenda, sortowanie). */
export const DECK_ORDER = DECK_SIZES.map((s) => s.key);

// Dopasowanie po obwodzie elipsy (przymiarka 28.10.2026): fartuch (wymiar na płasko)
// pasuje, gdy jego obwód to 83–100% obwodu kokpitu. Próg 0,83 rozdzielił 14 z 15
// testów; powyżej 1,00 nie było testów, więc tam nie twierdzimy, że pasuje.
const FIT_PERIMETER_MIN = 0.83;
const FIT_PERIMETER_MAX = 1.0;

// Nazwa wpisana w arkuszu zamiast wymiaru (metka): "super big" przed "big".
const SIZE_NAME_PATTERNS = [
  { key: "Huge", re: /^(huge|super)/i },
  { key: "Freestyle", re: /^(free|frs|small)/i },
  { key: "Key", re: /^key/i },
  { key: "Big", re: /^big/i }
];

/**
 * Etykieta rozmiaru kokpitu, np. "Key (89x48)":
 * - pusta wartość → "brak danych",
 * - nieczytelny format → surowy tekst,
 * - rozmiar wg cockpitSizeKey.
 */
export function formatCockpitSize(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "brak danych";
  const dims = parseDims(text);
  if (!dims) return text;
  return `${cockpitSizeKey(dims)} (${dims.lengthText}x${dims.widthText})`;
}

/**
 * Decki pasujące na kokpit: obwód w zakresie decku i długość w [min, max).
 * Np. "89x52" → ["Key", "Big"]. Brak/nieczytelny wymiar → [].
 * Gdy żaden deck nie spełnia obu warunków → [rozmiar z plakietki].
 */
export function cockpitFittingDecks(raw) {
  const dims = parseDims(raw);
  if (!dims) return [];
  const fitting = fittingSizes(dims).map((s) => s.key);
  return fitting.length ? fitting : [cockpitSizeKey(dims)];
}

/**
 * Fartuch, kolumna "Rozmiar":
 * - wymiar na płasko → rozmiar, którego środek zakresu obwodu jest najbliżej środka
 *   kokpitów, na które fartuch pasuje wg reguły 83–100% (np. "Big (75x48)"),
 * - nazwa z metki ("Big", "keyhole", "bigdeck") → wprost ten rozmiar ("Big"),
 * - pusty → "brak danych", inny tekst (np. "regulowany") → bez zmian.
 */
export function formatSprayskirtSize(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "brak danych";
  const dims = parseDims(text);
  if (!dims) return sizeNameKey(text) || text;
  const covered = coveredCockpitPerimeters(dims);
  const target = (covered.min + covered.max) / 2;
  return `${nearestByPerimeter(DECK_SIZES, target).key} (${dims.lengthText}x${dims.widthText})`;
}

/**
 * Inne decki, na które fartuch (wymiar na płasko) też pasuje: zakres obwodu decku
 * nachodzi na zakres kokpitów fartucha. Nazwa z metki / brak wymiaru → [].
 */
export function sprayskirtAlsoFits(raw) {
  const dims = parseDims(raw);
  if (!dims) return [];
  const own = sizeKeyOf(formatSprayskirtSize(raw));
  const covered = coveredCockpitPerimeters(dims);
  return DECK_SIZES
    .filter((s) => s.key !== own && s.perimeterMin <= covered.max && s.perimeterMax >= covered.min)
    .map((s) => s.key);
}

/** Klucz rozmiaru z etykiety ("Key (89x48)" → "Key"), inaczej "". */
export function sizeKeyOf(label) {
  const m = String(label ?? "").match(/^(Freestyle|Key|Big|Huge)\b/);
  return m ? m[1] : "";
}

/** Czy fartuch (wymiar na płasko, np. "76X46") pasuje na kokpit (np. "86x50"). */
export function sprayskirtFitsCockpit(skirtRaw, cockpitRaw) {
  const skirt = parseDims(skirtRaw);
  const cockpit = parseDims(cockpitRaw);
  if (!skirt || !cockpit) return false;
  const ratio = ellipsePerimeter(skirt) / ellipsePerimeter(cockpit);
  return ratio >= FIT_PERIMETER_MIN && ratio <= FIT_PERIMETER_MAX;
}

// Plakietka kokpitu: z pasujących ten o najbliższym środku zakresu obwodu; gdy żaden
// nie pasuje — najmniejszy, którego zakres długości obejmuje kokpit; poniżej tabeli
// → Freestyle, powyżej → Huge (nic nie wypada poza rozmiar).
function cockpitSizeKey(dims) {
  const fitting = fittingSizes(dims);
  if (fitting.length) return nearestByPerimeter(fitting, ellipsePerimeter(dims)).key;
  const byLength = DECK_SIZES.find((s) => dims.length >= s.lengthMin && dims.length < s.lengthMax);
  if (byLength) return byLength.key;
  return dims.length < DECK_SIZES[0].lengthMin ? DECK_SIZES[0].key : DECK_SIZES[DECK_SIZES.length - 1].key;
}

function fittingSizes(dims) {
  const p = ellipsePerimeter(dims);
  return DECK_SIZES.filter((s) =>
    p >= s.perimeterMin && p <= s.perimeterMax &&
    dims.length >= s.lengthMin && dims.length < s.lengthMax
  );
}

function nearestByPerimeter(sizes, perimeter) {
  return sizes.reduce((best, s) =>
    Math.abs(s.perimeterMid - perimeter) < Math.abs(best.perimeterMid - perimeter) ? s : best
  );
}

// Kokpity, na które fartuch pasuje: obwód fartucha = 83–100% obwodu kokpitu.
function coveredCockpitPerimeters(dims) {
  const p = ellipsePerimeter(dims);
  return { min: p / FIT_PERIMETER_MAX, max: p / FIT_PERIMETER_MIN };
}

function sizeNameKey(text) {
  const hit = SIZE_NAME_PATTERNS.find((n) => n.re.test(text));
  return hit ? hit.key : "";
}

// Obwód elipsy o osiach dł x szer (przybliżenie Ramanujana).
function ellipsePerimeter(dims) {
  const a = dims.length / 2;
  const b = dims.width / 2;
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
}

function parseDims(raw) {
  const m = String(raw ?? "").trim().match(/^(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)$/i);
  if (!m) return null;
  return { lengthText: m[1], widthText: m[2], length: Number(m[1].replace(",", ".")), width: Number(m[2].replace(",", ".")) };
}
