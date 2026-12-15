// public/modules/blachy_procedura.js
// Procedura nadawania Blach (regulamin v4) w module Klub → Blachy — wszystko automatycznie:
// status i terminy, skład Kapituły, zgłaszanie kandydatów, panel Kapituły (rekomendacje,
// tajne głosowanie „do zagłosowania”, wyniki po zamknięciu, uzasadnienia) i panel Zarządu.
// Dane: /api/blachy/* (funkcja blachyApi). Nic się nie pokazuje, gdy procedura wyłączona w SETUP.
import { apiGetJson, apiPostJson } from "/core/api_client.js";
import { mapUserFacingApiError } from "/core/user_error_messages.js";
import { escapeHtml, escapeAttr } from "/core/html_utils.js";

const API = "/api/blachy";
const MIES = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];
const d = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${Number(m[3])} ${MIES[Number(m[2]) - 1]}` : "";
};

const STATUS = {
  zgloszona: "czeka na głosowanie",
  otwarte: "głosowanie trwa",
  zakonczone: "głosowanie zakończone",
};
const PRZYJECIE = { oczekuje: "czeka na odpowiedź", przyjeta: "przyjęta", odmowa: "nie przyjęta", brak_maila: "brak e-maila — potwierdź ręcznie" };

function fazaText(s) {
  const t = s.terminy;
  if (s.ponowne) return `Ponowne głosowanie Kapituły po zwrocie przez Zarząd — do ${d(t.glosowanieDo)}.`;
  switch (s.faza) {
  case "przed": return `Zgłaszanie kandydatów: ${d(t.nominacjeOd)} – ${d(t.nominacjeDo)}.`;
  case "nominacje": return `Trwa zgłaszanie kandydatów — do ${d(t.nominacjeDo)}.`;
  case "lektura": return `Nominacje zamknięte. Kapituła zapoznaje się z rekomendacjami; głosowanie ${d(t.glosowanieOd)} – ${d(t.glosowanieDo)}.`;
  case "glosowanie": return `Trwa głosowanie Kapituły — do ${d(t.glosowanieDo)}.`;
  case "zatwierdzenie": return `Głosowanie zakończone. Zarząd zatwierdza wyniki do ${d(t.zatwierdzenieDo)}.`;
  default: return s.ogloszono ? "Wyniki tegorocznej procedury zostały ogłoszone." : "Procedura w toku — wyniki po zatwierdzeniu przez Zarząd.";
  }
}

function nominacjaForm(s, n) {
  const k = n?.kandydat || {};
  const spoza = n ? !k.uid : false;
  const opts = (s.osoby || []).map((o) => `<option value="${escapeAttr(o.uid)}" ${o.hasBlacha ? "disabled" : ""} ${k.uid === o.uid ? "selected" : ""}>${
    escapeHtml(o.label)}${o.hasBlacha ? " — ma już Blachę" : ""}</option>`).join("");
  const val = (x) => escapeAttr(x || "");
  return `<form class="blachyForm" data-bp-form="${escapeAttr(n ? n.id : "new")}" novalidate>
    <p class="hint">Zgłoszenia na tę samą osobę łączymy w jedną rekomendację bez autorów — Kapituła nie wie, ile ich było ani kto je złożył. Liczy się treść.</p>
    <label class="blachyCheck"><input type="checkbox" name="spoza" ${spoza ? "checked" : ""}> Kandydat bez konta w aplikacji (np. były członek, członek innego klubu)</label>
    <label class="blachyField" data-bp-lista ${spoza ? "hidden" : ""}><span>Kandydat</span><select name="uid"><option value="">— wybierz —</option>${opts}</select></label>
    <div class="blachyGrid" data-bp-spoza ${spoza ? "" : "hidden"}>
      <label class="blachyField"><span>Imię (wymagane)</span><input name="imie" value="${val(spoza ? k.imie : "")}"></label>
      <label class="blachyField"><span>Nazwisko (wymagane)</span><input name="nazwisko" value="${val(spoza ? k.nazwisko : "")}"></label>
      <label class="blachyField"><span>Ksywa</span><input name="ksywa" value="${val(spoza ? k.ksywa : "")}"></label>
      <label class="blachyField"><span>Klub (jeśli inny)</span><input name="klub" value="${val(spoza ? k.klub : "")}"></label>
      <label class="blachyField"><span>E-mail kandydata (do potwierdzenia przyjęcia)</span><input name="email" type="email" value="${val(spoza ? k.email : "")}"></label>
    </div>
    <fieldset class="blachyObszary"><legend>Obszary zasług (§2)</legend>${(s.obszary || []).map((o) =>
    `<label class="blachyCheck"><input type="checkbox" name="obszary" value="${escapeAttr(o)}" ${(n?.obszary || []).includes(o) ? "checked" : ""}> ${escapeHtml(o)}</label>`).join("")}</fieldset>
    <label class="blachyField"><span>Konkretne zasługi kandydata</span><textarea name="zaslugi" rows="4">${escapeHtml(n?.zaslugi || "")}</textarea></label>
    <label class="blachyField"><span>Uzasadnienie nominacji</span><textarea name="uzasadnienie" rows="3">${escapeHtml(n?.uzasadnienie || "")}</textarea></label>
    <p class="err" data-bp-err hidden></p>
    <div class="blachyActions"><button type="submit" class="primary">${n ? "Zapisz zmiany" : "Wyślij zgłoszenie"}</button><button type="button" class="ghost" data-bp="cancel">Anuluj</button></div>
  </form>`;
}

function renderStan(s, ui) {
  const kap = s.kapitula.length ? `<details class="blachyUzas"><summary>Skład Kapituły Blach</summary><ul class="klubList">${
    s.kapitula.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></details>` : "";
  let nom = "";
  if (s.canNominate) {
    nom = ui.form ? nominacjaForm(s, ui.form === "new" ? null : s.moje.find((m) => m.id === ui.form))
      : `<div class="blachyActions"><button type="button" class="primary" data-bp="new">Zgłoś kandydata</button></div>`;
    if (s.moje.length) {
      nom += `<p class="hint">Twoje zgłoszenia (widzisz je tylko Ty; Kapituła dostaje jedną rekomendację bez autorów):</p><ul class="klubList">${s.moje.map((m) =>
        `<li>${escapeHtml(m.label)} <button type="button" class="ghost" data-bp="edit" data-id="${escapeAttr(m.id)}">Popraw</button> <button type="button" class="dangerBtn" data-bp="withdraw" data-id="${escapeAttr(m.id)}">Wycofaj</button></li>`).join("")}</ul>`;
    }
  }
  const btns = [
    s.isKapitula && !["przed", "nominacje"].includes(s.faza) ? `<button type="button" class="ghost" data-bp="kapitula">${ui.panel === "kapitula" ? "Zamknij panel Kapituły" : "Panel Kapituły"}</button>` : "",
    s.isZarzad && !["przed", "nominacje"].includes(s.faza) ? `<button type="button" class="ghost" data-bp="zarzad">${ui.panel === "zarzad" ? "Zamknij panel Zarządu" : "Panel Zarządu"}</button>` : "",
  ].filter(Boolean).join("");
  return `<div class="profileBlock blachyProc">
    <h3 class="profileBlockTitle">Blachy ${escapeHtml(String(s.rok))}</h3>
    <p>${escapeHtml(fazaText(s))}</p>${kap}${nom}
    ${btns ? `<div class="blachyActions">${btns}</div>` : ""}
    <div data-bp-panel></div>
  </div>`;
}

function rekomendacjaHtml(r) {
  if (!r) return `<p class="hint">Rekomendacja pojawi się po zamknięciu nominacji.</p>`;
  const para = (t) => escapeHtml(t || "").replace(/\n/g, "<br>");
  return `${r.obszary?.length ? `<div class="hint">Obszary: ${escapeHtml(r.obszary.join(", "))}</div>` : ""}
    <p><strong>Zasługi:</strong><br>${para(r.zaslugi)}</p><p><strong>Uzasadnienie:</strong><br>${para(r.uzasadnienie)}</p>`;
}

function renderKapitula(k) {
  const zwrot = k.zwrot ? `<p class="err">Zarząd zwrócił sprawę: ${escapeHtml(k.zwrot)}</p>` : "";
  const cfgErr = k.kapitulaOk ? "" : `<p class="err">Skład Kapituły w SETUP jest niepoprawny (potrzeba dokładnie 5 e-maili) — głosowanie się nie otworzy.</p>`;
  if (!k.kandydatury.length) return `${cfgErr}${zwrot}<p class="hint">Brak kandydatur.</p>`;
  let head = `<p class="hint">Każdy z Kapituły głosuje TAK albo NIE na każdego kandydata. Brak głosu do ${d(k.glosowanieDo)} liczy się jako NIE. Blacha: co najmniej ${k.prog} głosy TAK z ${k.seats}. Głosowanie tajne — wyniki zobaczycie po zakończeniu, bez informacji, kto jak głosował.</p>`;
  if (k.glosowanie) {
    head += k.doZaglosowania
      ? `<p><strong>Do zagłosowania: ${k.doZaglosowania} z ${k.otwarte}</strong></p>`
      : `<p><strong>Wszystkie Twoje głosy są oddane.</strong> Wyniki pojawią się po zakończeniu głosowania.</p>`;
  } else if (!k.wyniki) {
    head += `<p class="hint">Głosowanie: ${d(k.glosowanieOd)} – ${d(k.glosowanieDo)}.</p>`;
  }
  // Najpierw kandydaci, na których jeszcze nie zagłosowałem.
  const lista = [...k.kandydatury].sort((a, b) => Number(b.mogeGlosowac) - Number(a.mogeGlosowac));
  return `${cfgErr}${zwrot}${head}${lista.map((c) => {
    const id = escapeAttr(c.id);
    const a = [];
    if (c.mogeGlosowac) {
      a.push(`<button type="button" class="primary" data-bk="vote" data-glos="tak" data-id="${id}">TAK</button><button type="button" class="ghost" data-bk="vote" data-glos="nie" data-id="${id}">NIE</button>`);
    } else if (c.status === "otwarte" && c.oddalemJa) a.push(`<span class="hint">Twój głos jest oddany.</span>`);
    let wynik = "";
    if (c.wynik) {
      wynik = `<p><strong>${c.decyzja === "wybrany" ? "Wybrany" : "Niewybrany"}</strong> — TAK ${c.wynik.tak}, NIE ${c.wynik.nie}${c.wynik.brak ? `, brak głosu (= NIE) ${c.wynik.brak}` : ""}</p>`;
      if (c.decyzja === "wybrany") {
        wynik += !k.zatwierdzono ? `<label class="blachyField"><span>Uzasadnienie Kapituły (do ogłoszenia i Rejestru) — może je poprawić każdy z Kapituły</span><textarea data-bk-uz="${id}" rows="4">${escapeHtml(c.uzasadnienieKapituly)}</textarea></label>
          <div class="blachyActions"><button type="button" class="primary" data-bk="uzasadnienie" data-id="${id}">Zapisz uzasadnienie</button></div>`
          : `<p><strong>Uzasadnienie:</strong> ${escapeHtml(c.uzasadnienieKapituly)}</p>`;
      }
    }
    return `<div class="blachyKand">
      <div class="blachyOsoba">${escapeHtml(c.label)} <span class="hint">· ${escapeHtml(STATUS[c.status] || c.status)}${c.spozaKlubu ? " · bez konta w aplikacji" : ""}</span></div>
      <details class="blachyUzas" ${c.mogeGlosowac ? "open" : ""}><summary>Rekomendacja</summary>${rekomendacjaHtml(c.rekomendacja)}</details>
      ${wynik}${a.length ? `<div class="blachyActions">${a.join("")}</div>` : ""}
    </div>`;
  }).join("")}<p class="err" data-bp-err hidden></p>`;
}

function renderZarzad(z) {
  const zwrotOk = z.gotowe && !z.zatwierdzenie && z.wybrani.length;
  const wybrani = z.wybrani.length ? `<ul class="klubList">${z.wybrani.map((w) => `<li>${zwrotOk
    ? `<label class="blachyCheck"><input type="checkbox" data-bz-id value="${escapeAttr(w.id)}"> ${escapeHtml(w.label)}</label>` : escapeHtml(w.label)}
    <div class="hint">${w.uzasadnienie ? escapeHtml(w.uzasadnienie) : "brak uzasadnienia Kapituły"}</div>
    ${z.zatwierdzenie ? `<div class="hint">Przyjęcie: ${escapeHtml(PRZYJECIE[w.przyjecie] || "—")}</div>${
      ["oczekuje", "brak_maila"].includes(w.przyjecie) ? `<div class="blachyActions"><button type="button" class="ghost" data-bz="accept_manual" data-status="przyjeta" data-id="${escapeAttr(w.id)}">Przyjęta (potwierdzone osobiście)</button><button type="button" class="ghost" data-bz="accept_manual" data-status="odmowa" data-id="${escapeAttr(w.id)}">Nie przyjęta</button></div>` : ""}` : ""}
  </li>`).join("")}</ul>` : (z.gotowe ? `<p class="hint">Kapituła nie wybrała nikogo.</p>` : "");
  let akcje = "";
  if (z.ogloszono) akcje = `<p>Wyniki ogłoszone.</p>`;
  else if (z.zatwierdzenie) {
    akcje = `<p>Zatwierdzone uchwałą: ${escapeHtml(z.zatwierdzenie.uchwala)}. Wyróżnieni dostali prośbę o potwierdzenie przyjęcia.</p>
      <div class="blachyActions"><button type="button" class="primary" data-bz="announce">Ogłoś wyniki (lista, Rejestr, zgłaszający)</button></div>`;
  } else if (z.gotowe) {
    akcje = `<label class="blachyField"><span>Uchwała Zarządu (numer / data)</span><input data-bz-uchwala></label>
      <div class="blachyActions"><button type="button" class="primary" data-bz="approve">Zatwierdź</button></div>
      <label class="blachyField"><span>Zwrot do Kapituły — wskaż naruszenie regulaminu. Zaznaczeni wyżej (albo wszyscy, gdy nikogo nie zaznaczysz) przechodzą automatycznie ponowne głosowanie.</span><textarea data-bz-powod rows="2"></textarea></label>
      <div class="blachyActions"><button type="button" class="dangerBtn" data-bz="return">Zwróć Kapitule</button></div>`;
  } else akcje = `<p class="hint">Kapituła nie zakończyła jeszcze głosowania.</p>`;
  return `<p>Wybrani przez Kapitułę: <strong>${z.wybrani.length}</strong></p>
    ${z.zwrot ? `<p class="err">Zwrócono Kapitule: ${escapeHtml(z.zwrot)}</p>` : ""}${wybrani}${akcje}<p class="err" data-bp-err hidden></p>`;
}

/** Montuje procedurę w kontenerze; onRegistryChange — odświeżenie Rejestru po ogłoszeniu. */
export async function mountBlachyProcedura(el, ctx) {
  const ui = { form: null, panel: null };
  let s = null;
  const showErr = (e, scope) => {
    const box = (scope || el).querySelector("[data-bp-err]") || el.querySelector("[data-bp-err]");
    const msg = e?.fields ? Object.values(e.fields).join(" · ") : mapUserFacingApiError(e, "Nie udało się.");
    if (box) {
      box.textContent = msg;
      box.hidden = false;
    } else window.alert(msg);
  };
  const loadPanel = async () => {
    const p = el.querySelector("[data-bp-panel]");
    if (!p || !ui.panel) return;
    p.innerHTML = `<p class="hint">Ładuję…</p>`;
    try {
      const data = await apiGetJson({ url: `${API}/${ui.panel}`, idToken: ctx.idToken });
      p.innerHTML = ui.panel === "kapitula" ? renderKapitula(data) : renderZarzad(data);
    } catch (e) {
      p.innerHTML = `<p class="err">${escapeHtml(mapUserFacingApiError(e, "Nie udało się pobrać danych."))}</p>`;
    }
  };
  const render = async (reload = true) => {
    if (reload) {
      try {
        s = await apiGetJson({ url: `${API}/stan`, idToken: ctx.idToken });
      } catch {
        el.innerHTML = "";
        return;
      }
    }
    if (!s?.wlaczona) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = renderStan(s, ui);
    await loadPanel();
  };
  const post = async (path, body, scope) => {
    try {
      await apiPostJson({ url: `${API}/${path}`, idToken: ctx.idToken, body });
      return true;
    } catch (e) {
      showErr(e, scope);
      return false;
    }
  };

  el.addEventListener("change", (ev) => {
    if (ev.target.name === "spoza") {
      const f = ev.target.closest("form");
      f.querySelector("[data-bp-lista]").hidden = ev.target.checked;
      f.querySelector("[data-bp-spoza]").hidden = !ev.target.checked;
    }
  });
  el.addEventListener("submit", async (ev) => {
    const f = ev.target.closest("[data-bp-form]");
    if (!f) return;
    ev.preventDefault();
    const fd = new FormData(f);
    const spoza = f.querySelector("[name=spoza]").checked;
    const kandydat = spoza
      ? { imie: fd.get("imie"), nazwisko: fd.get("nazwisko"), ksywa: fd.get("ksywa"), klub: fd.get("klub"), email: fd.get("email") }
      : { uid: fd.get("uid") };
    const id = f.getAttribute("data-bp-form");
    const data = { kandydat, obszary: fd.getAll("obszary"), zaslugi: fd.get("zaslugi"), uzasadnienie: fd.get("uzasadnienie") };
    if (await post("nominacja", id === "new" ? { action: "add", data } : { action: "update", id, data }, f)) {
      ui.form = null;
      await render();
    }
  });
  el.addEventListener("click", async (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    const id = b.getAttribute("data-id");
    const bp = b.getAttribute("data-bp");
    if (bp === "new" || bp === "edit") {
      ui.form = bp === "new" ? "new" : id;
      return void render(false);
    }
    if (bp === "cancel") {
      ui.form = null;
      return void render(false);
    }
    if (bp === "withdraw") {
      if (!window.confirm("Wycofać to zgłoszenie?")) return;
      if (await post("nominacja", { action: "withdraw", id })) await render();
      return;
    }
    if (bp === "kapitula" || bp === "zarzad") {
      ui.panel = ui.panel === bp ? null : bp;
      return void render(false);
    }
    const bk = b.getAttribute("data-bk");
    if (bk) {
      const body = { action: bk, id };
      if (bk === "vote") {
        body.glos = b.getAttribute("data-glos");
        if (!window.confirm(`Oddać głos ${body.glos.toUpperCase()}? Głosu nie można zmienić.`)) return;
      }
      if (bk === "uzasadnienie") body.text = el.querySelector(`[data-bk-uz="${CSS.escape(id)}"]`)?.value || "";
      if (await post("kapitula", body)) await loadPanel();
      return;
    }
    const bz = b.getAttribute("data-bz");
    if (bz) {
      const body = { action: bz, id, status: b.getAttribute("data-status") };
      if (bz === "approve") body.uchwala = el.querySelector("[data-bz-uchwala]")?.value || "";
      if (bz === "return") {
        body.powod = el.querySelector("[data-bz-powod]")?.value || "";
        body.ids = [...el.querySelectorAll("[data-bz-id]:checked")].map((x) => x.value);
      }
      if ((bz === "approve" || bz === "return" || bz === "announce") && !window.confirm("Na pewno?")) return;
      if (await post("zarzad", body)) await loadPanel();
    }
  });

  await render();
}
