import { apiGetJson, apiPostJson } from "/core/api_client.js";

const GODZINKI_URL = "/api/godzinki";
const SUBMIT_URL = "/api/godzinki/submit";
const PURCHASE_URL = "/api/godzinki/purchase";

const NAV_BACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`;
const NAV_HOME_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`;

const TILE_MY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>`;
const TILE_RANKING_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="12" width="5" height="9"/><rect x="9.5" y="6" width="5" height="15"/><rect x="16" y="15" width="5" height="6"/></svg>`;
const TILE_ADD_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;

const PAGE_SIZE = 30;

// Tłumaczenie kodów walidacji z backendu (POST /api/godzinki/submit) na czytelny tekst PL.
const FIELD_ERROR_MESSAGES = {
  required: "pole wymagane",
  invalid_format: "nieprawidłowy format",
  cannot_be_future: "nie może być w przyszłości",
  must_be_positive: "musi być większe od zera",
  must_be_integer: "musi być liczbą całkowitą",
  too_large: "zbyt duża wartość",
  too_long: "zbyt długi tekst",
};

const FIELD_LABELS = {
  amount: "Liczba godzinek",
  grantedAt: "Data pracy",
  reason: "Opis pracy",
};

// "too_old" potrzebuje aktualnej wartości okna zgłoszeniowego (setup/vars_godzinki,
// może się zmienić) — backend dokłada ją w details.reportWindowDays odpowiedzi błędu.
function fieldErrorText(code, details) {
  if (code === "too_old") {
    const days = Number(details?.reportWindowDays);
    const windowText = Number.isFinite(days) && days > 0 ? `${days} dni` : "kilku dni";
    return `zbyt stara data — godzinki zgłasza się maksymalnie do ${windowText} wstecz. Jeśli przegapiłeś/aś ten termin, napisz na zarzad@morzkulc.pl.`;
  }
  return FIELD_ERROR_MESSAGES[code] || code;
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function spinnerHtml(text = "Ładowanie…") {
  return `<div class="thinking">${esc(text)}<span class="dot">.</span><span class="dot">.</span><span class="dot">.</span></div>`;
}

function todayIso() {
  // Lokalna data użytkownika (nie UTC) — toISOString() tuż po północy czasu PL
  // zwracał wczorajszą datę i blokował zgłoszenie godzinek z dzisiejszą datą.
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatBalanceSign(balance) {
  if (balance > 0) return `+${balance}`;
  return String(balance);
}

function recordTypeClass(type, approved) {
  if (type === "earn" && approved) return "ledgerEarn";
  if (type === "earn" && !approved) return "ledgerPending";
  if (type === "spend") return "ledgerSpend";
  if (type === "purchase") return "ledgerPurchase";
  return "";
}

function formatDate(isoStr) {
  if (!isoStr) return "—";
  const d = isoStr.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return esc(isoStr);
  const [y, m, day] = d.split("-");
  return `${day}-${m}-${y}`;
}

function shortenReason(reason) {
  if (!reason) return "—";
  if (reason.startsWith("Zwrot godzinek z")) return "Zwrot z rezerwacji";
  return reason;
}

// ─── tabela wpisów ────────────────────────────────────────────────────────────

function renderRecordTable(records) {
  if (!records.length) return `<p class="godzinkiEmpty">Brak wpisów.</p>`;
  return `
    <table class="godzinkiTable">
      <thead>
        <tr>
          <th>Data</th>
          <th class="godzinkiAmountHeader">Ilość</th>
          <th>Za co</th>
        </tr>
      </thead>
      <tbody>
        ${records.map(r => {
          const isSpend = r.type === "spend";
          // Zwolnienie z opłaty (tegoroczna szkoleniówka) — koszt pokazujemy przekreślony,
          // bo realnie NIE obciążył salda.
          const isWaived = isSpend && r.waived === true;
          // Anulowana rezerwacja (self-service lub przez zarząd) — koszt zwrócony,
          // saldo już nie jest obciążone, ale wpis zostaje w historii przekreślony.
          const isRefunded = isSpend && r.refunded === true;
          const isZero = Number(r.amount) === 0;
          const amountClass = isWaived ? "godzinkiAmountWaived" : isRefunded ? "godzinkiAmountRefunded" : isZero ? "" : isSpend ? "godzinkiAmountNeg" : "godzinkiAmountPos";
          const amountSign = isZero ? "" : isSpend ? "-" : "+";
          // Kolor kwoty rozróżnia przyznane/wydane — bez szarej linii meta.
          // Wyjątek: pozycje oczekujące (earn niezatwierdzone) dostają znacznik,
          // bo wizualnie są jak przyznane (zielony +).
          const isPending = r.type === "earn" && !r.approved;
          const amountHtml = (isWaived || isRefunded)
            ? `<s>${amountSign}${esc(String(r.amount))} h</s>`
            : `${amountSign}${esc(String(r.amount))} h`;
          return `
            <tr class="${esc(recordTypeClass(r.type, r.approved))}">
              <td class="godzinkiDateCell">${esc(formatDate(r.createdAt))}</td>
              <td class="godzinkiAmountCell ${amountClass}">${amountHtml}</td>
              <td>
                <span class="godzinkiReason">${esc(shortenReason(r.reason))}</span>
                ${isWaived
                  ? (r.eventId
                    ? `<span class="godzinkiClubEventTag">Impreza klubowa</span>`
                    : `<span class="godzinkiWaivedTag">zwolnienie${r.schoolYear ? ` kurs ${esc(String(r.schoolYear))}` : ""}</span>`)
                  : ""}
                ${isRefunded
                  // "zwrócono" myli, gdy wpis był już zwolniony (isWaived) — nic nie
                  // było wtedy realnie pobrane, więc "anulowano" (zgłoszenie użytkownika
                  // 05.09.2026: rezerwacja na imprezę klubową wyglądała jakby oddano
                  // godzinki, których nigdy nie zabrano).
                  ? `<span class="godzinkiRefundedTag">${isWaived ? "anulowano" : "zwrócono"}${r.refundedAt ? ` ${esc(formatDate(r.refundedAt))}` : ""}${r.refundReason ? ` — ${esc(r.refundReason)}` : ""}</span>`
                  : ""}
                ${isPending ? `<span class="godzinkiPending">oczekuje</span>` : ""}
              </td>
            </tr>
          `;
        }).join("")}
      </tbody>
    </table>
  `;
}

function infoBarHtml(balance, nextExpiry) {
  const balanceClass = balance < 0 ? "godzinkiBalanceNeg" : balance > 0 ? "godzinkiBalancePos" : "";
  return `
    <div class="godzinkiInfoBar">
      <span class="godzinkiSaldo ${esc(balanceClass)}">Saldo: ${esc(formatBalanceSign(balance))} h</span>
      ${nextExpiry ? `<span class="godzinkiExpiry">Najbliższe wygasają: ${esc(nextExpiry)}</span>` : ""}
    </div>
  `;
}

// ─── widoki ───────────────────────────────────────────────────────────────────

function purchaseSectionHtml(balance) {
  const debt = Math.floor(Math.abs(balance));
  if (debt < 1) return "";
  return `
    <div class="godzinkiPurchaseSection">
      <h3>Wykup salda ujemnego</h3>
      <p class="godzinkiInfo">
        Masz ujemne saldo godzinek. Możesz zgłosić wykup (maks. ${esc(String(debt))} h) —
        po zatwierdzeniu przez zarząd saldo zostanie podniesione. Szczegóły rozliczenia
        wykupu ustalisz z zarządem.
      </p>
      <form id="godzinkiPurchaseForm" class="godzinkiForm" novalidate>
        <div class="formRow">
          <label for="godzinkiPurchaseAmount">Liczba godzinek do wykupu <span class="required">*</span></label>
          <input type="number" id="godzinkiPurchaseAmount" name="amount" min="1" max="${esc(String(debt))}" step="1"
            placeholder="np. ${esc(String(debt))}" required />
        </div>
        <div id="godzinkiPurchaseError" class="errorMsg" hidden></div>
        <div id="godzinkiPurchaseSuccess" class="successMsg" hidden></div>
        <div class="formActions">
          <button type="submit" id="godzinkiPurchaseBtn" class="primary">Zgłoś wykup</button>
        </div>
      </form>
    </div>
  `;
}

function wirePurchaseForm(inner, ctx, balance) {
  const form = inner.querySelector("#godzinkiPurchaseForm");
  if (!form) return;
  const errEl = inner.querySelector("#godzinkiPurchaseError");
  const okEl = inner.querySelector("#godzinkiPurchaseSuccess");
  const btn = inner.querySelector("#godzinkiPurchaseBtn");
  const debt = Math.floor(Math.abs(balance));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    okEl.hidden = true;

    const amount = Number(form.amount.value);
    if (!amount || amount <= 0) { errEl.textContent = "Podaj prawidłową liczbę godzinek (> 0)."; errEl.hidden = false; return; }
    if (!Number.isInteger(amount)) { errEl.textContent = "Liczba godzinek musi być liczbą całkowitą."; errEl.hidden = false; return; }
    if (amount > debt) { errEl.textContent = `Wykup nie może przekroczyć salda ujemnego (maks. ${debt} h).`; errEl.hidden = false; return; }

    btn.disabled = true;
    btn.textContent = "Wysyłanie…";

    try {
      const resp = await apiPostJson({
        url: PURCHASE_URL,
        idToken: ctx.idToken,
        body: { amount },
      });

      if (resp?.ok) {
        okEl.textContent = "Wykup zgłoszony! Oczekuje zatwierdzenia przez zarząd.";
        okEl.hidden = false;
        form.reset();
      } else {
        const code = resp?.code || "";
        let msg = resp?.message || "Nieznany błąd";
        if (code === "purchase_exceeds_debt") msg = "Kwota (razem z wcześniejszymi zgłoszeniami) przekracza saldo ujemne.";
        if (code === "balance_not_negative") msg = "Saldo nie jest już ujemne — wykup nie jest potrzebny.";
        errEl.textContent = "Błąd: " + msg;
        errEl.hidden = false;
      }
    } catch (err) {
      errEl.textContent = "Błąd wysyłania: " + (err?.message || String(err));
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = "Zgłoś wykup";
    }
  });
}

