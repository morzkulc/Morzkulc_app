import { apiGetJson, apiPostJson } from "/core/api_client.js";
import { mapUserFacingApiError } from "/core/user_error_messages.js";
import { storageFetchKayakCoverUrl, storageFetchKayakGalleryUrls, storageFetchLifejacketUrl, storageFetchHelmetUrl, storageFetchHelmetFrontUrl } from "/core/firebase_client.js";
import { createReservationCalendar } from "/core/date_range_calendar.js";
import { escapeHtml, escapeAttr } from "/core/html_utils.js";
import { formatDatePL as formatDatePLFromIso, buildKayakTitle } from "/core/format_utils.js";
import { DECK_ORDER, cockpitFittingDecks, formatCockpitSize, formatSprayskirtSize, sizeKeyOf, sprayskirtAlsoFits, sprayskirtFitsCockpit } from "/core/cockpit_size.js";

const NAV_BACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`;
const NAV_HOME_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`;

const GEAR_URL = "/api/gear/kayaks";
const CREATE_BUNDLE_RESERVATION_URL = "/api/gear/reservations/create-bundle";
const UPDATE_BUNDLE_RESERVATION_ITEMS_URL = "/api/gear/reservations/update-items";
const CANCEL_RESERVATION_URL = "/api/gear/reservations/cancel";
const MY_RESERVATIONS_URL = "/api/gear/my-reservations";
const GEAR_ITEM_AVAILABILITY_URL = "/api/gear/items/availability";
const SUBMIT_DAMAGE_REPORT_URL = "/api/gear/damage-report";
const GEAR_FAVORITES_URL = "/api/gear/favorites";
const GEAR_FAVORITES_TOGGLE_URL = "/api/gear/favorites/toggle";
const KAYAK_RESERVATIONS_URL = "/api/gear/kayak-reservations";
const USER_WEIGHT_URL = "/api/user/weight";

// Lokalny placeholder dostępny zawsze z aplikacji
const PLACEHOLDER_SVG = "/assets/kayak-placeholder.png";

// Ustawia nowe zdjęcie z overlayem ładowania (kropki nad starym, wciąż widocznym
// zdjęciem — natywne zachowanie <img> samo zachowuje poprzednią klatkę, dopóki
// nowa się nie wczyta). Licznik generacji chroni przed sytuacją, w której stare
// onload/onerror odpali się już PO kolejnym swipe'ie (np. przy szybkim
// wielokrotnym przewijaniu) i błędnie schowa overlay dla aktualnie ładowanego
// zdjęcia.
function loadPhotoWithOverlay({ imgEl, overlayEl, url, bumpGen, currentGen, onError }) {
  const myGen = bumpGen();
  if (overlayEl) overlayEl.classList.remove("hidden");
  imgEl.onload = () => {
    if (currentGen() !== myGen) return;
    if (overlayEl) overlayEl.classList.add("hidden");
  };
  imgEl.onerror = () => {
    if (currentGen() !== myGen) return;
    if (overlayEl) overlayEl.classList.add("hidden");
    if (imgEl.getAttribute("src") !== PLACEHOLDER_SVG) imgEl.setAttribute("src", PLACEHOLDER_SVG);
    if (typeof onError === "function") onError();
  };
  imgEl.src = url;
}

const GEAR_TABS = [
  { id: "kayaks", label: "Kajaki" },
  { id: "sprayskirts", label: "Fartuchy" },
  { id: "paddles", label: "Wiosła" },
  { id: "lifejackets", label: "Kamizelki" },
  { id: "helmets", label: "Kaski" },
  { id: "throwbags", label: "Rzutki" },
];

// Kto może zgłosić uszkodzenie — wszyscy oprócz sympatyka/kursanta (zgodne z
// memberRoleKeys w functions/src/service/service_config.ts).
const DAMAGE_REPORTER_ROLES = ["rola_kandydat", "rola_czlonek", "rola_kr", "rola_zarzad"];

const GEAR_CATEGORY_SINGULAR = {
  kayaks: "Kajak",
  paddles: "Wiosło",
  lifejackets: "Kamizelka",
  helmets: "Kask",
  sprayskirts: "Fartuch",
  throwbags: "Rzutka",
};

