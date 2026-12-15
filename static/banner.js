// The constant conversation (chat banner): an IRC-feeling strip under the
// header on every page, fed by OLN. One channel at a time — your area
// (#geo…), a subject (#esperanto), or everywhere while you have no area —
// and the scope narrows by itself as local life grows (see
// internal/oln/stream.go). Joining is IRC: /join #esperanto narrows to a
// subject, /join <code> or /join #geo<code> to a place, /part goes back.
//
// Load discipline (the banner is on every page, so it must be cheap):
// one slim GET per poll, 45 s ± jitter, paused while the tab is hidden,
// re-rendered only when the line set changes. Clicking a line regroups
// into the existing chat dock (kafumuChat) instead of spawning another
// polling box per thread.
(function () {
  "use strict";
  var T = window.KAFUMU_T || {};
  function tr(k, d) { return T[k] || d; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

  var root = document.getElementById("banner");
  if (!root) return;
  var topic = root.querySelector(".banner-topic"), log = root.querySelector(".banner-log"),
      form = root.querySelector(".banner-form"), input = form.querySelector("input"),
      toggle = root.querySelector(".banner-toggle");

  // Channel state, kept on this device: "" = wherever you are,
  // "#tag" = a subject, "geo:xxxxxx" = a joined place.
  var channel = store("kafumu.bannerChannel") || "";
  var scope = "", lastKey = "", timer = null, sysLines = [];

  function myCell() {
    if (channel.indexOf("geo:") === 0) return channel.slice(4);
    var c = store("kafumu.lastCell") || "";
    return /^[0-9a-z]{6}$/.test(c) ? c : "";
  }
  function subject() { return channel.charAt(0) === "#" ? channel.slice(1) : ""; }
  function chanName() {
    if (subject()) return "#" + subject();
    var c = myCell();
    return c ? "#geo" + c : "#everywhere";
  }
  function sys(text) { sysLines.push(text); if (sysLines.length > 3) sysLines.shift(); render(lastLines); }

  var lastLines = [];
  function nick(l) { return l.author ? "@" + l.author : (l.biz || "anon·" + (l.cell || "??????").slice(0, 4)); }
  function when(l) {
    var d = new Date(l.at);
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }
  function dist(l) {
    if (l.ring == null || l.ring < 0) return "";
    if (l.ring <= 1) return "";
    return " · ~" + Math.round(l.ring * 5.5) + " km";
  }
  function render(lines) {
    lastLines = lines || [];
    log.textContent = "";
    sysLines.forEach(function (s) { log.appendChild(el("div", "banner-sys", "*** " + s)); });
    if (!lastLines.length) {
      log.appendChild(el("div", "banner-sys", "*** " + tr("banner_quiet", "quiet in here — say the first thing")));
    }
    lastLines.slice(-30).forEach(function (l) {
      var row = el("div", "banner-line");
      row.appendChild(el("span", "banner-time", when(l)));
      row.appendChild(el("span", "banner-nick", "<" + nick(l) + ">"));
      var body = el("span", "banner-text", String(l.text || "").split("\n")[0]);
      if (dist(l)) body.appendChild(el("span", "banner-dist", dist(l)));
      row.appendChild(body);
      row.title = tr("banner_reply", "Reply in a chat window");
      row.onclick = function () {
        // Regroup into the dock: one chat box per thread, capped there,
        // instead of a new polling box hanging off the banner.
        if (window.kafumuChat && l.id) window.kafumuChat.open("r:" + l.id.slice(0, 10), true, String(l.text || "").split("\n")[0], null, "");
      };
      log.appendChild(row);
    });
    log.scrollTop = log.scrollHeight;
  }
  function drawTopic(st) {
    var counts = (st && st.counts) || {};
    var here = counts.local || 0;
    var scopeText = {
      local: tr("banner_scope_local", "your area"),
      near: tr("banner_scope_near", "nearby — quiet right here"),
      region: tr("banner_scope_region", "the region — quiet nearby"),
      far: tr("banner_scope_far", "far and wide — quiet in the region"),
      everywhere: tr("banner_scope_everywhere", "everywhere — still quiet near you")
    }[st.scope] || st.scope;
    topic.textContent = "";
    topic.appendChild(el("strong", "", chanName()));
    topic.appendChild(el("span", "banner-scope", " — " + scopeText +
      (here ? " · " + here + " " + tr("banner_here", "here") : "")));
    input.placeholder = tr("banner_placeholder", "Message {chan} — /join #subject, /join <code>").replace("{chan}", chanName());
  }

  function poll() {
    clearTimeout(timer);
    timer = setTimeout(poll, 45000 + Math.random() * 15000);
    if (document.hidden) return;
    var q = [];
    if (myCell()) q.push("cell=" + encodeURIComponent(myCell()));
    if (subject()) q.push("subject=" + encodeURIComponent(subject()));
    fetch("/api/oln/stream" + (q.length ? "?" + q.join("&") : ""), { credentials: "omit" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (st) {
        if (!st) return;
        if (scope && st.scope !== scope) {
          sys(tr("banner_scope_changed", "the conversation {dir} to {scope}")
            .replace("{dir}", (st.ring >= 0 && (scope === "everywhere" || st.ring < 30)) ? tr("banner_narrowed", "narrowed") : tr("banner_widened", "widened"))
            .replace("{scope}", st.scope));
        }
        scope = st.scope;
        drawTopic(st);
        var key = (st.lines || []).map(function (l) { return l.id; }).join(",");
        if (key !== lastKey) { lastKey = key; render(st.lines || []); }
      }).catch(function () {});
  }
  document.addEventListener("visibilitychange", function () { if (!document.hidden) poll(); });

  // Posting needs the OLN miner; load it lazily like the chat dock does,
  // so pages that never speak never pay for it.
  var loading;
  function needOLN() {
    if (window.kafumuOLN) return Promise.resolve();
    if (!loading) loading = new Promise(function (ok, fail) {
      var s = document.createElement("script");
      s.src = "/static/oln.js?v=" + encodeURIComponent(window.KAFUMU_V || "");
      s.onload = ok; s.onerror = fail; document.head.appendChild(s);
    });
    return loading;
  }
  function join(arg) {
    arg = (arg || "").trim().toLowerCase();
    var m = /^#?geo([0-9a-z]{6})$/.exec(arg) || /^([0-9a-z]{6})$/.exec(arg);
    if (m) channel = "geo:" + m[1];
    else if (/^#?[a-z0-9][a-z0-9-]{1,39}$/.test(arg)) channel = "#" + arg.replace(/^#/, "");
    else { sys(tr("banner_join_what", "join what? /join #subject or /join <area code>")); return; }
    store("kafumu.bannerChannel", channel);
    sys(tr("banner_joined", "you joined {chan}").replace("{chan}", chanName()));
    lastKey = ""; poll();
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    input.value = "";
    if (text.charAt(0) === "/") {
      var parts = text.split(/\s+/), cmd = parts[0].toLowerCase();
      if (cmd === "/join") return join(parts[1]);
      if (cmd === "/part" || cmd === "/leave") {
        channel = ""; store("kafumu.bannerChannel", "");
        sys(tr("banner_parted", "back to your area")); lastKey = ""; return poll();
      }
      sys(tr("banner_help", "/join #subject · /join <code> · /part — anything else is said out loud"));
      return;
    }
    var cell = myCell();
    if (!cell) { sys(tr("banner_no_area", "pick an area first (home), or /join <code> — then you can speak")); return; }
    var kw = "#geo" + cell + (subject() ? " #" + subject() : "");
    var asMe = document.body.dataset.named === "1";
    needOLN().then(function () {
      return window.kafumuOLN.post(text.slice(0, 500), kw, 4, function () {}, 0, asMe);
    }).then(function () { lastKey = ""; poll(); },
      function () { sys(tr("banner_failed", "that didn't get through — try again")); });
  });

  var open = store("kafumu.bannerOpen") !== "0";
  function drawOpen() {
    root.classList.toggle("closed", !open);
    toggle.textContent = open ? "▾" : "▸";
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }
  toggle.onclick = function () { open = !open; store("kafumu.bannerOpen", open ? "1" : "0"); drawOpen(); if (open) poll(); };
  drawOpen();
  if (open) poll(); else drawTopic({ scope: "everywhere", counts: {} });
})();
