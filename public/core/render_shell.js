// public/core/render_shell.js
import { canSeeModule } from "/core/access_control.js";
import { setHash, parseHash } from "/core/router.js";
import { apiPostJson, apiGetJson } from "/core/api_client.js";
import { homeStart, homeDone } from "/core/perf.js";
import { formatFreeText, isUrlOnly } from "/core/text_format.js";
import { renderClubBadgeHtml } from "/core/club_badges.js";
import { escapeHtml, escapeAttr } from "/core/html_utils.js";
import { checkBirthDateClient } from "/core/birth_date.js";
import { basenProgressHtml, bindBasenShare } from "/core/basen_progress.js";
import { formatDatePL, buildKayakTitle, formatShortDate, countReservationDays, pluralizeDays, formatPoints } from "/core/format_utils.js";

export function spinnerHtml(text = "Morzkulc myśli") {
  return `<div class="thinking">${escapeHtml(text)}<span class="dot">.</span><span class="dot">.</span><span class="dot">.</span></div>`;
}

const REGISTER_URL = "/api/register";
const NICKNAME_AVAILABILITY_URL = "/api/nickname-availability";
const ADMIN_PENDING_URL = "/api/admin/pending";
const MY_RESERVATIONS_URL = "/api/gear/my-reservations";
const KAYAKS_URL = "/api/gear/kayaks";
const CANCEL_RESERVATION_URL = "/api/gear/reservations/cancel";
const GODZINKI_URL = "/api/godzinki";
const EVENTS_URL = "/api/events";
const BASEN_SESSIONS_URL = "/api/basen/sessions";
const KURS_INFO_URL = "/api/kurs/info";
const KM_MY_STATS_URL = "/api/km/stats";
const NOTIFICATION_PREFS_URL = "/api/profile/notifications";
const TEST_ROLE_URL = "/api/test/role";
const TEST_ROLE_OPTIONS = [
  ["rola_sympatyk", "Sympatyk"],
  ["rola_kandydat", "Kandydat"],
  ["rola_kursant", "Kursant"],
  ["rola_czlonek", "Członek"],
  ["rola_zarzad", "Zarząd"],
  ["rola_kr", "KR"],
];
const EVENT_INTERESTS_URL = "/api/events/interests";
const EVENT_INTEREST_TOGGLE_URL = "/api/events/interest/toggle";
// Klucz sessionStorage do przekazania preferowanego typu rankingu (km|points|hours)
// z kafelków na stronie głównej do zakładki "rankings" w km_module.js — musi być
// identyczny w obu plikach (nie ma współdzielonego modułu tylko dla tej stałej).
const KM_HOME_STAT_PREF_KEY = "kmHomeRankingType";