export function createGearModule({ id, type, label, defaultRoute, order, enabled, access }) {
  return {
    id,
    type,
    label,
    defaultRoute,
    order,
    enabled,
    access,

    async render({ viewEl, routeId, ctx }) {
      const requestedRoute = String(routeId || "").trim() || "kayaks";

      if (requestedRoute === "club-event") {
        await renderClubEventBulkView({ viewEl, ctx, label });
        return;
      }

      if (requestedRoute === "report-damage") {
        await renderDamageReportPicker({ viewEl, ctx, id, label });
        return;
      }

      if (requestedRoute === "top-used") {
        await renderTopUsedView({ viewEl, ctx, id });
        return;
      }

      const activeTab = GEAR_TABS.find((t) => t.id === requestedRoute)?.id || "kayaks";
      const activeTabLabel = GEAR_TABS.find((t) => t.id === activeTab)?.label || "Kajaki";
      const isKayaksView = activeTab === "kayaks";
      const isPaddlesView = activeTab === "paddles";
      const isLifejacketsView = activeTab === "lifejackets";
      const isHelmetsView = activeTab === "helmets";
      const isThrowbagsView = activeTab === "throwbags";
      const isSprayskirtsView = activeTab === "sprayskirts";

      if (!ctx?.idToken) {
        viewEl.innerHTML = `
          <div class="card center">
            <h2>${escapeHtml(label)}</h2>
            <p>Brak tokenu sesji. Odśwież stronę.</p>
          </div>
        `;
        return;
      }

      // Skróty nad listą sprzętu — Panel kierownika i Zgłoś uszkodzenie są ZAWSZE
      // widoczne (żeby użytkownicy wiedzieli, że istnieją), ale renderowane z
      // atrybutem `disabled` gdy niedostępne dla bieżącego użytkownika/stanu —
      // dokładnie ten sam wzorzec co kafelek Basen na stronie głównej. Lista
      // sprzętu poniżej zostaje domyślnym widokiem, niezależnie od kafelków
      // (feedback użytkownika 07.09.2026 — kafelki to dodatek NAD listą, nie
      // osobny ekran zastępujący ją).
      const isActiveKierownik = ctx?.session?.isActiveKierownik === true;
      const gearShortcutsHtml = `
        <div class="startTileGrid gearShortcutTiles">
          <button type="button" class="startTile2 primary" data-gear-shortcut="reserve" title="Przeglądaj i rezerwuj sprzęt">
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12 C4 8 8 7 12 7 C16 7 20 8 22 12 C20 16 16 17 12 17 C8 17 4 16 2 12 Z"/><ellipse cx="12" cy="11" rx="3.5" ry="1.5"/></svg>
            <span class="startTile2Title">Wypożycz / Rezerwuj</span>
          </button>

          <button type="button" class="startTile2${isActiveKierownik ? " kierownik" : ""}" data-gear-shortcut="club-event"
            title="Zarezerwuj sprzęt na imprezę klubową (bezpłatnie, bez limitu ilości)"${isActiveKierownik ? "" : " disabled"}>
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12 C4 8 8 7 12 7 C16 7 20 8 22 12 C20 16 16 17 12 17 C8 17 4 16 2 12 Z"/><ellipse cx="12" cy="11" rx="3.5" ry="1.5"/><line x1="18" y1="4" x2="18" y2="10"/><line x1="15" y1="7" x2="21" y2="7"/></svg>
            <span class="startTile2Title">Panel kierownika</span>
            <span class="startTile2Subtitle">${isActiveKierownik ? "aktywny teraz" : "dla kierowników imprez"}</span>
          </button>

          <button type="button" class="startTile2 danger" data-gear-shortcut="report-damage" title="Zgłoś uszkodzenie sprzętu">
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            <span class="startTile2Title">Zgłoś uszkodzenie</span>
          </button>

          <button type="button" class="startTile2" data-gear-shortcut="top-used" title="Ranking najczęściej używanego sprzętu"${canSeeGearRanking(ctx) ? "" : " disabled"}>
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="20" x2="6" y2="13"/><line x1="12" y1="20" x2="12" y2="5"/><line x1="18" y1="20" x2="18" y2="10"/></svg>
            <span class="startTile2Title">Najczęściej używany</span>
            ${canSeeGearRanking(ctx) ? "" : `<span class="startTile2Subtitle">dla członków klubu</span>`}
          </button>
        </div>
      `;

      viewEl.innerHTML = `
        <div class="card wide">
          <div class="moduleHeader">
            <h2>${escapeHtml(label)} – ${escapeHtml(activeTabLabel)}</h2>
            <div class="moduleNav">
              <button type="button" class="moduleNavBtn" data-mod-back title="Wróć">${NAV_BACK_SVG}</button>
              <button type="button" class="moduleNavBtn" data-mod-home title="Strona główna">${NAV_HOME_SVG}</button>
            </div>
          </div>

          ${gearShortcutsHtml}

          <div class="gearTabs" role="tablist" aria-label="Kategorie sprzętu">
            ${GEAR_TABS.map((tab) => `
              <button
                type="button"
                class="gearTab ${tab.id === activeTab ? "active" : ""}"
                data-gear-tab="${escapeAttr(tab.id)}"
                aria-pressed="${tab.id === activeTab ? "true" : "false"}"
                title="${escapeAttr(tab.label)}"
              >
                <span class="gearTabIcon">${gearTabIcon(tab.id)}</span>
                <span class="gearTabLabel">${escapeHtml(tab.label)}</span>
              </button>
            `).join("")}
          </div>

          <div class="gearToolbar">
            <div class="gearSearchSection">
              <div class="gearSearchLabel">
                <label for="gearSearch">Szukaj</label>
                <span id="gearMeta" class="hint gearMetaInline"></span>
              </div>
              <div class="gearSearchRow">
                <input
                  id="gearSearch"
                  placeholder="${escapeAttr(
                    isKayaksView ?
                      "np. Diesel, Wave sport, niebieski, creek..." :
                      isPaddlesView ?
                        "np. TNP, symetryczne, żółty, 195..." :
                        isSprayskirtsView ?
                          "np. Big, neopren, Peak UK..." :
                          "np. Werner, L, czerwony, pool..."
                  )}"
                />
                <button id="gearReloadBtn" type="button" class="gearReloadBtn ghost" title="Odśwież" aria-label="Odśwież">${refreshIconSvg()}</button>
              </div>
            </div>

            ${isLifejacketsView ? `
              <button type="button" id="gearLifejacketInfoBtn" class="ghost gearInfoBtn" title="Jak dobrać i używać kamizelki asekuracyjnej">
                <span aria-hidden="true">ℹ️</span> Jak dobrać kamizelkę?
              </button>
            ` : isPaddlesView ? `
              <button type="button" id="gearPaddleInfoBtn" class="ghost gearInfoBtn" title="Jak wybrać i używać wiosła kajakowego">
                <span aria-hidden="true">ℹ️</span> Jak wybrać wiosło?
              </button>
            ` : isSprayskirtsView ? `
              <button type="button" id="gearSprayskirtInfoBtn" class="ghost gearInfoBtn" title="Fartuch kajakowy — budowa i bezpieczeństwo">
                <span aria-hidden="true">ℹ️</span> Jak używać fartucha?
              </button>
            ` : isThrowbagsView ? `
              <button type="button" id="gearThrowbagInfoBtn" class="ghost gearInfoBtn" title="Rzutka ratownicza — budowa i zasady użytkowania">
                <span aria-hidden="true">ℹ️</span> Jak używać rzutki?
              </button>
            ` : ""}

            ${
              isKayaksView ? `
                <div class="gearFiltersBar">
                  <label class="gearCheckPill" for="filterWorkingOnly">
                    <input id="filterWorkingOnly" type="checkbox" />
                    <span>Sprawny</span>
                  </label>

                  <label class="gearCheckPill" for="filterMyWeightOnly">
                    <input id="filterMyWeightOnly" type="checkbox" />
                    <span>W mojej wadze</span>
                  </label>

                  <label class="gearCheckPill" for="filterFavoritesOnly">
                    <input id="filterFavoritesOnly" type="checkbox" />
                    <span>Ulubione</span>
                  </label>

                  <label class="gearCheckPill" for="filterAvailableNowOnly">
                    <input id="filterAvailableNowOnly" type="checkbox" />
                    <span>Dostępny</span>
                  </label>

                  <label class="gearCheckPill" for="filterPoolOnly">
                    <input id="filterPoolOnly" type="checkbox" />
                    <span>Basen</span>
                  </label>

                  <label class="gearCheckPill" for="filterPrivateOnly">
                    <input id="filterPrivateOnly" type="checkbox" />
                    <span>Prywatny</span>
                  </label>

                  <label class="gearCheckPill" for="filterBrokenOnly">
                    <input id="filterBrokenOnly" type="checkbox" />
                    <span>Uszkodzony</span>
                  </label>

                  <div class="gearTypeFilter">
                    <label for="filterTypeSelect">Typ</label>
                    <select id="filterTypeSelect">
                      <option value="">Wszystkie typy</option>
                    </select>
                  </div>
                </div>
              ` : isPaddlesView ? `
                <div class="gearFiltersBar">
                  <label class="gearCheckPill" for="filterFavoritesOnly">
                    <input id="filterFavoritesOnly" type="checkbox" />
                    <span>Ulubione</span>
                  </label>

                  <div class="gearTypeFilter">
                    <label for="filterTypeSelect">Typ</label>
                    <select id="filterTypeSelect">
                      <option value="">Wszystkie typy</option>
                    </select>
                  </div>

                  <div class="gearTypeFilter">
                    <label for="filterPaddlePoolSelect">Basen</label>
                    <select id="filterPaddlePoolSelect">
                      <option value="">Wszystkie</option>
                      <option value="pool">Tylko basenowe</option>
                      <option value="nopool">Bez basenowych</option>
                    </select>
                  </div>
                </div>
              ` : isSprayskirtsView ? `
                <div class="gearFiltersBar">
                  <label class="gearCheckPill" for="filterFavoritesOnly">
                    <input id="filterFavoritesOnly" type="checkbox" />
                    <span>Ulubione</span>
                  </label>

                  <div class="gearTypeFilter">
                    <label for="filterDeckSelect">Deck</label>
                    <select id="filterDeckSelect">
                      <option value="">Wszystkie</option>
                    </select>
                  </div>

                  <div class="gearTypeFilter">
                    <label for="filterChimneySelect">Komin</label>
                    <select id="filterChimneySelect">
                      <option value="">Wszystkie</option>
                    </select>
                  </div>
                </div>
              ` : `
                <div class="gearFiltersBar">
                  <label class="gearCheckPill" for="filterFavoritesOnly">
                    <input id="filterFavoritesOnly" type="checkbox" />
                    <span>Ulubione</span>
                  </label>

                  <div class="gearTypeFilter">
                    <label for="filterTypeSelect">Typ</label>
                    <select id="filterTypeSelect">
                      <option value="">Wszystkie typy</option>
                    </select>
                  </div>

                  <div class="gearTypeFilter">
                    <label for="filterSizeSelect">Rozmiar</label>
                    <select id="filterSizeSelect">
                      <option value="">Wszystkie rozmiary</option>
                    </select>
                  </div>
                </div>
              `
            }

            <div id="gearErr" class="err hidden"></div>
            <div id="gearList"></div>
          </div>
        </div>

        <div id="gearImgModal" class="gearModal hidden" aria-hidden="true">
          <div class="gearModalBackdrop" data-gear-modal-close="1"></div>
          <div class="gearModalCard" role="dialog" aria-modal="true" aria-label="Zdjęcie sprzętu">
            <div class="gearModalTop">
              <div class="gearModalTitle" id="gearModalTitle">Zdjęcie</div>
              <div style="display:flex; align-items:center; gap:8px;">
                <span id="gearModalCounter" class="hint" style="font-size:13px;"></span>
                <button class="gearModalClose" type="button" data-gear-modal-close="1" aria-label="Zamknij">✕</button>
              </div>
            </div>
            <div class="gearModalBody">
              <div class="gearImgViewer">
                <button id="gearModalPrevBtn" type="button" class="gearImgNavBtn gearImgNavPrev hidden" aria-label="Poprzednie zdjęcie">&#8249;</button>
                <img id="gearModalImg" alt="Zdjęcie sprzętu" />
                <button id="gearModalNextBtn" type="button" class="gearImgNavBtn gearImgNavNext hidden" aria-label="Następne zdjęcie">&#8250;</button>
                <div id="gearModalLoading" class="gearPhotoLoading hidden" aria-hidden="true"><div class="spinner"></div></div>
              </div>
              <span class="hint" id="gearModalHint" style="text-align:center; display:block; margin-top:6px; min-height:16px;"></span>
            </div>
          </div>
        </div>

        <div id="gearBundleModal" class="gearModal hidden" aria-hidden="true">
          <div class="gearModalBackdrop" data-gear-bundle-close="1"></div>
          <div class="gearModalCard" role="dialog" aria-modal="true" aria-label="Rezerwacja sprzętu">
            <div class="gearModalTop">
              <div class="gearModalTitle" id="gearBundleTitle">Rezerwacja sprzętu</div>
              <button class="gearModalClose" type="button" data-gear-bundle-close="1" aria-label="Zamknij">✕</button>
            </div>

            <div class="gearModalBody">
              <div style="width:100%; max-width:520px;">
                <div id="bundleInfo" class="hint" style="margin-bottom:10px;">
                  Wybierz termin i zarezerwuj sprzęt.
                </div>

                <div id="bundleOk" class="ok hidden" style="margin-bottom:10px;"></div>
                <div id="bundleErr" class="err hidden" style="margin-bottom:10px;"></div>

                <div id="bundleClubEventRow" class="hidden" style="margin-bottom:10px;">
                  <label style="display:flex; align-items:center; gap:8px; font-weight:600; cursor:pointer;">
                    <input type="checkbox" id="bundleClubEventToggle" /> Rezerwuję na imprezę klubową
                  </label>
                  <select id="bundleClubEventSelect" class="hidden" style="margin-top:6px; width:100%;"></select>
                  <div class="hint" id="bundleClubEventHint" style="margin-top:4px;"></div>
                </div>

                <div id="bundleDateCalendar"></div>
                <input id="bundleStartDate" type="date" class="hidden" />
                <input id="bundleEndDate" type="date" class="hidden" />

                <div id="bundleItemsSection" style="margin-top:14px;">
                  <div style="font-weight:600; margin-bottom:6px;">Zarezerwowany sprzęt:</div>
                  <div id="bundleItemsList" style="display:flex; flex-direction:column; gap:4px;"></div>
                </div>

                <div id="bundleAddSection" style="margin-top:14px;">
                  <div style="font-weight:600; margin-bottom:6px;">Dodaj sprzęt z kategorii:</div>
                  <div id="bundleAddCatBtns" style="display:flex; flex-wrap:wrap; gap:4px; margin-bottom:8px;"></div>
                </div>

                <div id="bundleAvailabilitySection" class="hidden" style="margin-top:14px;">
                  <div style="font-weight:600; margin-bottom:6px;" id="bundleAvailabilityTitle">Dostępność w wybranym terminie:</div>
                  <div id="bundleAvailabilityList" style="display:flex; flex-wrap:wrap; gap:6px;"></div>
                </div>
              </div>
            </div>

            <div class="gearModalActions">
              <button id="bundleCreateBtn" type="button" class="primary">Zapisz rezerwację</button>
              <button type="button" class="ghost ghostCancel" data-gear-bundle-close="1">Anuluj</button>
            </div>
          </div>
        </div>

        <div id="gearWeightModal" class="gearModal hidden" aria-hidden="true">
          <div class="gearModalBackdrop" data-gear-weight-close="1"></div>
          <div class="gearModalCard" role="dialog" aria-modal="true" aria-label="Twoja waga">
            <div class="gearModalTop">
              <div class="gearModalTitle">Podaj swoją wagę</div>
              <button class="gearModalClose" type="button" data-gear-weight-close="1" aria-label="Zamknij">✕</button>
            </div>
            <div class="gearModalBody">
              <div style="width:100%; max-width:400px;">
                <p class="hint" style="margin-bottom:12px;">Potrzebujemy Twojej wagi, żeby pokazać kajaki w odpowiednim zakresie. Dane są zapisywane na Twoim koncie.</p>
                <div id="gearWeightErr" class="err hidden" style="margin-bottom:10px;"></div>
                <div class="row" style="margin:0;">
                  <label for="gearWeightInput">Waga (kg)</label>
                  <input id="gearWeightInput" type="number" min="30" max="250" placeholder="np. 75" />
                </div>
              </div>
            </div>
            <div class="gearModalActions">
              <button id="gearWeightSaveBtn" type="button" class="primary">Zapisz</button>
              <button type="button" class="ghost ghostCancel" data-gear-weight-close="1">Anuluj</button>
            </div>
          </div>
        </div>
      `;

      const tabButtons = viewEl.querySelectorAll("[data-gear-tab]");
      tabButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const tabId = String(btn.getAttribute("data-gear-tab") || "").trim();
          if (!tabId || tabId === activeTab) return;
          window.location.hash = `#${id}/${tabId}`;
        });
      });

      viewEl.querySelector("[data-mod-home]")?.addEventListener("click", () => {
        window.location.hash = "#home/home";
      });
      viewEl.querySelector("[data-mod-back]")?.addEventListener("click", () => {
        window.location.hash = "#home/home";
      });

      viewEl.querySelectorAll("[data-gear-shortcut]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const action = btn.getAttribute("data-gear-shortcut");
          if (action === "reserve") window.location.hash = `#${id}/kayaks`;
          else if (action === "club-event") window.location.hash = `#${id}/club-event`;
          else if (action === "report-damage") window.location.hash = `#${id}/report-damage`;
          else if (action === "top-used") window.location.hash = `#${id}/top-used`;
        });
      });

      const errEl = viewEl.querySelector("#gearErr");
      const listEl = viewEl.querySelector("#gearList");
      const metaEl = viewEl.querySelector("#gearMeta");
      const reloadBtn = viewEl.querySelector("#gearReloadBtn");
      const lifejacketInfoBtn = viewEl.querySelector("#gearLifejacketInfoBtn");
      const paddleInfoBtn = viewEl.querySelector("#gearPaddleInfoBtn");
      const sprayskirtInfoBtn = viewEl.querySelector("#gearSprayskirtInfoBtn");
      const throwbagInfoBtn = viewEl.querySelector("#gearThrowbagInfoBtn");
      const searchEl = viewEl.querySelector("#gearSearch");
      const filterTypeSelectEl = viewEl.querySelector("#filterTypeSelect");

      const filterWorkingOnlyEl = viewEl.querySelector("#filterWorkingOnly");
      const filterAvailableNowOnlyEl = viewEl.querySelector("#filterAvailableNowOnly");
      const filterFavoritesOnlyEl = viewEl.querySelector("#filterFavoritesOnly");
      const filterPoolOnlyEl = viewEl.querySelector("#filterPoolOnly");
      const filterPrivateOnlyEl = viewEl.querySelector("#filterPrivateOnly");
      const filterMyWeightOnlyEl = viewEl.querySelector("#filterMyWeightOnly");
      const filterBrokenOnlyEl = viewEl.querySelector("#filterBrokenOnly");

      const weightModalEl = viewEl.querySelector("#gearWeightModal");
      const weightInputEl = viewEl.querySelector("#gearWeightInput");
      const weightSaveBtnEl = viewEl.querySelector("#gearWeightSaveBtn");
      const weightErrEl = viewEl.querySelector("#gearWeightErr");
      const filterSizeSelectEl = viewEl.querySelector("#filterSizeSelect");
      const filterPaddlePoolSelectEl = viewEl.querySelector("#filterPaddlePoolSelect");
      const filterDeckSelectEl = viewEl.querySelector("#filterDeckSelect");
      const filterChimneySelectEl = viewEl.querySelector("#filterChimneySelect");

      const bundleModalEl = viewEl.querySelector("#gearBundleModal");
      const bundleTitleEl = viewEl.querySelector("#gearBundleTitle");
      const bundleInfoEl = viewEl.querySelector("#bundleInfo");
      const bundleOkEl = viewEl.querySelector("#bundleOk");
      const bundleErrEl = viewEl.querySelector("#bundleErr");
      const bundleStartDateEl = viewEl.querySelector("#bundleStartDate");
      const bundleEndDateEl = viewEl.querySelector("#bundleEndDate");
      const bundleDateCalendarEl = viewEl.querySelector("#bundleDateCalendar");
      const bundleClubEventRowEl = viewEl.querySelector("#bundleClubEventRow");
      const bundleClubEventToggleEl = viewEl.querySelector("#bundleClubEventToggle");
      const bundleClubEventSelectEl = viewEl.querySelector("#bundleClubEventSelect");
      const bundleClubEventHintEl = viewEl.querySelector("#bundleClubEventHint");
      const bundleItemsListEl = viewEl.querySelector("#bundleItemsList");
      const bundleAddCatBtnsEl = viewEl.querySelector("#bundleAddCatBtns");
      const bundleAvailabilitySectionEl = viewEl.querySelector("#bundleAvailabilitySection");
      const bundleAvailabilityTitleEl = viewEl.querySelector("#bundleAvailabilityTitle");
      const bundleAvailabilityListEl = viewEl.querySelector("#bundleAvailabilityList");
      const bundleCreateBtn = viewEl.querySelector("#bundleCreateBtn");

      // Bundle state: starter item + accumulated items to reserve
      let bundleStarterCategory = "";
      let bundleStarterItemId = "";
      // Category currently shown in the availability panel
      let bundleAvailabilityCategory = "";
      // Each entry: { itemId, category, label }
      let bundleItems = [];
      // Uchwyt do bieżącej instancji kalendarza wyboru terminu (jedna na otwarcie modala)
      let bundleCalendar = null;

      // Imprezy klubowe, których uid jest AKTUALNIE kierownikiem — może być
      // więcej niż jedna naraz (patrz registerUserHandler.ts::resolveKierownikSummary).
      // Select widoczny tylko gdy >1, żeby zachowanie przy jednej imprezie
      // było identyczne jak wcześniej (bez dodatkowego wyboru).
      const getActiveKierownikEvents = () => Array.isArray(ctx?.session?.activeKierownikEvents) ? ctx.session.activeKierownikEvents : [];
      const getSelectedClubEvent = () => {
        const events = getActiveKierownikEvents();
        if (!events.length) return null;
        if (events.length === 1) return events[0];
        const selectedId = bundleClubEventSelectEl?.value || "";
        return events.find((e) => e.id === selectedId) || events[0];
      };

      const modalEl = viewEl.querySelector("#gearImgModal");
      const modalImgEl = viewEl.querySelector("#gearModalImg");
      const modalTitleEl = viewEl.querySelector("#gearModalTitle");
      const modalHintEl = viewEl.querySelector("#gearModalHint");
      const modalCounterEl = viewEl.querySelector("#gearModalCounter");
      const modalPrevBtn = viewEl.querySelector("#gearModalPrevBtn");
      const modalNextBtn = viewEl.querySelector("#gearModalNextBtn");
      const modalLoadingEl = viewEl.querySelector("#gearModalLoading");

      let all = [];
      let favSet = new Set();
      let userWeight = null;
      // Per-card photo state for in-list swipe: Map<kayakNumber, { urls: string[], idx: number, loaded: boolean }>
      const photoState = new Map();

      const setErr = (msg) => {
        errEl.textContent = String(msg || "");
        errEl.classList.toggle("hidden", !errEl.textContent);
      };

      const setWeightErr = (msg) => {
        if (!weightErrEl) return;
        weightErrEl.textContent = String(msg || "");
        weightErrEl.classList.toggle("hidden", !weightErrEl.textContent);
      };

      const openWeightModal = () => {
        if (!weightModalEl) return;
        weightModalEl.classList.remove("hidden");
        weightModalEl.setAttribute("aria-hidden", "false");
        if (weightInputEl) weightInputEl.value = "";
        setWeightErr("");
      };

      const closeWeightModal = () => {
        if (!weightModalEl) return;
        weightModalEl.classList.add("hidden");
        weightModalEl.setAttribute("aria-hidden", "true");
      };

      const loadAndRenderReservations = async (kayakId, containerEl, category = "kayaks") => {
        containerEl.innerHTML = `<div class="gearReservNoData">Ładuję...</div>`;
        try {
          const resp = await apiGetJson({
            url: `${KAYAK_RESERVATIONS_URL}?kayakId=${encodeURIComponent(kayakId)}&category=${encodeURIComponent(category)}`,
            idToken: ctx.idToken,
          });
          const reservations = Array.isArray(resp?.reservations) ? resp.reservations : [];
          const canSeeHistory = canSeeGearRanking(ctx);
          containerEl.innerHTML = renderReservationsSimple(reservations) + (canSeeHistory ? `
            <div class="gearHistory">
              <button type="button" class="ghost gearHistoryBtn" data-gear-history="year">Historia wypożyczeń</button>
              <div class="gearHistoryContent"></div>
            </div>` : "");
          if (canSeeHistory) bindItemHistory(containerEl.querySelector(".gearHistory"), kayakId, category);
        } catch {
          containerEl.innerHTML = `<div class="gearReservNoData">Nie udało się załadować.</div>`;
        }
      };

      // Historia zakończonych wypożyczeń sztuki (rok wstecz → „cała historia”).
      const bindItemHistory = (wrapEl, itemId, category) => {
        if (!wrapEl) return;
        const contentEl = wrapEl.querySelector(".gearHistoryContent");
        wrapEl.addEventListener("click", async (ev) => {
          const btn = ev.target.closest?.("[data-gear-history]");
          if (!btn) return;
          ev.stopPropagation();
          const mode = btn.getAttribute("data-gear-history");
          btn.disabled = true;
          contentEl.innerHTML = `<div class="gearReservNoData">Ładuję...</div>`;
          try {
            const resp = await apiGetJson({
              url: `${KAYAK_RESERVATIONS_URL}?category=${encodeURIComponent(category)}&itemId=${encodeURIComponent(itemId)}&history=${encodeURIComponent(mode)}`,
              idToken: ctx.idToken,
            });
            const entries = Array.isArray(resp?.entries) ? resp.entries : [];
            wrapEl.querySelector(":scope > .gearHistoryBtn")?.remove();
            contentEl.innerHTML = renderItemHistory(entries, mode);
          } catch (e) {
            btn.disabled = false;
            contentEl.innerHTML = `<div class="gearReservNoData">${escapeHtml(e?.message || "Nie udało się załadować historii.")}</div>`;
          }
        });
      };

      // Zajęte zakresy dla kalendarza wyboru terminu w modalu bundlowym — jeden fetch
      // per otwarcie modala (starter item), niezależny od loadAndRenderReservations
      // powyżej (ta zwraca gotowy HTML, tu potrzebne są surowe zakresy dla kalendarza).
      const loadOccupiedRanges = async (category, itemId) => {
        try {
          const resp = await apiGetJson({
            url: `${KAYAK_RESERVATIONS_URL}?category=${encodeURIComponent(category)}&itemId=${encodeURIComponent(itemId)}`,
            idToken: ctx.idToken,
          });
          const reservations = Array.isArray(resp?.reservations) ? resp.reservations : [];
          return reservations.map((r) => ({
            startIso: String(r.blockStartIso || r.startDate || ""),
            endIso: String(r.blockEndIso || r.endDate || ""),
            label: r.isClubEvent ?
              (r.eventName ? `Rezerwacja „${r.eventName}”` : "Rezerwacja (impreza klubowa)") :
              String(r.userDisplayName || ""),
          })).filter((r) => r.startIso && r.endIso);
        } catch {
          return [];
        }
      };

      // ── Bundle modal helpers ────────────────────────────────────────────────

      function renderBundleCatButtons() {
        if (!bundleAddCatBtnsEl) return;
        bundleAddCatBtnsEl.innerHTML = GEAR_TABS.map((tab) => `
          <button
            type="button"
            class="gearTab${tab.id === bundleAvailabilityCategory ? " active" : ""}"
            data-bundle-cat-btn="${escapeAttr(tab.id)}"
            style="font-size:0.8em; padding:4px 10px;"
          >${escapeHtml(tab.label)}</button>
        `).join("");
      }

      function renderBundleItemsList() {
        if (!bundleItemsListEl) return;
        bundleItemsListEl.innerHTML = bundleItems.map((bi) => {
          const catLabel = GEAR_CATEGORY_SINGULAR[bi.category] || bi.category;
          return `
          <div class="bundleItemRow">
            <span class="bundleItemRowText"><strong>${escapeHtml(catLabel)}:</strong> ${escapeHtml(bi.label)}</span>
            <button
              type="button"
              class="bundleItemRemoveBtn"
              data-bundle-remove-id="${escapeAttr(bi.itemId)}"
              data-bundle-remove-cat="${escapeAttr(bi.category)}"
              aria-label="Usuń ${escapeAttr(bi.label)}"
            >✕</button>
          </div>
        `;
        }).join("") || `<span class="hint">Brak pozycji.</span>`;
      }

      const clearBundleModal = () => {
        bundleStarterCategory = "";
        bundleStarterItemId = "";
        bundleAvailabilityCategory = "";
        bundleItems = [];
        if (bundleStartDateEl) bundleStartDateEl.value = "";
        if (bundleEndDateEl) bundleEndDateEl.value = "";
        if (bundleDateCalendarEl) { bundleDateCalendarEl.innerHTML = ""; bundleDateCalendarEl.classList.remove("hidden"); }
        bundleCalendar = null;
        if (bundleClubEventToggleEl) bundleClubEventToggleEl.checked = false;
        if (bundleClubEventSelectEl) { bundleClubEventSelectEl.classList.add("hidden"); bundleClubEventSelectEl.innerHTML = ""; }
        if (bundleClubEventHintEl) bundleClubEventHintEl.textContent = "";
        if (bundleCreateBtn) bundleCreateBtn.disabled = true;
        if (bundleOkEl) { bundleOkEl.textContent = ""; bundleOkEl.classList.add("hidden"); }
        if (bundleErrEl) { bundleErrEl.textContent = ""; bundleErrEl.classList.add("hidden"); }
        if (bundleAvailabilitySectionEl) bundleAvailabilitySectionEl.classList.add("hidden");
        if (bundleAvailabilityListEl) bundleAvailabilityListEl.innerHTML = "";
        renderBundleItemsList();
        renderBundleCatButtons();
      };

      const openBundleModal = () => {
        if (!bundleModalEl) return;
        bundleModalEl.classList.remove("hidden");
        bundleModalEl.setAttribute("aria-hidden", "false");
        document.body.style.overflow = "hidden";
      };

      const closeBundleModal = () => {
        if (!bundleModalEl) return;
        bundleModalEl.classList.add("hidden");
        bundleModalEl.setAttribute("aria-hidden", "true");
        document.body.style.overflow = "";
        clearBundleModal();
      };

      const startBundleForItem = (itemId, category, label) => {
        clearBundleModal();
        bundleStarterCategory = String(category || "");
        bundleStarterItemId = String(itemId || "");
        bundleAvailabilityCategory = String(category || "");
        bundleItems = [{ itemId: String(itemId || ""), category: String(category || ""), label: String(label || itemId || "?") }];
        if (bundleTitleEl) bundleTitleEl.textContent = `Rezerwacja – ${label}`;
        if (bundleInfoEl) {
          bundleInfoEl.textContent = isSympatyk
            ? "Podgląd: możesz sprawdzić dostępność i zobaczyć jak działa kalendarz (bufory, konflikty terminów). Zapisywanie rezerwacji jest dostępne dla członków klubu."
            : "Wybierz termin w kalendarzu i zapisz rezerwację.";
        }
        renderBundleItemsList();
        renderBundleCatButtons();
        openBundleModal();

        const kierownikEvents = getActiveKierownikEvents();
        const canReserveAsClubEvent = Boolean(!isSympatyk && ctx?.session?.isActiveKierownik && kierownikEvents.length);
        if (bundleClubEventRowEl) bundleClubEventRowEl.classList.toggle("hidden", !canReserveAsClubEvent);
        if (bundleClubEventSelectEl) {
          const showSelect = canReserveAsClubEvent && kierownikEvents.length > 1;
          bundleClubEventSelectEl.classList.toggle("hidden", !showSelect);
          if (showSelect) {
            bundleClubEventSelectEl.innerHTML = kierownikEvents.map((e) => `<option value="${escapeAttr(e.id)}">${escapeHtml(e.name)} (${escapeHtml(formatDatePLFromIso(e.startDate))} – ${escapeHtml(formatDatePLFromIso(e.endDate))})</option>`).join("");
          }
        }
        if (bundleClubEventHintEl && canReserveAsClubEvent) {
          const ev = getSelectedClubEvent();
          bundleClubEventHintEl.textContent = `Termin: ${formatDatePLFromIso(ev.startDate)} – ${formatDatePLFromIso(ev.endDate)} (daty imprezy, bezpłatnie, bez limitu ilości).`;
        }

        if (bundleDateCalendarEl) {
          bundleCalendar = createReservationCalendar({
            containerEl: bundleDateCalendarEl,
            onRangeChange: (startIso, endIso) => {
              if (bundleStartDateEl) bundleStartDateEl.value = startIso || "";
              if (bundleEndDateEl) bundleEndDateEl.value = endIso || "";
              if (bundleCreateBtn) bundleCreateBtn.disabled = isSympatyk ? true : !(startIso && endIso);
            },
          });
          loadOccupiedRanges(bundleStarterCategory, bundleStarterItemId).then((ranges) => {
            bundleCalendar?.setOccupiedRanges(ranges);
          });
        }
      };

      const checkBundleAvailability = async () => {
        const startDate = String(bundleStartDateEl?.value || "").trim();
        const endDate = String(bundleEndDateEl?.value || "").trim();
        if (!startDate || !endDate) {
          if (bundleErrEl) { bundleErrEl.textContent = "Wybierz datę od i do."; bundleErrEl.classList.remove("hidden"); }
          return;
        }
        if (!bundleAvailabilityCategory) {
          if (bundleErrEl) { bundleErrEl.textContent = "Wybierz kategorię sprzętu."; bundleErrEl.classList.remove("hidden"); }
          return;
        }
        if (bundleErrEl) { bundleErrEl.textContent = ""; bundleErrEl.classList.add("hidden"); }
        if (bundleAvailabilitySectionEl) bundleAvailabilitySectionEl.classList.remove("hidden");
        const catLabel = GEAR_TABS.find((t) => t.id === bundleAvailabilityCategory)?.label || bundleAvailabilityCategory;
        if (bundleAvailabilityTitleEl) bundleAvailabilityTitleEl.textContent = `Sprawdzam dostępność (${catLabel})...`;
        if (bundleAvailabilityListEl) bundleAvailabilityListEl.innerHTML = "";

        try {
          const url = `${GEAR_ITEM_AVAILABILITY_URL}?category=${encodeURIComponent(bundleAvailabilityCategory)}&startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`;
          const resp = await apiGetJson({ url, idToken: ctx.idToken });
          const items = Array.isArray(resp?.items) ? resp.items : [];
          if (bundleAvailabilityTitleEl) bundleAvailabilityTitleEl.textContent = `Dostępność – ${escapeHtml(catLabel)} (${items.length} szt.):`;
          if (bundleAvailabilityListEl) bundleAvailabilityListEl.innerHTML = items.map((it) => {
            const available = it?.isAvailableForRange !== false;
            const alreadySelected = bundleItems.some((bi) => bi.itemId === String(it?.id || "") && bi.category === bundleAvailabilityCategory);
            const chipClass = available ? "bundleAvailChip bundleAvailChipOk" : "bundleAvailChip bundleAvailChipTaken";
            const label = (bundleAvailabilityCategory === "kayaks" ? buildKayakTitle(it) : buildGenericGearTitle(it)) || String(it?.number || it?.id || "?");
            if (!available) {
              return `<div class="${chipClass}">${escapeHtml(label)} – zajęty</div>`;
            }
            if (alreadySelected) {
              return `<div class="${chipClass} bundleAvailChipSelected">${escapeHtml(label)} – dodany</div>`;
            }
            return `<button
              type="button"
              class="${chipClass}"
              data-bundle-avail-add-id="${escapeAttr(String(it?.id || ""))}"
              data-bundle-avail-add-cat="${escapeAttr(bundleAvailabilityCategory)}"
              data-bundle-avail-add-label="${escapeAttr(label)}"
            >${escapeHtml(label)} – dostępny ✓</button>`;
          }).join("") || `<span class="hint">Brak wyników.</span>`;
        } catch (e) {
          if (bundleAvailabilityTitleEl) bundleAvailabilityTitleEl.textContent = "Błąd sprawdzania dostępności.";
          if (bundleAvailabilityListEl) bundleAvailabilityListEl.innerHTML = `<span class="err">${escapeHtml(mapUserFacingApiError(e, "Nie udało się sprawdzić dostępności."))}</span>`;
        }
      };

      const submitBundleReservation = async () => {
        if (bundleOkEl) { bundleOkEl.textContent = ""; bundleOkEl.classList.add("hidden"); }
        if (bundleErrEl) { bundleErrEl.textContent = ""; bundleErrEl.classList.add("hidden"); }

        const startDate = String(bundleStartDateEl?.value || "").trim();
        const endDate = String(bundleEndDateEl?.value || "").trim();

        if (!startDate || !endDate) {
          if (bundleErrEl) { bundleErrEl.textContent = "Wybierz datę od i do."; bundleErrEl.classList.remove("hidden"); }
          return;
        }

        if (!bundleItems.length) {
          if (bundleErrEl) { bundleErrEl.textContent = "Brak pozycji do zarezerwowania."; bundleErrEl.classList.remove("hidden"); }
          return;
        }

        if (bundleCreateBtn) bundleCreateBtn.disabled = true;

        try {
          const resp = await apiPostJson({
            url: CREATE_BUNDLE_RESERVATION_URL,
            idToken: ctx.idToken,
            body: {
              startDate,
              endDate,
              items: bundleItems.map(({ itemId, category }) => ({ itemId, category })),
              starterCategory: bundleStarterCategory,
              starterItemId: bundleStarterItemId,
              asClubEvent: !!bundleClubEventToggleEl?.checked,
              eventId: bundleClubEventToggleEl?.checked ? (getSelectedClubEvent()?.id || undefined) : undefined,
            }
          });

          if (bundleOkEl) {
            bundleOkEl.textContent = resp?.eventId
              ? "Rezerwacja zapisana. Zarezerwowano na imprezę klubową (bezpłatnie)."
              : resp?.waived
                ? "Rezerwacja zapisana. Wypożyczenie bezpłatne (szkoleniówka)."
                : `Rezerwacja zapisana.${resp?.costHours ? ` Godzinki: ${resp.costHours}` : ""}`;
            bundleOkEl.classList.remove("hidden");
          }

          // Refresh the current tab
          await loadGear(activeTab);

          window.setTimeout(() => closeBundleModal(), 800);
        } catch (e) {
          if (bundleErrEl) {
            bundleErrEl.textContent = mapUserFacingApiError(e, "Nie udało się zapisać rezerwacji.");
            bundleErrEl.classList.remove("hidden");
          }
        } finally {
          if (bundleCreateBtn) bundleCreateBtn.disabled = false;
        }
      };

      bundleModalEl?.addEventListener("click", async (ev) => {
        const t = ev.target;
        if (!t) return;

        if (t.getAttribute && t.getAttribute("data-gear-bundle-close") === "1") {
          closeBundleModal();
          return;
        }

        const removeBtn = t.closest && t.closest("[data-bundle-remove-id]");
        if (removeBtn) {
          const removeId = String(removeBtn.getAttribute("data-bundle-remove-id") || "");
          const removeCat = String(removeBtn.getAttribute("data-bundle-remove-cat") || "");
          bundleItems = bundleItems.filter((bi) => !(bi.itemId === removeId && bi.category === removeCat));
          renderBundleItemsList();
          return;
        }

        const catBtn = t.closest && t.closest("[data-bundle-cat-btn]");
        if (catBtn) {
          const newCat = String(catBtn.getAttribute("data-bundle-cat-btn") || "");
          if (newCat && newCat !== bundleAvailabilityCategory) {
            bundleAvailabilityCategory = newCat;
            renderBundleCatButtons();
          }
          const startDate = String(bundleStartDateEl?.value || "").trim();
          const endDate = String(bundleEndDateEl?.value || "").trim();
          if (startDate && endDate) {
            await checkBundleAvailability();
          } else {
            if (bundleAvailabilitySectionEl) bundleAvailabilitySectionEl.classList.add("hidden");
            if (bundleAvailabilityListEl) bundleAvailabilityListEl.innerHTML = "";
          }
          return;
        }

        const addBtn = t.closest && t.closest("[data-bundle-avail-add-id]");
        if (addBtn) {
          const addId = String(addBtn.getAttribute("data-bundle-avail-add-id") || "");
          const addCat = String(addBtn.getAttribute("data-bundle-avail-add-cat") || "");
          const addLabel = String(addBtn.getAttribute("data-bundle-avail-add-label") || addId);
          if (!bundleItems.some((bi) => bi.itemId === addId && bi.category === addCat)) {
            bundleItems.push({ itemId: addId, category: addCat, label: addLabel });
            renderBundleItemsList();
            // Re-render availability to mark this item as added
            if (bundleAvailabilityListEl) {
              bundleAvailabilityListEl.querySelectorAll(`[data-bundle-avail-add-id="${CSS.escape(addId)}"]`).forEach((btn) => {
                btn.className = "bundleAvailChip bundleAvailChipOk bundleAvailChipSelected";
                btn.textContent = `${addLabel} – dodany`;
                btn.removeAttribute("data-bundle-avail-add-id");
              });
            }
          }
          return;
        }
      });

      bundleCreateBtn?.addEventListener("click", async () => {
        await submitBundleReservation();
      });

      const applyClubEventDates = () => {
        const ev = getSelectedClubEvent();
        if (!ev) return;
        bundleCalendar?.reset();
        if (bundleDateCalendarEl) bundleDateCalendarEl.classList.add("hidden");
        if (bundleStartDateEl) bundleStartDateEl.value = ev.startDate || "";
        if (bundleEndDateEl) bundleEndDateEl.value = ev.endDate || "";
        if (bundleClubEventHintEl) {
          bundleClubEventHintEl.textContent = `Termin: ${formatDatePLFromIso(ev.startDate)} – ${formatDatePLFromIso(ev.endDate)} (daty imprezy, bezpłatnie, bez limitu ilości).`;
        }
        if (bundleCreateBtn) bundleCreateBtn.disabled = bundleItems.length === 0;
      };

      bundleClubEventToggleEl?.addEventListener("change", () => {
        const checked = bundleClubEventToggleEl.checked;
        if (checked && getSelectedClubEvent()) {
          // Termin ustalony przez serwer (daty imprezy) — kalendarz wyboru nie ma
          // tu zastosowania, chowamy go i wypełniamy ukryte pola bezpośrednio.
          applyClubEventDates();
        } else {
          if (bundleDateCalendarEl) bundleDateCalendarEl.classList.remove("hidden");
          bundleCalendar?.reset();
        }
      });

      bundleClubEventSelectEl?.addEventListener("change", () => {
        if (bundleClubEventToggleEl?.checked) applyClubEventDates();
      });

      const populateTypeFilter = (items) => {
        if (!filterTypeSelectEl) return;

        const currentValue = String(filterTypeSelectEl.value || "");
        const types = Array.from(
          new Set(
            items
              .map((item) => normalizeTypeValue(item?.type))
              .filter(Boolean)
          )
        ).sort((a, b) => a.localeCompare(b, "pl"));

        filterTypeSelectEl.innerHTML = `
          <option value="">Wszystkie typy</option>
          ${types.map((type) => `<option value="${escapeAttr(type)}">${escapeHtml(type)}</option>`).join("")}
        `;

        if (types.includes(currentValue)) {
          filterTypeSelectEl.value = currentValue;
        }
      };

      // Fartuchy: opcje Deck (Freestyle–Huge) i Komin (XS–XL, regulowany) tylko z wartości
      // obecnych na liście, w stałej kolejności rozmiarów (nie alfabetycznie).
      const populateSprayskirtFilters = (items) => {
        const fill = (el, keys, order, labelFor) => {
          if (!el) return;
          const currentValue = String(el.value || "");
          const present = order.filter((k) => keys.has(k));
          el.innerHTML = `
            <option value="">Wszystkie</option>
            ${present.map((k) => `<option value="${escapeAttr(k)}">${escapeHtml(labelFor(k))}</option>`).join("")}
          `;
          if (present.includes(currentValue)) el.value = currentValue;
        };
        fill(
          filterDeckSelectEl,
          new Set(items.map(sprayskirtDeckKey)),
          [...SPRAYSKIRT_DECK_ORDER, SPRAYSKIRT_NO_DECK],
          (k) => (k === SPRAYSKIRT_NO_DECK ? "regulowany / bez wymiaru" : k)
        );
        fill(
          filterChimneySelectEl,
          new Set(items.map((it) => sprayskirtChimneyKey(it) || SPRAYSKIRT_NO_CHIMNEY)),
          [...SPRAYSKIRT_CHIMNEY_ORDER, SPRAYSKIRT_NO_CHIMNEY],
          (k) => (k === SPRAYSKIRT_NO_CHIMNEY ? "brak danych" : k)
        );
      };

      const populateSizeFilter = (items) => {
        if (!filterSizeSelectEl) return;

        const currentValue = String(filterSizeSelectEl.value || "");
        const sizes = Array.from(
          new Set(
            items
              .map((item) => normalizeSimpleValue(item?.size))
              .filter(Boolean)
          )
        ).sort((a, b) => a.localeCompare(b, "pl"));

        filterSizeSelectEl.innerHTML = `
          <option value="">Wszystkie rozmiary</option>
          ${sizes.map((size) => `<option value="${escapeAttr(size)}">${escapeHtml(size)}</option>`).join("")}
        `;

        if (sizes.includes(currentValue)) {
          filterSizeSelectEl.value = currentValue;
        }
      };

      const isKursant = ctx?.kursPreviewMode || ctx?.session?.role_key === "rola_kursant";
      const isSympatyk = ctx?.session?.role_key === "rola_sympatyk";
      // Sympatyk może otworzyć kalendarz i zobaczyć całą funkcjonalność (dostępność,
      // bufory, konflikty) — zapisanie rezerwacji zostaje zablokowane dopiero w modalu
      // (patrz startBundleForItem), nie na poziomie samego przycisku "Rezerwuj".
      // Kursant nadal tylko w oknie szkoleniówki.
      const canUserReserve = isKursant ? ctx?.kursWypozycza === true : true;

      const render = (items) => {
        if (!items.length) {
          listEl.innerHTML = `<div class="hint">Brak wyników.</div>`;
          metaEl.textContent = `Widoczne: 0 / ${all.length}`;
          return;
        }

        const cards = isKayaksView
          ? items.map((k) => renderKayakCard(k, favSet.has(String(k?.id || "")), canUserReserve)).join("")
          : isPaddlesView
            ? items.map((item) => renderPaddleCard(item, favSet.has(String(item?.id || "")), canUserReserve)).join("")
            : isLifejacketsView
              ? items.map((item) => renderLifejacketCard(item, favSet.has(String(item?.id || "")), canUserReserve)).join("")
              : isHelmetsView
                ? items.map((item) => renderHelmetCard(item, favSet.has(String(item?.id || "")), canUserReserve)).join("")
                : items.map((item) => renderGenericGearCard(item, favSet.has(String(item?.id || "")), canUserReserve)).join("");

        const presentTerrainKeys = [...new Set(items.flatMap((it) => it?.terrainCategories || []))];

        listEl.innerHTML = `
          ${isSprayskirtsView ? sprayskirtLegendHtml() : isKayaksView ? kayakDeckLegendHtml() : presentTerrainKeys.length ? terrainCategoryLegendHtml(presentTerrainKeys) : ""}
          <div class="gearGrid">
            ${cards}
          </div>
        `;

        metaEl.textContent = `Widoczne: ${items.length} / ${all.length}`;

        if (isKayaksView) {
          listEl.querySelectorAll("img[data-cover-number]").forEach((imgEl) => {
            const num = String(imgEl.getAttribute("data-cover-number") || "");
            if (!num) return;
            // photoState przeżywa przebudowę siatki (jest w zasięgu modułu, nie DOM-u),
            // więc znany już adres wstawiamy OD RAZU, synchronicznie. Bez tego każda
            // przebudowa — a szukajka przebudowuje siatkę przy wpisywaniu — pokazywała
            // najpierw placeholder i podmieniała go dopiero po rozwiązaniu obietnicy,
            // co dawało efekt migotania zdjęć. Żądanie i tak nie leci (cache w
            // firebase_client.js), ale to nie wystarcza, żeby uniknąć mignięcia.
            const known = photoState.get(num);
            if (known && known.urls.length) {
              imgEl.src = known.urls[known.idx] || known.urls[0];
              imgEl.classList.add("gearCoverLoaded");
              const knownBtn = imgEl.closest("[data-gear-kayak-cover]");
              if (knownBtn) knownBtn.setAttribute("data-loaded-cover-url", known.urls[0]);
              const knownCounter = knownBtn && knownBtn.querySelector(".gearImgCounter");
              if (knownCounter && known.urls.length > 1) {
                knownCounter.textContent = `${known.idx + 1}/${known.urls.length}`;
                knownCounter.hidden = false;
              }
              return;
            }
            storageFetchKayakCoverUrl(num)
              .then((url) => {
                if (!url) return;
                // Track photo state for in-list swipe
                if (!photoState.has(num)) {
                  photoState.set(num, { urls: [url], idx: 0, loaded: false, gen: 0 });
                } else {
                  const s = photoState.get(num);
                  if (!s.urls.includes(url)) s.urls[0] = url;
                }
                // Restore last-viewed photo index if list was re-rendered mid-swipe
                const s = photoState.get(num);
                const displayUrl = s.urls[s.idx] || url;
                imgEl.src = displayUrl;
                imgEl.classList.add("gearCoverLoaded");
                const btn = imgEl.closest("[data-gear-kayak-cover]");
                if (btn) btn.setAttribute("data-loaded-cover-url", url);
                // Show counter if already has multiple photos
                const counter = btn && btn.querySelector(".gearImgCounter");
                if (counter && s.urls.length > 1) {
                  counter.textContent = `${s.idx + 1}/${s.urls.length}`;
                  counter.hidden = false;
                }
              })
              .catch((err) => console.error("[Storage] cover load failed for", num, err));
          });
        }

        if (isLifejacketsView) {
          listEl.querySelectorAll("img[data-lifejacket-number]").forEach((imgEl) => {
            const num = String(imgEl.getAttribute("data-lifejacket-number") || "");
            if (!num) return;
            storageFetchLifejacketUrl(num)
              .then((url) => {
                if (!url) return;
                imgEl.src = url;
                imgEl.classList.add("gearCoverLoaded");
                const btn = imgEl.closest("[data-gear-lifejacket-cover]");
                if (btn) btn.setAttribute("data-loaded-cover-url", url);
              })
              .catch(() => {});
          });
        }

        if (isHelmetsView) {
          listEl.querySelectorAll("img[data-helmet-number]").forEach((imgEl) => {
            const num = String(imgEl.getAttribute("data-helmet-number") || "");
            if (!num) return;
            Promise.all([
              storageFetchHelmetUrl(num),
              storageFetchHelmetFrontUrl(num),
            ]).then(([bokUrl, frontUrl]) => {
              if (!bokUrl) return;
              imgEl.src = bokUrl;
              imgEl.classList.add("gearCoverLoaded");
              const btn = imgEl.closest("[data-gear-helmet-cover]");
              if (btn) {
                btn.setAttribute("data-loaded-cover-url", bokUrl);
                if (frontUrl) btn.setAttribute("data-loaded-front-url", frontUrl);
              }
            }).catch(() => {});
          });
        }
      };

      const applyFilter = () => {
        const q = String(searchEl.value || "").trim().toLowerCase();
        const selectedType = normalizeTypeValue(filterTypeSelectEl?.value || "");
        const favoritesOnly = filterFavoritesOnlyEl?.checked === true;

        const filtered = all.filter((item) => {
          if (favoritesOnly && !favSet.has(String(item?.id || ""))) return false;

          if (selectedType) {
            const itemType = normalizeTypeValue(item?.type);
            if (itemType !== selectedType) return false;
          }

          if (isKayaksView) {
            const workingOnly = filterWorkingOnlyEl?.checked === true;
            const availableNowOnly = filterAvailableNowOnlyEl?.checked === true;
            const poolOnly = filterPoolOnlyEl?.checked === true;
            const privateOnly = filterPrivateOnlyEl?.checked === true;
            const myWeightOnly = filterMyWeightOnlyEl?.checked === true;
            const brokenOnly = filterBrokenOnlyEl?.checked === true;

            if (workingOnly && !isWorking(item)) return false;
            if (availableNowOnly && item?.isReservedNow === true) return false;
            if (brokenOnly && isWorking(item)) return false;
            if (poolOnly) {
              const storageVal = String(item?.storage || item?.storedAt || "").trim().toLowerCase();
              if (storageVal !== "basen") return false;
            }
            if (privateOnly && !toBool(item?.isPrivate)) return false;
            if (myWeightOnly) {
              if (userWeight === null) return false;
              const maxW = parseWeightRangeMax(item?.weightRange);
              if (maxW === null) return false;
              if (maxW - userWeight < 5) return false;
            }
          } else if (isPaddlesView) {
            const poolFilter = filterPaddlePoolSelectEl?.value || "";
            if (poolFilter) {
              const isPool = toBool(item?.meta?.isPoolAllowed);
              if (poolFilter === "pool" && !isPool) return false;
              if (poolFilter === "nopool" && isPool) return false;
            }
          } else if (isSprayskirtsView) {
            const deck = String(filterDeckSelectEl?.value || "");
            // Filtr "Key" pokazuje też fartuchy, które pasują na Key (sprayskirtAlsoFits).
            const itemDeck = sprayskirtDeckKey(item);
            if (deck && itemDeck !== deck && !sprayskirtAlsoFits(item?.size).includes(deck)) return false;
            const chimney = String(filterChimneySelectEl?.value || "");
            if (chimney && (sprayskirtChimneyKey(item) || SPRAYSKIRT_NO_CHIMNEY) !== chimney) return false;
          } else {
            const selectedSize = normalizeSimpleValue(filterSizeSelectEl?.value || "");
            if (selectedSize) {
              const itemSize = normalizeSimpleValue(item?.size);
              if (itemSize !== selectedSize) return false;
            }
          }

          if (!q) return true;

          const hay = isKayaksView
            ? [
              item?.number,
              item?.brand,
              item?.model,
              item?.type,
              item?.color,
              item?.status,
              item?.reservedNowLabel,
              item?.liters,
              item?.weightRange,
              item?.storage,
              item?.notes,
              item?.owner,
              item?.deck,
              item?.cockpit,
              item?.cockpit ? formatCockpitSize(item.cockpit) : "",
              item?.material
            ]
            : isPaddlesView
              ? [
                item?.number,
                item?.brand,
                item?.model,
                item?.type,
                item?.color,
                item?.status,
                item?.notes,
                item?.lengthCm,
                item?.featherAngle,
              ]
              : [
                item?.number,
                item?.brand,
                item?.model,
                item?.type,
                item?.color,
                item?.size,
                item?.status,
                item?.notes,
                item?.gearCategory,
                item?.gearCategoryDisplay,
                item?.meta?.lengthCm,
                item?.meta?.featherAngle,
                item?.meta?.buoyancy,
                item?.meta?.material,
                item?.meta?.tunnelSize,
                sprayskirtSizeLabel(item)
              ];

          const haystack = hay
            .map((x) => String(x || "").toLowerCase())
            .join(" ");

          return haystack.includes(q);
        });

        render(isSprayskirtsView ? sortSprayskirts(filtered) : filtered);
      };

      const loadFavorites = async (category) => {
        try {
          const resp = await apiGetJson({
            url: `${GEAR_FAVORITES_URL}?category=${encodeURIComponent(category)}`,
            idToken: ctx.idToken,
          });
          favSet = new Set(Array.isArray(resp?.favoriteIds) ? resp.favoriteIds : []);
        } catch {
          favSet = new Set();
        }
      };

      // Fartuchy do wiersza "Pasujące fartuchy" w szczegółach kajaka. Błąd nie blokuje
      // listy kajaków — wiersz po prostu się nie pokaże.
      const loadFitSprayskirts = async () => {
        try {
          const resp = await apiGetJson({ url: `${GEAR_URL}?category=sprayskirts`, idToken: ctx.idToken });
          fitSprayskirts = Array.isArray(resp?.items) ? resp.items : [];
        } catch {
          fitSprayskirts = [];
        }
      };

      const loadGear = async (category) => {
        setErr("");
        listEl.innerHTML = `<div class="hint">Ładuję...</div>`;
        metaEl.textContent = "";

        try {
          const url = `${GEAR_URL}?category=${encodeURIComponent(category)}`;
          const [resp] = await Promise.all([
            apiGetJson({ url, idToken: ctx.idToken }),
            loadFavorites(category),
            category === "kayaks" ? loadFitSprayskirts() : null,
          ]);

          if (category === "kayaks") {
            all = Array.isArray(resp?.kayaks) ? resp.kayaks : [];
          } else {
            all = Array.isArray(resp?.items) ? resp.items : [];
          }

          populateTypeFilter(all);
          populateSizeFilter(all);
          if (isSprayskirtsView) populateSprayskirtFilters(all);
          applyFilter();
        } catch (e) {
          setErr(
            mapUserFacingApiError(
              e,
              category === "kayaks" ? "Nie udało się pobrać kajaków." : "Nie udało się pobrać sprzętu."
            )
          );
          listEl.innerHTML = "";
          metaEl.textContent = "";
        }
      };

      let allPhotoUrls = [];
      let currentPhotoIdx = 0;
      let currentTitle = "";
      let modalPhotoGen = 0;

      function showPhotoAtIdx(idx) {
        if (!allPhotoUrls.length) return;
        currentPhotoIdx = Math.max(0, Math.min(idx, allPhotoUrls.length - 1));
        loadPhotoWithOverlay({
          imgEl: modalImgEl,
          overlayEl: modalLoadingEl,
          url: allPhotoUrls[currentPhotoIdx],
          bumpGen: () => ++modalPhotoGen,
          currentGen: () => modalPhotoGen,
          onError: () => { modalHintEl.textContent = "Brak zdjęcia."; },
        });
        modalHintEl.textContent = "";
        if (allPhotoUrls.length > 1) {
          modalCounterEl.textContent = `${currentPhotoIdx + 1} / ${allPhotoUrls.length}`;
          modalPrevBtn.disabled = currentPhotoIdx === 0;
          modalNextBtn.disabled = currentPhotoIdx === allPhotoUrls.length - 1;
          modalPrevBtn.classList.remove("hidden");
          modalNextBtn.classList.remove("hidden");
        } else {
          modalCounterEl.textContent = "";
          modalPrevBtn.classList.add("hidden");
          modalNextBtn.classList.add("hidden");
        }
      }

      modalImgEl.onerror = () => {
        const currentSrc = String(modalImgEl.getAttribute("src") || "");
        if (currentSrc !== PLACEHOLDER_SVG) {
          modalImgEl.setAttribute("src", PLACEHOLDER_SVG);
        }
        modalHintEl.textContent = "Brak zdjęcia.";
      };

      function openModal({ title, topUrl, sideUrl, prefer }) {
        currentTitle = String(title || "Zdjęcie");
        allPhotoUrls = [topUrl, sideUrl].filter(Boolean);
        currentPhotoIdx = 0;

        modalTitleEl.textContent = currentTitle;
        modalHintEl.textContent = "";
        modalCounterEl.textContent = "";

        if (!allPhotoUrls.length) {
          modalImgEl.setAttribute("src", PLACEHOLDER_SVG);
          modalHintEl.textContent = "Brak zdjęcia.";
          modalPrevBtn.classList.add("hidden");
          modalNextBtn.classList.add("hidden");
        } else {
          let startIdx = 0;
          if (prefer === "side" && sideUrl) {
            const idx = allPhotoUrls.indexOf(sideUrl);
            if (idx >= 0) startIdx = idx;
          }
          showPhotoAtIdx(startIdx);
        }

        modalEl.classList.remove("hidden");
        modalEl.setAttribute("aria-hidden", "false");
        document.body.style.overflow = "hidden";
      }

      async function openKayakPhotoModal({ number, title, preloadedUrl }) {
        const kayakNumber = String(number || "");
        currentTitle = String(title || "Zdjęcia");
        allPhotoUrls = preloadedUrl ? [preloadedUrl] : [];
        currentPhotoIdx = 0;

        modalTitleEl.textContent = currentTitle;
        modalHintEl.textContent = preloadedUrl ? "" : "Ładuję...";
        modalCounterEl.textContent = "";
        modalPrevBtn.classList.add("hidden");
        modalNextBtn.classList.add("hidden");

        if (preloadedUrl) {
          modalImgEl.setAttribute("src", preloadedUrl);
        } else {
          modalImgEl.removeAttribute("src");
        }

        modalEl.classList.remove("hidden");
        modalEl.setAttribute("aria-hidden", "false");
        document.body.style.overflow = "hidden";

        // Ładuj cover + galerię równocześnie
        try {
          const [coverUrl, galleryUrls] = await Promise.all([
            preloadedUrl ? Promise.resolve(preloadedUrl) : storageFetchKayakCoverUrl(kayakNumber),
            storageFetchKayakGalleryUrls(kayakNumber),
          ]);

          const seen = new Set();
          const urls = [];
          if (coverUrl) { urls.push(coverUrl); seen.add(coverUrl); }
          for (const u of galleryUrls) {
            if (!seen.has(u)) { urls.push(u); seen.add(u); }
          }

          if (!urls.length) {
            modalImgEl.setAttribute("src", PLACEHOLDER_SVG);
            modalHintEl.textContent = "Brak zdjęć.";
            return;
          }

          allPhotoUrls = urls;
          showPhotoAtIdx(0);
        } catch (err) {
          console.error("[Storage] błąd ładowania zdjęć dla kajaka nr", kayakNumber, err);
          if (!preloadedUrl) {
            modalImgEl.setAttribute("src", PLACEHOLDER_SVG);
            modalHintEl.textContent = "Nie udało się załadować zdjęć.";
          }
        }
      }

      function closeModal() {
        modalEl.classList.add("hidden");
        modalEl.setAttribute("aria-hidden", "true");
        document.body.style.overflow = "";
        modalImgEl.removeAttribute("src");
        allPhotoUrls = [];
        currentPhotoIdx = 0;
        currentTitle = "";
        modalHintEl.textContent = "";
        modalCounterEl.textContent = "";
        modalPrevBtn.classList.add("hidden");
        modalNextBtn.classList.add("hidden");
      }

      modalEl.addEventListener("click", (ev) => {
        const t = ev.target;
        if (t && t.getAttribute && t.getAttribute("data-gear-modal-close") === "1") {
          closeModal();
        }
      });

      // AbortController: listener jest automatycznie usuwany gdy viewEl dostaje nową treść
      // (MutationObserver na firstChild) — zapobiega akumulacji listenerów przy nawigacji
      const keyAbort = new AbortController();
      // Obserwator jest jednorazowy z założenia (ma tylko przerwać listenery przy
      // wyjściu z modułu), ale nigdy się nie rozłączał — przy sesji trwającej do
      // 24 h obserwatory kumulowały się z każdym wejściem w moduł.
      const keyObserver = new MutationObserver(() => {
        keyAbort.abort();
        keyObserver.disconnect();
      });
      keyObserver.observe(viewEl, { childList: true });
      window.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && !modalEl.classList.contains("hidden")) closeModal();
        if (ev.key === "Escape" && bundleModalEl && !bundleModalEl.classList.contains("hidden")) closeBundleModal();
        if (!modalEl.classList.contains("hidden")) {
          if (ev.key === "ArrowLeft") { showPhotoAtIdx(currentPhotoIdx - 1); ev.preventDefault(); }
          if (ev.key === "ArrowRight") { showPhotoAtIdx(currentPhotoIdx + 1); ev.preventDefault(); }
        }
      }, { signal: keyAbort.signal });

      modalPrevBtn.addEventListener("click", () => showPhotoAtIdx(currentPhotoIdx - 1));
      modalNextBtn.addEventListener("click", () => showPhotoAtIdx(currentPhotoIdx + 1));

      let _touchStartX = 0;
      modalEl.addEventListener("touchstart", (ev) => {
        _touchStartX = ev.touches[0].clientX;
      }, { passive: true });
      modalEl.addEventListener("touchend", (ev) => {
        const dx = ev.changedTouches[0].clientX - _touchStartX;
        if (Math.abs(dx) > 40) {
          if (dx < 0) showPhotoAtIdx(currentPhotoIdx + 1);
          else showPhotoAtIdx(currentPhotoIdx - 1);
        }
      }, { passive: true });

      // ── In-list photo swipe (horizontal swipe on card photo = cycle photos) ───
      let _listSwipeStartX = 0;
      let _listSwipeStartY = 0;
      let _listSwipeBtn = null;

      listEl.addEventListener("touchstart", (ev) => {
        if (ev.touches.length !== 1) return;
        _listSwipeStartX = ev.touches[0].clientX;
        _listSwipeStartY = ev.touches[0].clientY;
        _listSwipeBtn = ev.target.closest ? ev.target.closest("[data-gear-kayak-cover]") : null;
      }, { passive: true });

      listEl.addEventListener("touchend", async (ev) => {
        const btn = _listSwipeBtn;
        _listSwipeBtn = null;
        if (!btn) return;

        const dx = ev.changedTouches[0].clientX - _listSwipeStartX;
        const dy = ev.changedTouches[0].clientY - _listSwipeStartY;
        const isHorizontal = Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.5;
        if (!isHorizontal) return; // treat as tap → click handler opens modal

        ev.preventDefault(); // prevent the click that would open the modal

        const number = String(btn.getAttribute("data-gear-kayak-cover") || "");
        if (!number) return;

        let state = photoState.get(number);
        if (!state) return;

        // Lazy-load gallery on first swipe
        if (!state.loaded) {
          state.loaded = true;
          try {
            const galleryUrls = await storageFetchKayakGalleryUrls(number);
            const seen = new Set(state.urls);
            for (const u of galleryUrls) {
              if (!seen.has(u)) { state.urls.push(u); seen.add(u); }
            }
          } catch { /* ignore — use cover only */ }
        }

        if (state.urls.length <= 1) return; // only one photo, nothing to cycle

        state.idx = ((state.idx + (dx < 0 ? 1 : -1)) + state.urls.length) % state.urls.length;
        btn.setAttribute("data-loaded-cover-url", state.urls[state.idx]);

        const imgEl = btn.querySelector("img");
        if (imgEl) {
          imgEl.classList.add("gearCoverLoaded");
          loadPhotoWithOverlay({
            imgEl,
            overlayEl: btn.querySelector(".gearPhotoLoading"),
            url: state.urls[state.idx],
            bumpGen: () => ++state.gen,
            currentGen: () => state.gen,
          });
        }
        const counter = btn.querySelector(".gearImgCounter");
        if (counter) {
          counter.textContent = `${state.idx + 1}/${state.urls.length}`;
          counter.hidden = false;
        }
      }, { passive: false });

      listEl.addEventListener("click", async (ev) => {
        const el = ev.target;
        if (!el || !el.closest) return;

        const favBtn = el.closest("[data-gear-fav]");
        if (favBtn) {
          const itemId = String(favBtn.getAttribute("data-gear-fav") || "");
          if (!itemId) return;

          // Optimistic toggle
          const wasActive = favBtn.classList.contains("active");
          const nowFav = !wasActive;
          favBtn.classList.toggle("active", nowFav);
          favBtn.innerHTML = heartSvg(nowFav);
          favBtn.setAttribute("aria-label", nowFav ? "Usuń z ulubionych" : "Dodaj do ulubionych");
          if (nowFav) { favSet.add(itemId); } else { favSet.delete(itemId); }
          if (filterFavoritesOnlyEl?.checked) applyFilter();

          // Persist to Firestore via API
          apiPostJson({
            url: GEAR_FAVORITES_TOGGLE_URL,
            idToken: ctx.idToken,
            body: { itemId, category: activeTab },
          }).then((resp) => {
            // Sync with server response in case of discrepancy
            const serverFav = resp?.isFav === true;
            if (serverFav !== nowFav) {
              favBtn.classList.toggle("active", serverFav);
              favBtn.innerHTML = heartSvg(serverFav);
              favBtn.setAttribute("aria-label", serverFav ? "Usuń z ulubionych" : "Dodaj do ulubionych");
              if (serverFav) { favSet.add(itemId); } else { favSet.delete(itemId); }
              if (filterFavoritesOnlyEl?.checked) applyFilter();
            }
          }).catch(() => {
            // Revert on error
            favBtn.classList.toggle("active", wasActive);
            favBtn.innerHTML = heartSvg(wasActive);
            favBtn.setAttribute("aria-label", wasActive ? "Usuń z ulubionych" : "Dodaj do ulubionych");
            if (wasActive) { favSet.add(itemId); } else { favSet.delete(itemId); }
            if (filterFavoritesOnlyEl?.checked) applyFilter();
          });
          return;
        }

        const bundleReserveBtn = el.closest("[data-gear-bundle-reserve]");
        if (bundleReserveBtn) {
          const itemId = String(bundleReserveBtn.getAttribute("data-gear-bundle-reserve") || "");
          const category = String(bundleReserveBtn.getAttribute("data-gear-bundle-category") || "");
          const found = all.find((it) => String(it?.id || "") === itemId);
          const label = found
            ? (category === "kayaks" ? buildKayakTitle(found) : buildGenericGearTitle(found))
            : itemId;
          startBundleForItem(itemId, category, label);
          return;
        }

        const coverBtn = el.closest("[data-gear-kayak-cover]");
        if (coverBtn) {
          const number = String(coverBtn.getAttribute("data-gear-kayak-cover") || "");
          const title = String(coverBtn.getAttribute("data-gear-title") || "Zdjęcia");
          const preloadedUrl = coverBtn.getAttribute("data-loaded-cover-url") || null;
          await openKayakPhotoModal({ number, title, preloadedUrl });
          return;
        }

        const lifejacketCoverBtn = el.closest("[data-gear-lifejacket-cover]");
        if (lifejacketCoverBtn) {
          const title = String(lifejacketCoverBtn.getAttribute("data-gear-title") || "Zdjęcie");
          const preloadedUrl = lifejacketCoverBtn.getAttribute("data-loaded-cover-url") || "";
          openModal({ title, topUrl: preloadedUrl, sideUrl: "", prefer: "top" });
          return;
        }

        const helmetCoverBtn = el.closest("[data-gear-helmet-cover]");
        if (helmetCoverBtn) {
          const title = String(helmetCoverBtn.getAttribute("data-gear-title") || "Zdjęcie");
          const bokUrl = helmetCoverBtn.getAttribute("data-loaded-cover-url") || "";
          const frontUrl = helmetCoverBtn.getAttribute("data-loaded-front-url") || "";
          openModal({ title, topUrl: bokUrl, sideUrl: frontUrl, prefer: "top" });
          return;
        }

        const imgBtn = el.closest("[data-gear-img]");
        if (imgBtn) {
          const prefer = String(imgBtn.getAttribute("data-gear-img") || "top");
          const topUrl = String(imgBtn.getAttribute("data-gear-top") || "");
          const sideUrl = String(imgBtn.getAttribute("data-gear-side") || "");
          const title = String(imgBtn.getAttribute("data-gear-title") || "Zdjęcie");

          openModal({ title, topUrl, sideUrl, prefer });
          return;
        }

        const moreBtn = el.closest(".gearMoreBtn");
        if (moreBtn) {
          const card = moreBtn.closest(".gearCard");
          const detailsEl = card?.querySelector(".gearDetails");
          if (detailsEl) {
            const wasOpen = detailsEl.open;
            detailsEl.open = !wasOpen;

            // Lazy-load rezerwacji przy pierwszym otwarciu karty
            if (!wasOpen && card) {
              const cardKayakId = String(card.getAttribute("data-gear-card-id") || "");
              // Kategoria z przycisku "Rezerwuj" tej samej karty — bez tego zapytanie
              // domyślnie leciało jako "kayaks" dla KAŻDEJ kategorii (bug: podgląd
              // rezerwacji dla wioseł/kamizelek/kasków/rzutek/fartuchów zawsze pusty).
              const cardCategory = String(card.querySelector("[data-gear-bundle-category]")?.getAttribute("data-gear-bundle-category") || "kayaks");
              const reservSection = card.querySelector(".gearReservSection");
              const reservContent = card.querySelector(".gearReservSectionContent");
              if (cardKayakId && reservSection && reservContent && !reservSection.getAttribute("data-loaded")) {
                reservSection.setAttribute("data-loaded", "1");
                loadAndRenderReservations(cardKayakId, reservContent, cardCategory);
              }
            }
          }
          return;
        }

        const detailsSummary = el.closest(".gearDetailsSummary");
        if (detailsSummary) {
          const detailsEl = detailsSummary.closest("details");
          if (detailsEl) {
            detailsEl.open = !detailsEl.open;
          }
        }
      });

      reloadBtn.addEventListener("click", async () => {
        await loadGear(activeTab);
      });

      if (lifejacketInfoBtn) {
        lifejacketInfoBtn.addEventListener("click", () => {
          openModal({
            title: "Jak dobrać i używać kamizelki asekuracyjnej",
            topUrl: "/assets/kamizelka-poradnik.webp",
            sideUrl: "",
            prefer: "top",
          });
        });
      }

      if (paddleInfoBtn) {
        paddleInfoBtn.addEventListener("click", () => {
          openModal({
            title: "Wiosło kajakowe — jak wybrać i gdzie go używać",
            topUrl: "/assets/wioslo-poradnik.webp",
            sideUrl: "",
            prefer: "top",
          });
        });
      }

      if (sprayskirtInfoBtn) {
        sprayskirtInfoBtn.addEventListener("click", () => {
          openModal({
            title: "Fartuch kajakowy — Twój niezbędnik bezpieczeństwa",
            topUrl: "/assets/fartuch-poradnik.webp",
            sideUrl: "",
            prefer: "top",
          });
        });
      }

      if (throwbagInfoBtn) {
        throwbagInfoBtn.addEventListener("click", () => {
          openModal({
            title: "Rzutka ratownicza",
            topUrl: "/assets/rzutka-poradnik.webp",
            sideUrl: "",
            prefer: "top",
          });
        });
      }

      // Debounce: filtr działa w pamięci, ale applyFilter kończy się render(),
      // a render odpytuje Storage o zdjęcia każdej widocznej karty. Bez opóźnienia
      // wpisanie „diesel" to sześć pełnych przebudów siatki i sześć fal żądań.
      let searchDebounceTimer = null;
      searchEl.addEventListener("input", () => {
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          searchDebounceTimer = null;
          applyFilter();
        }, 200);
      });
      if (filterWorkingOnlyEl) filterWorkingOnlyEl.addEventListener("change", applyFilter);
      if (filterAvailableNowOnlyEl) filterAvailableNowOnlyEl.addEventListener("change", applyFilter);
      if (filterFavoritesOnlyEl) filterFavoritesOnlyEl.addEventListener("change", applyFilter);
      if (filterPoolOnlyEl) filterPoolOnlyEl.addEventListener("change", applyFilter);
      if (filterPrivateOnlyEl) filterPrivateOnlyEl.addEventListener("change", applyFilter);
      if (filterBrokenOnlyEl) filterBrokenOnlyEl.addEventListener("change", applyFilter);
      if (filterTypeSelectEl) filterTypeSelectEl.addEventListener("change", applyFilter);

      if (filterMyWeightOnlyEl) {
        filterMyWeightOnlyEl.addEventListener("change", async () => {
          if (!filterMyWeightOnlyEl.checked) { applyFilter(); return; }
          if (userWeight !== null) { applyFilter(); return; }

          filterMyWeightOnlyEl.disabled = true;
          try {
            const resp = await apiGetJson({ url: USER_WEIGHT_URL, idToken: ctx.idToken });
            const w = resp?.weight;
            if (typeof w === "number" && Number.isFinite(w)) {
              userWeight = w;
              applyFilter();
            } else {
              filterMyWeightOnlyEl.checked = false;
              openWeightModal();
            }
          } catch {
            filterMyWeightOnlyEl.checked = false;
            setErr("Nie udało się pobrać danych o wadze.");
          } finally {
            filterMyWeightOnlyEl.disabled = false;
          }
        });
      }

      if (weightSaveBtnEl) {
        weightSaveBtnEl.addEventListener("click", async () => {
          const val = parseInt(String(weightInputEl?.value || ""), 10);
          if (!Number.isFinite(val) || val < 30 || val > 250) {
            setWeightErr("Podaj wagę od 30 do 250 kg.");
            return;
          }
          weightSaveBtnEl.disabled = true;
          try {
            await apiPostJson({ url: USER_WEIGHT_URL, idToken: ctx.idToken, body: { weight: val } });
            userWeight = val;
            closeWeightModal();
            if (filterMyWeightOnlyEl) filterMyWeightOnlyEl.checked = true;
            applyFilter();
          } catch {
            setWeightErr("Nie udało się zapisać wagi. Spróbuj ponownie.");
          } finally {
            weightSaveBtnEl.disabled = false;
          }
        });
      }

      viewEl.addEventListener("click", (e) => {
        if (e.target?.closest("[data-gear-weight-close]")) closeWeightModal();
      });
      if (filterSizeSelectEl) filterSizeSelectEl.addEventListener("change", applyFilter);
      if (filterDeckSelectEl) filterDeckSelectEl.addEventListener("change", applyFilter);
      if (filterChimneySelectEl) filterChimneySelectEl.addEventListener("change", applyFilter);
      if (filterPaddlePoolSelectEl) filterPaddlePoolSelectEl.addEventListener("change", applyFilter);

      await loadGear(activeTab);
    }
  };
}