async function renderHistoryView(viewEl, ctx) {
  const inner = viewEl.querySelector("#godzinkiInner");
  if (!inner) return;
  inner.innerHTML = spinnerHtml("Pobieranie historii…");

  let data;
  try {
    data = await apiGetJson({ url: GODZINKI_URL + "?view=full", idToken: ctx.idToken });
  } catch (e) {
    inner.innerHTML = `<div class="card center"><p class="errorMsg">Błąd pobierania historii: ${esc(e?.message || String(e))}</p></div>`;
    return;
  }

  const allRecords = Array.isArray(data?.history) ? data.history : [];
  const balance = Number(data?.balance ?? 0);
  const nextExpiry = data?.nextExpiryMonthYear || null;
  const totalPages = Math.max(1, Math.ceil(allRecords.length / PAGE_SIZE));
  let currentPage = 0;

  function renderPage() {
    const pageRecords = allRecords.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
    const tableEl = inner.querySelector("#godzinkiHistoryTable");
    const pagerEl = inner.querySelector("#godzinkiPager");
    if (tableEl) tableEl.innerHTML = renderRecordTable(pageRecords);
    if (pagerEl) {
      pagerEl.innerHTML = `
        <button type="button" id="godzinkiPrev" ${currentPage === 0 ? "disabled" : ""}>‹</button>
        <span>Strona ${currentPage + 1} / ${totalPages}</span>
        <button type="button" id="godzinkiNext" ${currentPage >= totalPages - 1 ? "disabled" : ""}>›</button>
      `;
      pagerEl.querySelector("#godzinkiPrev")?.addEventListener("click", () => {
        if (currentPage > 0) { currentPage--; renderPage(); }
      });
      pagerEl.querySelector("#godzinkiNext")?.addEventListener("click", () => {
        if (currentPage < totalPages - 1) { currentPage++; renderPage(); }
      });
    }
  }

  const pageRecords = allRecords.slice(0, PAGE_SIZE);

  inner.innerHTML = `
    ${infoBarHtml(balance, nextExpiry)}
    ${balance < 0 ? purchaseSectionHtml(balance) : ""}
    <div class="godzinkiHistorySection">
      <div class="godzinkiHistoryHead">
        <h3>Historia (${allRecords.length})</h3>
      </div>
      <div id="godzinkiHistoryTable">${renderRecordTable(pageRecords)}</div>
      ${totalPages > 1 ? `<div id="godzinkiPager" class="godzinkiPager"></div>` : ""}
    </div>
  `;

  if (balance < 0) wirePurchaseForm(inner, ctx, balance);


  if (totalPages > 1) renderPage();
}

