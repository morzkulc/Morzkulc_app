// Strona kursu: wszystkie liczby/daty/kontakty z GET /api/public/site (pole `kurs`,
// źródło: arkusz 1_App_SETUP → Vars_KURS). Brak wartości = element z data-need ukryty.
// Przy deployu scripts/prerender-site.js wykonuje ten plik w Node (window.__PRERENDER__)
// i zapisuje wypełniony HTML, żeby boty bez JS widziały ceny, daty i harmonogram.
(function () {
  "use strict";
  var PRERENDER = !!window.__PRERENDER__;
  var API = "https://app.morzkulc.pl/api/public/site";
  var MONTHS = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];
  var MONTHS_SHORT = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paź", "lis", "gru"];
  var TYPE_LABEL = {spotkanie: "spotkanie", wyklad: "wykład", basen: "basen", wyjazd: "wyjazd", po_kursie: "po kursie"};

  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function parseIso(s) { var p = String(s).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function today() { var d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function fmtDate(s) { var d = parseIso(s); return d.getDate() + " " + MONTHS[d.getMonth()] + " " + d.getFullYear(); }
  function fmtShort(s) { var d = parseIso(s); return d.getDate() + " " + MONTHS_SHORT[d.getMonth()]; }
  function fmtPln(n) { return Number(n).toLocaleString("pl-PL") + " zł"; }
  function plural(n, forms) {
    var f = forms.split("|");
    if (n === 1) return f[0];
    var d = n % 10, h = n % 100;
    return (d >= 2 && d <= 4 && (h < 12 || h > 14)) ? f[1] : f[2];
  }
  function range(a, b) {
    if (!b || a === b) return fmtShort(a);
    var da = parseIso(a), db = parseIso(b);
    return da.getMonth() === db.getMonth() ? da.getDate() + "–" + fmtShort(b) : fmtShort(a) + " – " + fmtShort(b);
  }
  function has(v) { return v !== undefined && v !== null && v !== ""; }

  function derive(k) {
    var h = k.harmonogram || [];
    if (h.length) {
      if (!has(k.start)) k.start = h[0].from;
      var w = h.filter(function (x) { return x.type === "wyjazd"; }).length;
      if (w) k.wyjazdy = w;
    }
    return k;
  }

  function fill(k) {
    $$("[data-k]").forEach(function (el) {
      var v = k[el.getAttribute("data-k")];
      if (!has(v)) return;
      var fmt = el.getAttribute("data-fmt");
      var txt = fmt === "pln" ? fmtPln(v) : fmt === "date" ? fmtDate(v) : fmt === "date-short" ? fmtShort(v) : String(v);
      var pl = el.getAttribute("data-plural");
      if (pl) txt += " " + plural(Number(v), pl);
      el.textContent = txt;
    });
    $$("[data-need]").forEach(function (el) {
      var key = el.getAttribute("data-need");
      var v = k[key];
      el.classList.toggle("is-missing", !has(v) || (Array.isArray(v) && !v.length));
    });
  }

  // Tryb demo zapisów (kurs_zapisy_demo_do): formularz działa testowo niezależnie od
  // statusu — strona mówi to wprost (pasek na każdej podstronie + przyciski „(test)”).
  function demoActive(k) {
    if (PRERENDER || !k.zapisyDemoDo) return false;
    var t = today(), d = parseIso(k.zapisyDemoDo);
    return t <= d;
  }

  function demoBar(k) {
    if (!demoActive(k)) return;
    var bar = document.createElement("div");
    bar.className = "demo-bar";
    bar.textContent = "Tryb testowy zapisów do " + fmtDate(k.zapisyDemoDo) +
      " — zgłoszenia są próbne i zostaną usunięte. Testuj kontem Google, którego nie ma w aplikacji klubowej. Nie wpłacaj pieniędzy.";
    document.body.appendChild(bar);
    document.body.classList.add("has-demo-bar");
  }

  function status(k) {
    var s = k.zapisyStatus;
    var label = "Zapisy", sub = "", btn = "Zapytaj o kurs", href = "#kontakt", enabled = true;
    if (demoActive(k)) {
      label = "Zapisy testowe"; sub = "tryb demo do " + fmtDate(k.zapisyDemoDo);
      btn = "Zapisz się (test)"; href = k.linkZapisu || "/zapis";
    } else if (s === "otwarte") {
      label = "Zapisy otwarte"; sub = k.zapisyDo ? "do " + fmtDate(k.zapisyDo) : "zapisz się już teraz";
      btn = "Zapisz się"; href = k.linkZapisu || "#kontakt";
    } else if (s === "wkrotce") {
      label = "Zapisy wkrótce"; sub = k.zapisyOd ? "od " + fmtDate(k.zapisyOd) : "śledź nasze profile";
      btn = k.zapisyOd ? "Zapisy od " + fmtDate(k.zapisyOd) : "Zapisy wkrótce"; enabled = false;
    } else if (s === "rezerwowa") {
      label = "Lista rezerwowa"; sub = "miejsca na liście głównej zajęte";
      btn = "Zapisz się na listę rezerwową"; href = k.linkZapisu || "#kontakt";
    } else if (s === "zamkniete") {
      label = "Zapisy zamknięte"; sub = "do zobaczenia w kolejnej edycji"; btn = "Zapisy zamknięte"; enabled = false;
    } else {
      sub = "napisz do nas";
    }
    $$(".js-status-label").forEach(function (el) { el.textContent = label; });
    $$(".js-status-sub").forEach(function (el) { el.textContent = sub; });
    $$(".fact-status").forEach(function (el) { el.classList.toggle("open", s === "otwarte"); });
    // Link poza tą stroną otwieramy w nowej karcie; formularz na tej samej domenie — w tej samej.
    var origin = typeof location !== "undefined" ? location.origin : "https://kurs.morzkulc.pl"; // prerender (Node)
    var external = /^https?:/.test(href) && href.indexOf(origin) !== 0;
    var toForm = enabled && href !== "#kontakt";
    $$(".js-signup").forEach(function (el) {
      el.textContent = btn;
      el.href = href;
      if (external) { el.target = "_blank"; el.rel = "noopener"; } else { el.removeAttribute("target"); }
      el.classList.toggle("is-disabled", !enabled);
    });
    // Tekst przycisków z prerenderu może pochodzić z innego statusu — zawsze ustawiamy go od nowa.
    // Gdy zapisy działają, przyciski prowadzą od razu do formularza (a nie do sekcji #zapisy na dole).
    $$(".js-cta").forEach(function (el) {
      el.textContent = demoActive(k) ? btn : (enabled ? "Zapisz się" : label);
      // Zapisy nieczynne → wracamy do kotwicy sekcji (prerender mógł zapisać link do formularza).
      el.href = toForm ? href : (el.getAttribute("data-anchor") || "#zapisy");
      if (toForm && external) { el.target = "_blank"; el.rel = "noopener"; } else { el.removeAttribute("target"); }
    });
    // „Chcę być tą osobą” — tylko link, tekst bez zmian.
    $$(".js-cta-link").forEach(function (el) {
      el.href = toForm ? href : (el.getAttribute("data-anchor") || "#zapisy");
    });
  }

  function timeline(k) {
    var h = k.harmonogram || [];
    var ol = document.querySelector(".js-timeline");
    if (!ol || !h.length) return;
    var t0 = today();
    ol.innerHTML = "";
    h.forEach(function (x) {
      var li = document.createElement("li");
      li.className = "tl t-" + x.type + (parseIso(x.to || x.from) < t0 ? " past" : "");
      var date = document.createElement("span"); date.className = "tl-date"; date.textContent = range(x.from, x.to);
      var card = document.createElement("div"); card.className = "tl-card";
      var type = document.createElement("span"); type.className = "tl-type"; type.textContent = TYPE_LABEL[x.type] || x.type;
      var name = document.createElement("strong"); name.textContent = x.name;
      card.appendChild(type); card.appendChild(name);
      if (x.type === "basen") { var pick = document.createElement("span"); pick.className = "tl-pick"; pick.textContent = "do wyboru"; card.appendChild(pick); }
      if (x.place) { var pl = document.createElement("span"); pl.className = "tl-place"; pl.textContent = x.place; card.appendChild(pl); }
      li.appendChild(date); li.appendChild(card); ol.appendChild(li);
    });
    var counts = {};
    h.forEach(function (x) { counts[x.type] = (counts[x.type] || 0) + 1; });
    var parts = [];
    if (counts.wyklad) parts.push(counts.wyklad + " " + plural(counts.wyklad, "wykład|wykłady|wykładów"));
    if (counts.basen) parts.push(counts.basen + " " + plural(counts.basen, "termin basenowy|terminy basenowe|terminów basenowych") + " do wyboru");
    if (counts.wyjazd) parts.push(counts.wyjazd + " " + plural(counts.wyjazd, "wyjazd|wyjazdy|wyjazdów"));
    var sum = document.querySelector(".js-hsum");
    if (sum && parts.length) sum.textContent = parts.join(" · ") + ". Od " + fmtDate(h[0].from) + ".";
    basenNote(k, counts.basen || 0);
    var cd = document.querySelector(".js-cd");
    // Do startu kursu (kurs_start); bez niej — do pierwszej pozycji harmonogramu.
    var days = Math.round((parseIso(k.start || h[0].from) - t0) / 86400000);
    if (cd && !PRERENDER) {
      if (days > 0) cd.textContent = days;
      else cd.closest(".countdown").classList.add("is-missing");
    }
  }

  // Baseny to terminy do wyboru, nie obowiązkowy cykl: kursant wybiera od minimum
  // do liczby basenów w cenie (Vars_KURS) i zapisuje się na nie w aplikacji.
  function basenNote(k, count) {
    var el = document.querySelector(".js-basen-note");
    if (!el || !count) return;
    var min = Number(k.minBasenow) || 0, inc = Number(k.basenyWCenie) || 0;
    var range = min && inc && min < inc ? min + "–" + inc : String(inc || min || "");
    var txt = "Baseny: " + (range ? "wybierasz " + range + " z " + count + " " + plural(count, "terminu|terminów|terminów") + ". " : "terminy do wyboru. ");
    if (inc) txt += inc + " " + plural(inc, "basen jest|baseny są|basenów jest") + " w cenie";
    if (inc && min) txt += ", do ukończenia kursu wystarczy " + min + ". ";
    else if (inc) txt += ". ";
    txt += "Na wybrane terminy zapisujesz się w aplikacji klubowej.";
    el.textContent = txt;
    el.hidden = false;
  }

  function film(k) {
    var box = document.querySelector(".js-film");
    if (!box || !k.filmUrl || box.firstElementChild) return;
    var yt = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/.exec(k.filmUrl);
    if (yt) {
      var f = document.createElement("iframe");
      f.src = "https://www.youtube-nocookie.com/embed/" + yt[1];
      f.title = "Film z kursu"; f.loading = "lazy"; f.allowFullscreen = true;
      f.allow = "accelerometer; encrypted-media; gyroscope; picture-in-picture";
      box.appendChild(f);
    } else {
      var v = document.createElement("video");
      v.src = k.filmUrl; v.controls = true; v.preload = "metadata"; v.playsInline = true;
      box.appendChild(v);
    }
  }

  function contact(data, k) {
    $$(".js-mail").forEach(function (a) { if (k.kontaktEmail) a.href = "mailto:" + k.kontaktEmail; });
    $$(".js-tel").forEach(function (a) { if (k.kontaktTelefon) a.href = "tel:" + k.kontaktTelefon.replace(/[^\d+]/g, ""); });
    $$(".js-adres").forEach(function (p) { p.textContent = data.adres || ""; });
    var soc = data.social || {};
    $$(".js-social").forEach(function (p) {
      p.textContent = "";
      [["facebook", "Facebook"], ["instagram", "Instagram"]].forEach(function (s) {
        if (!soc[s[0]]) return;
        var a = document.createElement("a"); a.href = soc[s[0]]; a.textContent = s[1]; a.target = "_blank"; a.rel = "noopener";
        if (p.childNodes.length) p.appendChild(document.createTextNode(" · "));
        p.appendChild(a);
      });
    });
  }

  function apply(data) {
    var k = derive((data && data.kurs) || {});
    fill(k); status(k); demoBar(k); timeline(k); film(k); contact(data || {}, k);
  }

  if (PRERENDER) { window.__kursApply = apply; return; }
  var prerendered = document.documentElement.hasAttribute("data-prerendered");

  // ---------- UI ----------
  var nav = document.getElementById("nav");
  function onScroll() { if (nav) nav.classList.toggle("scrolled", window.scrollY > 40); }
  window.addEventListener("scroll", onScroll, {passive: true}); onScroll();

  // ---------- kotwice (#harmonogram itd.) ----------
  // Zgłoszenie z telefonu (04.11.2026): „Harmonogram” lądował na zdjęciach. W Chrome nieodtworzone —
  // zabezpieczenie dla każdej przeglądarki: gdy po przewinięciu treść nad celem urośnie (doczytane
  // zdjęcia / dane; Safari nie koryguje wtedy pozycji), poprawiamy ją, dopóki użytkownik sam nie przewinie.
  var NAV_PAD = 72;
  var anchor = null;
  function anchorDrift() { return anchor ? anchor.el.getBoundingClientRect().top - NAV_PAD : 0; }
  function anchorFix() {
    if (!anchor || Date.now() > anchor.until) { anchor = null; return; }
    var d = anchorDrift();
    if (Math.abs(d) > 12) window.scrollTo({top: window.scrollY + d, behavior: "auto"});
  }
  var anchorIdle = null;
  function anchorSchedule() { clearTimeout(anchorIdle); anchorIdle = setTimeout(anchorFix, 220); }
  function anchorTrack(el) { anchor = {el: el, until: Date.now() + 5000}; anchorSchedule(); }
  ["wheel", "touchstart", "keydown"].forEach(function (t) {
    window.addEventListener(t, function () { anchor = null; }, {passive: true});
  });
  window.addEventListener("scroll", function () { if (anchor) anchorSchedule(); }, {passive: true});
  document.addEventListener("load", function () { if (anchor) anchorSchedule(); }, true);
  // Każda zmiana wysokości strony (zdjęcia, dane z API, rozwinięte sekcje) — też sprawdź pozycję.
  if ("ResizeObserver" in window) new ResizeObserver(function () { if (anchor) anchorSchedule(); }).observe(document.body);
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href*='#']");
    if (!a || a.target === "_blank") return;
    var url = new URL(a.getAttribute("href"), location.href);
    if (url.pathname !== location.pathname || !url.hash || url.hash === "#") return;
    var el = document.getElementById(decodeURIComponent(url.hash.slice(1)));
    if (!el) return;
    e.preventDefault();
    history.pushState(null, "", url.hash);
    window.scrollTo({top: window.scrollY + el.getBoundingClientRect().top - NAV_PAD, behavior: "smooth"});
    anchorTrack(el);
  });
  if (location.hash.length > 1) {
    var startEl = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (startEl) anchorTrack(startEl);
  }

  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
    }, {rootMargin: "0px 0px -8% 0px"});
    $$(".reveal").forEach(function (el) { io.observe(el); });
  } else {
    $$(".reveal").forEach(function (el) { el.classList.add("in"); });
  }

  // Galeria (tylko strona główna): podgląd z przewijaniem (strzałki, klawiatura, przesunięcie palcem).
  var lb = document.getElementById("lightbox");
  if (lb) {
    var lbImg = lb.querySelector("img");
    var lbCount = lb.querySelector(".lb-count");
    var items = $$(".js-gallery a");
    var cur = 0;
    function show(i) {
      cur = (i + items.length) % items.length;
      var a = items[cur];
      lbImg.classList.remove("lb-swap"); void lbImg.offsetWidth; lbImg.classList.add("lb-swap");
      lbImg.src = a.href;
      lbImg.alt = a.querySelector("img").alt;
      lbCount.textContent = (cur + 1) + " / " + items.length;
      [cur - 1, cur + 1].forEach(function (n) { new Image().src = items[(n + items.length) % items.length].href; });
    }
    function close() { lb.hidden = true; lbImg.src = ""; document.body.style.overflow = ""; }
    items.forEach(function (a, i) {
      a.addEventListener("click", function (e) {
        e.preventDefault(); lb.hidden = false; document.body.style.overflow = "hidden"; show(i);
      });
    });
    lb.querySelector(".lb-prev").addEventListener("click", function (e) { e.stopPropagation(); show(cur - 1); });
    lb.querySelector(".lb-next").addEventListener("click", function (e) { e.stopPropagation(); show(cur + 1); });
    lb.querySelector(".lb-close").addEventListener("click", close);
    lb.addEventListener("click", function (e) { if (e.target === lb || e.target.classList.contains("lb-fig")) close(); });
    document.addEventListener("keydown", function (e) {
      if (lb.hidden) return;
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight") show(cur + 1);
      else if (e.key === "ArrowLeft") show(cur - 1);
    });
    var x0 = null;
    lb.addEventListener("touchstart", function (e) { x0 = e.touches[0].clientX; }, {passive: true});
    lb.addEventListener("touchend", function (e) {
      if (x0 === null) return;
      var dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) > 40) show(cur + (dx < 0 ? 1 : -1));
    });
  }

  // Parametr zmienia się co 5 min: CDN nie poda odpowiedzi starszej niż 5 min po syncu Vars_KURS.
  fetch(API + "?b=" + Math.floor(Date.now() / 300000), {mode: "cors", credentials: "omit"})
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) { if (data || !prerendered) apply(data); })
    .catch(function () { if (!prerendered) apply(null); });
})();
