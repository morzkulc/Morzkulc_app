// Pasek „ile brakuje do uruchomienia basenu” (11.12.2026) — widoczny dla wszystkich,
// na karcie terminu w module Basen i na ekranie startowym. Bez kwot: tylko liczba osób
// (s.brakujeOsob z /api/basen/sessions — szacunek: każda osoba ≈ średnia wartość wejścia w sezonie).
import { escapeHtml } from "/core/html_utils.js";

const WEEKDAY_IN = ["w niedzielę", "w poniedziałek", "we wtorek", "w środę", "w czwartek", "w piątek", "w sobotę"];

function osob(n) {
  if (n === 1) return "osoby";
  return "osób";
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

// „czw 11.12, 15:00” — moment decyzji o terminie.
function decisionLabel(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const days = ["nd", "pon", "wt", "śr", "czw", "pt", "sob"];
  return `${days[d.getDay()]} ${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function shortDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return { label: String(iso || ""), weekdayIn: "" };
  const dow = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay();
  return { label: `${m[3]}.${m[2]}`, weekdayIn: WEEKDAY_IN[dow] };
}

/** Tekst do udostępnienia: „Brakuje 3 osób na basen w środę 17.12 — zapisz się w aplikacji: …”. */
export function basenShareText(s) {
  const d = shortDate(s?.date);
  const n = Number(s?.brakujeOsob || 0);
  const url = `${location.origin}/`;
  return n > 0
    ? `Brakuje jeszcze ${n} ${osob(n)}, żeby basen ${d.weekdayIn} ${d.label} się odbył! Zapisz się w aplikacji klubowej: ${url}`
    : `Na basen ${d.weekdayIn} ${d.label} jest już komplet chętnych do uruchomienia — dołącz! Zapisz się w aplikacji klubowej: ${url}`;
}

/**
 * HTML paska dla terminu planowanego (outcome "planned", nie kursowy). "" gdy nie dotyczy.
 * opts.share — przycisk „📣 Udostępnij” (data-basen-share="<sessionId>").
 */
export function basenProgressHtml(s, opts = {}) {
  if (!s || s.kurs || s.isPast) return "";
  // Po decyzji „confirmed” — pełny zielony pasek (wizualnie inny niż szary „próg osiągnięty”).
  if (s.outcome === "confirmed") {
    const n = Math.max(0, Number(s.zapisy || 0));
    return `
    <div class="basenProgress basenProgress--confirmed">
      <div class="basenProgressText" title="Zapisanych: ${n}">✅ POTWIERDZONY</div>
      <div class="basenProgressTrack"><div class="basenProgressFill" style="width:100%"></div></div>
    </div>`;
  }
  if (s.outcome !== "planned") return "";
  const missing = s.brakujeOsob;
  if (missing === null || missing === undefined) return "";
  const zapisy = Math.max(0, Number(s.zapisy || 0));
  const goal = zapisy + Math.max(0, Number(missing));
  const pct = goal > 0 ? Math.min(100, Math.round((zapisy / goal) * 100)) : 100;
  // „ok” = próg osiągnięty, ale PRZED decyzją — pasek szary (11.12.2026), zielony dopiero po potwierdzeniu.
  const level = missing <= 0 ? "ok" : pct >= 50 ? "mid" : "low";
  // UWAGA (11.12.2026, zgłoszenie opiekuna basenu): przed decyzją NIGDY „rusza” —
  // to tylko prognoza; termin potwierdza dopiero basen.decideSessions o godzinie decyzji.
  const decision = decisionLabel(s.decisionAtMs);
  const text = missing <= 0
    ? `🎯 Próg osiągnięty — zapisanych ${zapisy}`
    : `Zapisanych ${zapisy} · brakuje jeszcze <strong>${escapeHtml(String(missing))}</strong> ${osob(missing)}`;
  const hint = missing <= 0
    ? `Decyzja${decision ? ` ${decision}` : " przed terminem"} — termin zostanie potwierdzony, jeśli do tego czasu liczba zapisów nie spadnie.`
    : `Decyzja${decision ? ` ${decision}` : " przed terminem"}. Namów znajomych — im więcej osób, tym pewniejszy basen.`;
  const share = opts.share
    ? `<button type="button" class="ghost small basenProgressShare" data-basen-share="${escapeHtml(s.id)}">📣 Udostępnij</button>`
    : "";
  return `
    <div class="basenProgress basenProgress--${level}">
      <div class="basenProgressText">${missing <= 0 ? escapeHtml(text) : text}</div>
      <div class="basenProgressTrack" role="progressbar" aria-valuemin="0" aria-valuemax="${goal}" aria-valuenow="${zapisy}">
        <div class="basenProgressFill" style="width:${pct}%"></div>
      </div>
      <div class="basenProgressFoot">
        <span class="basenProgressHint">${escapeHtml(hint)}</span>
        ${share}
      </div>
    </div>`;
}

/** Podpina przyciski „Udostępnij” w kontenerze; sessionsById: Map id → termin. */
export function bindBasenShare(containerEl, sessionsById) {
  containerEl.querySelectorAll("[data-basen-share]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const s = sessionsById.get(btn.getAttribute("data-basen-share"));
      if (!s) return;
      const text = basenShareText(s);
      try {
        if (navigator.share) {
          await navigator.share({ text });
          return;
        }
        await navigator.clipboard.writeText(text);
        const old = btn.textContent;
        btn.textContent = "✓ Skopiowano";
        setTimeout(() => { btn.textContent = old; }, 2000);
      } catch { /* anulowane przez użytkownika */ }
    });
  });
}