// „Najbardziej aktywni" — ranking za ostatni semestr, ten sam co w raporcie zarządu
// (bez e-maili). Bilans otwarcia (01.04.2026) do semestru nie wchodzi.
async function renderRankingView(viewEl, ctx) {
  const inner = viewEl.querySelector("#godzinkiInner");
  if (!inner) return;
  inner.innerHTML = spinnerHtml("Pobieranie rankingu…");

  let data;
  try {
    data = await apiGetJson({ url: GODZINKI_URL + "?view=ranking", idToken: ctx.idToken });
  } catch (e) {
    inner.innerHTML = `<div class="card center"><p class="errorMsg">Błąd pobierania rankingu: ${esc(e?.message || String(e))}</p></div>`;
    return;
  }

  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const head = `
    <p class="godzinkiInfo">Ostatni semestr – suma godzinek</p>
  `;

  if (!rows.length) {
    inner.innerHTML = head + `<p class="godzinkiEmpty">Brak wypracowanych godzinek w ostatnim semestrze.</p>`;
    return;
  }

  inner.innerHTML = head + `
    <table class="godzinkiTable godzinkiRankingTable">
      <thead>
        <tr>
          <th>Lp.</th>
          <th>Osoba</th>
          <th class="godzinkiAmountHeader">Godziny</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map((r) => `
          <tr class="${r.isMe ? "godzinkiRankingMe" : ""}">
            <td>${esc(String(r.rank))}</td>
            <td>${esc(r.name || "—")}${r.isMe ? ` <span class="godzinkiRankingMeTag">Ty</span>` : ""}</td>
            <td class="godzinkiAmountCell"><strong>${esc(String(r.hours))} h</strong></td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
}