function renderKayakCard(k, isFav = false, canUserReserve = true) {
  const number = String(k?.number || "").trim();
  const brand = String(k?.brand || "").trim();
  const model = String(k?.model || "").trim();
  const color = String(k?.color || "").trim();

  const storageVal = String(k?.storage || k?.storedAt || "").trim().toLowerCase();
  const isPool = storageVal === "basen";

  const working = isWorking(k);
  const reservedNow = k?.isReservedNow === true;

  const isPrivate = toBool(k?.isPrivate);
  const privateRent = toBool(k?.privateForRent) || toBool(k?.isPrivateRentable);

  // „Pół na pół" (kolumna arkusza „Pół na pół?") — kajak jest traktowany jak
  // klubowy: rezerwuje go każdy, bez żadnych opłat. Flaga oznacza wyłącznie
  // pierwszeństwo właściciela w realu, dlatego jest osobnym znacznikiem obok
  // statusu sprawności, a nie zamiast niego (inaczej niż przy prywatnych).
  // Przy rezerwacji właściciel dostaje maila (task gear.notifyHalfHalfOwner).
  const isHalfHalf = toBool(k?.isHalfHalf);

  const canReserve = working && (!isPrivate || privateRent) && !isPool && canUserReserve;

  const title = buildKayakTitle(k);
  const detailsRows = buildKayakDetailsRows(k);

  return `
    <div class="gearCard ${isPrivate ? "gearPrivate" : working ? "gearOk" : "gearBad"}${isPool ? " gearPool" : ""}" data-gear-card-id="${escapeAttr(String(k?.id || ""))}">
      <div class="gearCardInner">

        <div class="gearHead">
          <div class="gearTitleWrap">
            <div class="gearTitleLine">
              <span class="gearTitle">${escapeHtml(brand || "Kajak")}</span><span class="gearModel"> ${escapeHtml(model || "")}</span>
            </div>
            <div class="gearNrColorMobile">Nr ${escapeHtml(number || "-")}${color ? ` (${escapeHtml(color)})` : ""}</div>
          </div>

          <div class="gearHeadSide">
            <div class="kayakHeadBadges">
              ${kayakDeckBadgeHtml(k)}
              <button
                class="gearFavBtn${isFav ? " active" : ""}"
                type="button"
                data-gear-fav="${escapeAttr(String(k?.id || ""))}"
                aria-label="${isFav ? "Usuń z ulubionych" : "Dodaj do ulubionych"}"
              >${heartSvg(isFav)}</button>
            </div>
          </div>
        </div>

        <div class="gearImgs gearImgsSingle">
          <button
            class="gearImgBtn"
            type="button"
            data-gear-kayak-cover="${escapeAttr(number)}"
            data-gear-title="${escapeAttr(title)}">
            <div class="gearImgPh">
              <img
                alt=""
                src="${escapeAttr(PLACEHOLDER_SVG)}"
                data-cover-number="${escapeAttr(number)}"
                loading="lazy"
              />
              <span class="gearImgCounter" hidden></span>
              <div class="gearImgLabel">Zdjecia</div>
              <div class="gearPhotoLoading hidden" aria-hidden="true"><div class="spinner"></div></div>
            </div>
          </button>
        </div>

        <div class="gearMiniBar">
          <div class="gearMiniIcons">
            ${isPrivate
              ? `<span class="gearMiniStatusIcon gearMiniPriv" title="Kajak prywatny">priv</span>`
              : `<span class="gearMiniStatusIcon ${working ? "gearMiniOk" : "gearMiniBad"}" title="${working ? "Sprawny" : "Niesprawny"}">${workingIconSvg(working)}</span>`}
            ${isHalfHalf ? `<span class="gearMiniStatusIcon gearMiniHalf" title="Pół na pół — pierwszeństwo ma właściciel">${halfHalfIconSvg()}</span>` : ""}
            ${reservedNow ? `<span class="gearMiniStatusIcon gearMiniLocked" title="Zarezerwowany teraz">${lockIconSvg()}</span>` : ""}
            <button type="button" class="gearMiniMoreBtn gearMoreBtn" title="Szczegóły" aria-label="Szczegóły">${dotsIconSvg()}</button>
          </div>
          ${isPool
            ? `<span class="badge pool gearPoolActionLabel">Basen</span>`
            : `<button
            type="button"
            class="gearMiniReserveBtn gearBundleReserveBtn"
            data-gear-bundle-reserve="${escapeAttr(String(k?.id || ""))}"
            data-gear-bundle-category="kayaks"
            ${canReserve ? "" : "disabled"}>Rezerwuj</button>`}
        </div>

        <details class="gearDetails">
          <summary class="gearDetailsSummary">Więcej</summary>
          <div class="gearMeta">
            ${detailsRows}
          </div>
          <div class="gearReservSection">
            <div class="gearReservSectionContent"></div>
          </div>
        </details>

      </div>
    </div>
  `;
}