export function renderNav({ navEl, ctx }) {
  navEl.innerHTML = "";

  const homeBtn = document.createElement("button");
  homeBtn.className = "navHomeBtn";
  homeBtn.setAttribute("aria-label", "Start");
  homeBtn.title = "Start";
  // Ikona domku + etykieta; na mobile etykieta jest ukrywana w CSS (oszczędność miejsca).
  homeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg><span class="navLabel">Start</span>`;
  homeBtn.addEventListener("click", () => setHash("home", "home"));
  navEl.appendChild(homeBtn);

  const modules = Array.isArray(ctx.modules) ? ctx.modules : [];
  const isKursant = ctx?.session?.role_key === "rola_kursant" || ctx?.kursPreviewMode === true;
  const visible = modules.filter((m) => {
    if (m.id === "my_reservations") return false;
    if (ctx.kursPreviewMode && m.type === "admin_pending") return false;
    if (m.type === "kurs_godzinki") return false;
    if (m.type === "klub") return false; // tylko kafelek na dashboardzie, bez wpisu w górnym menu
    return canSeeModule({ ctx, module: m });
  });

  for (const m of visible) {
    const btn = document.createElement("button");
    btn.textContent = (isKursant && m.type === "km") ? "Wywrotolotek" : m.label;
    btn.addEventListener("click", () => setHash(m.id, m.defaultRoute || "home"));
    navEl.appendChild(btn);
  }
}

export async function renderView({ viewEl, ctx }) {
  // Zawsze resetuj overflow — modal mógł być otwarty gdy użytkownik zmienił widok
  document.body.style.overflow = "";

  const { moduleId, routeId } = parseHash();

  // Ekran diagnostyczny z pomiarami startu — PRZED bramką profileComplete, żeby
  // dało się go otworzyć także na koncie z niekompletnym profilem. Widok ładowany
  // leniwie: nie może obciążać ścieżki, którą mierzy.
  if (moduleId === "home" && routeId === "perf") {
    const { renderPerfView } = await import("/core/perf_view.js");
    renderPerfView({ viewEl });
    return;
  }

  if (!ctx.session?.profileComplete) {
    renderProfileForm({ viewEl, ctx });
    return;
  }

  if (moduleId === "home") {
    if (routeId === "profile") {
      renderHomeProfile({ viewEl, ctx });
      return;
    }
    await renderHomeDashboard({ viewEl, ctx });
    return;
  }

  const modules = Array.isArray(ctx.modules) ? ctx.modules : [];
  const mod = modules.find((m) => m.id === moduleId);

  if (!mod) {
    viewEl.innerHTML = `<div class="card center"><h2>Nieznany moduł: ${escapeHtml(moduleId)}</h2></div>`;
    return;
  }

  if (!canSeeModule({ ctx, module: mod })) {
    viewEl.innerHTML = `<div class="card center"><h2>Brak dostępu do modułu: ${escapeHtml(mod.label)}</h2></div>`;
    return;
  }

  viewEl.innerHTML = spinnerHtml();

  try {
    await mod.render({ viewEl, routeId, ctx });
  } catch (e) {
    viewEl.innerHTML = `
      <div class="card center">
        <h2>Błąd modułu: ${escapeHtml(mod.id)}</h2>
        <pre class="codeBlock">${escapeHtml(String(e?.message || e))}</pre>
      </div>
    `;
  }
}

function getDashboardConfig(ctx) {
  const actions = ctx?.session?.allowed_actions ?? [];
  const roleKey = String(ctx?.session?.role_key || "");
  const isKursant = roleKey === "rola_kursant" || ctx?.kursPreviewMode === true;
  // Kursant wypożycza sprzęt jak kandydat, ale bramkuje to flaga kurs_wypożycza
  // (+ okno szkoleniówki liczone w backendzie i odzwierciedlone w ctx.kursWypozycza).
  // Po 30.09 backend zwraca kursExpired=true → traktujemy go jak sympatyka (bez rezerwacji).
  const kursExpired = ctx?.kursExpired === true;
  return {
    isKursant,
    kursExpired,
    isAdmin:           !isKursant && actions.includes("admin.pending"),
    canReserveGear:    isKursant ? (ctx?.kursWypozycza === true) : actions.includes("gear.reserve"),
    canEnrollBasen:    actions.includes("basen.enroll"),
    canSubmitGodzinki: !isKursant && actions.includes("godzinki.submit"),
    canSubmitEvents:   !isKursant && actions.includes("events.submit"),
    isSympatyk:        !isKursant && roleKey === "rola_sympatyk",
    isKandydat:        !isKursant && roleKey === "rola_kandydat",
  };
}

async function renderHomeDashboard({ viewEl, ctx }) {
  const dash = getDashboardConfig(ctx);
  const helloName = getHelloName(ctx);
  const hoursValue = getHoursValue(ctx);

  // Basen tile: zawsze widoczny, disabled gdy moduł nieaktywny w setup
  const basenEnabledTile = (ctx.modules || []).find((m) =>
    m?.type === "basen"
  )?.enabled === true;

  // Klub tile: dostęp rolowo ograniczony (bez sympatyka/kursanta) — kafelek całkiem
  // ukryty dla ról bez dostępu, nie tylko wyszarzony (inaczej niż Basen powyżej).
  const klubModule = (ctx.modules || []).find((m) => m?.type === "klub") || null;
  const canSeeKlub = klubModule ? canSeeModule({ ctx, module: klubModule }) : false;

  const kmModuleRoute = getModuleRouteByType(ctx, "km");
  const hasKmModule = kmModuleRoute.moduleId !== "home";

  const kursModuleRoute = getModuleRouteByType(ctx, "kurs");
  const hasKursModule = kursModuleRoute.moduleId !== "home";

  const kursGodzinkiRoute = getModuleRouteByType(ctx, "kurs_godzinki");
  const hasKursGodzinkiModule = kursGodzinkiRoute.moduleId !== "home";

  // Komunikat dla ról z ograniczonym dostępem. Kandydat ma pełne prawa członka
  // (poza limitem sprzętu) — jego informacje są w profilu, nie na dashboardzie.
  const accessInfoMsg = ctx?.session?.suspended
    ? "Twoje członkostwo jest zawieszone — masz dostęp do aplikacji jak sympatyk. Jak wrócić do klubu (wniosek o odwieszenie i kwota do zapłaty) — zobacz Profil → Składki."
    : dash.isSympatyk
    ? "Jako Sympatyk możesz przeglądać sprzęt, imprezy i ranking oraz zapisywać się na zajęcia basenowe, gdy są dostępne. Jeśli jesteś zainteresowany członkostwem w SKK Morzkulc, napisz na zarzad@morzkulc.pl."
    : dash.kursExpired
      ? "Twoje uprawnienia kursanta wygasły z końcem września — możesz przeglądać sprzęt, ale wypożyczanie nie jest już dostępne. Zarząd wkrótce nada Ci rolę docelową. W razie pytań napisz na zarzad@morzkulc.pl."
      : "";

  // Render struktury natychmiast — rezerwacje ładujemy asynchronicznie
  viewEl.innerHTML = `
    <div class="dashboard dashboardStart">
      <section class="startTop">
        <div class="startHero">
          <h2>Cześć${helloName ? `, ${escapeHtml(helloName)}` : ""}</h2>

          <div class="startStatInline">
            ${dash.isKursant ? `
            <span class="startStatInlineItem">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/></svg>
              <span id="homeKursantCapsizesCell">— wywrotolotek</span>
            </span>
            <span class="startStatInlineItem">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2z"/></svg>
              <span id="homeKursantRankCell">— miejsce</span>
            </span>
            ` : dash.isSympatyk ? "" : `
            <button type="button" class="startStatInlineItem startStatInlineBtn" data-home-stat="hours" title="Godziny na wodzie — zobacz pełny ranking">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/></svg>
              <span id="homeWaterHoursCell">…</span>
            </button>
            <button type="button" class="startStatInlineItem startStatInlineBtn" data-home-stat="km" title="Ranking kilometrowy — zobacz pełny ranking">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
              <span id="homeKmCell">…</span>
            </button>
            <button type="button" class="startStatInlineItem startStatInlineBtn" data-home-stat="points" title="Ranking wywrotolotka — zobacz pełny ranking">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
              <span id="homeCapsizesCell">…</span>
            </button>
            `}
          </div>

          <div class="startTileGrid">
            <button type="button" class="startTile2" data-home-action="reserve-gear"
              title="${dash.canReserveGear ? "Rezerwuj sprzęt" : "Przeglądaj sprzęt"}">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12 C4 8 8 7 12 7 C16 7 20 8 22 12 C20 16 16 17 12 17 C8 17 4 16 2 12 Z"/><ellipse cx="12" cy="11" rx="3.5" ry="1.5"/></svg>
              <span class="startTile2Title">Sprzęt</span>
            </button>

            ${!dash.isKursant && !dash.isSympatyk ? `
            <button type="button" class="startTile2" data-home-action="add-hours">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              <span class="startTile2Title">Godzinki</span>
              <span class="startTile2Subtitle" id="homeGodzinkiTileBalance">${escapeHtml(hoursValue || "…")}</span>
            </button>
            ` : ""}

            ${!dash.isKursant ? `
            <button type="button" class="startTile2" data-home-action="events-list">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="12" y1="14" x2="12" y2="18"/><line x1="10" y1="16" x2="14" y2="16"/></svg>
              <span class="startTile2Title">Imprezy</span>
            </button>
            ` : ""}

            ${dash.isKursant && hasKursGodzinkiModule ? `
            <button type="button" class="startTile2" data-home-action="kurs-godzinki">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              <span class="startTile2Title">Godzinki</span>
            </button>
            ` : ""}

            <button type="button" class="startTile2" data-home-action="basen"${basenEnabledTile ? "" : " disabled"}>
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/></svg>
              <span class="startTile2Title">Basen</span>
            </button>

            ${hasKmModule ? `
            <button type="button" class="startTile2" data-home-action="km">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
              <span class="startTile2Title">${dash.isKursant ? "Wywrotolotek" : "Ranking"}</span>
            </button>
            ` : ""}

            ${dash.isSympatyk ? `
            <button type="button" class="startTile2" data-home-action="mapa">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/></svg>
              <span class="startTile2Title">Gdzie pływamy</span>
            </button>
            ` : ""}


            ${dash.isKursant && hasKursModule ? `
            <button type="button" class="startTile2 primary" data-home-action="kurs">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
              <span class="startTile2Title">Skrypt</span>
            </button>
            ` : ""}

            ${dash.isKursant ? `
            <button type="button" class="startTile2" data-home-action="mapa-kursant">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/></svg>
              <span class="startTile2Title">Gdzie pływamy</span>
            </button>
            ` : ""}

            ${dash.isAdmin ? `
            <button type="button" class="startTile2" data-home-action="admin-pending" style="position:relative;">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
              <span class="startTile2Title">Zarząd</span>
              <span class="tileNotifBadge hidden" id="adminPendingBadge"></span>
            </button>
            ` : ""}

            ${canSeeKlub ? `
            <button type="button" class="startTile2" data-home-action="klub">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6"/><path d="M15.5 7.5l3 3L22 7l-3-3"/></svg>
              <span class="startTile2Title">Klub</span>
            </button>
            ` : ""}
          </div>
        </div>
      </section>

      ${dash.isKursant ? `
      <section class="dashCard startSection">
        <div class="dashCardHead">
          <h3>Wydarzenia kursowe</h3>
        </div>
        <div class="startList" id="homeKursEventsList">${spinnerHtml("Ładowanie...")}</div>
      </section>
      ` : ""}

      ${accessInfoMsg ? `
      <section class="dashCard startSection">
        <div class="dashCardHead"><h3>Twój dostęp</h3></div>
        <p class="muted" style="padding:0 16px 12px;">${escapeHtml(accessInfoMsg)}</p>
      </section>
      ` : ""}

      ${!dash.isKursant ? `
      <section class="dashCard startSection">
        <div class="dashCardHead">
          <h3>Najbliższe wydarzenia</h3>
          ${dash.canSubmitEvents ? `<button type="button" class="ghost" data-home-action="add-event">Dodaj wydarzenie +</button>` : ""}
        </div>

        <div class="startList" id="homeEventsList">
          ${spinnerHtml("Ładowanie wydarzeń...")}
        </div>
        <button type="button" class="ghost startSectionFooterBtn" data-home-action="all-events">Zobacz wszystkie wydarzenia</button>
      </section>
      ` : ""}

      <section class="dashCard startSection" id="homeBasenSection" style="display:none;">
        <div class="dashCardHead">
          <h3>Zajęcia basenowe</h3>
          <button type="button" class="ghost" data-home-action="basen">Zobacz wszystkie</button>
        </div>

        <div class="startList" id="homeBasenList">
          ${spinnerHtml("Ładowanie zajęć...")}
        </div>
      </section>

    </div>
  `;


  // ── Bramka pomiarowa „ekran startowy gotowy" ───────────────────────────────
  // Zbiór oczekiwanych ładowań deklarujemy Z GÓRY, tymi samymi warunkami, których
  // używają bloki niżej — dzięki temu zamknięcie bramki nie zależy od kolejności
  // odpowiedzi. Każdy łańcuch domyka się przez .finally (nie .then), bo błąd
  // sieci też kończy ładowanie ekranu: użytkownik widzi wtedy komunikat.
  const basenModule = (ctx.modules || []).find((m) => m?.type === "basen" && m.enabled);
  const perfExpected = [];
  if (ctx?.idToken) {
    if (dash.isKursant) perfExpected.push("kursantStats");
    else perfExpected.push("godzinki", "kmStats");
  }
  if (!dash.isKursant) perfExpected.push("events");
  if (basenModule) perfExpected.push("basen");
  if (dash.isKursant && ctx?.idToken) perfExpected.push("kursEvents");
  if (dash.isAdmin && ctx?.idToken) perfExpected.push("adminPending");
  homeStart(perfExpected);

  // Kafelek „Imprezy" oraz „Zobacz wszystkie" w sekcji wydarzeń → lista imprez.
  viewEl.querySelectorAll("[data-home-action='events-list'], [data-home-action='all-events']").forEach((btn) => {
    btn.addEventListener("click", () => {
      const eventsTarget = getModuleRouteByType(ctx, "imprezy");
      if (eventsTarget.moduleId !== "home") setHash(eventsTarget.moduleId, "list");
    });
  });

  const adminPendingBtn = viewEl.querySelector("[data-home-action='admin-pending']");
  if (adminPendingBtn) {
    const adminTarget = getModuleRouteByType(ctx, "admin_pending");
    adminPendingBtn.addEventListener("click", () => setHash(adminTarget.moduleId, "list"));
  }

  const klubBtn = viewEl.querySelector("[data-home-action='klub']");
  if (klubBtn && klubModule) {
    klubBtn.addEventListener("click", () => setHash(klubModule.id, klubModule.defaultRoute || "klucze"));
  }

  if (dash.isAdmin && ctx?.idToken) {
    loadAdminPendingBadge(ctx, viewEl).catch(() => {}).finally(() => homeDone("adminPending"));
  }

  const reserveBtn = viewEl.querySelector("[data-home-action='reserve-gear']");
  if (reserveBtn) reserveBtn.addEventListener("click", () => {
    const gearTarget = getGearRoute(ctx);
    setHash(gearTarget.moduleId, gearTarget.routeId);
  });

  viewEl.querySelectorAll("[data-home-action='basen']").forEach((btn) => {
    btn.addEventListener("click", () => {
      const basenTarget = getModuleRouteByType(ctx, "basen");
      setHash(basenTarget.moduleId, basenTarget.routeId);
    });
  });

  viewEl.querySelectorAll("[data-home-action='add-event']").forEach((btn) => {
    btn.addEventListener("click", () => {
      const eventsTarget = getModuleRouteByType(ctx, "imprezy");
      if (eventsTarget.moduleId !== "home") {
        setHash(eventsTarget.moduleId, dash.canSubmitEvents ? "submit" : "list");
      }
    });
  });

  viewEl.querySelectorAll("[data-home-action='add-hours']").forEach((btn) => {
    btn.addEventListener("click", () => {
      const godzinkiTarget = getModuleRouteByType(ctx, "godzinki");
      if (godzinkiTarget.moduleId !== "home") {
        setHash(godzinkiTarget.moduleId, "history");
      }
    });
  });

  const kmBtn = viewEl.querySelector("[data-home-action='km']");
  if (kmBtn) kmBtn.addEventListener("click", () => setHash(kmModuleRoute.moduleId, dash.isSympatyk ? "rankings" : kmModuleRoute.routeId));

  // Kafelki km/wywrotolotek/godziny na wodzie — kliknięcie przenosi do pełnego
  // rankingu w module Kilometrówka, z zapamiętanym typem (odczytywane jednorazowo
  // przez km_module.js pod tym samym kluczem KM_HOME_STAT_PREF_KEY).
  viewEl.querySelectorAll("[data-home-stat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      try {
        sessionStorage.setItem(KM_HOME_STAT_PREF_KEY, btn.getAttribute("data-home-stat") || "km");
      } catch { /* ignore */ }
      setHash(kmModuleRoute.moduleId, "rankings");
    });
  });

  viewEl.querySelectorAll("[data-home-action='kurs']").forEach((btn) => {
    btn.addEventListener("click", () => setHash(kursModuleRoute.moduleId, kursModuleRoute.routeId));
  });


  viewEl.querySelectorAll("[data-home-action='kurs-godzinki']").forEach((btn) => {
    btn.addEventListener("click", () => setHash(kursGodzinkiRoute.moduleId, kursGodzinkiRoute.routeId));
  });

  viewEl.querySelectorAll("[data-home-action='mapa-kursant'], [data-home-action='mapa']").forEach((btn) => {
    btn.addEventListener("click", () => {
      const isStandalone = window.matchMedia("(display-mode: standalone)").matches ||
        window.navigator.standalone === true;
      // ?cb=1 jednorazowo wymusza pominięcie starych, już zapisanych na
      // urządzeniach kopii /map.html sprzed dodania nagłówka no-store
      // (05.09.2026 — patrz firebase.json). Sam URL z query stringiem nigdy
      // wcześniej nie był cache'owany, więc gwarantuje świeże pobranie; nowy
      // nagłówek no-store i tak już nie pozwala cache'ować niczego dalej,
      // więc ten parametr nie wymaga w przyszłości podbijania wersji.
      const mapUrl = "/map.html?cb=1";
      if (isStandalone) {
        window.location.href = mapUrl;
      } else {
        window.open(mapUrl, "_blank", "noopener");
      }
    });
  });


  // Ładuj statystyki asynchronicznie
  if (ctx?.idToken) {
    if (dash.isKursant) {
      apiGetJson({ url: "/api/km/kursant-stats", idToken: ctx.idToken })
        .then((data) => {
          const capsizesEl = viewEl.querySelector("#homeKursantCapsizesCell");
          if (capsizesEl) capsizesEl.innerHTML = `wywrotolotek: <strong class="startStatVal">${formatPoints(data?.myCapsizes)}</strong> pkt`;
          const rankEl = viewEl.querySelector("#homeKursantRankCell");
          if (rankEl) rankEl.innerHTML = `<strong class="startStatVal">${data?.myRank ?? "—"}</strong> miejsce`;
        }).catch(() => { /* cicha porażka */ }).finally(() => homeDone("kursantStats"));
    } else {
      buildHomeHoursCell(ctx).then((html) => {
        const cell = viewEl.querySelector("#homeGodzinkiTileBalance");
        if (cell) cell.innerHTML = html;
      }).catch(() => {
        // cicha porażka — komórka zostaje z placeholder "…"
      }).finally(() => homeDone("godzinki"));

      // Km/wywrotolotek/godziny na wodzie — jedno zapytanie, trzy komórki
      // (te same pola co zakładka "Moje statystyki" w module Kilometrówka).
      apiGetJson({ url: KM_MY_STATS_URL, idToken: ctx.idToken }).then((data) => {
        const stats = data?.stats || {};
        const kmCell = viewEl.querySelector("#homeKmCell");
        if (kmCell) kmCell.textContent = `${fmtKmValue(stats.yearKm ?? 0)} km`;
        const capsizesCell = viewEl.querySelector("#homeCapsizesCell");
        if (capsizesCell) capsizesCell.textContent = `${formatPoints(stats.yearPoints)} pkt`;
        const waterHoursCell = viewEl.querySelector("#homeWaterHoursCell");
        if (waterHoursCell) waterHoursCell.textContent = `${fmtKmValue(stats.yearHours ?? 0)} h`;
      }).catch(() => { /* cicha porażka — komórki zostają z placeholder "…" */ }).finally(() => homeDone("kmStats"));
    }
  }

  // Ładuj nadchodzące imprezy asynchronicznie — ukryte dla kursantów
  if (!dash.isKursant) {
    buildHomeEventsSection(ctx).then((html) => {
      const listEl = viewEl.querySelector("#homeEventsList");
      if (listEl) {
        listEl.innerHTML = html;
        bindHomeEventInterestButtons(listEl, ctx);
      }
    }).catch(() => {
      const listEl = viewEl.querySelector("#homeEventsList");
      if (listEl) listEl.innerHTML = `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Nie udało się pobrać imprez.</div></div></div>`;
    }).finally(() => homeDone("events"));
  }

  // Ładuj zajęcia basenowe — sekcja widoczna tylko jeśli moduł "Basen" dostępny
  // (basenModule policzony wyżej, przy bramce pomiarowej)
  if (basenModule) {
    const basenSection = viewEl.querySelector("#homeBasenSection");
    if (basenSection) basenSection.style.display = "";

    const basenListEl = viewEl.querySelector("#homeBasenList");
    if (basenListEl) {
      renderHomeBasenCalendar(basenListEl, ctx, dash.isKursant).catch(() => {
        basenListEl.innerHTML = `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Nie udało się pobrać zajęć.</div></div></div>`;
      }).finally(() => homeDone("basen"));
    } else {
      homeDone("basen");
    }
  }

  // Ładuj imprezy kursowe — tylko dla kursanta
  if (dash.isKursant && ctx?.idToken) {
    buildHomeKursEventsSection(ctx).then((html) => {
      const listEl = viewEl.querySelector("#homeKursEventsList");
      if (listEl) listEl.innerHTML = html;
    }).catch(() => {
      const listEl = viewEl.querySelector("#homeKursEventsList");
      if (listEl) listEl.innerHTML = `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Nie udało się pobrać imprez kursowych.</div></div></div>`;
    }).finally(() => homeDone("kursEvents"));
  }
}

function renderHomeProfile({ viewEl, ctx }) {
  const name = getHelloName(ctx);
  const roleKey = String(ctx?.session?.role_key || "");
  // Zawieszony: w profilu prawdziwa rola z arkusza (role_key w sesji = sympatyk, do uprawnień).
  const roleLabel = roleKeyToLabel(String(ctx?.session?.member_role_key || roleKey), ctx?.setup?.roleMappings);
  const statusLabel = statusKeyToLabel(String(ctx?.session?.status_key || ""), ctx?.setup?.statusMappings);
  const isKursant = roleKey === "rola_kursant";
  const dash = getDashboardConfig(ctx);

  viewEl.innerHTML = `
    <div class="card center profileCard">
      <h2>${name ? escapeHtml(name) : "Profil"}</h2>

      <div class="profileChipsWrap">
        <div class="startStatBar">
          <div class="startStatChip">
            <span class="startStatChipKey">Rola</span>
            <span class="startStatChipVal">${escapeHtml(roleLabel)}${dash.isKandydat ? `<button type="button" class="infoIcon" data-info-toggle="infoKandydat" aria-label="Co oznacza rola kandydata?">i</button>` : ""}</span>
          </div>
          <div class="startStatChip">
            <span class="startStatChipKey">Status</span>
            <span class="startStatChipVal">${escapeHtml(statusLabel)}</span>
          </div>
          ${(!isKursant && !dash.isSympatyk) ? `
          <div class="startStatChip">
            ${dash.isKandydat ? `
            <span class="startStatChipKey">Wpisowe ważne do</span>
            <span class="startStatChipVal" id="profileContribUntil">${escapeHtml(formatContribDate(ctx?.session?.contributionsPaidUntil) || "—")}</span>
            ` : `
            <span class="startStatChipKey">Składki opłacone do</span>
            <span class="startStatChipVal" id="profileContribUntil">${escapeHtml(formatContribDate(ctx?.session?.contributionsPaidUntil) || "—")}</span>
            `}
          </div>
          <div class="startStatChip" data-profile-action="godzinki" role="link" tabindex="0" style="cursor:pointer;">
            <span class="startStatChipKey">Saldo godzinek</span>
            <span class="startStatChipVal" id="profileGodzinkiBalance" style="text-decoration:underline;">…</span>
          </div>
          ` : ""}
        </div>
        ${dash.isKandydat ? `
        <div class="infoPopover" id="infoKandydat" role="status">Jako kandydat masz te same prawa i obowiązki co członkowie SKK Morzkulc. Jedyna różnica to ilość sprzętu, jaki możesz wypożyczyć — dla kandydata to jeden komplet na maksymalnie 2 tygodnie.</div>
        ` : ""}
      </div>

      <div class="profileBlock" id="profileDataBox">${spinnerHtml("Ładowanie danych...")}</div>

      ${isKursant ? `
      <div class="startStatBar" style="margin-top:10px;">
        <div class="startStatChip">
          <span class="startStatChipKey">Opłata</span>
          <span class="startStatChipVal" id="profileKursantFee">…</span>
        </div>
        <div class="startStatChip">
          <span class="startStatChipKey">Cena kursu</span>
          <span class="startStatChipVal" id="profileKursantCena">…</span>
        </div>
        <div class="startStatChip">
          <span class="startStatChipKey">Wzrost</span>
          <span class="startStatChipVal" id="profileKursantHeight">…</span>
        </div>
        <div class="startStatChip">
          <span class="startStatChipKey">Waga</span>
          <span class="startStatChipVal" id="profileKursantWeight">…</span>
        </div>
        <div class="startStatChip">
          <span class="startStatChipKey">PESEL</span>
          <span class="startStatChipVal" id="profileKursantPesel">…</span>
        </div>
      </div>
      ` : ""}

      ${(!isKursant && (!dash.isSympatyk || ctx?.session?.suspended)) ? `
      <div class="profileBlock" id="duesBox">${spinnerHtml("Ładowanie składek...")}</div>
      ` : ""}

      ${dash.isKandydat ? `
      <div class="profileBlock">
        <h3 class="profileBlockTitle">Staż kandydacki</h3>
        ${stazPeriodHtml(ctx?.session)}
        <div class="stazVal"><strong id="profileStazEarned">…</strong> z ${stazTargetHours(ctx?.session)} h</div>
        <div class="stazProgress"><div class="stazBar" id="profileStazBar" style="width:0%"></div></div>
        <p class="stazRemaining" id="profileStazRemaining">…</p>
        <p class="muted stazHint">Staż jest zaliczony po minimum ${Number(ctx?.session?.staz?.minMonths) || KANDYDAT_STAZ_MIN_MONTHS} miesiącach od miesiąca wpisowego i wypracowaniu wymaganych godzinek. Liczy się suma godzinek wypracowanych w czasie stażu — niezależnie od bieżącego salda (sprzęt możesz wypożyczać na bieżąco).</p>
      </div>

      <div class="profileBlock">
        <h3 class="profileBlockTitle">Opiekunowie stażu</h3>
        <div class="mentorRow"><span class="mentorRole">Szkoleniowiec</span><span class="mentorName">${escapeHtml(ctx?.session?.szkoleniowiec?.name || "—")}</span></div>
        <div class="mentorRow"><span class="mentorRole">Opiekun stażu</span><span class="mentorName">${escapeHtml(ctx?.session?.mentor || "—")}</span></div>
      </div>
      ` : ""}

      ${ctx?.session?.isTestAccount ? `
      <div class="profileBlock">
        <h3 class="profileBlockTitle">Konto testowe — rola</h3>
        <p class="muted">Rola tylko w aplikacji: bez arkusza członków i grup Workspace. Po zmianie aplikacja się przeładuje.</p>
        <div class="row" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <select id="testRoleSelect">
            ${TEST_ROLE_OPTIONS.map(([key, label]) => `<option value="${escapeAttr(key)}"${key === roleKey ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}
          </select>
          <button type="button" class="primary" id="testRoleSaveBtn">Zmień rolę</button>
        </div>
        <div class="err hidden" id="testRoleErr"></div>
      </div>
      ` : ""}

      <div class="profileBlock">
        <h3 class="profileBlockTitle">Powiadomienia e-mail</h3>
        <p class="muted" id="notifyPrefsIntro">Powiadomienia będą wysyłane na twój adres e-mail na … dni przed wydarzeniem</p>
        <div class="checkRow">
          <input id="notifyEventsNew" type="checkbox" />
          <label for="notifyEventsNew">Dodano nową imprezę do kalendarza</label>
        </div>
        <div class="checkRow">
          <input id="notifyEventsUpcoming" type="checkbox" />
          <label for="notifyEventsUpcoming">Zbliżająca się impreza</label>
        </div>
        <div class="checkRow">
          <input id="notifyEventsUpcomingInteresting" type="checkbox" />
          <label for="notifyEventsUpcomingInteresting">Zbliżająca się impreza, która mnie interesuje</label>
        </div>
        <div class="checkRow">
          <input id="notifyBasenStatus" type="checkbox" />
          <label for="notifyBasenStatus">Basen, na który mam zapis, odbędzie się (o odwołaniu mail przychodzi zawsze)</label>
        </div>
        ${(!isKursant && !dash.isSympatyk) ? `
        <div class="checkRow">
          <input id="notifyDuesReminder" type="checkbox" />
          <label for="notifyDuesReminder" id="notifyDuesReminderLabel">Przypomnienie o kończącym się okresie opłaconych składek</label>
        </div>
        ` : ""}
        <p class="hint" id="notifyPrefsErr"></p>
      </div>

      <div id="klubBoxBody" class="profileKlub">
        ${spinnerHtml("Ładowanie informacji klubowych...")}
      </div>

      <div class="actions" style="margin-top:16px;">
        <button type="button" class="ghost" id="profileBackBtn">← Wróć</button>
        ${dash.isAdmin ? `
        <button type="button" class="ghost" id="profilePerfBtn" title="Ekran diagnostyczny: czasy ładowania aplikacji na tym urządzeniu">Pomiary startu</button>
        ` : ""}
      </div>
    </div>

    ${dash.canReserveGear ? `
    <section class="card center startSection" style="margin-top:16px;">
      <div class="dashCardHead">
        <h3>Moje rezerwacje</h3>
        <button type="button" class="ghost" data-profile-action="all-reservations">Zobacz wszystkie</button>
      </div>
      <div class="startList" id="homeReservationsList">
        ${spinnerHtml("Ładowanie rezerwacji...")}
      </div>
    </section>
    ` : ""}
  `;

  const backBtn = viewEl.querySelector("#profileBackBtn");
  if (backBtn) backBtn.addEventListener("click", () => setHash("home", "home"));

  // Jedyne dojście do ekranu pomiarów w aplikacji zainstalowanej na telefonie —
  // w trybie standalone nie ma paska adresu, więc hasha nie da się wpisać ręcznie.
  // Tylko dla zarządu/KR: to diagnostyka, nie funkcja dla członków.
  viewEl.querySelector("#profilePerfBtn")?.addEventListener("click", () => setHash("home", "perf"));

  viewEl.querySelectorAll("[data-profile-action='all-reservations']").forEach((btn) => {
    btn.addEventListener("click", () => setHash("my_reservations", "list"));
  });

  // „Saldo godzinek" jako link do listy godzinek (jak kafelek „Godzinki" na stronie głównej)
  viewEl.querySelectorAll("[data-profile-action='godzinki']").forEach((el) => {
    const goToGodzinki = () => {
      const t = getModuleRouteByType(ctx, "godzinki");
      if (t.moduleId !== "home") setHash(t.moduleId, "history");
    };
    el.addEventListener("click", goToGodzinki);
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); goToGodzinki(); }
    });
  });

  if (dash.canReserveGear) {
    wireHomeReservations(viewEl, ctx);
  }

  // Box „Klub" — leniwie ładowane ogólne informacje klubowe (widoczny dla wszystkich).
  wireKlubBox(viewEl, ctx);

  // Moje dane (imię, nazwisko, telefon) — edycja z zapisem do arkusza członków; moduł leniwy.
  const pdEl = viewEl.querySelector("#profileDataBox");
  if (pdEl) {
    import("/modules/profile_data_box.js")
      .then((m) => m.renderProfileDataBox(pdEl, ctx, (d) => {
        if (ctx.session) {
          ctx.session.firstName = d.firstName;
          if (d.birthDate?.ok) ctx.session.birthDateIssue = null;
        }
      }))
      .catch(() => pdEl.classList.add("hidden"));
  }

  // Składki / wpisowe — blok ładowany leniwie (moduł spoza precache).
  const duesEl = viewEl.querySelector("#duesBox");
  if (duesEl) import("/modules/dues_box.js").then((m) => m.renderDuesBox(duesEl, ctx)).catch(() => duesEl.classList.add("hidden"));

  // Powiadomienia e-mail — domyślnie wyłączone, użytkownik sam włącza w profilu.
  wireNotificationPrefs(viewEl, ctx);
  wireTestRole(viewEl, ctx);

  // Popover „i" przy roli (np. wyjaśnienie roli kandydata) — pokazywany tylko po kliknięciu ikonki.
  viewEl.querySelectorAll("[data-info-toggle]").forEach((btn) => {
    const pop = viewEl.querySelector("#" + btn.getAttribute("data-info-toggle"));
    if (!pop) return;
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      pop.classList.toggle("show");
    });
    pop.addEventListener("click", () => pop.classList.remove("show"));
  });

  // Saldo godzinek (+ data wygaśnięcia) i — dla kandydata — progres stażu.
  // Jedno zapytanie /api/godzinki?view=home obsługuje obie wartości.
  if (!isKursant && ctx?.idToken) {
    const balEl = viewEl.querySelector("#profileGodzinkiBalance");
    const stazEarnedEl = viewEl.querySelector("#profileStazEarned");
    if (balEl || stazEarnedEl) {
      fetchGodzinkiHome(ctx)
        .then((data) => {
          if (balEl) {
            const balance = Number(data?.balance ?? 0);
            const sign = balance > 0 ? "+" : "";
            const expiry = String(data?.nextExpiryMonthYear || "").trim();
            balEl.textContent = `${sign}${balance} h` + (expiry ? ` (wygasa ${expiry})` : "");
          }
          if (dash.isKandydat && stazEarnedEl) {
            const earned = Math.max(0, Number(data?.earnedApprovedTotal ?? 0));
            const target = stazTargetHours(ctx?.session);
            const period = stazPeriod(ctx?.session);
            const barEl = viewEl.querySelector("#profileStazBar");
            const remEl = viewEl.querySelector("#profileStazRemaining");
            stazEarnedEl.textContent = String(earned);
            if (barEl) barEl.style.width = Math.max(0, Math.min(100, Math.round((earned / target) * 100))) + "%";
            if (remEl) {
              const hoursOk = earned >= target;
              if (hoursOk && period?.met) {
                remEl.textContent = `✓ Staż zaliczony — minął minimalny okres i wypracowano wymagane ${target} h.`;
                remEl.classList.add("stazDone");
              } else {
                const parts = [];
                parts.push(hoursOk ? `✓ Wypracowano wymagane ${target} h.` : `Brakuje ${target - earned} h.`);
                if (!period) parts.push("Brak daty wpisowego w arkuszu — nie można policzyć okresu stażu.");
                else if (!period.met) parts.push(`Minimalny okres stażu mija: ${period.endLabel}.`);
                else parts.push("✓ Minimalny okres stażu minął.");
                remEl.textContent = parts.join(" ");
                remEl.classList.remove("stazDone");
              }
            }
          }
        })
        .catch(() => {
          if (balEl) balEl.textContent = "—";
          if (stazEarnedEl) {
            stazEarnedEl.textContent = "—";
            const remEl = viewEl.querySelector("#profileStazRemaining");
            if (remEl) remEl.textContent = "Nie udało się pobrać postępu stażu.";
          }
        });
    }
  }

  if (isKursant && ctx?.idToken) {
    apiGetJson({ url: "/api/km/kursant-stats", idToken: ctx.idToken })
      .then((data) => {
        const set = (id, val, suffix) => {
          const el = viewEl.querySelector(id);
          if (el) el.textContent = val != null ? val + (suffix || "") : "—";
        };
        set("#profileKursantFee",    data?.fee,       " zł");
        set("#profileKursantCena",   data?.cena_kursu," zł");
        set("#profileKursantHeight", data?.height,    " cm");
        set("#profileKursantWeight", data?.weight,    " kg");
        set("#profileKursantPesel",  data?.pesel,     "");
      })
      .catch(() => {
        ["#profileKursantFee","#profileKursantCena","#profileKursantHeight",
         "#profileKursantWeight","#profileKursantPesel"]
          .forEach((id) => { const el = viewEl.querySelector(id); if (el) el.textContent = "—"; });
      });
  }
}