function renderSubmitView(viewEl, ctx) {
  const inner = viewEl.querySelector("#godzinkiInner");
  if (!inner) return;

  const today = todayIso();

  inner.innerHTML = `
    <div class="godzinkiSubmitSection">
      <h3>Zgłoś godzinki</h3>
      <p class="godzinkiInfo">
        Zgłoś czas pracy społecznej na rzecz klubu. Godzinki pojawią się w Twoim saldzie po zatwierdzeniu przez zarząd.
      </p>

      <form id="godzinkiSubmitForm" class="godzinkiForm" novalidate>
        <div class="formRow">
          <label for="godzinkiAmount">Liczba godzinek <span class="required">*</span></label>
          <input type="number" id="godzinkiAmount" name="amount" min="1" max="9999" step="1"
            placeholder="np. 4" required />
        </div>

        <div class="formRow">
          <label for="godzinkiGrantedAt">Data pracy <span class="required">*</span></label>
          <input type="date" id="godzinkiGrantedAt" name="grantedAt"
            max="${esc(today)}" required />
        </div>

        <div class="formRow">
          <label for="godzinkiReason">Opis pracy <span class="required">*</span></label>
          <textarea id="godzinkiReason" name="reason" rows="3" maxlength="500"
            placeholder="np. Organizacja spływu Dunajec 2026-03-15 — 6h pracy" required></textarea>
        </div>

        <div id="godzinkiFormError" class="errorMsg" hidden></div>
        <div id="godzinkiFormSuccess" class="successMsg" hidden></div>

        <div class="formActions">
          <button type="submit" id="godzinkiSubmitBtn" class="primary">Zgłoś godzinki</button>
        </div>
      </form>
    </div>
  `;

  const form = inner.querySelector("#godzinkiSubmitForm");
  const errEl = inner.querySelector("#godzinkiFormError");
  const okEl = inner.querySelector("#godzinkiFormSuccess");
  const btn = inner.querySelector("#godzinkiSubmitBtn");

  function setErr(msg) {
    errEl.textContent = msg;
    errEl.hidden = !msg;
    okEl.hidden = true;
  }

  function setOk(msg) {
    okEl.textContent = msg;
    okEl.hidden = false;
    errEl.hidden = true;
    form.reset();
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    setErr("");

    const amount = Number(form.amount.value);
    const grantedAt = String(form.grantedAt.value || "").trim();
    const reason = String(form.reason.value || "").trim();

    if (!amount || amount <= 0) { setErr("Podaj prawidłową liczbę godzinek (> 0)."); return; }
    if (!Number.isInteger(amount)) { setErr("Liczba godzinek musi być liczbą całkowitą."); return; }
    if (!grantedAt) { setErr("Podaj datę pracy."); return; }
    if (grantedAt > today) { setErr("Data pracy nie może być w przyszłości."); return; }
    if (!reason) { setErr("Podaj opis pracy."); return; }

    btn.disabled = true;
    btn.textContent = "Wysyłanie…";

    try {
      await apiPostJson({
        url: SUBMIT_URL,
        idToken: ctx.idToken,
        body: { amount, grantedAt, reason },
      });

      setOk("Godzinki zgłoszone! Oczekują zatwierdzenia przez zarząd.");
    } catch (err) {
      const fields = err?.fields || {};
      if (Object.keys(fields).length) {
        const msgs = Object.entries(fields)
          .map(([k, v]) => `${FIELD_LABELS[k] || k}: ${fieldErrorText(v, err?.details)}`)
          .join(" · ");
        setErr(msgs);
      } else {
        setErr("Błąd wysyłania: " + (err?.message || String(err)));
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "Zgłoś godzinki";
    }
  });
}