// Wiersz 2 karty kasku: "3 / czerwony (M)" — numer + kolor + rozmiar w nawiasie
function buildHelmetLine2(item) {
  const color = String(item?.color || "").trim();
  const size = String(item?.size || "").trim();
  const parts = [];
  if (color) parts.push(`kolor: ${color}`);
  if (size) parts.push(`rozm. ${size}`);
  return parts.join("  ·  ");
}

// Wiersz 3 karty kasku: "uwagi: ..." lub pusty
function buildHelmetLine3(item) {
  const notes = String(item?.notes || "").trim();
  return notes ? `uwagi: ${notes}` : "";
}

function renderHelmetCard(item, isFav = false, canUserReserve = true) {
  const number = String(item?.number || "").trim();
  const brand = String(item?.brand || "").trim();
  const model = String(item?.model || "").trim();
  const isPool = toBool(item?.meta?.isPoolAllowed);

  const title = buildGenericGearTitle(item);
  const line2 = buildHelmetLine2(item);
  const line3 = buildHelmetLine3(item);

  return `
    <div class="gearCard gearOk${isPool ? " gearPool" : ""}" data-gear-card-id="${escapeAttr(String(item?.id || ""))}">
      <div class="gearCardInner">

        <div class="gearHead">
          <div class="gearTitleWrap">
            <div class="gearTitleLine">
              <span class="gearTitle">${escapeHtml(brand || "Kask")}</span><span class="gearModel"> ${escapeHtml(model || "")}</span>${number ? `<span class="gearNrInline"> nr. ${escapeHtml(number)}</span>` : ""}
            </div>
            ${line2 ? `<div class="gearNrColorMobile">${escapeHtml(line2)}</div>` : ""}
            ${line3 ? `<div class="gearMiniType">${escapeHtml(line3)}</div>` : ""}
          </div>

          <div class="gearHeadSide">
            <button
              class="gearFavBtn${isFav ? " active" : ""}"
              type="button"
              data-gear-fav="${escapeAttr(String(item?.id || ""))}"
              aria-label="${isFav ? "Usuń z ulubionych" : "Dodaj do ulubionych"}"
            >${heartSvg(isFav)}</button>
          </div>
        </div>

        <div class="gearImgs gearImgsSingle">
          <button
            class="gearImgBtn"
            type="button"
            data-gear-helmet-cover="${escapeAttr(number)}"
            data-gear-title="${escapeAttr(title)}">
            <div class="gearImgPh">
              <img
                alt=""
                src="${escapeAttr(PLACEHOLDER_SVG)}"
                data-helmet-number="${escapeAttr(number)}"
                loading="lazy"
              />
              <div class="gearImgLabel">Zdjęcie</div>
            </div>
          </button>
        </div>

        <div class="gearMiniBar">
          ${isPool
            ? `<span class="badge pool gearPoolActionLabel">Basen</span>`
            : `<button
                type="button"
                class="gearMiniReserveBtn gearBundleReserveBtn"
                data-gear-bundle-reserve="${escapeAttr(String(item?.id || ""))}"
                data-gear-bundle-category="helmets"
                ${canUserReserve ? "" : "disabled"}
              >Rezerwuj</button>`}
        </div>

      </div>
    </div>
  `;
}