// ── Box „Klub" — ogólne informacje klubowe (zarząd, KR, konto, dokumenty) ──
// Świadomie BEZ cache: odpowiedź zawiera dane finansowe widoczne tylko dla
// KR/Zarządu, a cache w sessionStorage groził wyciekiem między użytkownikami
// w tej samej karcie (logout nie czyści sessionStorage). Pobieramy świeżo.

// Dopuszczamy tylko http(s) jako href (ochrona przed javascript: itp.).
function safeUrl(u) {
  const s = String(u || "").trim();
  return /^https?:\/\//i.test(s) ? s : "";
}

function buildKlubBoxHtml(data) {
  // Zarząd/KR/konto klubowe przeniesione do dedykowanego modułu Klub (zakładka
  // "Kto jest kim" + nagłówek nad zakładkami) — feedback użytkownika 05.09.2026,
  // patrz klub_module.js. Profil pokazuje już tylko dokumenty/dostęp.
  const linki = data?.linki || {};

  const blocks = [];

  const statut = safeUrl(linki.statut);
  const regulamin = safeUrl(linki.regulamin);
  const dysk = safeUrl(linki.dysk);
  const klucze = String(linki.klucze || "").trim();
  const docLinks = [];
  if (statut) docLinks.push(`<a href="${escapeAttr(statut)}" target="_blank" rel="noopener">Statut</a>`);
  if (regulamin) docLinks.push(`<a href="${escapeAttr(regulamin)}" target="_blank" rel="noopener">Regulamin</a>`);
  // Dysk klubowy — cały folder z regulaminami i statutem. Ostatni w kolejności,
  // bo to "wszystko pozostałe", a nie konkretny dokument.
  if (dysk) docLinks.push(`<a href="${escapeAttr(dysk)}" target="_blank" rel="noopener">Dysk klubowy</a>`);
  if (docLinks.length || klucze) {
    blocks.push(`<div class="profileBlock"><h3 class="profileBlockTitle">Dokumenty i dostęp</h3>${
      docLinks.length ? `<div class="klubLinks">${docLinks.join("")}</div>` : ""
    }${
      klucze ? `<div class="mentorRow"><span class="mentorRole">Klucze</span><span class="mentorName">${escapeHtml(klucze)}</span></div>` : ""
    }</div>`);
  }

  if (!blocks.length) return "<p class=\"muted\">Brak informacji klubowych.</p>";
  return blocks.join("");
}

