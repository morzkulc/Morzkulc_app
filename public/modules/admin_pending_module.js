import { apiGetJson, apiPostJson } from "/core/api_client.js";
import { mapUserFacingApiError } from "/core/user_error_messages.js";
import { setHash } from "/core/router.js";
import { renderReportsPanel } from "/modules/raporty/reports_panel.js";
import { renderKursZgloszeniaPanel } from "/modules/kurs_zgloszenia_panel.js";
import { renderDuesAdminPanel, duesSummaryHtml } from "/modules/dues_admin_panel.js";
import { CLUB_DISPLAY_NAMES } from "/core/club_badges.js";
import { escapeHtml } from "/core/html_utils.js";
import { formatDatePL } from "/core/format_utils.js";

const NAV_BACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`;
const NAV_HOME_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`;

const ADMIN_PENDING_URL = "/api/admin/pending";
const ADMIN_SYNC_CALENDAR_URL = "/api/admin/events/sync-calendar";
const ADMIN_APPROVE_URL = "/api/admin/approve";
const ADMIN_REJECT_URL = "/api/admin/reject";

// Folder Dysku "1_ZARZAD" > "APLIKACJA ARKUSZE" — wszystkie arkusze Google obsługujące
// aplikację (App_SETUP, Sprzęt, Członkowie/Godzinki/Imprezy, Bilans otwarcia, Kilometrówka).
const APP_SHEETS_FOLDER_URL = "https://drive.google.com/drive/folders/1VFvWsHZgglD0Ih-1MlVU56WtXPL7rGxO?usp=drive_link";