function renderPaddleCard(item, isFav = false, canUserReserve = true) {
  const number = String(item?.number || "").trim();
  const brand = String(item?.brand || "").trim();
  const model = String(item?.model || "").trim();
  const color = String(item?.color || "").trim();
  const type = String(item?.type || "").trim();
  const lengthCm = String(item?.meta?.lengthCm || "").trim();
  const featherAngle = String(item?.meta?.featherAngle || "").trim();
  const notes = String(item?.notes || "").trim();

  const isPool = toBool(item?.meta?.isPoolAllowed);

  const brandModel = [brand, model].filter(Boolean).join(" ");
  // Jedna zwarta linijka zamiast dwóch osobnych (marka/model + typ) — mniej wysokości
  // karty na mobile, tam gdzie do tej pory rozjeżdżało się to w pionie i odklejało
  // przycisk "Rezerwuj" od kolumny z ikoną (feedback użytkownika 07.09.2026).
  const brandModelType = [brandModel, type].filter(Boolean).join(" · ");
  const terrainLabel = terrainCategoryLabelsText(item?.terrainCategories);
  // Czwarty wiersz karty: długość + kąt skrętu w jednej linii — brak obu pól
  // (arkusz ich nie ma dla tej sztuki) usuwa wiersz całkowicie, zamiast pokazywać
  // pustą wartość/"brak" (feedback użytkownika 07.09.2026).
  const specParts = [];
  if (lengthCm) specParts.push(`Długość: ${lengthCm} cm`);
  if (featherAngle) specParts.push(`Kąt skrętu: ${featherAngle}°`);
  const specLine = specParts.join(" · ");

  return `
    <div class="gearCard gearOk${isPool ? " gearPool" : ""}">
      <div class="gearCardInner">

        <div class="gearHead">
          <div class="gearTitleWrap">
            <div class="gearTitleLine">
              <span class="gearTitle">Wiosło nr ${escapeHtml(number || "?")}</span>
            </div>
            ${brandModelType ? `<div class="gearMiniType">${escapeHtml(brandModelType)}</div>` : ""}
            ${terrainLabel ? `<div class="gearMiniType">${escapeHtml(terrainLabel)}</div>` : ""}
            ${specLine ? `<div class="gearMiniType">${escapeHtml(specLine)}</div>` : ""}
            ${notes ? `<div class="gearNrColorMobile">Uwagi: ${escapeHtml(notes)}</div>` : ""}
          </div>

          <div class="gearHeadSide">
            <button
              class="gearFavBtn${isFav ? " active" : ""}"
              type="button"
              data-gear-fav="${escapeAttr(String(item?.id || ""))}"
              aria-label="${isFav ? "Usuń z ulubionych" : "Dodaj do ulubionych"}"
            >${heartSvg(isFav)}</button>
            ${terrainCategoryBadgeHtml(item?.terrainCategories, { large: true })}
          </div>
        </div>

        ${paddleColorSlotHtml(color)}

        <div class="gearMiniBar">
          ${isPool
            ? `<span class="badge pool gearPoolActionLabel">Basen</span>`
            : `<button
                type="button"
                class="gearMiniReserveBtn gearBundleReserveBtn"
                data-gear-bundle-reserve="${escapeAttr(String(item?.id || ""))}"
                data-gear-bundle-category="paddles"
                ${canUserReserve ? "" : "disabled"}
              >Rezerwuj</button>`}
        </div>

      </div>
    </div>
  `;
}

// Wiersz 2 karty rzutki/fartucha: "Materiał: Neopren · Wymiar: 70x44" — pola
// specyficzne dla fartuchów (rzutki ich nie mają w arkuszu, więc dla nich ten wiersz
// zawsze wychodzi pusty i znika całkowicie). Deck R i komin fartucha są na
// plakietkach (sprayskirtBadgesHtml), więc tu tylko surowy wymiar z arkusza.
function buildGenericGearLine2(item) {
  const material = String(item?.meta?.material || "").trim();
  const size = String(item?.size || "").trim();
  const parts = [];
  if (material) parts.push(`Materiał: ${material}`);
  if (size) parts.push(item?.gearCategory === "sprayskirts" ? `Wymiar: ${size}` : `Rozmiar: ${size}`);
  return parts.join(" · ");
}

// Fartuch: kolumna "Rozmiar" = wymiary "dł x szer" (cm) zmierzone na płasko albo
// nazwa z metki ("Big", "keyhole") → deck PeakUK Freestyle/Key/Big/Huge
// (formatSprayskirtSize, 14.12.2026). Inny tekst (np. "regulowany") bez zmian.
function sprayskirtSizeLabel(item) {
  const size = String(item?.size || "").trim();
  if (!size || item?.gearCategory !== "sprayskirts") return size;
  return formatSprayskirtSize(size);
}

// ── Fartuchy: deck, komin, materiał (plakietki, filtry, sortowanie) ────────────
const SPRAYSKIRT_DECK_ORDER = DECK_ORDER;
const SPRAYSKIRT_CHIMNEY_ORDER = ["XS", "S", "S/M", "M", "M/L", "L", "XL", "regulowany"];
// Wartość opcji filtra dla fartuchów bez decka / bez komina.
const SPRAYSKIRT_NO_DECK = "_none";
const SPRAYSKIRT_NO_CHIMNEY = "_none";
// Stałe kolory decków (jak kolory terenu) — mają się rzucać w oczy i wyglądać
// tak samo w obu motywach.
const SPRAYSKIRT_DECK_COLORS = { Freestyle: "#1f7fd1", Key: "#14a06a", Big: "#e07b1a", Huge: "#d23b3b" };

function sprayskirtDeckKey(item) {
  return sizeKeyOf(sprayskirtSizeLabel(item)) || SPRAYSKIRT_NO_DECK;
}

// Arkusz ma zapis mieszany ("xl", "Regulowany") → jeden klucz: XS–XL wielkimi
// literami, "regulowany" małymi. Pusty → "".
function sprayskirtChimneyKey(item) {
  const s = String(item?.meta?.tunnelSize || "").trim();
  if (!s) return "";
  return /^regul/i.test(s) ? "regulowany" : s.toUpperCase();
}

function orderIndex(order, value) {
  const i = order.indexOf(value);
  return i === -1 ? order.length : i;
}

// Sortowanie listy fartuchów: deck (Freestyle→Huge, potem bez decka), komin (XS→XL,
// regulowany, brak), numer.
function sortSprayskirts(items) {
  return [...items].sort((a, b) =>
    orderIndex(SPRAYSKIRT_DECK_ORDER, sprayskirtDeckKey(a)) - orderIndex(SPRAYSKIRT_DECK_ORDER, sprayskirtDeckKey(b)) ||
    orderIndex(SPRAYSKIRT_CHIMNEY_ORDER, sprayskirtChimneyKey(a)) - orderIndex(SPRAYSKIRT_CHIMNEY_ORDER, sprayskirtChimneyKey(b)) ||
    (Number(a?.number) || 9999) - (Number(b?.number) || 9999)
  );
}

// Ikonka materiału: neopren (kropla — nie przepuszcza wody) / materiałowy (splot).
function sprayskirtMaterialIconHtml(item) {
  const material = String(item?.meta?.material || "").trim();
  const a = `viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
  if (/neopren/i.test(material)) {
    return `<span class="skirtMatBadge skirtMatNeoprene" title="Neopren"><svg ${a}><path d="M12 3Q18 10.5 18 14.5a6 6 0 01-12 0Q6 10.5 12 3z"/></svg></span>`;
  }
  if (material) {
    return `<span class="skirtMatBadge skirtMatFabric" title="Materiałowy (${escapeAttr(material)})"><svg ${a}><path d="M4 8h16M4 12h16M4 16h16M8 4v16M12 4v16M16 4v16"/></svg></span>`;
  }
  return "";
}

function sprayskirtBadgesHtml(item) {
  const deck = sprayskirtDeckKey(item);
  const chimney = sprayskirtChimneyKey(item);
  const alsoFits = sprayskirtAlsoFits(item?.size);
  const alsoFitsText = alsoFits.length ? `, pasuje też na ${alsoFits.join(", ")}` : "";
  const deckBadge = deck !== SPRAYSKIRT_NO_DECK
    ? `<span class="skirtDeckBadge" style="background:${SPRAYSKIRT_DECK_COLORS[deck]};" title="Deck ${escapeAttr(sprayskirtSizeLabel(item))}${alsoFitsText}">${deck}</span>`
    : "";
  const chimneyBadge = chimney
    ? `<span class="skirtChimneyBadge" title="Rozmiar komina"><small>komin</small>${escapeHtml(chimney === "regulowany" ? "reg." : chimney)}</span>`
    : "";
  return `<span class="skirtBadges">${sprayskirtMaterialIconHtml(item)}${deckBadge}${chimneyBadge}</span>`;
}

// Plakietka decka na karcie kajaka (ten sam kolor co fartuch w tym rozmiarze,
// żeby od razu było widać, który fartuch pasuje). Kanadyjki i kajaki bez wymiaru
// kokpitu — bez plakietki.
function kayakDeckBadgeHtml(k) {
  if (String(k?.type || "").toLowerCase().includes("kanad")) return "";
  const label = formatCockpitSize(k?.cockpit);
  const deck = sizeKeyOf(label);
  if (!deck) return "";
  return `<span class="skirtDeckBadge" style="background:${SPRAYSKIRT_DECK_COLORS[deck]};" title="Kokpit ${escapeAttr(label)} — pasuje fartuch ${decksOrList(cockpitFittingDecks(k?.cockpit))}">${deck}</span>`;
}

// Wiersz "Kokpit" w szczegółach: "Key (89x52), pasuje fartuch Key lub Big" — lista
// fartuchów tylko gdy pasuje więcej niż jeden deck.
function kayakCockpitDetail(raw) {
  const label = formatCockpitSize(raw);
  const decks = cockpitFittingDecks(raw);
  if (decks.length < 2) return label;
  return `${label}, pasuje fartuch ${decksOrList(decks)}`;
}

// Fartuchy neoprenowe pasujące na kokpit wg obwodu elipsy (sprayskirtFitsCockpit),
// pogrupowane po kominie: "M: 9, 10, 15 · XL: 2, 14 · S: 6". Szmaciane pomijamy —
// reguła jest z przymiarki neoprenów. Ładowane przy wejściu na listę kajaków.
let fitSprayskirts = [];

function fittingSprayskirtsText(cockpit) {
  const byChimney = new Map();
  for (const s of fitSprayskirts) {
    if (!/neopren/i.test(String(s?.meta?.material || ""))) continue;
    if (!sprayskirtFitsCockpit(s?.size, cockpit)) continue;
    const key = sprayskirtChimneyKey(s) || "bez komina";
    if (!byChimney.has(key)) byChimney.set(key, []);
    byChimney.get(key).push(s);
  }
  return [...byChimney.entries()]
    .sort(([a], [b]) => orderIndex(SPRAYSKIRT_CHIMNEY_ORDER, a) - orderIndex(SPRAYSKIRT_CHIMNEY_ORDER, b))
    .map(([key, list]) => `${key}: ${list
      .map((s) => String(s?.number || "").trim())
      .filter(Boolean)
      .sort((a, b) => (Number(a) || 9999) - (Number(b) || 9999))
      .join(", ")}`)
    .join(" · ");
}

// ["Freestyle", "Key", "Big"] → "Freestyle, Key lub Big"
function decksOrList(decks) {
  return decks.length < 2 ? decks.join("") : `${decks.slice(0, -1).join(", ")} lub ${decks[decks.length - 1]}`;
}

function deckLegendBadgesHtml() {
  return SPRAYSKIRT_DECK_ORDER.map((d) =>
    `<span class="skirtDeckBadge skirtDeckBadgeSm" style="background:${SPRAYSKIRT_DECK_COLORS[d]};">${d}</span>`
  ).join("");
}

// Legenda nad listą kajaków: kolory plakietek decków (te same co na fartuchach).
function kayakDeckLegendHtml() {
  return `
    <div class="terrainLegend skirtLegend">
      <span class="terrainLegendItem"><span class="skirtLegendDecks">${deckLegendBadgesHtml()}</span> wielkość kokpitu</span>
    </div>
  `;
}

// Legenda nad listą fartuchów (ten sam kontener co legenda terenu).
function sprayskirtLegendHtml() {
  const decks = deckLegendBadgesHtml();
  return `
    <div class="terrainLegend skirtLegend">
      <span class="terrainLegendItem">${sprayskirtMaterialIconHtml({ meta: { material: "Neopren" } })} neopren</span>
      <span class="terrainLegendItem">${sprayskirtMaterialIconHtml({ meta: { material: "materiałowy" } })} materiałowy</span>
      <span class="terrainLegendItem"><span class="skirtLegendDecks">${decks}</span> wielkość kokpitu</span>
      <span class="terrainLegendItem"><span class="skirtChimneyBadge"><small>komin</small>M</span> rozmiar komina</span>
    </div>
  `;
}

// Wiersz 3: kolor + uwagi, jeśli są.
function buildGenericGearLine3(item) {
  const color = String(item?.color || "").trim();
  const notes = String(item?.notes || "").trim();
  return [color ? `kolor: ${color}` : "", notes].filter(Boolean).join(" · ");
}

// Rzutki i fartuchy (jedyne kategorie bez dedykowanej funkcji renderowania) —
// bez prawdziwych zdjęć (zawsze placeholder). Dane specyficzne (materiał/rozmiar/
// rozmiar komina/kolor/uwagi) idą jako zawsze widoczny tekst (`.gearMiniType`/
// `.gearNrColorMobile`, ten sam wzorzec co karta kasku/kamizelki) zamiast plakietek
// w `.gearBadges` — te znikają całkowicie na mobile (`@media max-width:600px`),
// co dla tej karty (bez zdjęcia, bez innych informacji) zostawiało ekran niemal
// pusty (feedback użytkownika 07.09.2026). "status" pominięty w wyświetlaniu —
// sync zawsze zapisuje "available", plakietka nie niosła żadnej informacji.
// Serce i "Rezerwuj" przeniesione do JEDNEGO dolnego wiersza (przycisk po lewej,
// serce po prawej, `justify-content:space-between`) — wcześniej serce siedziało
// samotnie w górnym rogu, a dolny wiersz bywał pusty poza przyciskiem, co przy
// braku innych danych wyglądało na złamany layout.
function renderGenericGearCard(item, isFav = false, canUserReserve = true) {
  const number = String(item?.number || "").trim();
  const brand = String(item?.brand || "").trim();
  const categoryLabel = String(item?.gearCategoryDisplay || item?.gearCategory || "Sprzęt").trim();
  const category = String(item?.gearCategory || "").trim();

  const isPool = toBool(item?.meta?.isPoolAllowed);

  const label = [brand, number].filter(Boolean).join(" ") || categoryLabel;
  const line2 = buildGenericGearLine2(item);
  const line3 = buildGenericGearLine3(item);

  return `
    <div class="gearCard gearCardNoPhoto gearOk${isPool ? " gearPool" : ""}">
      <div class="gearCardInner">

        <div class="gearHead">
          <div class="gearTitleWrap">
            <div class="gearTitle">${escapeHtml(label)}</div>
            ${line2 ? `<div class="gearMiniType">${escapeHtml(line2)}</div>` : ""}
            ${line3 ? `<div class="gearNrColorMobile">${escapeHtml(line3)}</div>` : ""}
          </div>

          <div class="gearHeadSide">
            ${category === "sprayskirts"
              ? sprayskirtBadgesHtml(item)
              : terrainCategoryBadgeHtml(item?.terrainCategories, { large: true })}
          </div>
        </div>

        <div class="gearMiniBar">
          ${isPool
            ? `<span class="badge pool gearPoolActionLabel">Basen</span>`
            : `<button
            type="button"
            class="gearMiniReserveBtn gearBundleReserveBtn"
            data-gear-bundle-reserve="${escapeAttr(String(item?.id || ""))}"
            data-gear-bundle-category="${escapeAttr(category)}"
            ${canUserReserve ? "" : "disabled"}>Rezerwuj</button>`}
          <button
            class="gearFavBtn${isFav ? " active" : ""}"
            type="button"
            data-gear-fav="${escapeAttr(String(item?.id || ""))}"
            aria-label="${isFav ? "Usuń z ulubionych" : "Dodaj do ulubionych"}"
          >${heartSvg(isFav)}</button>
        </div>

      </div>
    </div>
  `;
}

function buildKayakDetailsRows(k) {
  // Pola własnościowe pokazujemy TYLKO gdy coś znaczą — zgłoszenie użytkownika
  // 23.09.2026. Przed syncem arkusza te kolumny były w Firestore puste i wypadały
  // z listy; sync wpisał wszystkim kajakom jawne `false`, więc każda karta dostała
  // trzy wiersze „nie" i widok mobilny się rozjechał. „Nie jest prywatny" i „nie
  // jest pół na pół" to domyślny stan klubowego kajaka — nie ma go po co pisać.
  const isPrivate = toBool(k?.isPrivate);
  const isHalfHalf = toBool(k?.isHalfHalf);
  const privateRentable = toBool(k?.privateForRent) || toBool(k?.isPrivateRentable);
  // Kanadyjka (Typ "kanada") nie ma kokpitu pod fartuch — wiersz pomijamy w całości,
  // także bez "brak danych" (decyzja użytkownika 07.10.2026).
  const isCanoe = String(k?.type || "").toLowerCase().includes("kanad");

  const rows = [
    ["Rozmiar", k?.size],
    ["Litrów", k?.liters],
    ["Zakres wag", k?.weightRange],
    ["Kokpit", isCanoe ? "" : kayakCockpitDetail(k?.cockpit)],
    ["Pasujące fartuchy", isCanoe ? "" : fittingSprayskirtsText(k?.cockpit)],
    ["Pół na pół?", isHalfHalf ? "tak" : ""],
    ["Składowany", k?.storage],
    ["Prywatny?", isPrivate ? "tak" : ""],
    // Sensowne wyłącznie przy kajaku prywatnym: mówi, czy właściciel udostępnia
    // go klubowi. Przy klubowym i „pół na pół" nie niesie żadnej informacji.
    ["Prywatny do wypożyczenia?", isPrivate ? (privateRentable ? "tak" : "nie") : ""],
    ["Kontakt do właściciela", k?.ownerContact],
    ["Uwagi", k?.notes]
  ]
    .filter(([, value]) => String(value ?? "").trim() !== "")
    .map(([key, value]) => `
      <div class="gearMetaRow">
        <div class="gearMetaKey">${escapeHtml(String(key))}:</div>
        <div class="gearMetaVal">${escapeHtml(String(value))}</div>
      </div>
    `);

  if (!rows.length) {
    return `
      <div class="gearMetaRow">
        <div class="gearMetaKey">Informacje:</div>
        <div class="gearMetaVal">Brak dodatkowych danych</div>
      </div>
    `;
  }

  return rows.join("");
}

function buildGenericGearTitle(item) {
  const brand = String(item?.brand || "").trim();
  const model = String(item?.model || "").trim();
  const number = String(item?.number || "").trim();
  const category = String(item?.gearCategoryDisplay || item?.gearCategory || "Sprzęt").trim();

  const core = [brand, model].filter(Boolean).join(" ").trim() || category || "Sprzęt";
  return number ? `${core} (nr ${number})` : core;
}

// Wiersz 2 karty kamizelki: "27 / czerwony" — numer + kolor
function buildLifejacketLine2(item) {
  const color = String(item?.color || "").trim();
  return color ? `kolor: ${color}` : "";
}

// Wiersz 3 karty kamizelki: "asekuracyjna / M (50N)" — typ + rozmiar + wyporność
function buildLifejacketLine3(item) {
  const type = String(item?.type || "").trim();
  const size = String(item?.size || "").trim();
  const buoyancy = String(item?.meta?.buoyancy || "").trim();
  const typeSizePart = [type, size].filter(Boolean).join(" / ");
  const buoyancyPart = buoyancy ? `(${buoyancy})` : "";
  return [typeSizePart, buoyancyPart].filter(Boolean).join(" ");
}

function renderLifejacketCard(item, isFav = false, canUserReserve = true) {
  const number = String(item?.number || "").trim();
  const brand = String(item?.brand || "").trim();
  const model = String(item?.model || "").trim();
  const isPool = toBool(item?.meta?.isPoolAllowed);

  const title = buildGenericGearTitle(item);
  const line2 = buildLifejacketLine2(item);
  const line3 = buildLifejacketLine3(item);

  return `
    <div class="gearCard gearOk${isPool ? " gearPool" : ""}" data-gear-card-id="${escapeAttr(String(item?.id || ""))}">
      <div class="gearCardInner">

        <div class="gearHead">
          <div class="gearTitleWrap">
            <div class="gearTitleLine">
              <span class="gearTitle">${escapeHtml(brand || "Kamizelka")}</span><span class="gearModel"> ${escapeHtml(model || "")}</span>${number ? `<span class="gearNrInline"> nr. ${escapeHtml(number)}</span>` : ""}
            </div>
            ${line3 ? `<div class="gearMiniType">${escapeHtml(line3)}</div>` : ""}
            ${line2 ? `<div class="gearNrColorMobile">${escapeHtml(line2)}</div>` : ""}
          </div>

          <div class="gearHeadSide">
            <button
              class="gearFavBtn${isFav ? " active" : ""}"
              type="button"
              data-gear-fav="${escapeAttr(String(item?.id || ""))}"
              aria-label="${isFav ? "Usuń z ulubionych" : "Dodaj do ulubionych"}"
            >${heartSvg(isFav)}</button>
            ${terrainCategoryBadgeHtml(item?.terrainCategories, { large: true })}
          </div>
        </div>

        <div class="gearImgs gearImgsSingle">
          <button
            class="gearImgBtn"
            type="button"
            data-gear-lifejacket-cover="${escapeAttr(number)}"
            data-gear-title="${escapeAttr(title)}">
            <div class="gearImgPh">
              <img
                alt=""
                src="${escapeAttr(PLACEHOLDER_SVG)}"
                data-lifejacket-number="${escapeAttr(number)}"
                loading="lazy"
              />
              <div class="gearImgLabel">Zdjęcie</div>
            </div>
          </button>
        </div>

        <div class="gearMiniBar">
          ${isPool
            ? `<span class="badge pool gearPoolActionLabel">Basen</span>`
            : `<button
                type="button"
                class="gearMiniReserveBtn gearBundleReserveBtn"
                data-gear-bundle-reserve="${escapeAttr(String(item?.id || ""))}"
                data-gear-bundle-category="lifejackets"
                ${canUserReserve ? "" : "disabled"}
              >Rezerwuj</button>`}
        </div>

      </div>
    </div>
  `;
}

function parseWeightRangeMax(weightRange) {
  const nums = String(weightRange || "").match(/\d+/g);
  if (!nums || nums.length < 2) return null;
  return parseInt(nums[nums.length - 1], 10);
}

function normalizeTypeValue(v) {
  return String(v || "").trim().toLowerCase();
}

function normalizeSimpleValue(v) {
  return String(v || "").trim().toLowerCase();
}

function isWorking(k) {
  const b =
    toBoolOrNull(k?.isWorking) ??
    toBoolOrNull(k?.working) ??
    toBoolOrNull(k?.isOk) ??
    toBoolOrNull(k?.ok) ??
    toBoolOrNull(k?.isOperational) ??
    null;

  if (b !== null) return b;

  const s = String(k?.status || "").trim().toLowerCase();
  if (!s) return true;
  if (s === "repair" || s === "broken" || s === "service" || s === "niesprawny") return false;
  return true;
}

function toBool(v) {
  return toBoolOrNull(v) === true;
}

function toBoolOrNull(v) {
  if (v === true) return true;
  if (v === false) return false;
  const s = String(v || "").trim().toLowerCase();
  if (!s) return null;
  if (s === "true" || s === "tak" || s === "yes" || s === "1") return true;
  if (s === "false" || s === "nie" || s === "no" || s === "0") return false;
  return null;
}

function heartSvg(filled) {
  const fill = filled ? "currentColor" : "none";
  return `<svg viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;
}