// Konto testowe: przełączenie roli i pełne przeładowanie (sesja, moduły i uprawnienia od nowa).
function wireTestRole(viewEl, ctx) {
  const btn = viewEl.querySelector("#testRoleSaveBtn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const roleKey = viewEl.querySelector("#testRoleSelect")?.value;
    const errEl = viewEl.querySelector("#testRoleErr");
    btn.disabled = true;
    try {
      await apiPostJson({ url: TEST_ROLE_URL, idToken: ctx.idToken, body: { roleKey } });
      window.location.reload();
    } catch (e) {
      btn.disabled = false;
      if (errEl) {
        errEl.textContent = e?.message || "Nie udało się zmienić roli.";
        errEl.classList.remove("hidden");
      }
    }
  });
}

function wireNotificationPrefs(viewEl, ctx) {
  const errEl = viewEl.querySelector("#notifyPrefsErr");
  const introEl = viewEl.querySelector("#notifyPrefsIntro");
  const checkboxes = {
    eventsNew: viewEl.querySelector("#notifyEventsNew"),
    eventsUpcoming: viewEl.querySelector("#notifyEventsUpcoming"),
    eventsUpcomingInteresting: viewEl.querySelector("#notifyEventsUpcomingInteresting"),
    duesReminder: viewEl.querySelector("#notifyDuesReminder"),
    basenStatus: viewEl.querySelector("#notifyBasenStatus"),
  };
  if (!checkboxes.eventsNew && !checkboxes.eventsUpcoming && !checkboxes.eventsUpcomingInteresting) return;

  const setErr = (msg) => { if (errEl) errEl.textContent = msg || ""; };

  apiGetJson({ url: NOTIFICATION_PREFS_URL, idToken: ctx.idToken })
    .then((data) => {
      const prefs = data?.prefs || {};
      Object.entries(checkboxes).forEach(([key, el]) => {
        if (el) el.checked = prefs[key] === true;
      });
      if (introEl && Number.isFinite(data?.reminderDays)) {
        introEl.textContent = `Powiadomienia będą wysyłane na twój adres e-mail na ${data.reminderDays} dni przed wydarzeniem`;
      }
      const duesLabel = viewEl.querySelector("#notifyDuesReminderLabel");
      if (duesLabel && Number.isFinite(data?.duesReminderDays)) {
        duesLabel.textContent = `Przypomnienie o składkach — ${data.duesReminderDays} dni przed końcem opłaconego okresu (i gdy mam zaległość)`;
      }
    })
    .catch(() => setErr("Nie udało się wczytać ustawień powiadomień."));

  Object.entries(checkboxes).forEach(([key, el]) => {
    if (!el) return;
    el.addEventListener("change", async () => {
      const nextValue = el.checked;
      el.disabled = true;
      setErr("");
      try {
        await apiPostJson({ url: NOTIFICATION_PREFS_URL, idToken: ctx.idToken, body: { [key]: nextValue } });
      } catch {
        el.checked = !nextValue;
        setErr("Nie udało się zapisać. Spróbuj ponownie.");
      } finally {
        el.disabled = false;
      }
    });
  });
}

function wireKlubBox(viewEl, ctx) {
  const body = viewEl.querySelector("#klubBoxBody");
  if (!body) return;

  const render = (data) => {
    body.innerHTML = buildKlubBoxHtml(data);
    body.querySelectorAll("[data-klub-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const val = btn.getAttribute("data-klub-copy") || "";
        try {
          await navigator.clipboard.writeText(val);
          const old = btn.textContent;
          btn.textContent = "Skopiowano ✓";
          btn.disabled = true;
          setTimeout(() => { btn.textContent = old; btn.disabled = false; }, 1500);
        } catch {
          // Schowek niedostępny — zaznacz numer do ręcznego skopiowania.
          const nr = body.querySelector("#klubKontoNr");
          if (nr) {
            const range = document.createRange();
            range.selectNodeContents(nr);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          }
        }
      });
    });
  };

  if (!ctx?.idToken) {
    body.innerHTML = "<p class=\"muted\">Zaloguj się, aby zobaczyć informacje klubowe.</p>";
    return;
  }

  apiGetJson({ url: "/api/klub", idToken: ctx.idToken })
    .then((data) => render(data))
    .catch(() => {
      body.innerHTML = "<p class=\"muted\">Nie udało się pobrać informacji klubowych.</p>";
    });
}

// v2: wpis trzyma boolean, nie liczbę — stare wpisy mają nie pasować.
const _ADMIN_BADGE_CACHE_KEY = "adminPendingFlag_v2";
const _ADMIN_BADGE_CACHE_TTL = 5 * 60 * 1000;

async function loadAdminPendingBadge(ctx, viewEl) {
  // Odznaka sygnalizuje, że JEST co zatwierdzić — bez liczby (decyzja użytkownika
  // 24.09.2026). Sama kropka wystarczy: .tileNotifBadge ma stały rozmiar 18×18,
  // więc pusty element jest widoczny.
  const updateBadge = (pending) => {
    const badge = viewEl.querySelector("#adminPendingBadge");
    if (!badge) return;
    badge.textContent = "";
    badge.classList.toggle("hidden", !pending);
  };

  try {
    const cached = JSON.parse(sessionStorage.getItem(_ADMIN_BADGE_CACHE_KEY) || "null");
    if (cached && typeof cached.pending === "boolean" && Date.now() - cached.ts < _ADMIN_BADGE_CACHE_TTL) {
      updateBadge(cached.pending);
      return;
    }
  } catch { /* ignore */ }

  try {
    // ?view=badge zamiast pełnej odpowiedzi panelu: trzy indeksowane zapytania
    // zamiast dziesięciu i pełnego odczytu godzinki_ledger — patrz komentarz
    // w getAdminPendingHandler.ts. To żądanie leży na ścieżce „ekran gotowy".
    const data = await apiGetJson({ url: ADMIN_PENDING_URL + "?view=badge", idToken: ctx.idToken });
    const pending = data?.pending === true;
    sessionStorage.setItem(_ADMIN_BADGE_CACHE_KEY, JSON.stringify({ pending, ts: Date.now() }));
    updateBadge(pending);
  } catch { /* cicha porażka */ }
}