// ─── główny render ────────────────────────────────────────────────────────────

async function renderGodzinkiView(viewEl, routeId, ctx, moduleId) {
  if (!ctx?.idToken) {
    viewEl.innerHTML = `<div class="card center"><p>Brak tokenu sesji. Odśwież stronę.</p></div>`;
    return;
  }

  const isSubmit = routeId === "submit";
  const isRanking = routeId === "ranking";

  viewEl.innerHTML = `
    <div class="card wide godzinkiModule">
      <div class="moduleHeader godzinkiHeader">
        <div class="moduleNav">
          <button type="button" class="moduleNavBtn" data-mod-back title="Wróć">${NAV_BACK_SVG}</button>
          <button type="button" class="moduleNavBtn" data-mod-home title="Strona główna">${NAV_HOME_SVG}</button>
        </div>
      </div>
      <div class="modTiles" role="tablist">
        <button type="button" class="modTile ${!isRanking && !isSubmit ? "active" : ""}" data-godzinki-tab="history">
          <span class="modTileIcon" aria-hidden="true">${TILE_MY_SVG}</span>
          <span class="modTileLabel">Moje godzinki</span>
        </button>
        <button type="button" class="modTile ${isRanking ? "active" : ""}" data-godzinki-tab="ranking">
          <span class="modTileIcon" aria-hidden="true">${TILE_RANKING_SVG}</span>
          <span class="modTileLabel">Najbardziej aktywni</span>
        </button>
        <button type="button" class="modTile modTileAdd ${isSubmit ? "active" : ""}" data-godzinki-tab="submit">
          <span class="modTileIcon" aria-hidden="true">${TILE_ADD_SVG}</span>
          <span class="modTileLabel">Dodaj</span>
        </button>
      </div>
      <div id="godzinkiInner">
        ${spinnerHtml()}
      </div>
    </div>
  `;

  viewEl.querySelectorAll("[data-godzinki-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-godzinki-tab");
      if (target === routeId) return;
      import("/core/router.js").then(({ setHash }) => setHash(moduleId, target));
    });
  });

  viewEl.querySelector("[data-mod-home]")?.addEventListener("click", () => {
    import("/core/router.js").then(({ setHash }) => setHash("home", "home"));
  });
  viewEl.querySelector("[data-mod-back]")?.addEventListener("click", () => {
    import("/core/router.js").then(({ setHash }) => {
      // Z formularza zgłoszenia wracamy do historii; z historii — na stronę główną.
      if (isSubmit) {
        setHash(moduleId, "history");
      } else {
        setHash("home", "home");
      }
    });
  });

  if (isSubmit) {
    renderSubmitView(viewEl, ctx);
  } else if (isRanking) {
    await renderRankingView(viewEl, ctx);
  } else {
    await renderHistoryView(viewEl, ctx);
  }
}

// ─── export ───────────────────────────────────────────────────────────────────

export function createGodzinkiModule({ id, type, label, order, enabled, access }) {
  return {
    id,
    type,
    label,
    defaultRoute: "history",
    order,
    enabled,
    access,

    async render({ viewEl, routeId, ctx }) {
      await renderGodzinkiView(viewEl, routeId || "history", ctx, id);
    },
  };
}