function workingIconSvg(ok) {
  if (ok) {
    return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="8.5"/><path d="M6.5 10.5l2.5 2.5 4.5-5" stroke-width="1.75"/></svg>`;
  }
  return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="8.5"/><line x1="13.5" y1="6.5" x2="6.5" y2="13.5" stroke-width="1.75"/></svg>`;
}

function lockIconSvg() {
  return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="9.5" width="11" height="8" rx="1.5"/><path d="M7.5 9.5V7a2.5 2.5 0 015 0v2.5"/></svg>`;
}

// „Pół na pół" — koło z zamalowaną połową: klub / właściciel. Czytelne przy 16px,
// nie myli się z ikoną sprawności (pełne koło z ptaszkiem) ani z kłódką.
// Świadomie BEZ legendy nad listą (decyzja użytkownika 23.09.2026 — legenda
// zaśmiecała obraz listy): wyjaśnienie niesie tooltip ikony i wiersz
// „Pół na pół?" w szczegółach karty.
function halfHalfIconSvg() {
  return `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="10" cy="10" r="8.5"/><path d="M10 1.5a8.5 8.5 0 000 17z" fill="currentColor" stroke="none"/></svg>`;
}

function dotsIconSvg() {
  return `<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4.5" cy="10" r="1.5"/><circle cx="10" cy="10" r="1.5"/><circle cx="15.5" cy="10" r="1.5"/></svg>`;
}

function refreshIconSvg() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>`;
}

function renderReservationsSimple(reservations) {
  if (!reservations.length) {
    return `<div class="gearReservNoData">Brak aktywnych rezerwacji.</div>`;
  }
  return reservations.map((r) => {
    const start = formatDatePLFromIso(r.blockStartIso || r.startDate);
    const end = formatDatePLFromIso(r.blockEndIso || r.endDate);
    const userLine = r.isClubEvent
      ? (r.eventName ? `Rezerwacja „${escapeHtml(r.eventName)}”` : "Rezerwacja (impreza klubowa)")
      : `Wypożyczony przez: ${escapeHtml(r.userDisplayName || "—")}`;
    return `
      <div class="gearReservSimpleRow">
        <div class="gearReservSimpleDates">Zajęty: ${escapeHtml(start)} – ${escapeHtml(end)}</div>
        <div class="gearReservSimpleUser">${userLine}</div>
      </div>
    `;
  }).join("");
}

// Historia sztuki i ranking: wszyscy poza sympatykiem i zawieszonym (sesja niesie
// rolę efektywną — zawieszony = rola_sympatyk). Serwer sprawdza to samo.
function canSeeGearRanking(ctx) {
  const role = String(ctx?.session?.role_key || "");
  return Boolean(role) && role !== "rola_sympatyk";
}

// Ranking „Najczęściej używany sprzęt” dla członków — ten sam widok co raport
// Zarządu (topRentalsReport), z endpointem członkowskim (bez e-maili, ksywy).
async function renderTopUsedView({ viewEl, ctx, id }) {
  viewEl.innerHTML = `
    <div class="card wide">
      <div class="moduleHeader">
        <h2>Najczęściej używany sprzęt</h2>
        <div class="moduleNav">
          <button type="button" class="moduleNavBtn" data-mod-back title="Wróć">${NAV_BACK_SVG}</button>
          <button type="button" class="moduleNavBtn" data-mod-home title="Strona główna">${NAV_HOME_SVG}</button>
        </div>
      </div>
      <p class="hint">Suma dni wypożyczeń (z terminami basenowymi) w wybranym okresie.</p>
      <div id="gearTopUsed"></div>
    </div>
  `;
  viewEl.querySelector("[data-mod-back]")?.addEventListener("click", () => { window.location.hash = `#${id}/kayaks`; });
  viewEl.querySelector("[data-mod-home]")?.addEventListener("click", () => { window.location.hash = "#home/home"; });
  const container = viewEl.querySelector("#gearTopUsed");
  if (!canSeeGearRanking(ctx)) {
    container.innerHTML = `<p class="hint">Ranking jest dostępny dla członków klubu.</p>`;
    return;
  }
  // Import dynamiczny — moduł Sprzęt nie pobiera rankingu przy każdym otwarciu.
  const { topRentalsReport } = await import("/modules/raporty/top_rentals.js");
  topRentalsReport.render({ container, ctx, url: "/api/gear/top-rentals" });
}

function renderItemHistory(entries, mode) {
  const title = mode === "all" ? "Historia wypożyczeń (całość)" : "Historia wypożyczeń (ostatni rok)";
  const rows = entries.length ? entries.map((e) => {
    const start = formatDatePLFromIso(e.startDate);
    const end = formatDatePLFromIso(e.endDate);
    const term = e.startDate === e.endDate ? start : `${start} – ${end}`;
    const tag = e.source === "basen" ? `<span class="reportTag">Basen</span> ` : "";
    const who = e.isClubEvent
      ? (e.eventName ? `Impreza „${escapeHtml(e.eventName)}”` : "Impreza klubowa")
      : escapeHtml(e.userDisplayName || "—");
    return `
      <div class="gearReservSimpleRow">
        <div class="gearReservSimpleDates">${tag}${escapeHtml(term)}</div>
        <div class="gearReservSimpleUser">${who}</div>
      </div>`;
  }).join("") : `<div class="gearReservNoData">Brak zakończonych wypożyczeń${mode === "all" ? "" : " w ostatnim roku"}.</div>`;
  const moreBtn = mode === "all" ? "" :
    `<button type="button" class="ghost gearHistoryBtn" data-gear-history="all">Pokaż całą historię</button>`;
  return `<div class="gearHistoryTitle">${title}</div>${rows}${moreBtn}`;
}

function gearTabIcon(id) {
  const a = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
  switch (id) {
    case "kayaks":
      return `<svg ${a}><path d="M3 13Q7.5 7.5 12 7.5Q16.5 7.5 21 13"/><path d="M2 13Q12 18.5 22 13"/><ellipse cx="12" cy="13.5" rx="3" ry="1.5"/></svg>`;
    case "paddles":
      return `<svg ${a}><line x1="12" y1="3" x2="12" y2="21"/><path d="M9 4Q12 2.5 15 4v5Q12 10.5 9 9V4z"/><path d="M9 20Q12 21.5 15 20v-5Q12 13.5 9 15v5z"/></svg>`;
    case "lifejackets":
      return `<svg ${a}><path d="M7 3L4.5 6.5v13h15V6.5L17 3"/><path d="M7 3Q12 7 17 3"/><line x1="12" y1="7" x2="12" y2="11.5"/></svg>`;
    case "helmets":
      return `<svg ${a}><path d="M4.5 17Q4.5 7 12 7Q19.5 7 19.5 17"/><line x1="3.5" y1="17" x2="20.5" y2="17"/><path d="M3.5 17Q3.5 20 6.5 20h11Q20.5 20 20.5 17"/></svg>`;
    case "throwbags":
      return `<svg ${a}><path d="M9 9.5a3 3 0 016 0V20H9V9.5z"/><path d="M9 9.5V8a3 3 0 016 0v1.5"/><circle cx="12" cy="5.5" r="1.5"/></svg>`;
    case "sprayskirts":
      return `<svg ${a}><ellipse cx="12" cy="15.5" rx="9" ry="4.5"/><ellipse cx="12" cy="15.5" rx="4.5" ry="2"/><line x1="12" y1="11" x2="12" y2="7"/><path d="M9.5 7.5Q12 6 14.5 7.5"/></svg>`;
    case "wetsuits":
      return `<svg ${a}><path d="M8 4h8v4l2 2v10H6V10l2-2V4z"/><line x1="8" y1="8" x2="16" y2="8"/><path d="M6 10H4v4h2"/><path d="M18 10h2v4h-2"/></svg>`;
    case "jackets":
      return `<svg ${a}><path d="M8 4L4 8v12h16V8l-4-4"/><path d="M8 4Q12 7 16 4"/><line x1="12" y1="7" x2="12" y2="20"/></svg>`;
    case "drybags":
      return `<svg ${a}><rect x="7" y="8" width="10" height="12" rx="2"/><path d="M9 8V6a3 3 0 016 0v2"/><line x1="9" y1="8" x2="15" y2="8"/></svg>`;
    case "other":
      return `<svg ${a}><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>`;
    default:
      return "";
  }
}

// ── Kategorie terenowe sprzętu (górskie/nizinne/torowo-morskie) ──────────────
// Pole `terrainCategories` — TABLICA (backend: gearSyncAllFromSheet.ts, kolumna "Typ"
// w arkuszu, wspólna dla kamizelek i wioseł; wiosła mogą mieć wartość złożoną
// typu "Niziny / Góry" → 2 elementy) — wyświetlane jako plakietki (1 lub 2 oddzielone
// "/") przy każdej pozycji + legenda na górze listy. Świadomie kolory NIE z palety
// motywu (jasny/ciemny) — to stałe, rozpoznawalne kolory terenu, muszą wyglądać tak
// samo w obu motywach.
const TERRAIN_CATEGORIES = {
  mountain: {
    label: "Górskie",
    bg: "#f8fafc",
    fg: "#1e293b",
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="#1e293b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 19L9.5 8l3.5 5.5L16 9l5 10z"/></svg>',
  },
  lowland: {
    label: "Nizinne",
    bg: "#16a34a",
    fg: "#ffffff",
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 15Q7 11 12 15Q17 19 22 15"/><path d="M2 10Q7 6 12 10Q17 14 22 10"/></svg>',
  },
  sea: {
    label: "Torowo-morskie",
    bg: "#2563eb",
    fg: "#ffffff",
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 17Q5 14 8 17Q11 20 14 17Q17 14 20 17Q21.5 18.5 22 17"/><path d="M4 11l7-7 9 9"/></svg>',
  },
};

// `keys` — tablica ("mountain"/"lowland"/"sea"), zwykle 1 element, ale wiosła mogą mieć
// wartość złożoną w arkuszu (np. "Niziny / Góry") — wtedy 2 plakietki oddzielone "/".
function terrainCategoryBadgeHtml(keys, opts) {
  const list = Array.isArray(keys) ? keys : keys ? [keys] : [];
  const cats = list.map((k) => TERRAIN_CATEGORIES[String(k || "")]).filter(Boolean);
  if (!cats.length) return "";
  const sizeClass = opts && opts.large ? " terrainBadgeLg" : "";
  const badges = cats.map((cat, idx) => {
    const badge = `<span class="terrainBadge${sizeClass}" title="${escapeAttr(cat.label)}" style="background:${cat.bg};border-color:${cat.bg};">${cat.svg}</span>`;
    return idx > 0 ? `<span class="terrainBadgeSep" aria-hidden="true">/</span>${badge}` : badge;
  }).join("");
  // Owinięte w jeden element, żeby grupa (plakietka+"/"+plakietka) była JEDNĄ pozycją
  // w .gearHeadSide (display:grid) zamiast rozjeżdżać się na osobne wiersze siatki.
  return `<span class="terrainBadgeGroup">${badges}</span>`;
}

// Tekstowa nazwa kategorii ("Nizinne" / "Nizinne / Górskie") — powielenie tego, co
// pokazuje ikona, żeby nie trzeba było zgadywać po samym kolorze/kształcie plakietki
// (feedback użytkownika 07.09.2026, ten sam wzorzec co powielenie "symetryczne" obok
// ikonki wiosła).
function terrainCategoryLabelsText(keys) {
  const list = Array.isArray(keys) ? keys : keys ? [keys] : [];
  return list.map((k) => TERRAIN_CATEGORIES[String(k || "")]?.label).filter(Boolean).join(" / ");
}

// `presentKeys` — tylko kategorie faktycznie występujące w aktualnie widocznej
// liście (np. wiosła nigdy nie mają "sea"/torowo-morskiej — pokazywanie jej w
// legendzie wioseł było mylące, feedback użytkownika 07.09.2026). Domyślnie
// (brak argumentu) pokazuje wszystkie 3 — zachowanie sprzed tej poprawki.
function terrainCategoryLegendHtml(presentKeys) {
  const allowed = presentKeys ? new Set(presentKeys) : null;
  const cats = Object.entries(TERRAIN_CATEGORIES).filter(([key]) => !allowed || allowed.has(key));
  if (!cats.length) return "";
  const items = cats.map(([, cat]) => `
    <span class="terrainLegendItem">
      <span class="terrainBadge" style="background:${cat.bg};border-color:${cat.bg};">${cat.svg}</span>
      ${escapeHtml(cat.label)}
    </span>
  `).join("");
  return `
    <div class="terrainLegend">
      <span class="terrainLegendHint">Używaj sprzętu zgodnie z przeznaczeniem:</span>
      ${items}
    </div>
  `;
}