// Saldo godzinek pobierają dwa ekrany — dashboard (kafelek) i profil. Przejście
// dashboard → profil, najczęstsza nawigacja w aplikacji, wykonywało to zapytanie
// drugi raz. Cache w zmiennej modułowej (NIE w sessionStorage — saldo nie ma
// prawa przeżyć wylogowania, patrz czyszczenie klubInfoCache w app_shell.js).
const _GODZINKI_HOME_TTL_MS = 60 * 1000;
let _godzinkiHomeCache = null; // { ts, promise }

function fetchGodzinkiHome(ctx) {
  const now = Date.now();
  if (_godzinkiHomeCache && now - _godzinkiHomeCache.ts < _GODZINKI_HOME_TTL_MS) {
    return _godzinkiHomeCache.promise;
  }
  const promise = apiGetJson({ url: GODZINKI_URL + "?view=home", idToken: ctx.idToken })
    .catch((err) => {
      // Porażki nie utrwalamy — następne wejście ma prawo spróbować ponownie.
      _godzinkiHomeCache = null;
      throw err;
    });
  _godzinkiHomeCache = { ts: now, promise };
  return promise;
}

async function buildHomeHoursCell(ctx) {
  if (!ctx?.idToken) return `<strong class="startStatVal">—</strong>`;

  try {
    const data = await fetchGodzinkiHome(ctx);
    const balance = Number(data?.balance ?? 0);
    const sign = balance > 0 ? "+" : "";
    const cls = balance < 0 ? "startStatValNeg" : "";

    return `<strong class="startStatVal ${escapeHtml(cls)}">${escapeHtml(sign + balance)} h</strong>`;
  } catch {
    return `<strong class="startStatVal">—</strong>`;
  }
}

function fmtKmValue(n) {
  const v = parseFloat(n) || 0;
  return v % 1 === 0 ? String(v) : parseFloat(v.toFixed(1)).toString();
}

function bindHomeEventInterestButtons(listEl, ctx) {
  listEl.querySelectorAll("[data-event-interest]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      // Przycisk siedzi wewnątrz <summary> — bez tego klik otwierałby/zamykał <details>.
      ev.preventDefault();
      ev.stopPropagation();

      const eventId = btn.getAttribute("data-event-interest");
      const wasActive = btn.classList.contains("active");
      const nextActive = !wasActive;

      btn.disabled = true;
      btn.classList.toggle("active", nextActive);
      btn.setAttribute("aria-pressed", nextActive ? "true" : "false");
      btn.setAttribute("aria-label", nextActive ? "Usuń z interesujących" : "Oznacz jako interesującą");
      btn.innerHTML = heartSvg(nextActive);

      try {
        await apiPostJson({ url: EVENT_INTEREST_TOGGLE_URL, idToken: ctx.idToken, body: { eventId } });
      } catch {
        btn.classList.toggle("active", wasActive);
        btn.setAttribute("aria-pressed", wasActive ? "true" : "false");
        btn.setAttribute("aria-label", wasActive ? "Usuń z interesujących" : "Oznacz jako interesującą");
        btn.innerHTML = heartSvg(wasActive);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

async function buildHomeEventsSection(ctx) {
  if (!ctx?.idToken) {
    return `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Brak sesji.</div></div></div>`;
  }

  try {
    const [data, interestedIds] = await Promise.all([
      apiGetJson({ url: EVENTS_URL, idToken: ctx.idToken }),
      apiGetJson({ url: EVENT_INTERESTS_URL, idToken: ctx.idToken })
        .then((r) => (Array.isArray(r?.interestedEventIds) ? r.interestedEventIds : []))
        .catch(() => []),
    ]);
    const events = Array.isArray(data?.events) ? data.events : [];
    const upcoming = events.slice(0, 3);
    const interestedSet = new Set(interestedIds);

    if (!upcoming.length) {
      return `
        <div class="startListItem">
          <div class="startListMain">
            <div class="startListTitle">Brak nadchodzących imprez</div>
          </div>
        </div>
      `;
    }

    const chevron = `<svg class="startEventChevron" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;

    return upcoming.map((ev) => {
      const start = formatDatePL(String(ev?.startDate || ""));
      const end = formatDatePL(String(ev?.endDate || ""));
      const dateRange = ev.startDate === ev.endDate ? start : `${start} – ${end}`;
      const loc = String(ev?.location || "");
      const locIsLink = isUrlOnly(loc);
      const mapLinkUrl = String(ev?.mapLink || "").trim() || (locIsLink ? loc : "");
      const desc = String(ev?.description || "");
      const contact = String(ev?.contact || "");
      const link = String(ev?.link || "");
      const eventId = String(ev?.id || "");
      const isInterested = interestedSet.has(eventId);

      const detailRows = [
        loc && !locIsLink ? `<div class="startEventDetailRow"><strong>Miejsce:</strong> ${formatFreeText(loc)}</div>` : "",
        mapLinkUrl ? `<div class="startEventDetailRow"><a href="${escapeHtml(mapLinkUrl)}" target="_blank" rel="noopener noreferrer">📍 Zobacz na mapie</a></div>` : "",
        desc ? `<div class="startEventDetailRow startEventDetailRow--desc">${formatFreeText(desc)}</div>` : "",
        contact ? `<div class="startEventDetailRow"><strong>Kontakt:</strong> ${formatFreeText(contact)}</div>` : "",
        link ? `<div class="startEventDetailRow"><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Strona / zgłoszenia →</a></div>` : "",
      ].filter(Boolean).join("");

      return `
        <details class="startEventItem">
          <summary class="startListItem startEventSummary">
            <div class="startListMain">
              <div class="imprezaNameRow">
                <div class="startListTitle">${escapeHtml(String(ev?.name || "Impreza"))}</div>
                ${renderClubBadgeHtml(ev?.organizer)}
              </div>
              <div class="startListMeta">${locIsLink ? "" : escapeHtml(loc)}${loc && !locIsLink ? " · " : ""}${escapeHtml(dateRange)}</div>
            </div>
            <div class="startEventSide">
              <div class="imprezaInterest">
                <button type="button"
                  class="imprezaFavBtn${isInterested ? " active" : ""}"
                  data-event-interest="${escapeHtml(eventId)}"
                  aria-pressed="${isInterested ? "true" : "false"}"
                  aria-label="${isInterested ? "Usuń z interesujących" : "Oznacz jako interesującą"}"
                >${heartSvg(isInterested)}</button>
                <span class="imprezaInterestLabel">Interesuje mnie</span>
              </div>
              ${chevron}
            </div>
          </summary>
          <div class="startEventDetail">${detailRows || `<div class="startEventDetailRow">Brak dodatkowych informacji.</div>`}</div>
        </details>
      `;
    }).join("");
  } catch {
    return `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Nie udało się pobrać imprez.</div></div></div>`;
  }
}

// Ikonki basen/sauna — zduplikowane z basen_module.js (2 małe stałe SVG) zamiast
// współdzielony import: core/ świadomie nie importuje z modules/ (patrz CLAUDE.md,
// moduły są ładowane dynamicznie przez rejestr, nie przez core).
const HOME_BASEN_POOL_ICON_SVG = `<svg class="basenCalIcon basenCalIconPool" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 17c1.5-2 3.5-2 5 0s3.5 2 5 0 3.5-2 5 0 3.5 2 5 0"/><path d="M2 12c1.5-2 3.5-2 5 0s3.5 2 5 0 3.5-2 5 0 3.5 2 5 0"/></svg>`;
const HOME_BASEN_SAUNA_ICON_SVG = `<svg class="basenCalIcon basenCalIconSauna" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2c1 3-3 4-3 8a3 3 0 0 0 6 0c0-1-1-2-1-2 2 1 3 3 3 5a5 5 0 0 1-10 0c0-5 5-6 5-11z"/></svg>`;

const HOME_BASEN_POLISH_MONTHS = ["styczeń", "luty", "marzec", "kwiecień", "maj", "czerwiec", "lipiec", "sierpień", "wrzesień", "październik", "listopad", "grudzień"];
const HOME_BASEN_WEEKDAY_LABELS = ["Pon", "Wt", "Śr", "Czw", "Pt", "So", "Nd"];

// Klucz musi być identyczny z basen_module.js (renderSessionsView konsumuje tę
// wartość po nawigacji) — ID karty dnia w zakładce "Baseny" to data sesji
// (basen_sessions/{date} ma deterministyczne ID = data), więc pasuje 1:1.
const HOME_BASEN_SCROLL_TARGET_KEY = "basenHomeScrollTarget";

function homeBasenPad2(n) {
  return String(n).padStart(2, "0");
}

function homeBasenIsoFromParts(year, month, day) {
  return `${year}-${homeBasenPad2(month + 1)}-${homeBasenPad2(day)}`;
}

// Lokalna data (nie UTC) — wzorem godzinki_module.js::todayIso, żeby uniknąć tego
// samego błędu "tuż po północy czasu PL toISOString() pokazuje wczorajszą datę".
function homeBasenTodayIso() {
  const d = new Date();
  return homeBasenIsoFromParts(d.getFullYear(), d.getMonth(), d.getDate());
}

function homeBasenSlotLabel(slotKey, slot) {
  // Godzina sauny bywa różna/niepewna — pokazujemy samo "Sauna", bez czasu (w
  // odróżnieniu od H1/H2, gdzie godzina jest sztywna z setupu i zawsze pewna).
  const base = slotKey === "SAUNA" ? "Sauna" : `${slotKey === "H1" ? "I godzina" : "II godzina"} (${slot.timeStart})`;
  // Ważne rozróżnienie: instruktor na danym slocie MUSI tam być (przypisany kursant),
  // więc fizycznie nie może być jednocześnie zapisany np. na saunie — bez tego dopisku
  // "zapisany na 2 baseny + saunę" wygląda mylnie tak samo jak zwykły potrójny zapis.
  const roleTag = slot.userEnrollmentType === "instructor" ? " — instruktor" : "";
  return `${base}${roleTag}`;
}

/**
 * Kalendarz basenowy na stronie głównej — czysta warstwa nawigacyjno-wizualna,
 * WSZYSTKA logika zapisu/edycji/anulowania zostaje w zakładce "Baseny"
 * (basen_module.js::renderSessionsView). Klik dnia:
 *  - "mój" dzień (zapisany/a) → panel na miejscu: godzina + link "Edytuj zapis"
 *  - inny dzień z basenem → od razu do karty tego dnia w zakładce "Baseny"
 * Dla kursanta w siatce w ogóle nie pojawiają się dni bez puli kursowej
 * (reservedSpots.restrictedToKursant) — wyglądają jak zwykłe puste dni.
 */
async function renderHomeBasenCalendar(containerEl, ctx, isKursant) {
  containerEl.innerHTML = spinnerHtml("Ładowanie kalendarza…");

  let sessions;
  try {
    const data = await apiGetJson({ url: BASEN_SESSIONS_URL, idToken: ctx.idToken });
    // Cały sezon: także minione i odwołane terminy — członkowie widzą, które się odbyły.
    sessions = Array.isArray(data?.sessions) ? data.sessions : [];
  } catch {
    containerEl.innerHTML = `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Nie udało się pobrać zajęć.</div></div></div>`;
    return;
  }

  const isActiveSlot = (s) => Boolean(s) && s.status !== "cancelled";
  const isKursowySlot = (s) => isActiveSlot(s) && s.reservedSpots?.restrictedToKursant === true;

  // Kursowość z reservedSpots — zostaje w slocie także po terminie i po odwołaniu.
  const isKursowyAny = (s) => s?.reservedSpots?.restrictedToKursant === true;
  const anyKursowy = sessions.some((s) => isKursowyAny(s.slots?.H1) || isKursowyAny(s.slots?.H2));
  if (!sessions.length || (isKursant && !anyKursowy)) {
    containerEl.innerHTML = `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Brak zajęć w tym sezonie${isKursant ? " dla kursantów" : ""}</div></div></div>`;
    return;
  }

  const sessionsByDate = new Map(sessions.map((s) => [s.date, s]));
  const today = new Date();
  const state = { year: today.getFullYear(), month: today.getMonth(), selectedDate: null };
  // Brak nadchodzącego terminu w bieżącym miesiącu → start od miesiąca najbliższego terminu.
  {
    const monthPrefix = homeBasenIsoFromParts(state.year, state.month, 1).slice(0, 7);
    const upcoming = sessions
      .filter((s) => !s.isPast && s.outcome !== "cancelled" && (!isKursant || isKursowyAny(s.slots?.H1) || isKursowyAny(s.slots?.H2)))
      .map((s) => s.date)
      .sort();
    if (upcoming.length && !upcoming.some((d) => d.startsWith(monthPrefix))) {
      const next = upcoming.find((d) => d.slice(0, 7) > monthPrefix);
      if (next) {
        state.year = Number(next.slice(0, 4));
        state.month = Number(next.slice(5, 7)) - 1;
      }
    }
  }
  const basenTarget = getModuleRouteByType(ctx, "basen");

  function dayInfo(dateIso) {
    const session = sessionsByDate.get(dateIso);
    if (!session) return null;
    if (session.outcome === "cancelled" || session.isPast) {
      const kurs = isKursowyAny(session.slots?.H1) || isKursowyAny(session.slots?.H2);
      if (isKursant && !kurs) return null;
      const cancelled = session.outcome === "cancelled";
      return {
        hasPool: Boolean(session.slots?.H1 || session.slots?.H2),
        hasSauna: Boolean(session.slots?.SAUNA),
        isKursowy: kurs,
        isMine: false,
        enrolledSlots: [],
        closed: cancelled ? "cancelled" : "held",
        closedText: cancelled
          ? (session.cancelReason === "frekwencja" ? `Odwołany — za mało chętnych (${session.zapisy} zapisów)` : "Odwołany")
          : `Odbył się · ${session.zapisy} zapisów`,
      };
    }
    const h1 = session.slots?.H1;
    const h2 = session.slots?.H2;
    const sauna = session.slots?.SAUNA;
    const hasPool = isActiveSlot(h1) || isActiveSlot(h2);
    const hasSauna = isActiveSlot(sauna);
    if (!hasPool && !hasSauna) return null;

    const isKursowy = isKursowySlot(h1) || isKursowySlot(h2);
    if (isKursant && !isKursowy) return null;

    const enrolledSlots = ["H1", "H2", "SAUNA"]
      .map((key) => ({ key, slot: session.slots?.[key] }))
      .filter(({ slot }) => isActiveSlot(slot) && slot.userEnrolled);

    return { hasPool, hasSauna, isKursowy, isMine: enrolledSlots.length > 0, enrolledSlots };
  }

  function goToSessionCard(dateIso) {
    try { sessionStorage.setItem(HOME_BASEN_SCROLL_TARGET_KEY, dateIso); } catch { /* ignore */ }
    setHash(basenTarget.moduleId, basenTarget.routeId);
  }

  function showDayPreview(dateIso, info) {
    const panel = containerEl.querySelector("#homeBasenDayPreview");
    if (!panel) return;
    if (state.selectedDate === dateIso && !panel.hidden) {
      panel.hidden = true;
      state.selectedDate = null;
      return;
    }
    state.selectedDate = dateIso;
    const rows = info.enrolledSlots
      .map(({ key, slot }) => `<div class="basenHomeDayPreviewRow">${escapeHtml(homeBasenSlotLabel(key, slot))}</div>`)
      .join("");
    panel.innerHTML = `
      <div class="basenHomeDayPreviewTitle">Zapisany/a — ${escapeHtml(formatDatePL(dateIso))}</div>
      ${rows}
      <button type="button" class="ghost small" data-day-preview-edit>Edytuj zapis</button>
    `;
    panel.hidden = false;
    panel.querySelector("[data-day-preview-edit]")?.addEventListener("click", () => goToSessionCard(dateIso));
  }

  function showClosedPreview(dateIso, info) {
    const panel = containerEl.querySelector("#homeBasenDayPreview");
    if (!panel) return;
    if (state.selectedDate === dateIso && !panel.hidden) {
      panel.hidden = true;
      state.selectedDate = null;
      return;
    }
    state.selectedDate = dateIso;
    panel.innerHTML = `
      <div class="basenHomeDayPreviewTitle">${escapeHtml(formatDatePL(dateIso))}</div>
      <div class="basenHomeDayPreviewRow">${escapeHtml(info.closedText)}</div>
    `;
    panel.hidden = false;
  }

  function bindDayClicks() {
    containerEl.querySelectorAll(".basenCalDay[data-cal-date]").forEach((cell) => {
      cell.addEventListener("click", () => {
        const dateIso = cell.getAttribute("data-cal-date");
        const info = dayInfo(dateIso);
        if (!info) return;
        if (info.closed) showClosedPreview(dateIso, info);
        else if (info.isMine) showDayPreview(dateIso, info);
        else goToSessionCard(dateIso);
      });
    });
  }

  function bindNav() {
    containerEl.querySelector(".basenCalendarHead")?.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-cal-nav]");
      if (!btn) return;
      state.month += btn.getAttribute("data-cal-nav") === "next" ? 1 : -1;
      if (state.month < 0) { state.month = 11; state.year -= 1; }
      if (state.month > 11) { state.month = 0; state.year += 1; }
      state.selectedDate = null;
      draw();
    });
  }

  function draw() {
    const { year, month } = state;
    const first = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const leadBlanks = (first.getDay() + 6) % 7;
    const todayIsoStr = homeBasenTodayIso();

    let cells = "";
    for (let i = 0; i < leadBlanks; i++) cells += `<div class="basenCalDay basenCalDay--blank"></div>`;

    for (let day = 1; day <= daysInMonth; day++) {
      const dateIso = homeBasenIsoFromParts(year, month, day);
      const info = dayInfo(dateIso);
      if (dateIso < todayIsoStr && !info) {
        cells += `<div class="basenCalDay basenCalDay--past"><span class="basenCalDayNum">${day}</span></div>`;
        continue;
      }
      if (!info) {
        cells += `<div class="basenCalDay basenCalDay--none"><span class="basenCalDayNum">${day}</span></div>`;
        continue;
      }
      const borderClass = info.closed === "cancelled" ? "basenCalDay--has-session basenCalDay--cancelled"
        : info.closed === "held" ? "basenCalDay--has-session basenCalDay--held"
        : info.isMine ? "basenCalDay--mine" : info.isKursowy ? "basenCalDay--kursowy" : "basenCalDay--has-session";
      cells += `
        <button type="button" class="basenCalDay ${borderClass}" data-cal-date="${dateIso}">
          <span class="basenCalDayNum">${day}</span>
          <span class="basenCalDayIcons">${info.hasPool ? HOME_BASEN_POOL_ICON_SVG : ""}${info.hasSauna ? HOME_BASEN_SAUNA_ICON_SVG : ""}</span>
        </button>
      `;
    }

    // Najbliższy planowany (niekursowy) termin — pasek „brakuje N osób” dla wszystkich (11.12.2026).
    const nextPlanned = isKursant ? null : sessions
      .filter((s) => !s.isPast && !s.kurs && (s.outcome === "confirmed" || (s.outcome === "planned" && s.brakujeOsob !== null && s.brakujeOsob !== undefined)))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))[0] || null;
    const progressHtml = nextPlanned ? `
      <div class="basenHomeProgress" data-home-progress-date="${escapeAttr(nextPlanned.date)}">
        <div class="basenHomeProgressTitle">Najbliższy basen: ${escapeHtml(formatDatePL(nextPlanned.date))}</div>
        ${basenProgressHtml(nextPlanned, { share: true })}
      </div>` : "";

    containerEl.innerHTML = `
      ${progressHtml}
      <div class="basenCalLegend">
        <span class="basenCalLegendItem">${HOME_BASEN_POOL_ICON_SVG} Basen</span>
        <span class="basenCalLegendItem">${HOME_BASEN_SAUNA_ICON_SVG} Sauna</span>
        <span class="basenCalLegendItem"><span class="basenCalLegendSwatch basenCalLegendSwatch--mine"></span>Mój basen</span>
        <span class="basenCalLegendItem"><span class="basenCalLegendSwatch basenCalLegendSwatch--kursowy"></span>Basen kursowy</span>
        <span class="basenCalLegendItem"><span class="basenCalLegendSwatch basenCalLegendSwatch--held"></span>Odbył się</span>
        <span class="basenCalLegendItem"><span class="basenCalLegendSwatch basenCalLegendSwatch--cancelled"></span>Odwołany</span>
      </div>
      <div class="basenCalendar">
        <div class="basenCalendarHead">
          <button type="button" class="ghost basenCalNavBtn" data-cal-nav="prev">&lsaquo;</button>
          <div class="basenCalendarTitle">${escapeHtml(HOME_BASEN_POLISH_MONTHS[month])} ${year}</div>
          <button type="button" class="ghost basenCalNavBtn" data-cal-nav="next">&rsaquo;</button>
        </div>
        <div class="basenCalendarWeekdays">${HOME_BASEN_WEEKDAY_LABELS.map((w) => `<div class="basenCalendarWeekday">${w}</div>`).join("")}</div>
        <div class="basenCalendarGrid">${cells}</div>
      </div>
      <div id="homeBasenDayPreview" class="basenHomeDayPreview" hidden></div>
    `;

    bindNav();
    bindDayClicks();
    if (nextPlanned) {
      bindBasenShare(containerEl, new Map([[nextPlanned.id, nextPlanned]]));
      containerEl.querySelector("[data-home-progress-date]")?.addEventListener("click", () => goToSessionCard(nextPlanned.date));
    }
  }

  draw();
}