export function createAdminPendingModule({ id, type, label, defaultRoute, order, enabled, access }) {
  return {
    id,
    type,
    label,
    defaultRoute,
    order,
    enabled,
    access,

    async render({ viewEl, ctx }) {
      if (!ctx?.idToken) {
        viewEl.innerHTML = `
          <div class="card center">
            <h2>${escapeHtml(label)}</h2>
            <p>Brak tokenu sesji. Odśwież stronę.</p>
          </div>
        `;
        return;
      }

      viewEl.innerHTML = `
        <div class="card wide">
          <div class="moduleHeader">
            <h2>${escapeHtml(label)}</h2>
            <div class="moduleNav">
              <button type="button" class="moduleNavBtn" data-mod-back title="Wróć">${NAV_BACK_SVG}</button>
              <button type="button" class="moduleNavBtn" data-mod-home title="Strona główna">${NAV_HOME_SVG}</button>
            </div>
          </div>

          <div id="duesSummaryBar" class="duesSummaryBar hidden"></div>

          <div class="modTabs" role="tablist">
            <button type="button" class="modTab active" data-tab="skladki">Składki</button>
            <button type="button" class="modTab" data-tab="kurs">Kurs</button>
            <button type="button" class="modTab" data-tab="raporty">Raporty</button>
            <button type="button" class="modTab" data-tab="administracja">Administracja</button>
          </div>

          <div class="modTabPanel hidden" data-panel="administracja">
          <div class="actions" style="margin-top:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button id="adminPendingReloadBtn" type="button" class="moduleNavBtn" title="Odśwież dane"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-3.79"/></svg></button>
            <button id="adminSyncCalendarBtn" type="button">Synchronizuj zatwierdzenia (arkusze + kalendarz)</button>
            <span style="color:var(--text-muted);cursor:help;display:flex;align-items:center;" title="Zatwierdzanie odbywa się w arkuszu Google — poniżej lista oczekujących pozycji. Zatwierdzenia i korekty z arkuszy są pobierane automatycznie codziennie rano (imprezy ok. 04:45, godzinki ok. 05:15, kalendarz 05:00). Przycisk wymusza natychmiastowy sync godzinek, imprez i kalendarza."><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg></span>
            <a href="${escapeHtml(APP_SHEETS_FOLDER_URL)}" target="_blank" rel="noopener" class="moduleNavBtn" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px;padding:0 10px;width:auto;" title="Otwórz w Dysku Google folder ze wszystkimi arkuszami obsługującymi aplikację">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
              Folder z arkuszami aplikacji
            </a>
          </div>
          <div id="adminCalendarMsg" class="hint hidden" style="margin-top:8px;"></div>

          <div id="adminPendingErr" class="err hidden" style="margin-top:12px;"></div>
          <div id="adminPendingContent" style="margin-top:16px;"></div>
          </div>

          <div class="modTabPanel" data-panel="skladki">
            <div id="duesAdminPanel"></div>
          </div>

          <div class="modTabPanel hidden" data-panel="raporty">
            <div id="reportsPanel"></div>
          </div>

          <div class="modTabPanel hidden" data-panel="kurs">
            <div id="kursZgloszeniaPanel"></div>
          </div>
        </div>

        <div id="adminRejectModal" class="gearModal hidden" aria-hidden="true">
          <div class="gearModalBackdrop" data-reject-modal-close></div>
          <div class="gearModalCard">
            <div class="gearModalTop">
              <h3 id="adminRejectModalTitle">Odrzucenie</h3>
              <button type="button" class="moduleNavBtn" data-reject-modal-close title="Zamknij">${NAV_BACK_SVG}</button>
            </div>
            <div class="gearModalBody">
              <p class="hint" id="adminRejectModalHint"></p>
              <div>
                <label for="adminRejectReason">Powód odrzucenia</label>
                <textarea id="adminRejectReason" maxlength="500" placeholder="Napisz, dlaczego odrzucasz — ten tekst trafi mailem do osoby zgłaszającej."></textarea>
              </div>
              <div id="adminRejectModalErr" class="err hidden"></div>
            </div>
            <div class="gearModalActions">
              <button type="button" class="ghost ghostCancel" data-reject-modal-close>Anuluj</button>
              <button type="button" class="primary" id="adminRejectConfirmBtn" disabled>Odrzuć</button>
            </div>
          </div>
        </div>
      `;

      viewEl.querySelector("[data-mod-home]")?.addEventListener("click", () => setHash("home", "home"));
      viewEl.querySelector("[data-mod-back]")?.addEventListener("click", () => setHash("home", "home"));

      const errEl = viewEl.querySelector("#adminPendingErr");
      const contentEl = viewEl.querySelector("#adminPendingContent");
      const reloadBtn = viewEl.querySelector("#adminPendingReloadBtn");

      const setErr = (msg) => {
        errEl.textContent = String(msg || "");
        errEl.classList.toggle("hidden", !errEl.textContent);
      };

      const calendarMsgEl = viewEl.querySelector("#adminCalendarMsg");
      const syncCalendarBtn = viewEl.querySelector("#adminSyncCalendarBtn");
      syncCalendarBtn.addEventListener("click", async () => {
        syncCalendarBtn.disabled = true;
        calendarMsgEl.textContent = "Kolejkuję synchronizację...";
        calendarMsgEl.classList.remove("hidden");
        try {
          await apiPostJson({url: ADMIN_SYNC_CALENDAR_URL, idToken: ctx.idToken, body: {}});
          calendarMsgEl.textContent = "Synchronizacja zakolejkowana (godzinki + imprezy + kalendarz). Odśwież listę za chwilę.";
        } catch (e) {
          calendarMsgEl.textContent = "Błąd: " + mapUserFacingApiError(e, "Nie udało się zakolejkować synchronizacji.");
        } finally {
          syncCalendarBtn.disabled = false;
        }
      });

      const renderContent = (data) => {
        const godzinki = data?.godzinki || { count: 0, items: [] };
        const godzinkiRejected = data?.godzinkiRejected || { count: 0, items: [] };
        const events = data?.events || { count: 0, items: [] };
        const emailIssues = data?.privateKayakEmailIssues || { count: 0, items: [] };
        const unpaidContributions = data?.privateKayakUnpaidContributions || { count: 0, items: [] };
        const deadJobs = data?.deadJobs || { count: 0, items: [] };
        const failedCharges = data?.failedStorageCharges || { count: 0, items: [] };
        const gearSync = data?.gearSync || { hasWarnings: false, perCategory: [], totals: {}, ranAt: null, error: null, blocked: false, privateKayakErrors: [], duplicateIdErrors: [] };
        const negativeBalances = data?.negativeBalances || { count: 0, items: [], error: null };
        const expiredKursants = data?.expiredKursants || { count: 0, items: [], error: null };
        const godzinkiSheetUrl = data?.meta?.godzinkiSheetUrl || null;

        let html = "";

        // Sekcja: sync sprzętu ZABLOKOWANY (duplikaty ID / prywatne kajaki bez maila/daty) — najwyższy priorytet.
        const dupErrors = gearSync.duplicateIdErrors || [];
        const privErrors = gearSync.privateKayakErrors || [];
        const reusedErrors = gearSync.reusedIdErrors || [];
        if (gearSync.blocked && (dupErrors.length || privErrors.length || reusedErrors.length)) {
          html += `<div style="border:1px solid #c0392b;border-left:4px solid #c0392b;border-radius:8px;padding:12px;margin-bottom:20px;background:rgba(192,57,43,0.08);">`;
          html += `<h3 style="margin:0 0 6px;">⛔ Sync sprzętu zablokowany — popraw dane w arkuszu</h3>`;
          html += `<p class="hint" style="margin:0 0 8px;">Dopóki poniższe błędy nie zostaną poprawione, synchronizacja sprzętu nie zapisuje zmian.</p>`;
          if (dupErrors.length) {
            html += `<div style="margin-bottom:6px;"><strong>Zduplikowane ID (krytyczne — nadpisałoby sztukę):</strong></div>`;
            html += `<ul style="margin:0 0 8px;padding-left:18px;">`;
            for (const e of dupErrors) {
              html += `<li style="font-size:13px;">${escapeHtml(e.category)} — ID <strong>${escapeHtml(e.id)}</strong>${e.rowNumber ? ` (wiersz ${escapeHtml(e.rowNumber)})` : ""}</li>`;
            }
            html += `</ul>`;
          }
          if (reusedErrors.length) {
            html += `<div style="margin-bottom:6px;"><strong>ID usuniętej sztuki użyte dla innej (nowa sztuka przejęłaby historię starej):</strong></div>`;
            html += `<ul style="margin:0 0 8px;padding-left:18px;">`;
            for (const e of reusedErrors) {
              html += `<li style="font-size:13px;">${escapeHtml(e.category)} — ID <strong>${escapeHtml(e.id)}</strong>${e.rowNumber ? ` (wiersz ${escapeHtml(e.rowNumber)})` : ""}: w arkuszu „${escapeHtml(e.sheetItem)}”, a to ID należało do „${escapeHtml(e.previousItem)}”${e.scrappedAtIso ? ` (usunięty ${escapeHtml(formatDatePL(e.scrappedAtIso))})` : ""} → nadaj nowe ID <strong>${escapeHtml(e.nextFreeId)}</strong></li>`;
            }
            html += `</ul>`;
          }
          if (privErrors.length) {
            html += `<div style="margin-bottom:6px;"><strong>Prywatne kajaki — braki danych:</strong></div>`;
            html += `<ul style="margin:0;padding-left:18px;">`;
            for (const e of privErrors) {
              html += `<li style="font-size:13px;">${escapeHtml(e.id)} — ${escapeHtml(e.reason)}</li>`;
            }
            html += `</ul>`;
          }
          const nextIds = gearSync.nextFreeIds || [];
          if (nextIds.length) {
            html += `<p class="hint" style="margin:8px 0 0;">Najbliższe wolne ID: ${nextIds.map((x) => `${escapeHtml(x.label)} <strong>${escapeHtml(x.nextFreeId)}</strong>`).join(" · ")}</p>`;
          }
          html += `</div>`;
        }

        // Sekcja: ostrzeżenia synchronizacji sprzętu (duplikaty ID / pominięte wiersze).
        // Widoczna tylko gdy raport sygnalizuje problem — inaczej nie zaśmieca panelu.
        if (gearSync.hasWarnings) {
          const t = gearSync.totals || {};
          const ranStr = gearSync.ranAt ? formatDatePL(gearSync.ranAt.slice(0, 10)) : "—";
          html += `<div style="border:1px solid var(--border);border-left:4px solid #c0392b;border-radius:8px;padding:12px;margin-bottom:20px;background:rgba(192,57,43,0.05);">`;
          html += `<h3 style="margin:0 0 6px;">🛠️ Sprzęt — ostrzeżenia synchronizacji</h3>`;
          html += `<p class="hint" style="margin:0 0 10px;">Ostatni sync sprzętu: ${escapeHtml(ranStr)} · w arkuszu: ${escapeHtml(String(t.sheetRows ?? "—"))} · dodane/zmienione: ${escapeHtml(String(t.upserted ?? "—"))} · zduplikowane ID: ${escapeHtml(String(t.duplicateId ?? 0))} · powtórzone numery: ${escapeHtml(String(t.duplicateNumber ?? 0))}.</p>`;
          for (const cat of (gearSync.perCategory || [])) {
            html += `<div style="margin-bottom:10px;"><strong>${escapeHtml(cat.label || cat.key)}</strong> (${escapeHtml(String(cat.sheetRows))} w arkuszu, ${escapeHtml(String(cat.upserted))} w aplikacji)`;
            if (cat.duplicates?.length) {
              html += `<div class="hint" style="margin:4px 0;">Zduplikowane ID — pominięte (pierwsza sztuka została; nadaj unikalne ID i zsynchronizuj ponownie):</div>`;
              html += `<ul style="margin:0;padding-left:18px;">`;
              for (const d of cat.duplicates) {
                const numModel = [d.number, d.model].filter(Boolean).join(" ");
                html += `<li style="font-size:13px;">ID <strong>${escapeHtml(d.id)}</strong>${numModel ? ` — ${escapeHtml(numModel)}` : ""}${d.rowNumber ? ` (wiersz ${escapeHtml(d.rowNumber)})` : ""}</li>`;
              }
              html += `</ul>`;
            }
            if (cat.duplicateNumbers?.length) {
              html += `<div class="hint" style="margin:4px 0;">Powtórzone numery — różne sztuki wyglądają w aplikacji tak samo (nadaj unikalny numer w arkuszu i zsynchronizuj ponownie):</div>`;
              html += `<ul style="margin:0;padding-left:18px;">`;
              for (const g of cat.duplicateNumbers) {
                const parts = (g.items || []).map((x) => `ID ${escapeHtml(x.id)}${x.model ? ` ${escapeHtml(x.model)}` : ""}${x.rowNumber ? ` (wiersz ${escapeHtml(x.rowNumber)})` : ""}`);
                html += `<li style="font-size:13px;">nr <strong>${escapeHtml(g.number)}</strong>: ${parts.join(", ")}</li>`;
              }
              html += `</ul>`;
            }
            if (cat.photosKeptSameModel?.length) {
              html += `<div class="hint" style="margin:4px 0;">Zdjęcia NIE przeniesione do archiwum — złomowana sztuka ma ten sam numer i model co aktywna (duplikat wiersza / zmiana ID albo wymiana na identyczny model). Jeśli to nowy egzemplarz, usuń stare zdjęcia ręcznie w Storage:</div>`;
              html += `<ul style="margin:0;padding-left:18px;">`;
              for (const x of cat.photosKeptSameModel) {
                html += `<li style="font-size:13px;">nr <strong>${escapeHtml(x.number)}</strong> ${escapeHtml(x.model)}: złomowane ID ${escapeHtml(x.id)}, aktywne ID ${escapeHtml(x.activeId)}</li>`;
              }
              html += `</ul>`;
            }
            if (cat.photosArchiveErrors?.length) {
              html += `<div class="hint" style="margin:4px 0;">Błąd przenoszenia zdjęć złomowanej sztuki do archiwum:</div>`;
              html += `<ul style="margin:0;padding-left:18px;">`;
              for (const x of cat.photosArchiveErrors) {
                html += `<li style="font-size:13px;">nr <strong>${escapeHtml(x.number)}</strong> (ID ${escapeHtml(x.id)}): ${escapeHtml(x.message)}</li>`;
              }
              html += `</ul>`;
            }
            const skips = [];
            if (cat.skippedNoId) skips.push(`bez ID: ${cat.skippedNoId}`);
            if (cat.skippedNotReal) skips.push(`niekompletne (brak numeru/producenta/modelu): ${cat.skippedNotReal}`);
            if (skips.length) html += `<div class="hint" style="margin:4px 0;">Pominięte wiersze — ${escapeHtml(skips.join(" · "))}.</div>`;
            html += `</div>`;
          }
          html += `</div>`;
        } else if (gearSync.error) {
          html += `<p class="err" style="margin-bottom:16px;">Sprzęt — ostrzeżenia synchronizacji: ${escapeHtml(gearSync.error)}</p>`;
        }

        // Panel pokazuje tylko sekcje, w których jest coś do zrobienia (lub błąd) — pusta sekcja
        // nie renderuje nawet nagłówka (decyzja 02.11.2026: „czysty panel”).

        // Sekcja godzinki
        const godzinkiPending = godzinki.pending || [];
        if (godzinki.error || godzinkiPending.length) {
          html += `<div style="display:flex;align-items:baseline;gap:10px;margin-bottom:8px;">`;
          html += `<h3 style="margin:0;">Godzinki do zatwierdzenia (${escapeHtml(String(godzinki.count))})</h3>`;
          if (godzinkiSheetUrl) {
            html += `<a href="${escapeHtml(godzinkiSheetUrl)}" target="_blank" rel="noopener" style="font-size:13px;font-weight:600;">→ Otwórz arkusz</a>`;
          }
          html += `</div>`;
        }
        if (godzinki.error) {
          html += `<p class="err" style="margin-bottom:20px;">${escapeHtml(godzinki.error)}</p>`;
        } else if (godzinkiPending.length) {
          html += `<div style="margin:0 0 20px;">`;
          for (const item of godzinkiPending) {
            const label = item.type === "purchase" ? "wykup salda ujemnego" : "godzinki";
            const reason = item.reason ? ` — „${escapeHtml(item.reason)}”` : "";
            html += `
              <div class="gearCard" style="margin-bottom:8px;">
                <div class="approvalCard">
                  <div class="approvalCardMain">
                    <div class="approvalCardTitle">${escapeHtml(item.displayName)} — ${escapeHtml(String(item.amount))} h</div>
                    <div class="approvalCardSubtitle">${escapeHtml(label)}${reason}</div>
                  </div>
                  <div class="approvalCardActions">
                    <button type="button" class="approveBtn" data-approve="godzinki" data-id="${escapeHtml(item.id)}">Zatwierdź</button>
                    <button type="button" class="rejectBtn" data-reject="godzinki" data-id="${escapeHtml(item.id)}">Odrzuć</button>
                  </div>
                </div>
              </div>
            `;
          }
          html += `</div>`;
        }

        // Sekcja: odmowy zatwierdzenia godzinek (sync odmówił mimo TAK w arkuszu)
        if (godzinkiRejected.items?.length) {
          html += `<h3 style="margin:0 0 8px;">Godzinki — odmowy zatwierdzenia (${escapeHtml(String(godzinkiRejected.count))})</h3>`;
          html += `<p class="hint" style="margin:0 0 8px;">Sync nie mógł zatwierdzić poniższych pozycji — popraw dane w arkuszu (np. datę pracy) albo odrzuć zgłoszenie.</p>`;
          html += `<ul style="margin:0 0 20px;padding:0;list-style:none;display:grid;gap:2px;">`;
          for (const item of godzinkiRejected.items) {
            const label = item.type === "purchase" ? "wykup" : "godzinki";
            html += `<li style="font-size:14px;padding:6px 0;border-bottom:1px solid var(--border);"><strong>${escapeHtml(item.displayName)}</strong> — ${escapeHtml(String(item.amount))} h (${escapeHtml(label)}): ${escapeHtml(item.message || item.code || "odmowa")}</li>`;
          }
          html += `</ul>`;
        }

        // Sekcja imprezy
        if (events.error || events.items?.length) {
          html += `<h3 style="margin:0 0 8px;">Imprezy do zatwierdzenia (${escapeHtml(String(events.count))})</h3>`;
        }
        if (events.error) {
          html += `<p class="err" style="margin-bottom:20px;">${escapeHtml(events.error)}</p>`;
        } else if (events.items?.length) {
          html += `<div style="margin-bottom:20px;">`;
          for (const item of events.items) {
            const startStr = item.startDate ? formatDatePL(item.startDate) : "—";
            const endStr = item.endDate ? formatDatePL(item.endDate) : "—";
            const dateStr = item.createdAt ? formatDatePL(item.createdAt.slice(0, 10)) : "—";
            const organizerLabel = CLUB_DISPLAY_NAMES[item.organizer] || "";
            const kierownikNames = (item.kierownikDisplayNames && item.kierownikDisplayNames.length)
              ? item.kierownikDisplayNames.join(", ")
              : "—";
            const kierownikLabel = (item.kierownikDisplayNames && item.kierownikDisplayNames.length > 1) ? "Kierownicy" : "Kierownik";
            const organizerLine = organizerLabel
              ? `<div class="approvalCardSubtitle">Organizator: ${escapeHtml(organizerLabel)}${
                  item.organizer === "morzkulc"
                    ? ` · ${escapeHtml(kierownikLabel)}: ${escapeHtml(kierownikNames)}`
                    : ""
                }</div>`
              : "";
            html += `
              <div class="gearCard" style="margin-bottom:8px;">
                <div class="approvalCard">
                  <div class="approvalCardMain">
                    <div class="approvalCardTitle">${escapeHtml(item.name || "—")}</div>
                    <div class="approvalCardSubtitle">
                      ${escapeHtml(startStr)} – ${escapeHtml(endStr)}
                      · zgłosił: ${escapeHtml(item.userEmail || "—")}
                      · ${escapeHtml(dateStr)}
                    </div>
                    ${organizerLine}
                  </div>
                  <div class="approvalCardActions">
                    <button type="button" class="approveBtn" data-approve="event" data-id="${escapeHtml(item.id)}">Zatwierdź</button>
                    <button type="button" class="rejectBtn" data-reject="event" data-id="${escapeHtml(item.id)}">Odrzuć</button>
                  </div>
                </div>
              </div>
            `;
          }
          html += `</div>`;
        }

        // Sekcja: prywatne kajaki — braki danych (email / data wejścia do klubu)
        if (emailIssues.items?.length) {
          html += `<h3 style="margin:0 0 8px;">Prywatne kajaki — braki danych właściciela (${escapeHtml(String(emailIssues.count))})</h3>`;
          html += `<div style="margin-bottom:20px;">`;
          for (const item of emailIssues.items) {
            html += `
              <div class="gearCard" style="margin-bottom:8px;">
                <div class="gearCardInner">
                  <div class="gearHead">
                    <div class="gearTitleWrap">
                      <div class="gearTitle">Kajak ${escapeHtml(item.number || item.kayakId || "—")}</div>
                      <div class="gearSubtitle">
                        ${escapeHtml(item.reason)}
                        ${item.ownerContact ? ` · email: ${escapeHtml(item.ownerContact)}` : ""}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            `;
          }
          html += `</div>`;
        }

        // Sekcja: właściciele prywatnych kajaków — możliwe zaległości składkowe
        if (unpaidContributions.items?.length) {
          html += `<h3 style="margin:0 0 8px;">Prywatne kajaki — możliwe zaległości składkowe (${escapeHtml(String(unpaidContributions.count))})</h3>`;
          html += `<div style="margin-bottom:20px;">`;
          for (const item of unpaidContributions.items) {
            const contributionsLabel = item.contributions ? `składki: ${escapeHtml(item.contributions)}` : "brak danych o składkach";
            html += `
              <div class="gearCard" style="margin-bottom:8px;">
                <div class="gearCardInner">
                  <div class="gearHead">
                    <div class="gearTitleWrap">
                      <div class="gearTitle">Kajak ${escapeHtml(item.number || item.kayakId || "—")} — ${escapeHtml(item.ownerName || item.ownerContact || "—")}</div>
                      <div class="gearSubtitle">
                        ${escapeHtml(item.ownerContact)} · ${contributionsLabel}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            `;
          }
          html += `</div>`;
        }

        // Sekcja: martwe service joby
        if (deadJobs.items?.length) {
          html += `<h3 style="margin:0 0 8px;">Martwe service joby (${escapeHtml(String(deadJobs.count))})</h3>`;
          html += `<div style="margin-bottom:20px;">`;
          for (const item of deadJobs.items) {
            const dateStr = item.updatedAt ? formatDatePL(item.updatedAt.slice(0, 10)) : "—";
            html += `
              <div class="gearCard" style="margin-bottom:8px;">
                <div class="gearCardInner">
                  <div class="gearHead">
                    <div class="gearTitleWrap">
                      <div class="gearTitle">${escapeHtml(item.taskId || item.id || "—")}</div>
                      <div class="gearSubtitle">
                        ${escapeHtml(String(item.attempts))} prób
                        · ${escapeHtml(dateStr)}
                        ${item.lastErrorMessage ? ` · błąd: ${escapeHtml(item.lastErrorMessage)}` : ""}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            `;
          }
          html += `</div>`;
        }

        // Sekcja: nieudane naliczenia za sprzęt prywatny
        if (failedCharges.items?.length) {
          html += `<h3 style="margin:0 0 8px;">Nieudane naliczenia za sprzęt prywatny (${escapeHtml(String(failedCharges.count))})</h3>`;
          html += `<div style="margin-bottom:20px;">`;
          for (const item of failedCharges.items) {
            const dateStr = item.createdAt ? formatDatePL(item.createdAt.slice(0, 10)) : "—";
            html += `
              <div class="gearCard" style="margin-bottom:8px;">
                <div class="gearCardInner">
                  <div class="gearHead">
                    <div class="gearTitleWrap">
                      <div class="gearTitle">${escapeHtml(item.billingMonth || "—")} — kajak ${escapeHtml(item.kayakId || "—")}</div>
                      <div class="gearSubtitle">
                        ${escapeHtml(item.ownerContact || "—")}
                        · ${escapeHtml(item.message || "—")}
                        · ${escapeHtml(dateStr)}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            `;
          }
          html += `</div>`;
        }

        // Sekcja: ujemne salda godzinek (liczone na żywo, nie snapshot).
        if (negativeBalances.error || negativeBalances.items?.length) {
          html += `<h3 style="margin:0 0 8px;">Ujemne salda godzinek (${escapeHtml(String(negativeBalances.count || 0))})</h3>`;
        }
        if (negativeBalances.error) {
          html += `<p class="err" style="margin-bottom:20px;">${escapeHtml(negativeBalances.error)}</p>`;
        } else if (negativeBalances.items?.length) {
          html += `<p class="hint" style="margin:0 0 8px;">Stan na żywo. Pozycje oznaczone czerwono przekraczają limit ujemnego salda.</p>`;
          html += `<div style="margin-bottom:20px;">`;
          for (const item of negativeBalances.items) {
            const over = item.belowLimit;
            const sign = item.balance > 0 ? "+" : "";
            html += `
              <div class="gearCard" style="margin-bottom:8px;${over ? "border-left:4px solid #c0392b;" : ""}">
                <div class="gearCardInner">
                  <div class="gearHead">
                    <div class="gearTitleWrap">
                      <div class="gearTitle">${escapeHtml(item.displayName || item.uid)} — ${escapeHtml(sign + String(item.balance))} h</div>
                      <div class="gearSubtitle">${over ? "⚠️ przekroczony limit ujemnego salda" : "saldo ujemne"}</div>
                    </div>
                  </div>
                </div>
              </div>
            `;
          }
          html += `</div>`;
        }

        // Sekcja: kursanci po terminie (utracili dostęp do wypożyczeń po 30.09 roku
        // szkoleniówki). role_key nie jest zmieniany automatem — zarząd nadaje rolę
        // docelową ręcznie w arkuszu członków.
        if (expiredKursants.error || expiredKursants.items?.length) {
          html += `<h3 style="margin:0 0 8px;">Kursanci po terminie (${escapeHtml(String(expiredKursants.count || 0))})</h3>`;
        }
        if (expiredKursants.error) {
          html += `<p class="err" style="margin-bottom:20px;">${escapeHtml(expiredKursants.error)}</p>`;
        } else if (expiredKursants.items?.length) {
          html += `<p class="hint" style="margin:0 0 8px;">Utracili dostęp do wypożyczeń (minął 30 września roku kursu). Nadaj im rolę docelową w arkuszu członków.</p>`;
          html += `<div style="margin-bottom:20px;">`;
          for (const item of expiredKursants.items) {
            html += `
              <div class="gearCard" style="margin-bottom:8px;border-left:4px solid #c0392b;">
                <div class="gearCardInner">
                  <div class="gearHead">
                    <div class="gearTitleWrap">
                      <div class="gearTitle">${escapeHtml(item.displayName || item.email || item.uid)}</div>
                      <div class="gearSubtitle">
                        ${escapeHtml(item.email || "—")}
                        · szkoleniówka ${escapeHtml(String(item.schoolYear || "—"))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            `;
          }
          html += `</div>`;
        }

        contentEl.innerHTML = html || `<p class="hint">Nic do zrobienia.</p>`;
      };

      const load = async () => {
        setErr("");
        contentEl.innerHTML = `<p class="hint">Ładuję...</p>`;
        try {
          const data = await apiGetJson({ url: ADMIN_PENDING_URL, idToken: ctx.idToken });
          renderContent(data);
        } catch (e) {
          setErr(mapUserFacingApiError(e, "Nie udało się pobrać danych."));
          contentEl.innerHTML = "";
        }
      };

      // Delegowana obsługa przycisków Zatwierdź/Odrzuć (contentEl trwa między
      // przeładowaniami — podmieniane jest tylko innerHTML).
      const KIND_LABEL = { godzinki: "godzinkę", event: "imprezę" };

      // ── Modal odrzucenia z powodem ────────────────────────────────────────
      // Zgłoszenie użytkownika 23.09.2026: przy odrzucaniu ma być pole tekstowe
      // na uzasadnienie. Backend (/api/admin/reject) przyjmował `reason` już
      // wcześniej — brakowało wyłącznie miejsca, w którym da się je wpisać.
      // Powód jest OBOWIĄZKOWY: dla godzinek leci mailem do zgłaszającego, a
      // sam wpis znika z jego historii, więc bez uzasadnienia zostałby z niczym.
      const rejectModalEl = viewEl.querySelector("#adminRejectModal");
      const rejectTitleEl = viewEl.querySelector("#adminRejectModalTitle");
      const rejectHintEl = viewEl.querySelector("#adminRejectModalHint");
      const rejectReasonEl = viewEl.querySelector("#adminRejectReason");
      const rejectErrEl = viewEl.querySelector("#adminRejectModalErr");
      const rejectConfirmBtn = viewEl.querySelector("#adminRejectConfirmBtn");
      let rejectTarget = null; // { kind, id, card }

      const closeRejectModal = () => {
        rejectModalEl?.classList.add("hidden");
        rejectModalEl?.setAttribute("aria-hidden", "true");
        // Przyciski karty są blokowane w chwili otwarcia modala — po rezygnacji
        // trzeba je odblokować, inaczej karta zostaje martwa do przeładowania.
        rejectTarget?.card?.querySelectorAll("button").forEach((b) => { b.disabled = false; });
        rejectTarget = null;
        if (rejectReasonEl) rejectReasonEl.value = "";
        if (rejectConfirmBtn) {
          rejectConfirmBtn.disabled = true;
          rejectConfirmBtn.textContent = "Odrzuć";
        }
        rejectErrEl?.classList.add("hidden");
      };

      const openRejectModal = ({ kind, id, card }) => {
        rejectTarget = { kind, id, card };
        if (rejectTitleEl) rejectTitleEl.textContent = `Odrzuć ${KIND_LABEL[kind] || "pozycję"}`;
        if (rejectHintEl) {
          rejectHintEl.textContent = kind === "godzinki"
            ? "Pozycja zostanie oznaczona jako ODRZUCONA w arkuszu, zniknie z historii zgłaszającego, a powód poleci do niego mailem."
            : "Pozycja zostanie oznaczona jako ODRZUCONA w arkuszu.";
        }
        rejectErrEl?.classList.add("hidden");
        rejectModalEl?.classList.remove("hidden");
        rejectModalEl?.setAttribute("aria-hidden", "false");
        rejectReasonEl?.focus();
      };

      viewEl.querySelectorAll("[data-reject-modal-close]").forEach((el) => {
        el.addEventListener("click", closeRejectModal);
      });
      rejectReasonEl?.addEventListener("input", () => {
        if (rejectConfirmBtn) rejectConfirmBtn.disabled = !rejectReasonEl.value.trim();
      });

      rejectConfirmBtn?.addEventListener("click", async () => {
        if (!rejectTarget) return;
        const reason = String(rejectReasonEl?.value || "").trim();
        if (!reason) return;

        const { kind, id, card } = rejectTarget;
        rejectErrEl?.classList.add("hidden");
        rejectConfirmBtn.disabled = true;
        rejectConfirmBtn.textContent = "Odrzucam…";

        try {
          await apiPostJson({
            url: ADMIN_REJECT_URL,
            idToken: ctx.idToken,
            body: { kind, id, reason },
          });
          closeRejectModal();
          await load();
        } catch (e) {
          if (rejectErrEl) {
            rejectErrEl.textContent = mapUserFacingApiError(e, "Nie udało się odrzucić.");
            rejectErrEl.classList.remove("hidden");
          }
          rejectConfirmBtn.disabled = false;
          rejectConfirmBtn.textContent = "Odrzuć";
          card?.querySelectorAll("button").forEach((b) => { b.disabled = false; });
        }
      });

      contentEl.addEventListener("click", async (ev) => {
        const approveBtn = ev.target.closest?.("[data-approve]");
        const rejectBtn = ev.target.closest?.("[data-reject]");
        const btn = approveBtn || rejectBtn;
        if (!btn) return;

        const isApprove = Boolean(approveBtn);
        const kind = btn.getAttribute(isApprove ? "data-approve" : "data-reject");
        const id = btn.getAttribute("data-id");
        if (!kind || !id) return;

        // Zablokuj wszystkie przyciski tej karty na czas żądania
        const card = btn.closest(".gearCard");

        if (!isApprove) {
          setErr("");
          card?.querySelectorAll("button").forEach((b) => { b.disabled = true; });
          openRejectModal({ kind, id, card });
          return;
        }

        setErr("");
        card?.querySelectorAll("button").forEach((b) => { b.disabled = true; });

        try {
          await apiPostJson({
            url: ADMIN_APPROVE_URL,
            idToken: ctx.idToken,
            body: { kind, id },
          });
          await load();
        } catch (e) {
          // Odmowy merytoryczne zatwierdzenia (422) niosą czytelny komunikat PL.
          setErr(mapUserFacingApiError(e, "Nie udało się zatwierdzić."));
          card?.querySelectorAll("button").forEach((b) => { b.disabled = false; });
        }
      });

      reloadBtn.addEventListener("click", load);

      // ── Przełączanie zakładek (wszystkie montowane leniwie; startowa = Składki) ──
      const tabs = Array.from(viewEl.querySelectorAll(".modTab"));
      const panels = Array.from(viewEl.querySelectorAll(".modTabPanel"));
      let reportsMounted = false;
      let kursMounted = false;
      let duesMounted = false;
      let adminLoaded = false;
      tabs.forEach((tab) => {
        tab.addEventListener("click", () => {
          const name = tab.getAttribute("data-tab");
          tabs.forEach((t) => t.classList.toggle("active", t === tab));
          panels.forEach((p) => p.classList.toggle("hidden", p.getAttribute("data-panel") !== name));
          if (name === "administracja" && !adminLoaded) {
            adminLoaded = true;
            load();
          }
          if (name === "raporty" && !reportsMounted) {
            reportsMounted = true;
            renderReportsPanel({ container: viewEl.querySelector("#reportsPanel"), ctx });
          }
          if (name === "skladki" && !duesMounted) {
            duesMounted = true;
            const bar = viewEl.querySelector("#duesSummaryBar");
            renderDuesAdminPanel({
              container: viewEl.querySelector("#duesAdminPanel"), ctx,
              onSummary: (d) => {
                bar.innerHTML = duesSummaryHtml(d.summary, d.feePln);
                bar.classList.toggle("hidden", !bar.innerHTML);
              },
            });
          }
          if (name === "kurs" && !kursMounted) {
            kursMounted = true;
            renderKursZgloszeniaPanel({ container: viewEl.querySelector("#kursZgloszeniaPanel"), ctx });
          }
        });
      });

      tabs[0].click();
    }
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