// ── Kolor wiosła ──────────────────────────────────────────────────────────
// Wiosła nie mają zdjęć (i nigdy nie będą — świadoma decyzja, w przeciwieństwie do
// kajaków/kamizelek/kasków) i pole `color` z arkusza dotąd nigdzie się nie
// wyświetlało (martwe .gearInlineMeta, patrz project_gear_card_dead_layout w
// pamięci) — zamiast tekstu, ikonka wiosła w rzeczywistym kolorze sztuki,
// widoczna przy KAŻDYM wiośle w KAŻDYM widoku. Dopasowanie po rdzeniu słowa
// (odporne na odmianę/literówki jak przy kategoriach terenowych); nierozpoznany
// kolor dostaje neutralny szary — nigdy brak ikonki, gdy pole koloru jest wypełnione.
// Wiosła bywają dwukolorowe (np. "żółty/niebieski") — rozbite na 2 kolory,
// każda łopatka w innym kolorze + zawsze widoczny podpis z dokładnym tekstem
// z arkusza (ikonka sama w sobie może nie oddać niuansu, np. szary vs biały).
const PADDLE_COLOR_KEYWORDS = [
  ["żółt", "#eab308"], ["zółt", "#eab308"], ["zolt", "#eab308"],
  ["niebiesk", "#3b82f6"],
  ["czerwon", "#ef4444"],
  ["ziel", "#22c55e"],
  ["pomarańcz", "#f97316"], ["pomarancz", "#f97316"],
  ["fiolet", "#a855f7"],
  ["różow", "#ec4899"], ["rozow", "#ec4899"],
  ["szar", "#9ca3af"],
  ["czarn", "#52525b"],
  ["biał", "#f8fafc"], ["bial", "#f8fafc"],
];

function resolvePaddleColorHex(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return null;
  for (const [needle, hex] of PADDLE_COLOR_KEYWORDS) {
    if (s.includes(needle)) return hex;
  }
  return "#71717a"; // kolor rozpoznany w danych, ale nieznany nam słownikowo — neutralny szary zamiast braku ikonki
}

// Rozbija "żółty/niebieski", "żółty i niebieski", "żółty, niebieski" ORAZ polskie
// przymiotniki złożone typu "czarno-różowy" (myślnik) na maks. 2 kolory (łopatka
// 1 / łopatka 2). Jeden kolor → obie łopatki tym samym kolorem. Uwaga: dzielimy
// na myślniku PRZED sprawdzeniem słownika kolorów, więc "czarno-różowy" trafia
// jako dwa osobne kawałki ("czarno", "różowy"), z których każdy nadal pasuje po
// rdzeniu (np. "czarno".includes("czarn")) — inaczej pierwszy pasujący rdzień w
// PADDLE_COLOR_KEYWORDS (tu: "różow") "wygrywałby" cały napis i drugi kolor by zniknął.
function paddleColorHexPair(label) {
  const parts = label.split(/\s*[/,+-]\s*|\s+i\s+/i).map((p) => p.trim()).filter(Boolean);
  const hex1 = resolvePaddleColorHex(parts[0] || label);
  const hex2 = parts[1] ? resolvePaddleColorHex(parts[1]) : hex1;
  return [hex1, hex2];
}

// Jedno pióro (nie całe wiosło z trzonkiem — dwie łopatki na patyku wyglądały jak
// hantel, feedback użytkownika 07.09.2026). Kolor dzielony klipem na lewą/prawą
// połowę pióra — jeden kolor wypełnia obie połówki tym samym odcieniem.
let paddleBladeClipSeq = 0;
function paddleColorSvg(hex1, hex2) {
  const clipId = `paddleBladeClip${paddleBladeClipSeq++}`;
  const blade = "M12 2C16 2 18 6.5 18 11C18 15.5 15.3 19.5 12 22C8.7 19.5 6 15.5 6 11C6 6.5 8 2 12 2Z";
  return `<svg viewBox="0 0 24 24" aria-hidden="true">
      <defs><clipPath id="${clipId}"><path d="${blade}"/></clipPath></defs>
      <g clip-path="url(#${clipId})">
        <rect x="0" y="0" width="12" height="24" fill="${hex1}"/>
        <rect x="12" y="0" width="12" height="24" fill="${hex2}"/>
      </g>
      <path d="${blade}" fill="none" stroke="rgba(0,0,0,0.3)" stroke-width="1"/>
      <line x1="12" y1="7" x2="12" y2="18" stroke="rgba(0,0,0,0.15)" stroke-width="1"/>
    </svg>`;
}

// Kompaktowa wersja (wiersze: Panel kierownika, picker "Zgłoś uszkodzenie") — sama
// ikonka + podpis w tooltipie (najechanie myszką), bez miejsca na widoczny tekst.
function paddleColorIconHtml(colorRaw) {
  const label = String(colorRaw || "").trim();
  if (!label) return "";
  const [hex1, hex2] = paddleColorHexPair(label);
  return `<span class="paddleColorIcon" title="Kolor: ${escapeAttr(label)}">${paddleColorSvg(hex1, hex2)}</span>`;
}

// Wersja "w miejscu zdjęcia" (karta głównej listy, renderPaddleCard) — ta sama
// pozycja w layoucie co .gearImgs u kajaków/kamizelek/kasków (lewa kolumna karty,
// .gearCardInner: grid-template-columns 76px 1fr), z zawsze WIDOCZNYM podpisem
// koloru pod ikonką (nie tylko tooltip) — kluczowe przy dwukolorowych wiosłach.
function paddleColorSlotHtml(colorRaw) {
  const label = String(colorRaw || "").trim();
  if (!label) return "";
  const [hex1, hex2] = paddleColorHexPair(label);
  return `
    <div class="gearImgs gearImgsSingle">
      <div class="paddleColorPh">
        ${paddleColorSvg(hex1, hex2)}
        <div class="paddleColorPhLabel">${escapeHtml(label)}</div>
      </div>
    </div>
  `;
}