async function buildHomeKursEventsSection(ctx) {
  try {
    const data = await apiGetJson({ url: KURS_INFO_URL, idToken: ctx.idToken });
    const events = Array.isArray(data?.events) ? data.events : [];

    if (data.unconfigured || !events.length) {
      return `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Brak zaplanowanych wydarzeń kursowych</div></div></div>`;
    }

    return events.map((ev) => {
      const start = formatDatePL(String(ev?.startDate || ""));
      const end = formatDatePL(String(ev?.endDate || ""));
      const dateRange = ev.startDate === ev.endDate ? start : `${start} – ${end}`;
      return `
        <div class="startListItem">
          <div class="startListMain">
            <div class="startListTitle">${escapeHtml(String(ev?.name || "Impreza kursowa"))}</div>
            <div class="startListMeta">${escapeHtml(String(ev?.location || ""))}${ev?.location ? " · " : ""}${escapeHtml(dateRange)}</div>
          </div>
        </div>
      `;
    }).join("");
  } catch {
    return `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Nie udało się pobrać imprez kursowych.</div></div></div>`;
  }
}

async function buildHomeReservationsSection(ctx) {
  if (!ctx?.idToken) {
    return `
      <div class="startListItem">
        <div class="startListMain">
          <div class="startListTitle">Moje rezerwacje</div>
          <div class="startListMeta">Brak tokenu sesji.</div>
        </div>
        <div class="startListSide">—</div>
      </div>
    `;
  }

  try {
    const reservationsResp = await apiGetJson({
      url: MY_RESERVATIONS_URL,
      idToken: ctx.idToken
    });

    const reservations = Array.isArray(reservationsResp?.items) ? reservationsResp.items : [];

    const todayIso = new Date().toISOString().slice(0, 10);
    const activeReservations = reservations
      .filter((r) => String(r?.status || "") === "active" && String(r?.endDate || "") >= todayIso)
      .slice(0, 3);

    // Katalog kajaków (/api/gear/kayaks: do 500 dokumentów PLUS skan aktywnych
    // rezerwacji — najdroższe zapytanie modułu Sprzęt) pobieramy WYŁĄCZNIE wtedy,
    // gdy któraś z trzech pokazywanych rezerwacji jest w starym formacie, czyli
    // ma same kayakIds bez items[]. Rezerwacje w formacie bundle niosą już
    // zdenormalizowane itemLabel/itemNumber i nie potrzebują katalogu w ogóle.
    const needsCatalog = activeReservations.some(
      (r) => !Array.isArray(r?.items) && Array.isArray(r?.kayakIds) && r.kayakIds.length
    );
    let kayakMap = new Map();
    if (needsCatalog) {
      const kayaksResp = await apiGetJson({ url: KAYAKS_URL, idToken: ctx.idToken });
      const kayaks = Array.isArray(kayaksResp?.kayaks) ? kayaksResp.kayaks : [];
      kayakMap = new Map(kayaks.map((k) => [String(k?.id || ""), buildKayakTitle(k)]));
    }

    if (!activeReservations.length) {
      return `
        <div class="startListItem">
          <div class="startListMain">
            <div class="startListTitle">Brak aktywnych rezerwacji</div>
            <div class="startListMeta">Kiedy zarezerwujesz sprzęt, pojawi się tutaj.</div>
          </div>
          <div class="startListSide">—</div>
        </div>
      `;
    }

    return activeReservations
      .map((rsv) => {
        const kayakTitles = getReservationKayakTitles(rsv, kayakMap);
        const mainTitle = kayakTitles.join(", ") || "Rezerwacja";
        const rsvId = escapeHtml(String(rsv?.id || ""));
        const blockStart = String(rsv?.blockStartIso || "");
        const blockEnd = String(rsv?.blockEndIso || "");
        const canCancel = blockStart && todayIso < blockStart;
        const startDate = String(rsv?.startDate || "");
        const endDate = String(rsv?.endDate || "");
        const days = countReservationDays(startDate, endDate);
        const dateLabel = `${formatShortDate(blockStart || startDate)} – ${formatShortDate(blockEnd || endDate)} (${pluralizeDays(days)})`;

        return `
          <div class="startListItem">
            <div class="startListMain">
              <div class="startListTitle">${escapeHtml(mainTitle)}</div>
              <div class="startListMeta">${escapeHtml(dateLabel)}</div>
            </div>
            <div class="startListSide" style="display:flex;gap:4px;align-items:center;">
              <button type="button" class="ghost" style="padding:4px 6px;line-height:1;" title="Edytuj" data-home-rsv-edit="${rsvId}" aria-label="Edytuj rezerwację">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
              <button type="button" class="ghost" style="padding:4px 6px;line-height:1;" title="Anuluj rezerwację" data-home-rsv-cancel="${rsvId}" aria-label="Anuluj rezerwację"${canCancel ? "" : " disabled"}>
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
              </button>
            </div>
          </div>
        `;
      })
      .join("");
  } catch (_e) {
    return `
      <div class="startListItem">
        <div class="startListMain">
          <div class="startListTitle">Moje rezerwacje</div>
          <div class="startListMeta">Nie udało się pobrać danych.</div>
        </div>
        <div class="startListSide">błąd</div>
      </div>
    `;
  }
}

// Wstrzykuje listę aktywnych rezerwacji do #homeReservationsList i podpina
// edycję/anulowanie. Używane w sekcji „Moje rezerwacje" w profilu użytkownika.
function wireHomeReservations(viewEl, ctx) {
  buildHomeReservationsSection(ctx).then((html) => {
    const listEl = viewEl.querySelector("#homeReservationsList");
    if (!listEl) return;
    listEl.innerHTML = html;
    listEl.addEventListener("click", async (ev) => {
      const editBtn = ev.target.closest("[data-home-rsv-edit]");
      if (editBtn) {
        const rsvId = String(editBtn.getAttribute("data-home-rsv-edit") || "");
        if (rsvId) setHash("my_reservations", rsvId);
        return;
      }
      const cancelBtn = ev.target.closest("[data-home-rsv-cancel]");
      if (cancelBtn && !cancelBtn.disabled) {
        const rsvId = String(cancelBtn.getAttribute("data-home-rsv-cancel") || "");
        if (!rsvId) return;
        if (!window.confirm("Na pewno anulować tę rezerwację?")) return;
        cancelBtn.disabled = true;
        try {
          await apiPostJson({
            url: CANCEL_RESERVATION_URL,
            idToken: ctx.idToken,
            body: { reservationId: rsvId }
          });
          setHash("home", "profile");
        } catch (e) {
          cancelBtn.disabled = false;
          window.alert("Nie udało się anulować: " + (e?.message || "Spróbuj ponownie."));
        }
      }
    });
  }).catch(() => {
    const listEl = viewEl.querySelector("#homeReservationsList");
    if (listEl) listEl.innerHTML = `<div class="startListItem"><div class="startListMain"><div class="startListTitle">Nie udało się pobrać rezerwacji.</div></div></div>`;
  });
}

function getReservationKayakTitles(rsv, kayakMap) {
  // Format bundle: etykieta jest już w dokumencie rezerwacji (itemLabel/itemNumber),
  // więc katalog kajaków nie jest do niczego potrzebny.
  if (Array.isArray(rsv?.items) && rsv.items.length) {
    const titles = rsv.items
      .filter((it) => String(it?.category || "") === "kayaks")
      .map((it) => {
        const label = String(it?.itemLabel || "").trim();
        const number = String(it?.itemNumber || "").trim();
        if (label && number) return `${label} (nr ${number})`;
        return label || (number ? `Kajak nr ${number}` : "");
      })
      .filter(Boolean);
    if (titles.length) return titles;
  }

  // Ścieżka legacy: rezerwacje sprzed formatu bundle mają tylko kayakIds.
  const kayakIds = Array.isArray(rsv?.kayakIds) ? rsv.kayakIds.map(String) : [];
  return kayakIds.map((id) => kayakMap.get(id) || `Kajak ID ${id}`);
}


function renderProfileForm({ viewEl, ctx }) {
  viewEl.innerHTML = `
    <h2>Uzupełnij dane (jednorazowo)</h2>

    <div class="card center">
      <div class="row">
        <label for="firstName">Imię</label>
        <input id="firstName" autocomplete="given-name" />
      </div>

      <div class="row">
        <label for="lastName">Nazwisko</label>
        <input id="lastName" autocomplete="family-name" />
      </div>

      <div class="row">
        <label for="nickname">Ksywa</label>
        <input id="nickname" autocomplete="nickname" />
        <div class="actions">
          <button id="checkNicknameBtn" class="ghost" type="button">Sprawdź dostępność</button>
        </div>
        <div id="nicknameStatus" class="hint hidden"></div>
      </div>

      <div class="row">
        <label for="phone">Telefon</label>
        <input id="phone" autocomplete="tel" />
        <div class="hint">Min. 8 cyfr (np. +48 600 700 800)</div>
      </div>

      <div class="row">
        <label for="dateOfBirth">Data urodzenia</label>
        <input id="dateOfBirth" type="date" max="${escapeAttr(new Date().toISOString().slice(0, 10))}" />
        <div id="dobMsg" class="err hidden" role="alert"></div>
      </div>

      <div class="checkRow">
        <input id="consentRodo" type="checkbox" />
        <label for="consentRodo">Zapoznałem(-am) się z <a href="https://morzkulc.pl/dokumenty/polityka-prywatnosci.pdf" target="_blank" rel="noopener">polityką prywatności</a> i akceptuję.</label>
      </div>

      <div class="checkRow">
        <input id="consentStatute" type="checkbox" />
        <label for="consentStatute">Akceptuję <a href="https://drive.google.com/drive/folders/1eLpLom1583AkTuq9bojFyf4vFcENeWBU?usp=drive_link" target="_blank" rel="noopener">statut i regulaminy</a>.</label>
      </div>

      <div class="checkRow">
        <input id="iAmKursant" type="checkbox" />
        <label for="iAmKursant">Jestem kursantem.</label>
      </div>

      <div class="actions">
        <button id="saveProfileBtn" class="primary">Zapisz</button>
        <span class="hint">Zapisze dane w Firestore i dopiero wtedy wczyta moduły.</span>
      </div>

      <div id="profileErr" class="err hidden"></div>
    </div>
  `;

  const errEl = document.getElementById("profileErr");
  const btn = document.getElementById("saveProfileBtn");

  const setErr = (msg) => {
    errEl.textContent = String(msg || "");
    errEl.classList.toggle("hidden", !errEl.textContent);
  };

  // Data urodzenia — komunikat od razu pod polem (te same progi i teksty co na serwerze).
  const dobInput = document.getElementById("dateOfBirth");
  const dobMsg = document.getElementById("dobMsg");
  const showDobCheck = () => {
    const v = String(dobInput.value || "").trim();
    const c = v ? checkBirthDateClient(v, ctx?.ageLimits) : { ok: true, message: "" };
    dobMsg.textContent = c.message || "";
    dobMsg.className = c.ok ? "hint" : "err";
    dobMsg.classList.toggle("hidden", !c.message);
    dobInput.setAttribute("aria-invalid", c.ok ? "false" : "true");
    return c;
  };
  dobInput.addEventListener("change", showDobCheck);
  dobInput.addEventListener("blur", showDobCheck);
  const focusDob = () => {
    dobInput.scrollIntoView({ behavior: "smooth", block: "center" });
    dobInput.focus();
  };

  const nicknameInput = document.getElementById("nickname");
  const nicknameStatusEl = document.getElementById("nicknameStatus");
  const checkNicknameBtn = document.getElementById("checkNicknameBtn");

  const setNicknameStatus = (msg, state) => {
    nicknameStatusEl.textContent = String(msg || "");
    nicknameStatusEl.classList.toggle("hidden", !msg);
    nicknameStatusEl.classList.remove("hint", "ok", "err");
    nicknameStatusEl.classList.add(state === "ok" ? "ok" : state === "err" ? "err" : "hint");
  };

  // Ksywa mogła się zmienić od ostatniego sprawdzenia — cofnij status.
  nicknameInput.addEventListener("input", () => setNicknameStatus("", null));

  checkNicknameBtn.addEventListener("click", async () => {
    const nn = String(nicknameInput.value || "").trim();
    if (!nn) {
      setNicknameStatus("Wpisz ksywę, którą chcesz sprawdzić.", "err");
      return;
    }
    if (!ctx.idToken) {
      setNicknameStatus("Brak tokenu sesji (odśwież stronę).", "err");
      return;
    }

    checkNicknameBtn.disabled = true;
    const prevLabel = checkNicknameBtn.textContent;
    checkNicknameBtn.textContent = "Sprawdzam...";
    try {
      const result = await apiGetJson({
        url: `${NICKNAME_AVAILABILITY_URL}?nickname=${encodeURIComponent(nn)}`,
        idToken: ctx.idToken
      });
      if (result?.available) {
        setNicknameStatus(`Ksywa "${nn}" jest wolna.`, "ok");
      } else {
        setNicknameStatus(`Ksywa "${nn}" jest już zajęta — wybierz inną.`, "err");
      }
    } catch (e) {
      setNicknameStatus("Nie udało się sprawdzić: " + (e?.message || "spróbuj ponownie."), "err");
    } finally {
      checkNicknameBtn.disabled = false;
      checkNicknameBtn.textContent = prevLabel;
    }
  });

  btn.addEventListener("click", async () => {
    setErr("");

    const fn = String(document.getElementById("firstName").value || "").trim();
    const ln = String(document.getElementById("lastName").value || "").trim();
    const nn = String(document.getElementById("nickname").value || "").trim();
    const ph = String(document.getElementById("phone").value || "").trim();
    const dob = String(document.getElementById("dateOfBirth").value || "").trim();
    const consentRodo = document.getElementById("consentRodo").checked === true;
    const consentStatute = document.getElementById("consentStatute").checked === true;
    const iAmKursant = document.getElementById("iAmKursant").checked === true;

    if (!fn || !ln || !ph || !dob) {
      setErr("Uzupełnij: imię, nazwisko, telefon i datę urodzenia.");
      return;
    }
    if (!isPhoneValid(ph)) {
      setErr("Telefon ma nieprawidłowy format (min. 8 cyfr).");
      return;
    }
    if (!isIsoDateYYYYMMDD(dob) || !showDobCheck().ok) {
      setErr("Popraw datę urodzenia.");
      focusDob();
      return;
    }
    if (!consentRodo || !consentStatute) {
      setErr("Musisz zaakceptować RODO oraz statut/regulaminy.");
      return;
    }

    if (!ctx.idToken) {
      setErr("Brak tokenu sesji (odśwież stronę).");
      return;
    }

    btn.disabled = true;
    btn.textContent = "Zapisuję...";

    const submitRegistration = (extra) => apiPostJson({
      url: REGISTER_URL,
      idToken: ctx.idToken,
      body: {
        firstName: fn,
        lastName: ln,
        nickname: nn,
        phone: ph,
        dateOfBirth: dob,
        consentRodo,
        consentStatute,
        iAmKursant,
        ...(extra || {})
      }
    });

    try {
      const session = await submitRegistration();

      // Dane dopasowane po imieniu i nazwisku pod innym adresem — wymagane potwierdzenie.
      if (session?.openingNameMatchPendingConfirm) {
        renderOpeningEmailConfirm({
          viewEl,
          obEmail: String(session.obEmail || ""),
          loginEmail: String(ctx?.user?.email || ""),
          onConfirm: async () => {
            const s2 = await submitRegistration({ confirmOpeningEmailUpdate: true });
            if (s2?.openingEmailCollision) return { collision: true };
            ctx.session = s2;
            location.reload();
            return { collision: false };
          },
          onSkip: () => {
            ctx.session = session;
            location.reload();
          }
        });
        return;
      }

      ctx.session = session;
      location.reload();
    } catch (e) {
      // e.code/e.fields — doczepiane przez api_client.js::buildApiError. Wcześniej ten
      // catch próbował wyłuskać JSON z tekstu komunikatu (tryParseJsonFromHttpError) —
      // martwe od czasu, gdy backend zaczął zwracać walidację jako {code,fields} BEZ
      // pola message (żaden tekst do wyłuskania nie trafiał nigdy do err.message).
      if (e?.code === "validation_failed" && e?.fields) {
        const lines = Object.entries(e.fields).map(([k, v]) => fieldErrorToPl(k, v));
        setErr("Błąd walidacji: " + lines.join("; "));
        if (e.fields.dateOfBirth) {
          showDobCheck();
          focusDob();
        }
      } else if (e?.code === "kursant_not_found") {
        setErr(
          "Twój adres e-mail nie figuruje na liście kursantów. " +
          "Jeśli to błąd, skontaktuj się z zarządem: zarzad@morzkulc.pl"
        );
      } else {
        setErr("Błąd zapisu: " + (e?.message || String(e)));
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "Zapisz";
    }
  });
}

// Krok potwierdzenia: dane bilansu znaleziono po imieniu i nazwisku, ale pod innym
// adresem e-mail. Użytkownik potwierdza, że logujący adres jest aktualny → backend
// zaktualizuje e-mail w bilansie otwarcia i wczyta dane (rola, godzinki).
function renderOpeningEmailConfirm({ viewEl, obEmail, loginEmail, onConfirm, onSkip }) {
  viewEl.innerHTML = `
    <h2>Potwierdź swój adres e-mail</h2>
    <div class="card center" style="max-width:460px;margin:24px auto;">
      <p>Znaleźliśmy Twoje dane w bilansie otwarcia na podstawie imienia i nazwiska, ale przypisane do innego adresu e-mail:</p>
      <p style="font-weight:600;margin:8px 0;">${escapeHtml(obEmail || "—")}</p>
      <p>Logujesz się jako <strong>${escapeHtml(loginEmail || "—")}</strong>.</p>
      <p>Czy to Twój aktualny adres? Po potwierdzeniu zaktualizujemy e-mail w bilansie otwarcia i wczytamy Twoje dane (rola, godzinki).</p>
      <div class="actions">
        <button id="obConfirmBtn" class="primary" type="button">Tak, to mój adres — zaktualizuj</button>
        <button id="obSkipBtn" class="ghost" type="button">Pomiń</button>
      </div>
      <div id="obConfirmErr" class="err hidden"></div>
    </div>
  `;

  const errEl = viewEl.querySelector("#obConfirmErr");
  const confirmBtn = viewEl.querySelector("#obConfirmBtn");
  const skipBtn = viewEl.querySelector("#obSkipBtn");

  const resetBtns = () => {
    confirmBtn.disabled = false;
    skipBtn.disabled = false;
    confirmBtn.textContent = "Tak, to mój adres — zaktualizuj";
  };

  confirmBtn.addEventListener("click", async () => {
    errEl.classList.add("hidden");
    confirmBtn.disabled = true;
    skipBtn.disabled = true;
    confirmBtn.textContent = "Aktualizuję...";
    try {
      const res = await onConfirm();
      if (res && res.collision) {
        errEl.textContent = "Ten adres e-mail jest już przypisany do innej osoby w bilansie otwarcia. Sprawdź poprawność lub skontaktuj się z zarządem: zarzad@morzkulc.pl";
        errEl.classList.remove("hidden");
        resetBtns();
      }
      // Sukces → onConfirm wykonuje location.reload().
    } catch (e) {
      errEl.textContent = "Nie udało się: " + String(e?.message || e);
      errEl.classList.remove("hidden");
      resetBtns();
    }
  });

  skipBtn.addEventListener("click", () => { onSkip(); });
}

function getGearRoute(ctx) {
  return getModuleRouteByType(ctx, "gear");
}

function getModuleRouteByType(ctx, moduleType) {
  const modules = Array.isArray(ctx?.modules) ? ctx.modules : [];
  const found = modules.find((m) => m?.type === moduleType) || null;

  if (!found) {
    return { moduleId: "home", routeId: "home" };
  }

  return {
    moduleId: String(found.id || "home"),
    routeId: String(found.defaultRoute || "home")
  };
}

function getHelloName(ctx) {
  const sessionNickname = String(ctx?.session?.nickname || "").trim();
  if (sessionNickname) return sessionNickname;

  const sessionFirstName = String(ctx?.session?.firstName || ctx?.session?.first_name || "").trim();
  if (sessionFirstName) return sessionFirstName;

  const userDisplayName = String(ctx?.user?.displayName || "").trim();
  if (userDisplayName) return userDisplayName;

  return "";
}

function getHoursValue(ctx) {
  const candidates = [
    ctx?.session?.hours_balance,
    ctx?.session?.hoursBalance,
    ctx?.session?.godzinki_balance,
    ctx?.session?.godzinkiBalance
  ];

  for (const value of candidates) {
    if (value === 0 || value === "0") return "0 h";
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return `${String(value).trim()} h`;
    }
  }

  return "";
}