// Ikonka kasku w rzeczywistym kolorze sztuki — sam kształt (kopuła + rondo), bez
// podziału na dwie połówki jak przy wiośle (kaski nie bywają dwukolorowe w danych).
// Ten sam słownik kolorów co wiosła (PADDLE_COLOR_KEYWORDS), reużyty 1:1.
function helmetColorSvg(hex) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 15C3 8.9 7 4 12 4C17 4 21 8.9 21 15Z" fill="${hex}" stroke="rgba(0,0,0,0.3)" stroke-width="1"/>
      <rect x="2" y="14" width="20" height="3" rx="1.5" fill="${hex}" stroke="rgba(0,0,0,0.3)" stroke-width="1"/>
      <path d="M12 5V14" stroke="rgba(0,0,0,0.18)" stroke-width="1"/>
    </svg>`;
}

function helmetColorIconHtml(colorRaw) {
  const label = String(colorRaw || "").trim();
  if (!label) return "";
  const hex = resolvePaddleColorHex(label);
  return `<span class="paddleColorIcon" title="Kolor: ${escapeAttr(label)}">${helmetColorSvg(hex)}</span>`;
}

// ── Widok masowego dodawania sprzętu na imprezę klubową ──────────────────────
// Osobny ekran (routeId="club-event", z osobnego kafelka na stronie głównej dla
// aktywnego kierownika) — bez kalendarza (daty = daty imprezy, ustalone serwerowo),
// bez klikania pojedynczych kart. WSZYSTKIE kategorie (kajaki i drobny sprzęt)
// obsłużone identycznie: zwarta lista z checkboxami. Trwała, EDYTOWALNA lista
// (feedback użytkownika 04.09.2026 — potrzeby na imprezę się zmieniają): przy
// wejściu wczytujemy istniejącą rezerwację na tę imprezę (jeśli już jakaś jest)
// i preselectujemy jej pozycje; "Rezerwuj" nadpisuje PEŁNĄ listę przedmiotów tej
// samej rezerwacji (patrz UPDATE_BUNDLE_RESERVATION_ITEMS_URL), zamiast tworzyć
// kolejną osobną za każdym razem. Przyciski "Rezerwuj"/"Anuluj" na samej górze,
// przed listą przewijaną — na mobile poprzednia wersja (przycisk na dole, po
// całej liście) była poza ekranem bez przewinięcia całej strony.
async function renderClubEventBulkView({ viewEl, ctx, label }) {
  if (!ctx?.idToken) {
    viewEl.innerHTML = `<div class="card center"><h2>${escapeHtml(label)}</h2><p>Brak tokenu sesji. Odśwież stronę.</p></div>`;
    return;
  }

  const events = Array.isArray(ctx?.session?.activeKierownikEvents) ? ctx.session.activeKierownikEvents : [];
  const isEligible = events.length > 0;

  if (!isEligible) {
    viewEl.innerHTML = `
      <div class="card center">
        <h2>Sprzęt na imprezę klubową</h2>
        <p class="hint">Nie jesteś obecnie kierownikiem żadnej zatwierdzonej imprezy klubowej.</p>
        <button type="button" class="ghost" id="clubEventBackBtn" style="margin-top:12px;">Wróć</button>
      </div>
    `;
    viewEl.querySelector("#clubEventBackBtn")?.addEventListener("click", () => { window.location.hash = "#home/home"; });
    return;
  }

  // Jedna osoba może być kierownikiem kilku imprez klubowych naraz — wybór
  // widoczny tylko gdy jest więcej niż jedna, żeby przy jednej imprezie
  // zachowanie zostało identyczne jak wcześniej (bez dropdowna).
  let selectedEvent = events[0];

  viewEl.innerHTML = `
    <div class="card wide">
      <div class="moduleHeader">
        <h2 id="clubEventTitle"></h2>
        <div class="moduleNav">
          <button type="button" class="moduleNavBtn" data-mod-home title="Strona główna">${NAV_HOME_SVG}</button>
        </div>
      </div>

      <div id="clubEventPicker" class="hidden" style="margin:8px 0;">
        <label for="clubEventSelect" style="display:block; font-size:13px; color:var(--text-muted,#888); margin-bottom:4px;">Impreza:</label>
        <select id="clubEventSelect" style="width:100%;">
          ${events.map((e) => `<option value="${escapeAttr(e.id)}">${escapeHtml(e.name)} (${escapeHtml(formatDatePLFromIso(e.startDate))} – ${escapeHtml(formatDatePLFromIso(e.endDate))})</option>`).join("")}
        </select>
      </div>

      <div class="actions clubEventActionsTop">
        <button id="clubEventSaveBtn" type="button" class="primary" disabled>Rezerwuj</button>
        <button id="clubEventCancelBtn" type="button" class="ghost ghostCancel">Anuluj</button>
      </div>

      <div class="clubEventDeleteRow">
        <button id="clubEventDeleteBtn" type="button" class="ghost ghostDanger hidden">Usuń rezerwację</button>
      </div>

      <div class="hint" id="clubEventTermHint" style="margin:10px 0;"></div>

      <div id="clubEventOk" class="ok hidden" style="margin-bottom:10px;"></div>
      <div id="clubEventErr" class="err hidden" style="margin-bottom:10px;"></div>

      <div id="clubEventSummary" class="clubEventSummary"></div>

      <div class="gearTabs" role="tablist" aria-label="Kategorie sprzętu">
        ${GEAR_TABS.map((tab, idx) => `
          <button
            type="button"
            class="gearTab${idx === 0 ? " active" : ""}"
            data-clubevent-tab="${escapeAttr(tab.id)}"
            aria-pressed="${idx === 0 ? "true" : "false"}"
            title="${escapeAttr(tab.label)}"
          >
            <span class="gearTabIcon">${gearTabIcon(tab.id)}</span>
            <span class="gearTabLabel">${escapeHtml(tab.label)}</span>
          </button>
        `).join("")}
      </div>

      <div id="clubEventCatBody" style="margin-top:12px;"></div>
    </div>
  `;

  viewEl.querySelector("[data-mod-home]")?.addEventListener("click", () => { window.location.hash = "#home/home"; });

  const catBodyEl = viewEl.querySelector("#clubEventCatBody");
  const summaryEl = viewEl.querySelector("#clubEventSummary");
  const saveBtn = viewEl.querySelector("#clubEventSaveBtn");
  const cancelBtn = viewEl.querySelector("#clubEventCancelBtn");
  const deleteBtn = viewEl.querySelector("#clubEventDeleteBtn");
  const okEl = viewEl.querySelector("#clubEventOk");
  const errEl = viewEl.querySelector("#clubEventErr");
  const titleEl = viewEl.querySelector("#clubEventTitle");
  const termHintEl = viewEl.querySelector("#clubEventTermHint");
  const pickerEl = viewEl.querySelector("#clubEventPicker");
  const pickerSelectEl = viewEl.querySelector("#clubEventSelect");

  const setErr = (msg) => { errEl.textContent = String(msg || ""); errEl.classList.toggle("hidden", !errEl.textContent); };
  const setOk = (msg) => { okEl.textContent = String(msg || ""); okEl.classList.toggle("hidden", !okEl.textContent); };

  if (events.length > 1) pickerEl.classList.remove("hidden");

  const applySelectedEventToHeader = () => {
    const eventName = String(selectedEvent?.name || "").trim();
    titleEl.textContent = eventName ? `Sprzęt na „${eventName}”` : "Sprzęt na imprezę klubową";
    termHintEl.innerHTML = `Termin: <strong>${escapeHtml(formatDatePLFromIso(selectedEvent.startDate))} – ${escapeHtml(formatDatePLFromIso(selectedEvent.endDate))}</strong> (daty imprezy, bezpłatnie, bez limitu ilości). Listę można edytować dowolnie — odznacz pozycję, aby ją usunąć z rezerwacji.`;
  };
  applySelectedEventToHeader();

  // Stan per kategoria: { loaded, items, selectedIds: Set }
  const state = new Map(GEAR_TABS.map((t) => [t.id, {
    loaded: false,
    items: [],
    selectedIds: new Set(),
  }]));
  let activeCat = GEAR_TABS[0].id;

  // Istniejąca rezerwacja na WYBRANĄ imprezę (jeśli kierownik już coś zapisał
  // wcześniej) — rozpoznana po eventId (MY_RESERVATIONS_URL zwraca surowy
  // dokument Firestore, eventId już tam jest). Od tego momentu "Rezerwuj"
  // EDYTUJE listę tej rezerwacji zamiast tworzyć kolejną osobną.
  let existingReservationId = null;
  let baseline = new Map(GEAR_TABS.map((t) => [t.id, new Set()]));

  const isDirty = () => GEAR_TABS.some((t) => {
    const cur = state.get(t.id).selectedIds;
    const base = baseline.get(t.id);
    if (cur.size !== base.size) return true;
    for (const id of cur) if (!base.has(id)) return true;
    return false;
  });

  const snapshotBaseline = () => {
    baseline = new Map(GEAR_TABS.map((t) => [t.id, new Set(state.get(t.id).selectedIds)]));
  };

  // Cache nazw wyświetlanych "Nazwa (nr X)" per pozycja (klucz "{kategoria}/{id}") — zasilany
  // ZARÓWNO z już zapisanej rezerwacji (itemLabel/itemNumber są w niej zdenormalizowane, więc
  // podgląd nie wymaga wczytania dostępności każdej kategorii z osobna), JAK I z list
  // dostępności odwiedzonych zakładek (nowo zaznaczana pozycja zawsze pochodzi z widocznej
  // listy, więc w chwili zaznaczenia jej etykieta już tu trafia). Dzięki temu podsumowanie
  // "do wygodnej weryfikacji" (feedback użytkownika 04.09.2026) działa natychmiast, bez
  // konieczności eager-loadingu wszystkich 6 kategorii na starcie ekranu.
  const labelCache = new Map();
  const cacheKey = (cat, id) => `${cat}/${id}`;
  const formatItemLabelFromParts = (labelRaw, numberRaw, id) => {
    const number = String(numberRaw || "").trim();
    const baseLabel = String(labelRaw || "").trim() || number || id;
    return number && baseLabel !== number ? `${baseLabel} (nr ${number})` : baseLabel;
  };
  const formatItemLabel = (cat, id) => {
    const key = cacheKey(cat, id);
    if (labelCache.has(key)) return labelCache.get(key);
    const it = state.get(cat)?.items?.find((x) => String(x?.id || "") === id);
    if (it) {
      const lbl = formatItemLabelFromParts(it.label, it.number, id);
      labelCache.set(key, lbl);
      return lbl;
    }
    return id;
  };

  const loadExisting = async () => {
    try {
      const resp = await apiGetJson({ url: MY_RESERVATIONS_URL, idToken: ctx.idToken });
      const items = Array.isArray(resp?.items) ? resp.items : [];
      const mine = items.find((r) => (
        String(r?.status || "") === "active" &&
        String(r?.eventId || "") === selectedEvent.id
      ));
      if (mine) {
        existingReservationId = String(mine.id || "");
        for (const it of Array.isArray(mine.items) ? mine.items : []) {
          const cat = String(it?.category || "").toLowerCase();
          const id = String(it?.itemId || "");
          if (state.has(cat) && id) {
            state.get(cat).selectedIds.add(id);
            labelCache.set(cacheKey(cat, id), formatItemLabelFromParts(it?.itemLabel, it?.itemNumber, id));
          }
        }
      }
    } catch (e) {
      // Brak podglądu istniejącej rezerwacji nie blokuje utworzenia nowej — cichy fallback.
    }
    snapshotBaseline();
  };

  const resolvedCount = (cat) => state.get(cat)?.selectedIds.size || 0;

  const updateSummaryAndButton = () => {
    saveBtn.textContent = existingReservationId ? "Edytuj" : "Rezerwuj";
    deleteBtn.classList.toggle("hidden", !existingReservationId);

    const dirty = isDirty();
    const catsWithItems = GEAR_TABS
      .map((t) => ({ tab: t, ids: Array.from(state.get(t.id).selectedIds) }))
      .filter((x) => x.ids.length > 0);

    let statusLine;
    if (!catsWithItems.length) {
      statusLine = "Nic jeszcze nie wybrano.";
    } else if (existingReservationId && !dirty) {
      statusLine = "Zapisano na imprezę:";
    } else if (existingReservationId && dirty) {
      statusLine = "Niezapisane zmiany (kliknij „Edytuj”, aby zapisać):";
    } else {
      statusLine = "Wybrano (kliknij „Rezerwuj”, aby zapisać):";
    }

    // Podsumowanie podzielone na kategorie — do wygodnej weryfikacji całej listy na
    // imprezę bez przełączania zakładek (feedback użytkownika 04.09.2026).
    const blocksHtml = catsWithItems.map(({ tab, ids }) => {
      const labels = ids.map((id) => formatItemLabel(tab.id, id)).sort((a, b) => a.localeCompare(b, "pl"));
      return `
        <div class="clubEventSummaryBlock">
          <div class="clubEventSummaryCatTitle">${escapeHtml(tab.label)} — ${ids.length} szt.</div>
          <ul class="clubEventSummaryList">${labels.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>
        </div>
      `;
    }).join("");

    summaryEl.innerHTML = `<div class="clubEventSummaryStatus">${escapeHtml(statusLine)}</div>${blocksHtml}`;

    const total = GEAR_TABS.reduce((sum, t) => sum + resolvedCount(t.id), 0);
    saveBtn.disabled = total === 0 || !dirty;
  };

  const loadCategory = async (cat) => {
    const s = state.get(cat);
    if (s.loaded) return;
    catBodyEl.innerHTML = `<div class="hint">Ładuję dostępność...</div>`;
    try {
      const url = `${GEAR_ITEM_AVAILABILITY_URL}?category=${encodeURIComponent(cat)}&startDate=${encodeURIComponent(selectedEvent.startDate)}&endDate=${encodeURIComponent(selectedEvent.endDate)}`;
      const resp = await apiGetJson({ url, idToken: ctx.idToken });
      s.items = Array.isArray(resp?.items) ? resp.items : [];
      s.loaded = true;
    } catch (e) {
      catBodyEl.innerHTML = `<div class="err">${escapeHtml(mapUserFacingApiError(e, "Nie udało się załadować dostępności."))}</div>`;
      return;
    }
  };

  const renderCategoryBody = (cat) => {
    const s = state.get(cat);

    if (!s.items.length) {
      catBodyEl.innerHTML = `<div class="hint">Brak sprzętu w tej kategorii.</div>`;
      return;
    }

    // Checkboxy per sztuka, identycznie dla każdej kategorii (kajaki i drobny
    // sprzęt). Świadomie BEZ skrótu "zaznacz pierwsze N wolnych" — kierownik
    // ma zawsze wskazać konkretne numery, nie zlecać systemowi dowolny wybór.
    const rows = s.items.map((it) => {
      const id = String(it?.id || "");
      const checked = s.selectedIds.has(id);
      // "zajęty" oznacza zablokowane przez CUDZĄ rezerwację — jeśli pozycja jest
      // już zaznaczona (czyli moja, wczytana z istniejącej rezerwacji na tę
      // imprezę), serwer i tak zgłasza ją jako niedostępną (bo koliduje z... samą
      // sobą), więc tu świadomie ignorujemy tę flagę, by dało się ją odznaczyć.
      const isAvail = it?.isAvailableForRange !== false || checked;
      // Numer inwentarzowy MUSI być widoczny — sprzęt jest fizycznie
      // identyfikowany po numerze, nie po nazwie modelu (ta bywa taka sama
      // dla wielu sztuk tego samego typu). Ten sam wzorzec "Nazwa (nr X)"
      // co buildKayakTitle() w my_reservations_module.js. Świadomie NIC
      // więcej (bez zakresu wag itp.) — tylko nazwa + numer, dla każdej kategorii.
      const displayLabel = formatItemLabelFromParts(it?.label, it?.number, id);
      labelCache.set(cacheKey(cat, id), displayLabel);
      return `
        <label class="clubEventItemRow${isAvail ? "" : " clubEventItemRowDisabled"}">
          <input type="checkbox" data-clubevent-item="${escapeAttr(id)}" ${checked ? "checked" : ""} ${isAvail ? "" : "disabled"} />
          ${terrainCategoryBadgeHtml(it?.terrainCategories)}
          ${cat === "paddles" ? paddleColorIconHtml(it?.color) : ""}
          ${cat === "helmets" ? helmetColorIconHtml(it?.color) : ""}
          <span>${escapeHtml(displayLabel)}</span>
          ${isAvail ? "" : `<span class="badge danger">zajęty</span>`}
        </label>
      `;
    }).join("");

    // Legenda tylko z kategoriami faktycznie występującymi w tej kategorii sprzętu
    // (np. wiosła nigdy nie mają "sea"/torowo-morskiej — pokazywanie jej było mylące).
    const presentTerrainKeys = [...new Set(s.items.flatMap((it) => it?.terrainCategories || []))];

    catBodyEl.innerHTML = `
      ${presentTerrainKeys.length ? terrainCategoryLegendHtml(presentTerrainKeys) : ""}
      <div class="clubEventItemList">${rows}</div>
    `;

    catBodyEl.querySelectorAll("[data-clubevent-item]").forEach((el) => {
      el.addEventListener("change", () => {
        const id = el.getAttribute("data-clubevent-item");
        if (el.checked) s.selectedIds.add(id); else s.selectedIds.delete(id);
        updateSummaryAndButton();
      });
    });
  };

  const showCategory = async (cat) => {
    activeCat = cat;
    viewEl.querySelectorAll("[data-clubevent-tab]").forEach((btn) => {
      const isActive = btn.getAttribute("data-clubevent-tab") === cat;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", isActive ? "true" : "false");
    });
    await loadCategory(cat);
    renderCategoryBody(cat);
  };

  // Dostępność każdej kategorii jest wczytywana TYLKO RAZ per wizyta na zakładce
  // (loadCategory ma `if (s.loaded) return`) — świadomie, żeby nie odpytywać API
  // przy każdym przełączeniu zakładki. Ale to oznacza, że po zapisaniu/edycji/
  // usunięciu rezerwacji flaga "zajęty" w JUŻ wczytanych kategoriach staje się
  // NIEAKTUALNA (odzwierciedla stan sprzed zmiany) — bug zgłoszony przez
  // użytkownika 04.09.2026: rzutka pokazywała się jako zajęta mimo usunięcia jej
  // z rezerwacji. Naprawa: po KAŻDEJ udanej zmianie (zapis/edycja/usunięcie)
  // unieważniamy cache wszystkich kategorii i odświeżamy aktualnie widoczną.
  const invalidateAvailabilityAndRefresh = async () => {
    for (const s of state.values()) {
      s.loaded = false;
      s.items = [];
    }
    await loadCategory(activeCat);
    renderCategoryBody(activeCat);
  };

  viewEl.querySelectorAll("[data-clubevent-tab]").forEach((btn) => {
    btn.addEventListener("click", () => showCategory(btn.getAttribute("data-clubevent-tab")));
  });

  // Przełączenie na inną imprezę (gdy kierownik prowadzi kilka naraz) — osobny
  // termin, osobna (albo brak) istniejąca rezerwacja, dostępność sprzętu do
  // przeładowania w całości (daty się zmieniły).
  const switchEvent = async (eventId) => {
    selectedEvent = events.find((e) => e.id === eventId) || events[0];
    applySelectedEventToHeader();
    existingReservationId = null;
    for (const s of state.values()) { s.loaded = false; s.items = []; s.selectedIds = new Set(); }
    baseline = new Map(GEAR_TABS.map((t) => [t.id, new Set()]));
    setErr(""); setOk("");
    await loadExisting();
    await showCategory(activeCat);
    updateSummaryAndButton();
  };

  pickerSelectEl?.addEventListener("change", () => switchEvent(pickerSelectEl.value));

  saveBtn.addEventListener("click", async () => {
    setErr(""); setOk("");

    const items = [];
    for (const t of GEAR_TABS) {
      const s = state.get(t.id);
      for (const id of s.selectedIds) items.push({ itemId: id, category: t.id });
    }

    if (!items.length) {
      setErr(existingReservationId ?
        "Wybierz przynajmniej jedną pozycję albo użyj przycisku „Usuń rezerwację” poniżej, aby zrezygnować z całego sprzętu na imprezę." :
        "Wybierz przynajmniej jedną pozycję.");
      return;
    }

    saveBtn.disabled = true;
    try {
      let resp;
      if (existingReservationId) {
        resp = await apiPostJson({
          url: UPDATE_BUNDLE_RESERVATION_ITEMS_URL,
          idToken: ctx.idToken,
          body: { reservationId: existingReservationId, items },
        });
      } else {
        resp = await apiPostJson({
          url: CREATE_BUNDLE_RESERVATION_URL,
          idToken: ctx.idToken,
          body: {
            items,
            starterCategory: items[0].category,
            starterItemId: items[0].itemId,
            asClubEvent: true,
            eventId: selectedEvent.id,
          },
        });
        existingReservationId = String(resp?.reservationId || "") || existingReservationId;
      }
      setOk(`Zapisano listę sprzętu na imprezę klubową (bezpłatnie) — liczba pozycji: ${items.length}.`);
      snapshotBaseline();
      await invalidateAvailabilityAndRefresh();
    } catch (e) {
      setErr(mapUserFacingApiError(e, "Nie udało się zapisać rezerwacji."));
    } finally {
      updateSummaryAndButton();
    }
  });

  cancelBtn.addEventListener("click", () => {
    if (isDirty() && !window.confirm("Masz niezapisane zmiany na liście — na pewno wyjść bez zapisywania?")) {
      return;
    }
    window.location.hash = "#home/home";
  });

  deleteBtn.addEventListener("click", async () => {
    if (!existingReservationId) return;
    if (!window.confirm("Na pewno usunąć całą rezerwację sprzętu na tę imprezę? Tej operacji nie można cofnąć.")) {
      return;
    }
    setErr(""); setOk("");
    deleteBtn.disabled = true;
    try {
      await apiPostJson({
        url: CANCEL_RESERVATION_URL,
        idToken: ctx.idToken,
        body: { reservationId: existingReservationId },
      });
      existingReservationId = null;
      for (const s of state.values()) s.selectedIds = new Set();
      snapshotBaseline();
      await invalidateAvailabilityAndRefresh();
      setOk("Rezerwacja usunięta.");
    } catch (e) {
      setErr(mapUserFacingApiError(e, "Nie udało się usunąć rezerwacji."));
    } finally {
      deleteBtn.disabled = false;
      updateSummaryAndButton();
    }
  });

  await loadExisting();
  await showCategory(activeCat);
  updateSummaryAndButton();
}

// ──────────────────────────────────────────────────────────────────────────────
// Zgłaszanie uszkodzeń — wybór kategorii+sztuki (reużywa te same listy co
// główny widok, GEAR_URL+category, patrz loadGear() wyżej) i modal zgłoszenia
// (2 kategorie: "Można używać" nie blokuje, "Trzeba naprawić" blokuje
// rezerwację do czasu naprawy — patrz gear_damage_service.ts).
// ──────────────────────────────────────────────────────────────────────────────
function formatDamageItemLabel(it) {
  const number = String(it?.number || "").trim();
  const brand = String(it?.brand || "").trim();
  const model = String(it?.model || "").trim();
  const base = [brand, model].filter(Boolean).join(" ") || number || String(it?.id || "");
  return number && base !== number ? `${base} (nr ${number})` : base;
}

// Skaluje zdjęcie do maks. dłuższego boku i koduje jako JPEG — trzyma payload
// requestu (base64 w JSON) daleko poniżej limitu Cloud Functions, bez
// potrzeby resumable-upload/multipart.
function compressImageFile(file, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read_failed"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("decode_failed"));
      img.onload = () => {
        let width = img.naturalWidth;
        let height = img.naturalHeight;
        if (width > height && width > maxDim) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else if (height >= width && height > maxDim) {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        resolve({ dataUrl: canvas.toDataURL("image/jpeg", quality), mimeType: "image/jpeg" });
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

async function renderDamageReportPicker({ viewEl, ctx, id, label }) {
  if (!ctx?.idToken) {
    viewEl.innerHTML = `<div class="card center"><h2>${escapeHtml(label)}</h2><p>Brak tokenu sesji. Odśwież stronę.</p></div>`;
    return;
  }

  // Ekran jest widoczny dla WSZYSTKICH (żeby każdy wiedział, jak zgłaszanie
  // uszkodzeń wygląda) — tylko wysyłka jest ograniczona rolą (feedback
  // użytkownika 07.09.2026: "mogą zobaczyć jak zgłaszamy uszkodzenia ale nie
  // mogą ich zgłaszać"). Ten sam wzorzec co disabled-kafelek na ekranie startowym
  // modułu, przeniesiony o poziom niżej — na przycisk "Wyślij zgłoszenie" w modalu.
  const roleKey = String(ctx?.session?.role_key || "");
  const canSubmitDamageReport = DAMAGE_REPORTER_ROLES.includes(roleKey);

  viewEl.innerHTML = `
    <div class="card wide">
      <div class="moduleHeader">
        <h2>Zgłoś uszkodzenie</h2>
        <div class="moduleNav">
          <button type="button" class="moduleNavBtn" data-mod-back title="Wróć">${NAV_BACK_SVG}</button>
          <button type="button" class="moduleNavBtn" data-mod-home title="Strona główna">${NAV_HOME_SVG}</button>
        </div>
      </div>

      <p class="hint">Wybierz kategorię i sztukę, na której zauważono uszkodzenie.</p>

      <div class="gearTabs" role="tablist" aria-label="Kategorie sprzętu">
        ${GEAR_TABS.map((tab, idx) => `
          <button
            type="button"
            class="gearTab${idx === 0 ? " active" : ""}"
            data-damage-tab="${escapeAttr(tab.id)}"
            aria-pressed="${idx === 0 ? "true" : "false"}"
            title="${escapeAttr(tab.label)}"
          >
            <span class="gearTabIcon">${gearTabIcon(tab.id)}</span>
            <span class="gearTabLabel">${escapeHtml(tab.label)}</span>
          </button>
        `).join("")}
      </div>

      <div id="damageItemErr" class="err hidden" style="margin-top:12px;"></div>
      <div id="damageItemList" style="margin-top:12px;"></div>
    </div>

    <div id="gearDamageModal" class="gearModal hidden" aria-hidden="true">
      <div class="gearModalBackdrop" data-damage-modal-close></div>
      <div class="gearModalCard">
        <div class="gearModalTop">
          <div class="damageModalHeading">
            <div class="damageModalSlogan">„To nie jest klub dla słabego sprzętu”</div>
            <h3 id="gearDamageModalTitle"></h3>
          </div>
          <button type="button" class="moduleNavBtn" data-damage-modal-close title="Zamknij">${NAV_BACK_SVG}</button>
        </div>
        <div class="gearModalBody">
          <div class="damageSeverityPicker">
            <button type="button" class="damageSeverityBtn" data-severity="usable">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>
              <span>Da się używać</span>
            </button>
            <button type="button" class="damageSeverityBtn" data-severity="repair">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3"/></svg>
              <span>To się wyklepie</span>
            </button>
            <button type="button" class="damageSeverityBtn" data-severity="dead">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 3a7 7 0 0 0-7 7c0 2.6 1.3 4.4 2.5 5.4V18a1 1 0 0 0 1 1h1v2h1v-2h2v2h1v-2h1a1 1 0 0 0 1-1v-2.6C17.7 14.4 19 12.6 19 10a7 7 0 0 0-7-7z"/>
                <circle cx="9.3" cy="10.3" r="1.3" fill="currentColor" stroke="none"/>
                <circle cx="14.7" cy="10.3" r="1.3" fill="currentColor" stroke="none"/>
                <path d="M10.5 14h3"/>
              </svg>
              <span>Trup</span>
            </button>
          </div>
          <div>
            <label for="damageDescription">Opis</label>
            <textarea id="damageDescription" placeholder="Co się stało?"></textarea>
          </div>
          <div>
            <label>Zdjęcia (opcjonalnie, max 2)</label>
            <div id="damagePhotoRow" style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0;"></div>
            <button type="button" id="damagePhotoAddBtn" class="ghost">Dodaj zdjęcie</button>
            <input id="damagePhotoInput" type="file" accept="image/*" style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;" />
          </div>
          <div id="damageAuthHint" class="hint hidden">Podgląd — zgłaszanie uszkodzeń jest dostępne dla pełnoprawnych członków klubu.</div>
          <div id="damageModalErr" class="err hidden"></div>
          <div id="damageModalOk" class="ok hidden"></div>
        </div>
        <div class="gearModalActions">
          <button type="button" class="ghost ghostCancel" data-damage-modal-close>Anuluj</button>
          <button type="button" class="primary" id="damageSubmitBtn">Wyślij zgłoszenie</button>
        </div>
      </div>
    </div>
  `;

  viewEl.querySelector("[data-mod-home]")?.addEventListener("click", () => { window.location.hash = "#home/home"; });
  viewEl.querySelector("[data-mod-back]")?.addEventListener("click", () => { window.location.hash = `#${id}/kayaks`; });

  const itemErrEl = viewEl.querySelector("#damageItemErr");
  const itemListEl = viewEl.querySelector("#damageItemList");
  const modalEl = viewEl.querySelector("#gearDamageModal");
  const modalTitleEl = viewEl.querySelector("#gearDamageModalTitle");
  const descriptionEl = viewEl.querySelector("#damageDescription");
  const photoRowEl = viewEl.querySelector("#damagePhotoRow");
  const photoInputEl = viewEl.querySelector("#damagePhotoInput");
  const photoAddBtn = viewEl.querySelector("#damagePhotoAddBtn");
  const authHintEl = viewEl.querySelector("#damageAuthHint");
  const severityBtns = Array.from(viewEl.querySelectorAll("[data-severity]"));
  const modalErrEl = viewEl.querySelector("#damageModalErr");
  const modalOkEl = viewEl.querySelector("#damageModalOk");
  const submitBtn = viewEl.querySelector("#damageSubmitBtn");

  let activeCat = GEAR_TABS[0].id;
  let modalCtx = null; // {category, itemId, itemLabel}
  let selectedPhotos = []; // [{dataUrl, mimeType}]
  let selectedSeverity = "usable";

  const closeModal = () => {
    modalEl.classList.add("hidden");
    modalEl.setAttribute("aria-hidden", "true");
  };

  const setSeverity = (value) => {
    selectedSeverity = value;
    severityBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-severity") === value);
    });
  };

  severityBtns.forEach((btn) => {
    btn.addEventListener("click", () => setSeverity(btn.getAttribute("data-severity")));
  });

  const renderPhotoRow = () => {
    photoRowEl.innerHTML = selectedPhotos.map((p, idx) => `
      <div style="position:relative;">
        <img src="${p.dataUrl}" style="width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--border);display:block;" />
        <button type="button" data-remove-photo="${idx}" class="moduleNavBtn" style="position:absolute;top:-8px;right:-8px;width:22px;height:22px;border-radius:999px;">×</button>
      </div>
    `).join("");
    photoRowEl.querySelectorAll("[data-remove-photo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedPhotos.splice(Number(btn.getAttribute("data-remove-photo")), 1);
        renderPhotoRow();
      });
    });
    photoAddBtn.style.display = selectedPhotos.length >= 2 ? "none" : "";
  };

  photoAddBtn.addEventListener("click", () => photoInputEl.click());

  const openDamageModal = ({ category, itemId, itemLabel }) => {
    modalCtx = { category, itemId, itemLabel };
    selectedPhotos = [];
    renderPhotoRow();
    descriptionEl.value = "";
    modalErrEl.textContent = "";
    modalErrEl.classList.add("hidden");
    modalOkEl.textContent = "";
    modalOkEl.classList.add("hidden");
    setSeverity("usable");
    modalTitleEl.textContent = itemLabel;
    // Podgląd dla wszystkich — wysyłka tylko dla uprawnionej roli (feedback
    // użytkownika 07.09.2026). Reszta formularza zostaje interaktywna, żeby
    // dało się faktycznie zobaczyć, jak wygląda zgłaszanie, nie tylko pusty ekran.
    submitBtn.disabled = !canSubmitDamageReport;
    submitBtn.textContent = "Wyślij zgłoszenie";
    authHintEl.classList.toggle("hidden", canSubmitDamageReport);
    modalEl.classList.remove("hidden");
    modalEl.setAttribute("aria-hidden", "false");
  };

  viewEl.querySelectorAll("[data-damage-modal-close]").forEach((el) => {
    el.addEventListener("click", closeModal);
  });

  photoInputEl.addEventListener("change", async () => {
    const file = photoInputEl.files?.[0];
    photoInputEl.value = "";
    if (!file || selectedPhotos.length >= 2) return;
    try {
      selectedPhotos.push(await compressImageFile(file, 1280, 0.7));
      renderPhotoRow();
    } catch {
      modalErrEl.textContent = "Nie udało się przetworzyć zdjęcia.";
      modalErrEl.classList.remove("hidden");
    }
  });

  submitBtn.addEventListener("click", async () => {
    if (!modalCtx) return;
    const description = descriptionEl.value.trim();
    if (!description) {
      modalErrEl.textContent = "Opis jest wymagany.";
      modalErrEl.classList.remove("hidden");
      return;
    }
    const severity = selectedSeverity;

    modalErrEl.classList.add("hidden");
    modalOkEl.classList.add("hidden");
    submitBtn.disabled = true;
    submitBtn.textContent = "Wysyłanie...";

    try {
      await apiPostJson({
        url: SUBMIT_DAMAGE_REPORT_URL,
        idToken: ctx.idToken,
        body: {
          category: modalCtx.category,
          itemId: modalCtx.itemId,
          severity,
          description,
          photos: selectedPhotos.map((p) => ({ data: p.dataUrl, mimeType: p.mimeType })),
        },
      });
      modalOkEl.textContent = "Zgłoszenie wysłane. Dziękujemy!";
      modalOkEl.classList.remove("hidden");
      submitBtn.textContent = "Wysłano";
      // Zgłoszenie jest czysto informacyjne — nie zmienia dostępności sztuki (dostępność
      // reguluje wyłącznie arkusz + sync), więc lista pozycji nie wymaga przeładowania.
      setTimeout(closeModal, 900);
    } catch (e) {
      modalErrEl.textContent = mapUserFacingApiError(e, "Nie udało się wysłać zgłoszenia.");
      modalErrEl.classList.remove("hidden");
      submitBtn.disabled = false;
      submitBtn.textContent = "Wyślij zgłoszenie";
    }
  });

  const renderItems = (category, items) => {
    if (!items.length) {
      itemListEl.innerHTML = `<div class="hint">Brak sprzętu w tej kategorii.</div>`;
      return;
    }
    itemListEl.innerHTML = `
      <div class="clubEventItemList">
        ${items.map((it) => `
          <button type="button" class="clubEventItemRow gearDamageItemBtn" data-damage-item="${escapeAttr(String(it?.id || ""))}">
            ${category === "paddles" ? paddleColorIconHtml(it?.color) : ""}
            <span>${escapeHtml(formatDamageItemLabel(it))}</span>
          </button>
        `).join("")}
      </div>
    `;
    itemListEl.querySelectorAll("[data-damage-item]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const itemId = btn.getAttribute("data-damage-item");
        const it = items.find((x) => String(x?.id || "") === itemId);
        openDamageModal({ category, itemId, itemLabel: formatDamageItemLabel(it || {}) });
      });
    });
  };

  const loadItems = async (category) => {
    itemListEl.innerHTML = `<div class="hint">Ładuję...</div>`;
    itemErrEl.classList.add("hidden");
    try {
      const url = `${GEAR_URL}?category=${encodeURIComponent(category)}`;
      const resp = await apiGetJson({ url, idToken: ctx.idToken });
      const items = category === "kayaks" ?
        (Array.isArray(resp?.kayaks) ? resp.kayaks : []) :
        (Array.isArray(resp?.items) ? resp.items : []);
      renderItems(category, items);
    } catch (e) {
      itemErrEl.textContent = mapUserFacingApiError(e, "Nie udało się pobrać listy sprzętu.");
      itemErrEl.classList.remove("hidden");
      itemListEl.innerHTML = "";
    }
  };

  viewEl.querySelectorAll("[data-damage-tab]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      activeCat = btn.getAttribute("data-damage-tab");
      viewEl.querySelectorAll("[data-damage-tab]").forEach((b) => {
        const isActive = b.getAttribute("data-damage-tab") === activeCat;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
      await loadItems(activeCat);
    });
  });

  await loadItems(activeCat);
}