// Formatuje datę „składki opłacone do" do DD.MM.YYYY (akceptuje YYYY-MM-DD oraz DD-MM-YYYY / DD.MM.YYYY).
function formatContribDate(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    // Koniec semestru = ostatni dzień lutego: 28.02 w roku przestępnym pokazujemy jako 29.02.
    const y = Number(m[1]);
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    if (m[2] === "02" && m[3] === "28" && leap) return `29.02.${m[1]}`;
    return `${m[3]}.${m[2]}.${m[1]}`;
  }
  m = s.match(/^(\d{2})[-.](\d{2})[-.](\d{4})$/);
  if (m) return `${m[1]}.${m[2]}.${m[3]}`;
  return s;
}

// Kandydat ma w trakcie stażu wypracować tę liczbę godzinek (suma zarobionych,
// niezależnie od bieżącego salda). Po jej osiągnięciu staż uznajemy za zaliczony.
const KANDYDAT_STAZ_TARGET_HOURS = 20;
// Minimalny okres stażu w miesiącach, liczony od miesiąca wpisowego (fallback; wartość z SETUP: staz_min_miesiecy).
const KANDYDAT_STAZ_MIN_MONTHS = 6;

function stazTargetHours(session) {
  const n = Number(session?.staz?.targetHours);
  return Number.isFinite(n) && n > 0 ? n : KANDYDAT_STAZ_TARGET_HOURS;
}

/**
 * Okres stażu: początek = miesiąc wpisowego (admin.entryFeePaidAt "YYYY-MM"),
 * koniec minimalnego okresu = początek + staz_min_miesiecy. Dokładność do miesiąca.
 * null, gdy brak daty wpisowego.
 */
export function stazPeriod(session, now = new Date()) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(session?.entryFeePaidAt || "").trim());
  if (!m) return null;
  const minN = Number(session?.staz?.minMonths);
  const minMonths = Number.isFinite(minN) && minN >= 0 ? minN : KANDYDAT_STAZ_MIN_MONTHS;
  const startIdx = Number(m[1]) * 12 + (Number(m[2]) - 1);
  const endIdx = startIdx + minMonths;
  const nowIdx = now.getFullYear() * 12 + now.getMonth();
  const label = (idx) => `${HOME_BASEN_POLISH_MONTHS[idx % 12]} ${Math.floor(idx / 12)}`;
  return { startLabel: label(startIdx), endLabel: label(endIdx), minMonths, met: nowIdx >= endIdx };
}

function stazPeriodHtml(session) {
  const p = stazPeriod(session);
  if (!p) {
    return `<div class="mentorRow"><span class="mentorRole">Początek stażu</span><span class="mentorName">brak daty wpisowego w arkuszu</span></div>`;
  }
  return `
        <div class="mentorRow"><span class="mentorRole">Początek stażu</span><span class="mentorName">${escapeHtml(p.startLabel)}</span></div>
        <div class="mentorRow"><span class="mentorRole">Minimalny okres (${p.minMonths} mies.) mija</span><span class="mentorName">${escapeHtml(p.endLabel)}${p.met ? " ✓" : ""}</span></div>`;
}

function roleKeyToLabel(roleKey, roleMappings) {
  const k = String(roleKey || "").trim();
  if (!k) return "-";
  const fromSetup = roleMappings?.[k]?.label;
  if (fromSetup) return String(fromSetup);
  // fallback — klucze techniczne istniejące przed wprowadzeniem setup.roleMappings
  if (k === "rola_zarzad") return "Zarząd";
  if (k === "rola_kr") return "KR";
  if (k === "rola_czlonek") return "Członek";
  if (k === "rola_kandydat") return "Kandydat";
  if (k === "rola_sympatyk") return "Sympatyk";
  if (k === "rola_kursant") return "Kursant";
  return k;
}

function statusKeyToLabel(statusKey, statusMappings) {
  const k = String(statusKey || "").trim();
  if (!k) return "-";
  const fromSetup = statusMappings?.[k]?.label;
  if (fromSetup) return String(fromSetup);
  // fallback — klucze techniczne istniejące przed wprowadzeniem setup.statusMappings
  if (k === "status_aktywny") return "Aktywny";
  if (k === "status_zawieszony") return "Zawieszony";
  if (k === "status_skreslony") return "Skreślony";
  return k;
}

function normalizePhoneDigits(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  const keepPlus = s.startsWith("+");
  const digits = s.replace(/[^\d]/g, "");
  return keepPlus ? (`+${digits}`) : digits;
}

function isPhoneValid(v) {
  const n = normalizePhoneDigits(v);
  const digitsCount = n.replace(/[^\d]/g, "").length;
  return digitsCount >= 8 && digitsCount <= 15;
}

function isIsoDateYYYYMMDD(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || "").trim());
}

function fieldErrorToPl(field, code) {
  const dict = {
    firstName: "Imię",
    lastName: "Nazwisko",
    nickname: "Ksywa",
    phone: "Telefon",
    dateOfBirth: "Data urodzenia",
    consentRodo: "RODO",
    consentStatute: "Statut i regulaminy"
  };
  const label = dict[field] || field;

  if (code === "required") return `${label}: wymagane`;
  if (code === "invalid_format") return `${label}: nieprawidłowy format`;
  if (code === "cannot_be_future") return `${label}: nie może być w przyszłości`;
  // too_young:16 / too_old:100 — próg z SETUP przychodzi w kodzie (registerUserHandler.ts)
  const [base, limit] = String(code || "").split(":");
  if (base === "too_young") return `${label}: członkiem klubu może zostać osoba, która ukończyła ${limit} lat — sprawdź datę`;
  if (base === "too_old") return `${label}: wskazuje wiek powyżej ${limit} lat — sprawdź rok urodzenia`;
  if (code === "must_be_true") return `${label}: musisz zaakceptować`;
  if (code === "taken") return `${label}: jest już zajęta, wybierz inną`;
  return `${label}: błąd (${code})`;
}

// Zwarty zakres dat rezerwacji: DD.MM.RR (2-cyfrowy rok) — mieści się w jednym wierszu.
function heartSvg(filled) {
  const fill = filled ? "currentColor" : "none";
  return `<svg viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;
}
