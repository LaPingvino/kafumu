// The constant conversation (chat banner): an IRC-feeling strip under the
// header on every page, fed by OLN. One channel at a time — your area
// (#geo:…), a subject (#esperanto), or everywhere while you have no area —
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

  // Two surfaces, one conversation: the rolling ticker in the top bar
  // (every page) and the chat it opens: a dock window in the same
  // bottom row as personal/group chats on desktop (overview stays
  // visible behind it), full-screen on a phone (ticket #40).
  var root = document.getElementById("banner");
  var ticker = document.getElementById("ticker"),
      tickerChan = ticker && ticker.querySelector(".ticker-chan"),
      tickerLine = ticker && ticker.querySelector(".ticker-line"),
      toggle = document.getElementById("ticker-toggle");
  var topic = root && root.querySelector(".banner-topic"),
      log = root && root.querySelector(".banner-log"),
      form = root && root.querySelector(".banner-form"),
      input = form && form.querySelector("input"),
      meet = root && root.querySelector(".banner-meet");
  var chatOpen = false;
  // Docked is its own state, not "closed": ▁ dock parks the chat in
  // the bottom bar as a chip for the room you were in, and the chip
  // restores that exact room. (It used to be identical to ✕, and the
  // chip pointed home — docking a subject/thread chat removed it.)
  var chatDocked = store("kafumu.chatDocked") === "1";
  function openChat() {
    if (!root) return;
    chatOpen = true; chatDocked = false; store("kafumu.chatDocked", "0"); root.hidden = false;
    document.body.classList.add("chat-open");
    if (toggle) toggle.setAttribute("aria-expanded", "true");
    document.querySelectorAll("[data-open-chat]").forEach(function(b){ b.setAttribute("aria-expanded","true"); });
    try { history.replaceState(null, "", "#chat"); } catch (e) {}
    clearAway(); fitChat(); drawSides(); poll();
    // Personal / CoffeeBucks windows share the dock row with this
    // window on desktop; on a phone they minimise into the bar.
    window.dispatchEvent(new CustomEvent("kafumu:main-open"));
    // Big chat is vertical, newest at the bottom; opening lands there.
    if (log) requestAnimationFrame(function () { log.scrollTop = log.scrollHeight; });
    // No autofocus on touch: the keyboard would shove the bottom bar away.
    if (input && window.matchMedia && matchMedia("(hover: hover) and (pointer: fine)").matches) input.focus();
  }
  function hideChat() {
    chatOpen = false;
    if (root && root.classList.contains("chat-fullscreen")) setFull(false);
    // Dismiss the phone keyboard too: left up, it covers the bottom
    // bar the chat just docked into, so docking looks like removal.
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    document.body.classList.remove("chat-open", "chat-keyboard");
    if (root) root.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
    document.querySelectorAll("[data-open-chat]").forEach(function(b){ b.setAttribute("aria-expanded","false"); });
    if (location.hash === "#chat") { try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {} }
    window.dispatchEvent(new CustomEvent("kafumu:main-closed")); // dock row reflows
    drawSides();
  }
  function closeChat() { chatDocked = false; store("kafumu.chatDocked", "0"); hideChat(); }
  function dockChat() {
    chatDocked = true; store("kafumu.chatDocked", "1"); hideChat();
    // Show where it went: pulse the docked chip in the bottom bar.
    var chip = sideBar && sideBar.querySelector(".side-chip.main");
    if (chip) { chip.classList.add("just-docked");
      chip.scrollIntoView({ inline: "nearest", block: "nearest" });
      setTimeout(function () { chip.classList.remove("just-docked"); }, 1600); }
    poll(); // a docked chat stays live in the bar
  }
  // Top bar click opens chat: the rolling line, and the 💬 button
  // (clicking either again returns to the overview). The channel
  // pill in the ticker is the place/topic menu, not this.
  if (tickerLine) tickerLine.onclick = function () { chatOpen ? closeChat() : openChat(); };
  if (toggle) toggle.onclick = function () { chatOpen ? closeChat() : openChat(); };
  // Theme picker lives in the top bar only (always visible, every
  // page); the chat head itself stays clean.
  // Theme picker rectangle (ticket #46): 20 themes in a 4x5 grid
  // panel under the header, light/dark/system on top. Mode rides
  // the existing html[data-theme] (system = attribute removed, the
  // device decides; contrast pinned in Me -> Look stays untouched
  // until a mode is picked here).
  var THEMES = [
    { id: "sunny", emoji: "☀️", dot: "linear-gradient(135deg,#f2a81d 50%,#0f766e 50%)" },
    { id: "white", emoji: "🤍", dot: "linear-gradient(135deg,#ffffff 50%,#0f766e 50%)" },
    { id: "cheery", emoji: "⚡", dot: "linear-gradient(135deg,#ffcb05 50%,#2a75bb 50%)" },
    { id: "ocean", emoji: "🌊", dot: "linear-gradient(135deg,#38bdf8 50%,#0369a1 50%)" },
    { id: "forest", emoji: "🌲", dot: "linear-gradient(135deg,#84cc16 50%,#166534 50%)" },
    { id: "sunset", emoji: "🌇", dot: "linear-gradient(135deg,#f59e0b 50%,#be123c 50%)" },
    { id: "lavender", emoji: "🪻", dot: "linear-gradient(135deg,#a78bfa 50%,#6d28d9 50%)" },
    { id: "rose", emoji: "🌹", dot: "linear-gradient(135deg,#fda4af 50%,#be123c 50%)" },
    { id: "mint", emoji: "🌿", dot: "linear-gradient(135deg,#34d399 50%,#047857 50%)" },
    { id: "sand", emoji: "🏖️", dot: "linear-gradient(135deg,#d97706 50%,#0e7490 50%)" },
    { id: "sky", emoji: "☁️", dot: "linear-gradient(135deg,#7dd3fc 50%,#2563eb 50%)" },
    { id: "berry", emoji: "🫐", dot: "linear-gradient(135deg,#818cf8 50%,#7e22ce 50%)" },
    { id: "citrus", emoji: "🍋", dot: "linear-gradient(135deg,#facc15 50%,#65a30d 50%)" },
    { id: "cocoa", emoji: "🍫", dot: "linear-gradient(135deg,#d6a05a 50%,#7c4a2d 50%)" },
    { id: "slate", emoji: "🪨", dot: "linear-gradient(135deg,#94a3b8 50%,#334155 50%)" },
    { id: "peach", emoji: "🍑", dot: "linear-gradient(135deg,#fdba74 50%,#e11d48 50%)" },
    { id: "lilac", emoji: "💜", dot: "linear-gradient(135deg,#c4b5fd 50%,#8b5cf6 50%)" },
    { id: "moss", emoji: "🍃", dot: "linear-gradient(135deg,#a3e635 50%,#4d7c0f 50%)" },
    { id: "reef", emoji: "🪸", dot: "linear-gradient(135deg,#2dd4bf 50%,#fb7185 50%)" },
    { id: "mono", emoji: "⚫", dot: "linear-gradient(135deg,#a1a1aa 50%,#18181b 50%)" }
  ];
  var themeBtn = document.getElementById("theme-pick-btn"),
      themePanel = document.getElementById("theme-panel");
  function themeName(id) { return tr("banner_theme_" + id, id); }
  function curTheme() {
    var v = store("kafumu.chatTheme") || "sunny";
    return THEMES.some(function (t) { return t.id === v; }) ? v : "sunny";
  }
  function curMode() {
    var d = document.documentElement.dataset.theme;
    return d === "light" || d === "dark" ? d : "system";
  }
  function applyTheme(v) {
    if (!THEMES.some(function (t) { return t.id === v; })) v = "sunny";
    if (root) root.dataset.chatTheme = v;
    document.documentElement.dataset.chatTheme = v;
    store("kafumu.chatTheme", v);
    var name = themeBtn && themeBtn.querySelector(".theme-pick-name");
    if (name) name.textContent = themeName(v);
    if (themePanel) themePanel.querySelectorAll(".theme-swatch").forEach(function (b) {
      b.classList.toggle("on", b.dataset.theme === v);
      b.setAttribute("aria-pressed", b.dataset.theme === v ? "true" : "false");
    });
  }
  function applyMode(m) {
    if (m === "light" || m === "dark") {
      document.documentElement.dataset.theme = m;
      store("kafumu.theme", m);
    } else {
      delete document.documentElement.dataset.theme;
      try { localStorage.removeItem("kafumu.theme"); } catch (e) {}
    }
    if (themePanel) themePanel.querySelectorAll(".theme-modes button").forEach(function (b) {
      b.classList.toggle("on", b.dataset.mode === m);
      b.setAttribute("aria-pressed", b.dataset.mode === m ? "true" : "false");
    });
  }
  function drawThemePanel() {
    if (!themePanel) return;
    themePanel.textContent = "";
    var modes = el("div", "theme-modes");
    [["light", "☀️ "], ["dark", "🌙 "], ["system", "🖥️ "]].forEach(function (m) {
      var b = el("button", curMode() === m[0] ? "on" : "", m[1] + tr("banner_mode_" + m[0], m[0]));
      b.type = "button"; b.dataset.mode = m[0];
      b.setAttribute("aria-pressed", curMode() === m[0] ? "true" : "false");
      b.onclick = function () { applyMode(m[0]); };
      modes.appendChild(b);
    });
    themePanel.appendChild(modes);
    var grid = el("div", "theme-grid");
    THEMES.forEach(function (t) {
      var b = el("button", "theme-swatch" + (curTheme() === t.id ? " on" : ""));
      b.type = "button"; b.dataset.theme = t.id;
      b.setAttribute("aria-pressed", curTheme() === t.id ? "true" : "false");
      var dot = el("span", "theme-dot"); dot.style.background = t.dot;
      b.appendChild(dot);
      b.appendChild(el("span", "", t.emoji + " " + themeName(t.id)));
      b.onclick = function () { applyTheme(t.id); };
      grid.appendChild(b);
    });
    themePanel.appendChild(grid);
  }
  function closeThemePanel() {
    if (themePanel) themePanel.hidden = true;
    if (themeBtn) themeBtn.setAttribute("aria-expanded", "false");
  }
  if (themeBtn && themePanel) {
    themeBtn.onclick = function (e) {
      e.stopPropagation();
      if (themePanel.hidden) { drawThemePanel(); themePanel.hidden = false; themeBtn.setAttribute("aria-expanded", "true"); }
      else closeThemePanel();
    };
    document.addEventListener("click", function (e) {
      if (!themePanel.hidden && !themePanel.contains(e.target)) closeThemePanel();
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeThemePanel(); });
  }
  applyTheme(curTheme());

  // Channel state, kept on this device: "" = wherever you are,
  // "#tag" = a subject, "geo:xxxxxx" = a joined place,
  // "re:<reid>" = a comment thread. Sidechats and comments are the
  // same thing — a thread you stepped into — so they share this
  // state, the bottom bar, the surface and the posting path.
  var channel = store("kafumu.bannerChannel") || "";
  var scope = "", lastKey = null, timer = null, sysLines = [], gen = 0; // null: first poll always renders (incl. the quiet line)

  function homeCell() { var c = store("kafumu.lastCell") || ""; return /^[0-9a-z]{6}$/.test(c) ? c : ""; }
  function myCell() {
    if (channel === "everywhere") return ""; // reading everywhere; speaking still from home (see post)
    if (channel.indexOf("geo:") === 0) return channel.slice(4);
    if (channel.indexOf("re:") === 0) return homeCell(); // comments speak from home
    var c = store("kafumu.lastCell") || "";
    return /^[0-9a-z]{6}$/.test(c) ? c : "";
  }
  function subject() { return channel.charAt(0) === "#" ? channel.slice(1) : ""; }
  function thread() { return channel.indexOf("re:") === 0 ? channel.slice(3) : ""; }
  function threadTitle() {
    var a = (typeof sides === "function" ? sides() : []).filter(function (x) { return x.ch === channel; })[0];
    return (a && a.title) || store("kafumu.threadTitle." + thread()) || "";
  }
  function chanName() {
    if (thread()) { var t = threadTitle(); return "💬 " + (t ? t.slice(0, 28) : tr("banner_comments", "comments")); }
    if (subject()) return "#" + subject();
    var c = myCell();
    return c ? "#geo" + c : "#everywhere";
  }
  function sys(text) { sysLines.push(text); if (sysLines.length > 3) sysLines.shift(); render(lastLines); }
  // One label format everywhere, redrawn the moment the pick changes —
  // not after the next poll (that made the top bar look inconsistent).
  function drawChanLabels() {
    var label = "📍 " + chanName() + " ▾";
    var cc = root && root.querySelector(".banner-chan"); if (cc) cc.textContent = label;
    if (tickerChan) tickerChan.textContent = label;
  }

  // Away notifications (ticket #45): a line in a joined/side room
  // while you are in another app must announce itself. Three layers:
  // the tab title counts unread, a browser notification shows when
  // permission is granted, and (pair.js labelled rooms + server room
  // watches) a push wakes the phone when Kafumu is closed. Opt-in
  // via the 🔔 section in the picker (ticket #47: configurable —
  // delivery mode, per-room on/off, #everywhere only when asked).
  var seenLineIds = null, awayUnread = 0, baseTitle = document.title;
  function notifyAwayOn() { return store("kafumu.notifyAway") === "1"; }
  function notifyCfg() {
    var c = {};
    try { c = JSON.parse(store("kafumu.notifyConfig") || "{}") || {}; } catch (e) {}
    return { mode: ["push", "silent", "title"].indexOf(c.mode) >= 0 ? c.mode : "push",
      everywhere: !!c.everywhere, rooms: (c.rooms && typeof c.rooms === "object") ? c.rooms : {} };
  }
  function saveNotifyCfg(c) { store("kafumu.notifyConfig", JSON.stringify(c)); }
  function normRoom(ch) {
    if (ch === "") { var c = homeCell(); return c ? "geo:" + c : ""; }
    return ch || "";
  }
  function roomNotifyOn(ch) {
    var cfg = notifyCfg(), room = normRoom(ch);
    if (room === "everywhere") return cfg.everywhere;
    return !!room && cfg.rooms[room] !== false;
  }
  function notifyRoomList() {
    var out = [], seen = {};
    function add(ch, title) {
      var room = normRoom(ch);
      if (!room || room === "everywhere" || seen[room]) return;
      seen[room] = 1;
      var name = title || (room.indexOf("geo:") === 0 ? "#geo" + room.slice(4)
        : room.indexOf("re:") === 0 ? "💬 " + tr("banner_comments", "comments") : room);
      out.push({ ch: room, name: name });
    }
    add(channel, thread() ? chanName() : "");
    (typeof sides === "function" ? sides() : []).forEach(function (x) {
      add(x.ch, x.ch.indexOf("re:") === 0 && x.title ? "💬 " + x.title.slice(0, 22) : "");
    });
    add("");
    return out.slice(0, 8);
  }
  function clearAway() {
    awayUnread = 0;
    if (document.title !== baseTitle) document.title = baseTitle;
  }
  window.addEventListener("focus", clearAway);
  function ownLine(l) {
    return (l.author && document.body.dataset.me && l.author === document.body.dataset.me) ||
      (l.nick && myNick() && l.nick === myNick());
  }
  function awayCheck(lines) {
    var ids = (lines || []).map(function (l) { return l.id; });
    if (seenLineIds === null) { seenLineIds = ids; return; } // baseline: history is not news
    var fresh = (lines || []).filter(function (l) { return seenLineIds.indexOf(l.id) < 0 && !ownLine(l); });
    seenLineIds = ids;
    if (!fresh.length || !roomNotifyOn(channel)) return;
    if (!document.hidden && document.hasFocus()) return; // you are looking at it
    awayUnread += fresh.length;
    document.title = "(" + awayUnread + ") " + baseTitle;
    var cfg = notifyCfg();
    if (!notifyAwayOn() || cfg.mode === "title" || !("Notification" in window) || Notification.permission !== "granted") return;
    var l = fresh[fresh.length - 1];
    var body = "<" + nick(l) + "> " + String(l.text || "").split("\n")[0];
    var url = subject() ? "/room/" + subject() : channel.indexOf("geo:") === 0 ? "/room/geo" + channel.slice(4) : "/#chat";
    var opts = { body: body, tag: "kafumu-room-" + channel, renotify: cfg.mode !== "silent",
      silent: cfg.mode === "silent", icon: "/static/icon.svg", data: { url: url } };
    if (navigator.serviceWorker && navigator.serviceWorker.ready)
      navigator.serviceWorker.ready.then(function (reg) { return reg.showNotification("Kafumu " + chanName(), opts); }).catch(function () {});
    else try { new Notification("Kafumu " + chanName(), opts); } catch (e) {}
  }
  // (Re)register push watches: rooms joined/side, or none when off.
  var notifyTimer = null;
  function refreshNotify(ask) {
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(function () {
      var load = function (f, ok) { var sc = document.createElement("script");
        sc.src = "/static/" + f + "?v=" + encodeURIComponent(window.KAFUMU_V || ""); sc.onload = ok; sc.onerror = ok; document.head.appendChild(sc); };
      var go = function () {
        if (!window.kafumuDevice || !window.kafumuPair) return;
        var pair = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: window.kafumuDevice.store, origin: location.origin });
        pair.pushSubscribe(!!ask).catch(function () {});
      };
      if (window.kafumuDevice && window.kafumuPair) go();
      else load("device.js", function () { load("pair.js", go); });
    }, ask ? 0 : 800);
  }
  function toggleNotify() {
    if (notifyAwayOn()) {
      store("kafumu.notifyAway", "0"); refreshNotify(false);
      sys(tr("banner_notify_off", "away notifications off"));
      return;
    }
    if (notifyCfg().mode === "title") {
      store("kafumu.notifyAway", "1"); refreshNotify(false);
      sys(tr("banner_notify_on", "🔔 away notifications on for your rooms"));
      return;
    }
    if (!("Notification" in window)) { sys(tr("banner_notify_denied", "notifications are blocked in your browser settings")); return; }
    Notification.requestPermission().then(function (perm) {
      if (perm !== "granted") { sys(tr("banner_notify_denied", "notifications are blocked in your browser settings")); return; }
      store("kafumu.notifyAway", "1"); refreshNotify(true);
      sys(tr("banner_notify_on", "🔔 away notifications on for your rooms"));
    }).catch(function () {});
  }
  // Mark our own room lines just-posted, so the push they trigger
  // comes back silent (sw.js labelFor), like group boards.
  function markJustPosted() {
    if (!window.crypto || !crypto.subtle || typeof indexedDB === "undefined") return;
    var rooms = [];
    if (subject()) rooms.push("#" + subject());
    var c = myCell() || homeCell(); if (c) rooms.push("geo:" + c);
    if (thread()) rooms.push("re:" + thread());
    rooms.forEach(function (ch) {
      crypto.subtle.digest("SHA-256", new TextEncoder().encode("kafumu room v1|" + ch)).then(function (h) {
        var id = "r" + Array.from(new Uint8Array(h)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("").slice(0, 32);
        var req = indexedDB.open("kafumu");
        req.onupgradeneeded = function () { req.transaction.abort(); };
        req.onsuccess = function () {
          var d = req.result;
          if (!d.objectStoreNames.contains("kv")) { d.close(); return; }
          var kv = d.transaction("kv", "readwrite").objectStore("kv"), get = kv.get("justPosted");
          get.onsuccess = function () { var m = get.result || {}; m[id] = Date.now(); kv.put(m, "justPosted"); };
          get.onerror = function () { d.close(); };
        };
      }).catch(function () {});
    });
  }

  var lastLines = [], pending = []; // own lines, shown instantly until the stream confirms them
  function myNick() { var n = store("kafumu.nick") || ""; return /^[a-z0-9][a-z0-9_-]{1,23}$/.test(n) ? n : ""; }
  function nick(l) { return l.author ? "@" + l.author : (l.nick || l.biz || tr("banner_anon", "anon") + "·" + (l.cell || "??????").slice(0, 4)); }
  function when(l) {
    var d = new Date(l.at);
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }
  function dist(l) {
    if (l.ring == null || l.ring < 0) return "";
    if (l.ring <= 1) return "";
    var km = l.ring * 5.5;
    km = km < 100 ? Math.round(km) : km < 1000 ? Math.round(km / 10) * 10 : Math.round(km / 100) * 100;
    return " · ~" + km + " km";
  }
  function render(lines) {
    lastLines = lines || [];
    rollTicker();
    if (!log) return;
    // Vertical log: if you were at the newest (bottom) end, stay
    // pinned there as lines arrive; if you scrolled up, stay put.
    var prevTop = log.scrollTop;
    var pinned = log.scrollHeight - log.clientHeight - prevTop < 80;
    log.textContent = "";
    sysLines.forEach(function (s) { log.appendChild(el("div", "banner-sys", "*** " + s)); });
    if (!lastLines.length && !pending.length) {
      log.appendChild(el("div", "banner-sys", "*** " + tr("banner_quiet", "quiet in here — say the first thing")));
    }
    // IRC lines, the main chat's own style (ticket #40 reverted the
    // personal-chat bubbles): time <nick> text, click threads out.
    // Ticket #43: the prefix is meta, not the message — long nicks
    // truncate (full name in title), consecutive lines from the same
    // sender de-emphasise their prefix, and CSS lets the text flow
    // full-width instead of in a column beside the username.
    var prevNick = "";
    lastLines.concat(pending).slice(-30).forEach(function (l) {
      var name = nick(l);
      var row = el("div", "banner-line" + (l.pending ? " banner-pending" : "") +
        (name === prevNick ? " banner-same" : ""));
      prevNick = name;
      row.appendChild(el("span", "banner-time", when(l)));
      var shown = name.length > 14 ? name.slice(0, 13) + "…" : name;
      var nickEl = el("span", "banner-nick", "<" + shown + ">");
      nickEl.title = name;
      row.appendChild(nickEl);
      var body = el("span", "banner-text", String(l.text || "").split("\n")[0]);
      if (dist(l)) body.appendChild(el("span", "banner-dist", dist(l)));
      if (l.replies) body.appendChild(el("span", "banner-replies", " 💬" + l.replies));
      row.appendChild(body);
      row.title = tr("banner_reply", "Thread out its comments as a side chat");
      row.onclick = function () {
        if (!l.reid || l.pending) return;
        var title = String(l.text || "").split("\n")[0].slice(0, 60);
        store("kafumu.threadTitle." + l.reid, title);
        addSide("re:" + l.reid, title);
        setChannel("re:" + l.reid);
        openChat();
      };
      log.appendChild(row);
    });
    log.scrollTop = pinned ? log.scrollHeight : prevTop;
    log.classList.toggle("scrolls", log.scrollHeight > log.clientHeight + 1);
    log.classList.toggle("few", lastLines.length < 4 && sysLines.length < 2);
    if (root) root.classList.toggle("has-lines", lastLines.length + pending.length > 0);
  }
  var lastSt = null;
  function drawTopic(st) { lastSt = st;
    var counts = (st && st.counts) || {};
    var here = counts.local || 0;
    var scopeText = {
      local: tr("banner_scope_local", "your area"),
      near: tr("banner_scope_near", "nearby — quiet right here"),
      region: tr("banner_scope_region", "the region — quiet nearby"),
      far: tr("banner_scope_far", "far and wide — quiet in the region"),
      everywhere: tr("banner_scope_everywhere", "everywhere — still quiet near you")
    }[st.scope] || (st.scope === "thread" ? tr("banner_comments", "comments") : st.scope);
    drawChanLabels();
    if (typeof drawNickBtn === "function") drawNickBtn();
    if (!topic) return;
    topic.textContent = "";
    topic.appendChild(el("strong", "", chanName()));
    var ctx = scopeText;
    if (thread()) {
      ctx = tr("banner_comments", "comments") + " · " + ((counts.thread || 0)) + " " + tr("banner_lines", "lines") + " · /part";
    } else if (subject()) {
      // A subject room needs its context spelled out: what kind of
      // room, how wide it currently reaches, where you speak from,
      // and how to leave — not just "#esperanto" at the top.
      var total = counts.everywhere || 0;
      ctx = tr("banner_subject_room", "subject room") + " · " +
        (st.scope === "everywhere" ? tr("banner_worldwide", "worldwide for now") : scopeText) +
        (total ? " · " + total + " " + tr("banner_lines", "lines") : "") +
        (here ? " · " + here + " " + tr("banner_here", "here") : "") +
        ((myCell()||homeCell()) ? " · " + tr("banner_from", "you speak from") + " #geo" + (myCell()||homeCell()) : "") +
        " · /part";
    } else if (channel.indexOf("geo:") === 0) {
      ctx = tr("banner_place_room", "place room") + " · " + scopeText + " · /part";
    }
    topic.appendChild(el("span", "banner-scope", " — " + ctx +
      (!subject() && here ? " · " + here + " " + tr("banner_here", "here") : "") +
      (myNick() ? " · <" + myNick() + ">" : "")));
    var invite = root && root.querySelector(".banner-invite");
    if (invite) invite.textContent = thread()
      ? tr("banner_invite_thread", "Comments on that line — a side chat like any other. Say hi.")
      : subject()
      ? tr("banner_invite_subject", "People talking {chan}, near and far — say hi, meet someone.").replace("{chan}", chanName())
      : tr("banner_invite", "Strangers nearby, one conversation — say hi, meet someone.");
  }

  function poll(fresh) {
    clearTimeout(timer);
    timer = setTimeout(poll, 45000 + Math.random() * 15000);
    if (!tickerOn && !chatOpen && !chatDocked) return;
    if (document.hidden && !chatOpen && !chatDocked) return; // ticker-only: sleep; open/docked chat: stay live for away notifications (#45)
    var q = [];
    if (thread()) q.push("thread=" + encodeURIComponent(thread()));
    else {
      if (myCell()) q.push("cell=" + encodeURIComponent(myCell()));
      if (subject()) q.push("subject=" + encodeURIComponent(subject()));
    }
    // After speaking, bypass the shared 60 s stream cache: your own
    // line must not wait for it to expire.
    if (fresh) q.push("_=" + Date.now());
    var mine = gen;
    fetch("/api/oln/stream" + (q.length ? "?" + q.join("&") : ""), { credentials: "omit", cache: fresh ? "no-store" : "default" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (st) {
        if (!st || mine !== gen) return; // stale: channel changed meanwhile
        if (scope && st.scope !== scope && st.scope !== "thread" && scope !== "thread") {
          sys(tr("banner_scope_changed", "the conversation {dir} to {scope}")
            .replace("{dir}", (st.ring >= 0 && (scope === "everywhere" || st.ring < 30)) ? tr("banner_narrowed", "narrowed") : tr("banner_widened", "widened"))
            .replace("{scope}", st.scope));
        }
        scope = st.scope;
        drawTopic(st);
        var lines = st.lines || [];
        // A pending own line the stream now carries is confirmed:
        // drop the echo so it shows once, as the real line.
        var hadPending = pending.length;
        pending = pending.filter(function (p) {
          return !lines.some(function (l) { return l.cell === p.cell && String(l.text || "").split("\n")[0] === p.text; });
        });
        awayCheck(lines);
        var key = lines.map(function (l) { return l.id; }).join(",");
        if (key !== lastKey || pending.length !== hadPending) { lastKey = key; render(lines); }
      }).catch(function () {});
  }
  document.addEventListener("visibilitychange", function () { if (!document.hidden) { clearAway(); poll(); } });
  // Placeholder length depends on width; rotation/resize redraws it.
  var rz; window.addEventListener("resize", function () {
    clearTimeout(rz); rz = setTimeout(function () { if (lastSt) drawTopic(lastSt); }, 200);
  });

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
  function setChannel(ch) { channel = ch; store("kafumu.bannerChannel", channel); scope = ""; gen++; lastKey = null; seenLineIds = null;
    if (notifyAwayOn()) refreshNotify(false);
    lastLines = []; pending = []; drawChanLabels(); render([]);
    // Topic + invite name the new room at once (ticket #48: a failed
    // poll left "#esperanto" invite text sitting in #languages).
    drawTopic({ scope: "everywhere", counts: {} });
    sys(tr("banner_joined", "you joined {chan}").replace("{chan}", chanName()));
    if (typeof drawSides === "function") drawSides(); poll(); }
  function join(arg) {
    arg = (arg || "").trim().toLowerCase();
    if (arg === "everywhere" || arg === "#everywhere") return setChannel("everywhere");
    var m = /^#?geo:?([0-9a-z]{6})$/.exec(arg) || /^([0-9a-z]{6})$/.exec(arg);
    if (m) channel = "geo:" + m[1];
    else if (/^#?[a-z0-9][a-z0-9-]{1,39}$/.test(arg)) channel = "#" + arg.replace(/^#/, "");
    else { sys(tr("banner_join_what", "join what? /join #subject or /join <area code>")); return; }
    addSide(channel);
    if (subject()) { try { var rs = JSON.parse(store("kafumu.recentTopics") || "[]").filter(function(x){return x!==subject();});
      rs.unshift(subject()); store("kafumu.recentTopics", JSON.stringify(rs.slice(0,8))); } catch(e){} }
    setChannel(channel);
  }
  if (form) form.addEventListener("submit", function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    input.value = "";
    if (text.charAt(0) === "/") {
      var parts = text.split(/\s+/), cmd = parts[0].toLowerCase();
      if (cmd === "/join") return join(parts[1]);
      if (cmd === "/nick" || cmd === "/name") {
        var want = (parts[1] || "").toLowerCase().replace(/^@/, "");
        if (!want) { sys(tr("banner_nick_is", "you are <{nick}> — /nick <name> changes it").replace("{nick}", myNick() || tr("banner_anon", "anon"))); return; }
        if (want === "off" || want === "anon") { store("kafumu.nick", ""); sys(tr("banner_nick_off", "back to anon")); return; }
        if (!/^[a-z0-9][a-z0-9_-]{1,23}$/.test(want)) { sys(tr("banner_nick_bad", "names are 2–24 letters, digits, - or _")); return; }
        store("kafumu.nick", want);
        sys(tr("banner_nick_now", "you are now <{nick}>").replace("{nick}", want));
        if (lastSt) drawTopic(lastSt);
        return;
      }
      if (cmd === "/part" || cmd === "/leave") { setChannel(""); return; }
      sys(tr("banner_help", "/join #subject · /join <code> · /nick <name> · /part — anything else is said out loud"));
      return;
    }
    var cell = myCell() || homeCell();
    if (!cell) { sys(tr("banner_no_area", "pick an area first (home), or /join <code> — then you can speak")); return; }
    var asMe = document.body.dataset.named === "1";
    // #everywhere is the main tag, prefixed on every chat line so any
    // OLN system can hook the whole conversation; joining a topic or
    // a location adds that tag after it (#everywhere #geo:… #esperanto).
    var kw = "#everywhere #geo:" + cell + (subject() ? " #" + subject() : "") +
      (thread() ? " #re:" + thread() : "") +
      (!asMe && myNick() ? " #nick:" + myNick() : "");
    // Optimistic echo: mining + the stream cache can take a while,
    // but saying something should look instant. The echo is dimmed
    // until the stream confirms it (see poll), removed on failure.
    var echo = { id: "pending-" + Date.now(), text: text.slice(0, 500), cell: cell, nick: asMe ? "" : myNick(), author: asMe ? (document.body.dataset.me || "") : "", at: new Date().toISOString(), pending: true };
    pending.push(echo); render(lastLines);
    needOLN().then(function () {
      return window.kafumuOLN.post(echo.text, kw, 4, function () {}, 0, asMe);
    }).then(function () { markJustPosted(); lastKey = null; poll(true); },
      function () {
        pending = pending.filter(function (p) { return p !== echo; });
        render(lastLines);
        sys(tr("banner_failed", "that didn't get through — try again"));
      });
  });

  // Top-bar ticker: the messages themselves scroll right -> left
  // continuously (a marquee), newest last in the sequence. The big
  // chat stays vertical; only this strip moves sideways. Pauses on
  // hover/focus so it can be read/clicked; reduced motion = static.
  var reduced = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var tickerKey = null;
  function rollTicker() {
    if (!tickerLine) return;
    var lines = lastLines.slice(-12);
    var text = lines.length
      ? lines.map(function (l) { return when(l) + " <" + nick(l) + "> " + String(l.text || "").split("\n")[0] + dist(l); }).join("   +++   ") + "   +++   "
      : "*** " + tr("banner_quiet", "quiet in here — say the first thing") + "   +++   ";
    while (text.length < 160) text += text; // short sequence: repeat so no gap in the loop
    if (text === tickerKey) return; // don't restart the scroll on every poll
    tickerKey = text;
    tickerLine.textContent = "";
    if (reduced) { tickerLine.textContent = text.replace(/\s*\+\+\+\s*$/, ""); return; }
    var track = el("span", "ticker-track");
    track.appendChild(el("span", "ticker-copy", text));
    var dup = el("span", "ticker-copy", text); dup.setAttribute("aria-hidden", "true");
    track.appendChild(dup);
    // ~55px/s whatever the length, so speed feels constant.
    track.style.animationDuration = Math.max(12, text.length * 0.16) + "s";
    tickerLine.appendChild(track);
  }
  function rollLoop() { /* marquee is CSS-driven; nothing to tick */ }

  // 🎲 Meet someone (Omegle manners): shuffle into another room —
  // a subject, or back to wherever you are — new strangers, say hi.
  var rooms = ["coffee", "esperanto", "music", "surf", "books", "food", "games", "walk", "art", "tech", ""];
  function meetSomeone() {
    var next = rooms[Math.floor(Math.random() * rooms.length)];
    if (("#" + next) === channel || (next === "" && channel === "")) next = "coffee";
    if (next) join("#" + next); else setChannel("");
    sys(tr("banner_meet_sys", "new room, new people — say hi 👋"));
    openChat();
    if (input && matchMedia("(hover: hover) and (pointer: fine)").matches) input.focus();
  }
  if (meet) meet.onclick = meetSomeone;


  // Channel menu: clicking #everywhere / #geo… / #topic in the top bar
  // always offers everywhere, your local place, your interests, a place
  // picker (code / plus code / lat,lon / GPS / recent places) and a
  // topic field — the /join commands, discoverable.
  // Ticket #44: ONE picker for every trigger. It floats under the
  // header on desktop and fills the screen on mobile (CSS), instead
  // of a full-width copy under the top bar plus a cramped copy
  // inside the chat window.
  var menuBtn = document.getElementById("chan-menu-btn"), menu = document.getElementById("chan-menu");
  var chatChanBtn = root && root.querySelector(".banner-chan"),
      chatNickBtn = root && root.querySelector(".banner-nickbtn");
  var menuOpen = false;
  function menuRow(label, sub, on, fn) {
    var b = el("button", "chan-row" + (on ? " on" : "")); b.type = "button";
    b.appendChild(el("span", "chan-row-label", (on ? "✓ " : "") + label));
    if (sub) b.appendChild(el("span", "chan-row-sub", sub));
    b.onclick = function () { closeMenu(); fn(); openChat(); };
    return b;
  }
  function closeMenu() { if (menu) menu.hidden = true; menuOpen = false;
    [menuBtn, chatChanBtn].forEach(function(b){ if (b) b.setAttribute("aria-expanded", "false"); }); }
  function drawMenu(menu) {
    if (!menu) return;
    menu.textContent = "";
    var bar = el("div", "chan-bar");
    bar.appendChild(el("span", "chan-bar-title", tr("banner_pick", "Pick a place or topic")));
    var x = el("button", "chan-x", "✕"); x.type = "button";
    x.title = tr("close", "Close"); x.setAttribute("aria-label", x.title);
    x.onclick = closeMenu;
    bar.appendChild(x); menu.appendChild(bar);
    // Who you are here: nick, changeable in place (no /nick needed).
    menu.appendChild(el("div", "chan-head", tr("banner_menu_you", "You are")));
    if (document.body.dataset.named === "1") {
      menu.appendChild(el("div", "chan-row", "@" + (document.body.dataset.me || "")));
    } else {
      var nf = el("form", "chan-form");
      var ni = el("input"); ni.value = myNick(); ni.placeholder = tr("banner_anon", "anon");
      ni.setAttribute("aria-label", tr("banner_menu_nick", "Your name here")); ni.maxLength = 24; ni.className = "chan-nick-input";
      var nb = el("button", "chan-go", "✓"); nb.type = "submit"; nb.title = tr("banner_menu_nick_save", "Use this name");
      var anon = el("button", "chan-chip", tr("banner_anon", "anon")); anon.type = "button";
      anon.onclick = function () { store("kafumu.nick", ""); drawNickBtn(); if (lastSt) drawTopic(lastSt); closeMenu(); };
      nf.appendChild(ni); nf.appendChild(nb); nf.appendChild(anon);
      nf.onsubmit = function (e) { e.preventDefault();
        var want = ni.value.trim().toLowerCase().replace(/^@/, "");
        if (!want) { store("kafumu.nick", ""); }
        else if (!/^[a-z0-9][a-z0-9_-]{1,23}$/.test(want)) { ni.value=""; ni.placeholder = tr("banner_nick_bad", "names are 2–24 letters, digits, - or _"); return; }
        else store("kafumu.nick", want);
        drawNickBtn(); drawChanLabels(); if (lastSt) drawTopic(lastSt); closeMenu();
        sys(tr("banner_nick_now", "you are now <{nick}>").replace("{nick}", myNick() || tr("banner_anon", "anon"))); };
      menu.appendChild(nf);
    }
    menu.appendChild(menuRow("#everywhere", tr("banner_menu_everywhere", "the whole conversation, no narrowing"),
      channel === "everywhere", function () { setChannel("everywhere"); }));
    var home = homeCell();
    menu.appendChild(menuRow(home ? "📍 #geo" + home : "📍 " + tr("banner_menu_local", "your local place"),
      home ? tr("banner_menu_local_sub", "your area, narrowing as it fills") : tr("banner_menu_no_local", "no area picked yet — use the picker below"),
      channel === "", function () { if (home) setChannel(""); else if (input) input.focus(); }));
    // Interests: profile tags (home), locally-seen tags, recent topics.
    var ints = [], seenI = {};
    function addInt(t) { t = String(t||"").toLowerCase().replace(/^#/,"").replace(/[^a-z0-9-]/g,"");
      if (t && !seenI[t] && t.length > 1) { seenI[t]=1; ints.push(t); } }
    ((window.KAFUMU_ME || {}).tags || []).forEach(addInt);
    try { Object.keys(JSON.parse(store("kafumu.localTags") || "{}")).slice(0,6).forEach(addInt); } catch(e){}
    try { JSON.parse(store("kafumu.recentTopics") || "[]").forEach(addInt); } catch(e){}
    if (ints.length) {
      menu.appendChild(el("div", "chan-head", tr("banner_menu_interests", "Your interests")));
      var chips = el("div", "chan-chips");
      ints.slice(0,12).forEach(function (t) {
        var c = el("button", "chan-chip" + (subject()===t ? " on" : ""), "#" + t); c.type="button";
        c.onclick = function () { closeMenu(); join("#"+t); openChat(); };
        chips.appendChild(c);
      });
      menu.appendChild(chips);
    }
    // Place picker.
    menu.appendChild(el("div", "chan-head", tr("banner_menu_place", "Pick a place")));
    var pf = el("form", "chan-form");
    var pi = el("input"); pi.placeholder = tr("banner_menu_place_ph", "area code, plus code, or lat,lon"); pi.setAttribute("aria-label", pi.placeholder);
    var pb = el("button", "chan-go", "→"); pb.type="submit";
    pf.appendChild(pi); pf.appendChild(pb);
    pf.onsubmit = function (e) { e.preventDefault();
      var c = window.kafumuGeo && kafumuGeo.parsePlace(pi.value);
      if (!c && /^[0-9a-z]{6}$/.test(pi.value.trim().toLowerCase().replace(/^#?geo/,""))) c = pi.value.trim().toLowerCase().replace(/^#?geo/,"");
      if (c) { store("kafumu.lastCell", c); closeMenu(); setChannel(""); openChat(); }
      else pi.value = ""; pi.placeholder = tr("banner_menu_place_bad", "not a place I recognise — try a code");
    };
    menu.appendChild(pf);
    var prow = el("div", "chan-chips");
    var gps = el("button", "chan-chip", "◎ " + tr("banner_menu_gps", "use my location")); gps.type="button";
    gps.onclick = function () {
      if (!navigator.geolocation) return;
      gps.textContent = "◎ …";
      navigator.geolocation.getCurrentPosition(function (pos) {
        var load = window.kafumuGeo ? Promise.resolve() : new Promise(function(ok){ var sc=document.createElement("script");
          sc.src="/static/geo.js?v="+encodeURIComponent(window.KAFUMU_V||""); sc.onload=ok; document.head.appendChild(sc); });
        load.then(function(){ var c = kafumuGeo.cell(pos.coords.latitude, pos.coords.longitude);
          store("kafumu.lastCell", c); closeMenu(); setChannel(""); openChat(); });
      }, function () { gps.textContent = "◎ " + tr("banner_menu_gps_no", "location refused"); });
    };
    prow.appendChild(gps);
    try { JSON.parse(store("kafumu.recentCells") || "[]").slice(0,6).forEach(function (c) {
      if (!/^[0-9a-z]{6}$/.test(c)) return;
      var ch = el("button", "chan-chip" + (channel==="geo:"+c ? " on" : ""), "#geo"+c); ch.type="button";
      ch.onclick = function () { closeMenu(); join(c); openChat(); };
      prow.appendChild(ch);
    }); } catch(e){}
    menu.appendChild(prow);
    // Topic field.
    menu.appendChild(el("div", "chan-head", tr("banner_menu_topic", "Join a topic")));
    var tf = el("form", "chan-form");
    var ti = el("input"); ti.placeholder = "#esperanto"; ti.setAttribute("aria-label", tr("banner_menu_topic", "Join a topic"));
    var tb = el("button", "chan-go", "→"); tb.type="submit";
    tf.appendChild(ti); tf.appendChild(tb);
    tf.onsubmit = function (e) { e.preventDefault(); var v = ti.value.trim(); if (v) { closeMenu(); join(v.charAt(0)==="#" ? v : "#"+v); openChat(); } };
    menu.appendChild(tf);
    var trow = el("button", "chan-row"); trow.type = "button";
    trow.appendChild(el("span", "chan-row-label", tickerOn ? "💬 " + tr("banner_ticker_off", "hide the rolling line") : "💬 " + tr("banner_ticker_on", "show the rolling line")));
    trow.onclick = function () { closeMenu(); setTicker(!tickerOn); };
    menu.appendChild(trow);
    // Notifications, configurable (ticket #47): master opt-in, how
    // they arrive, which rooms may buzz, #everywhere only on request.
    menu.appendChild(el("div", "chan-head", tr("banner_notify_head", "Notifications")));
    var nrow = el("button", "chan-row notify-master" + (notifyAwayOn() ? " on" : "")); nrow.type = "button";
    nrow.setAttribute("aria-pressed", notifyAwayOn() ? "true" : "false");
    nrow.appendChild(el("span", "chan-row-label", (notifyAwayOn() ? "🔔 " : "🔕 ") + tr("banner_notify", "notify me while away")));
    nrow.appendChild(el("span", "chan-row-sub", tr("banner_notify_sub", "your joined and side rooms, not #everywhere")));
    nrow.onclick = function () { toggleNotify(); setTimeout(function () { if (menuOpen) drawMenu(menu); }, 350); };
    menu.appendChild(nrow);
    if (notifyAwayOn()) {
      var cfg = notifyCfg();
      var modes = el("div", "chan-chips notify-modes");
      [["push", "🔔 "], ["silent", "🔇 "], ["title", "(n) "]].forEach(function (m) {
        var b = el("button", "chan-chip" + (cfg.mode === m[0] ? " on" : ""),
          m[1] + tr("banner_notify_mode_" + m[0], m[0])); b.type = "button"; b.dataset.notifyMode = m[0];
        b.setAttribute("aria-pressed", cfg.mode === m[0] ? "true" : "false");
        b.onclick = function (e) { e.stopPropagation();
          var c = notifyCfg(); c.mode = m[0]; saveNotifyCfg(c);
          if (m[0] !== "title" && "Notification" in window && Notification.permission === "default")
            Notification.requestPermission().catch(function () {});
          refreshNotify(m[0] !== "title"); drawMenu(menu);
        };
        modes.appendChild(b);
      });
      menu.appendChild(modes);
      var erow = el("button", "chan-row notify-everywhere" + (cfg.everywhere ? " on" : "")); erow.type = "button";
      erow.setAttribute("aria-pressed", cfg.everywhere ? "true" : "false");
      erow.appendChild(el("span", "chan-row-label", (cfg.everywhere ? "🔔 " : "🔕 ") +
        tr("banner_notify_everywhere", "also #everywhere")));
      erow.appendChild(el("span", "chan-row-sub",
        tr("banner_notify_everywhere_sub", "the whole conversation — can be busy")));
      erow.onclick = function (e) { e.stopPropagation();
        var c = notifyCfg(); c.everywhere = !c.everywhere; saveNotifyCfg(c);
        refreshNotify(c.mode !== "title"); drawMenu(menu);
      };
      menu.appendChild(erow);
      var rooms = notifyRoomList();
      if (rooms.length) {
        menu.appendChild(el("div", "chan-head", tr("banner_notify_rooms", "Rooms")));
        var rchips = el("div", "chan-chips notify-rooms");
        rooms.forEach(function (r) {
          var on = roomNotifyOn(r.ch);
          var b = el("button", "chan-chip" + (on ? " on" : ""), (on ? "🔔 " : "🔕 ") + r.name);
          b.type = "button"; b.dataset.notifyRoom = r.ch;
          b.setAttribute("aria-pressed", on ? "true" : "false");
          b.onclick = function (e) { e.stopPropagation();
            var c = notifyCfg(); c.rooms[r.ch] = !roomNotifyOn(r.ch); saveNotifyCfg(c);
            refreshNotify(c.mode !== "title"); drawMenu(menu);
          };
          rchips.appendChild(b);
        });
        menu.appendChild(rchips);
      }
    }
  }
  function toggleMenu(btn, focusNick) {
    var wasOpen = menuOpen;
    closeMenu();
    if (wasOpen || !menu) return;
    drawMenu(menu); menu.hidden = false; menuOpen = true; menu.scrollTop = 0;
    positionMenu();
    [menuBtn, chatChanBtn].forEach(function(b){ if (b) b.setAttribute("aria-expanded", "true"); });
    if (focusNick) { var ni = menu.querySelector(".chan-nick-input"); if (ni) { ni.focus(); ni.select(); } }
  }
  // Desktop: float just under the header, aligned with the ticker
  // pill that opens it — same logical spot from every trigger.
  // Mobile CSS fills the screen instead; inline geometry cleared.
  function positionMenu() {
    if (!menu) return;
    if (window.innerWidth < 800) { menu.style.top = ""; menu.style.maxHeight = ""; return; }
    var head = document.querySelector(".headerbar");
    var top = (head ? head.getBoundingClientRect().bottom : 96) + 8;
    menu.style.top = top + "px";
    menu.style.maxHeight = Math.max(240, window.innerHeight - top - 16) + "px";
  }
  window.addEventListener("resize", function () { if (menuOpen) positionMenu(); });
  function drawNickBtn() {
    if (chatNickBtn) chatNickBtn.textContent = "👤 " + (document.body.dataset.named === "1"
      ? "@" + (document.body.dataset.me || "") : (myNick() || tr("banner_anon", "anon"))) + " ✎";
    drawChanLabels();
  }
  if (menuBtn) menuBtn.onclick = function (e) { e.stopPropagation(); toggleMenu(menuBtn); };
  if (chatChanBtn) chatChanBtn.onclick = function (e) { e.stopPropagation(); toggleMenu(chatChanBtn); };
  if (chatNickBtn) chatNickBtn.onclick = function (e) { e.stopPropagation(); toggleMenu(chatNickBtn, true); };
  document.addEventListener("click", function (e) {
    if (menuOpen && menu && !menu.contains(e.target)) closeMenu(); });
  document.addEventListener("keydown", function (e) { if (e.key !== "Escape") return; if (menuOpen) closeMenu(); else if (root && root.classList.contains("chat-fullscreen")) setFull(false); else if (chatOpen) closeChat(); });
  drawNickBtn();

  var tickerOn = store("kafumu.ticker") !== "0";
  // Rolling line hide/show, always reachable: 👁 in the header (the
  // channel-menu row does the same). Hiding it used to hide the only
  // way back, since the menu button lives inside the ticker.
  var tickerEye = document.getElementById("ticker-eye");
  function setTicker(on) {
    tickerOn = !!on; store("kafumu.ticker", tickerOn ? "1" : "0"); drawTicker();
  }
  function drawTicker() {
    if (ticker) ticker.classList.toggle("off", !tickerOn);
    if (tickerEye) {
      tickerEye.textContent = tickerOn ? "👁" : "🙈";
      tickerEye.setAttribute("aria-pressed", tickerOn ? "true" : "false");
      var lab = tickerOn ? tr("banner_ticker_off", "hide the rolling line") : tr("banner_ticker_on", "show the rolling line");
      tickerEye.title = lab; tickerEye.setAttribute("aria-label", lab);
    }
    rollLoop();
    if (tickerOn) poll();
    if (chatOpen) fitChat(); // header height changed under the chat
  }
  if (tickerEye) tickerEye.onclick = function () { setTicker(!tickerOn); };
  // Phone: chat fills the screen under the top bar (which stays
  // clickable to return); measure the header, info bars included.
  // Desktop geometry is the dock window in CSS; these vars go unused.
  function fitChat() {
    if (!root) return;
    var head = document.querySelector(".headerbar");
    var top = head ? head.offsetHeight : 96;
    // The picker floats over everything (ticket #44); it is not
    // part of the header and never pushes the chat down.
    top = Math.max(48, top);
    // Fill naturally to the mobile bottom tab bar; with the keyboard
    // up (visualViewport shrinks) the bar steps aside and the chat
    // ends at the keyboard, input riding right above it.
    var nav = document.querySelector(".switcher.bottom");
    var navH = nav && getComputedStyle(nav).display !== "none" ? nav.offsetHeight : 0;
    var vv = window.visualViewport;
    var vh = vv ? vv.height : window.innerHeight;
    var keyboard = window.innerHeight - vh > 120;
    document.body.classList.toggle("chat-keyboard", keyboard && chatOpen);
    root.style.setProperty("--chat-top", top + "px");
    document.documentElement.style.setProperty("--chat-bottom", (keyboard ? 0 : navH) + "px"); // side bar is a sibling, not a child
    root.style.setProperty("--chat-h", Math.max(280, Math.round(vh - top - (keyboard ? 0 : navH))) + "px");
  }
  if (root) {
    fitChat();
    window.addEventListener("resize", fitChat);
    if (window.visualViewport) { visualViewport.addEventListener("resize", fitChat); visualViewport.addEventListener("scroll", fitChat); }
    window.addEventListener("orientationchange", function () { setTimeout(fitChat, 150); });
    setTimeout(fitChat, 400); setTimeout(fitChat, 1500);
  }

  // Side chats: subject/place rooms threaded out of main, ephemeral
  // (device list expires in 24 h; OLN lines fade anyway), living in a
  // bottom bar so they stay visible from main — chip + live count,
  // badge pulse when a side room speaks while you are elsewhere.
  // Main itself minimises into the same bar (▁ in the chat head).
  var sideBar = document.getElementById("side-bar");
  function sides() {
    try { var a = JSON.parse(store("kafumu.sideChats") || "[]");
      return a.filter(function (x) { return x && x.ch && Date.now() - x.at < 86400000; }); } catch (e) { return []; }
  }
  function saveSides(a) { store("kafumu.sideChats", JSON.stringify(a.slice(0, 6))); }
  function addSide(ch, title) {
    if (!ch || ch === "everywhere") return;
    var old = sides().filter(function (x) { return x.ch === ch; })[0];
    var a = sides().filter(function (x) { return x.ch !== ch; });
    a.unshift({ ch: ch, at: Date.now(), seen: old ? old.seen : 0, title: title || (old && old.title) || "" });
    saveSides(a); drawSides();
  }
  function sideName(x) {
    if (x.ch.indexOf("geo:") === 0) return "#geo" + x.ch.slice(4);
    if (x.ch.indexOf("re:") === 0) return "💬 " + (x.title ? x.title.slice(0, 22) : tr("banner_comments", "comments"));
    return x.ch;
  }
  var sideCounts = {};
  // Personal (c: contact, a: private answer) and CoffeeBucks group
  // (b: board) chats share this bottom bar — chatdock.js owns their
  // windows, this bar owns the chips. r: comment threads are already
  // side chats above, so they are not duplicated here.
  function personalChats() {
    try {
      var keys = JSON.parse(store("kafumu.openChats") || "[]"),
          titles = JSON.parse(store("kafumu.openChatTitles") || "{}"),
          min = JSON.parse(store("kafumu.minChats") || "[]");
      return keys.filter(function (k) { return /^(c:|a:|b:)/.test(k); })
        .map(function (k) { return { key: k, title: titles[k] || "", minimized: min.indexOf(k) >= 0 }; });
    } catch (e) { return []; }
  }
  function drawSides() {
    if (!sideBar) return;
    var a = sides(), personal = personalChats(), minimized = chatDocked && !chatOpen;
    // Docking chats present: the bottom dock bar is always there —
    // main chip, side chats, personal/CoffeeBucks dock chips, ＋ side —
    // not only after something was threaded out.
    sideBar.hidden = false;
    document.body.classList.add("has-sides");
    sideBar.textContent = "";
    // The main chip is the chat itself — the room you are in, docked
    // or open — never a shortcut home that throws the room away.
    var main = el("button", "side-chip main" + (chatOpen || minimized ? " on" : "") + (minimized ? " docked" : ""),
      (minimized ? "▴ " : "💬 ") + chanName());
    main.type = "button";
    main.title = minimized ? tr("banner_restore", "Restore docked chat {chan}").replace("{chan}", chanName()) : tr("banner_chat_chan", "Chat {chan}").replace("{chan}", chanName());
    main.setAttribute("aria-label", main.title);
    main.onclick = function () { openChat(); }; // same room, as left
    sideBar.appendChild(main);
    a.forEach(function (x) {
      if (minimized && x.ch === channel) return; // the docked chip above is this room
      var n = sideCounts[x.ch];
      var chip = el("button", "side-chip" + (channel === x.ch ? " on" : "") + (n && n > (x.seen || 0) && channel !== x.ch ? " fresh" : ""),
        sideName(x) + (n ? " · " + n : ""));
      chip.type = "button";
      chip.onclick = function () {
        x.seen = sideCounts[x.ch] || 0; saveSides(sides().map(function(y){ return y.ch===x.ch ? x : y; }));
        setChannel(x.ch); openChat(); drawSides();
      };
      var xBtn = el("span", "side-x", "×"); xBtn.title = tr("banner_close_side", "Close side chat");
      xBtn.onclick = function (e) { e.stopPropagation();
        saveSides(sides().filter(function (y) { return y.ch !== x.ch; })); drawSides(); };
      chip.appendChild(xBtn);
      sideBar.appendChild(chip);
    });
    personal.forEach(function (x) {
      var icon = x.key.indexOf("b:") === 0 ? "👥 " : x.key.indexOf("a:") === 0 ? "🔒 " : "👤 ";
      var label = (x.title || icon + tr("banner_chat", "chat")).slice(0, 26);
      var chip = el("button", "side-chip personal" + (!x.minimized && !chatOpen ? " on" : ""), label);
      chip.type = "button";
      chip.title = x.title || label;
      chip.onclick = function () {
        if (chatOpen) dockChat(); // main parks in the bar, not removed
        if (window.kafumuChat) kafumuChat.open(x.key);
      };
      var xBtn = el("span", "side-x", "×"); xBtn.title = tr("banner_close", "Close chat");
      xBtn.onclick = function (e) { e.stopPropagation();
        if (window.kafumuChat) kafumuChat.close(x.key);
        drawSides(); };
      chip.appendChild(xBtn);
      sideBar.appendChild(chip);
    });
    var add = el("button", "side-chip add", tr("banner_add_side", "＋ side")); add.type = "button";
    add.title = tr("banner_add_side_title", "Thread out a subject or place side chat");
    add.onclick = function (e) { e.stopPropagation(); openChat(); toggleMenu(chatChanBtn); };
    sideBar.appendChild(add);
  }
  function pollSides() {
    sides().slice(0, 4).forEach(function (x) {
      var q = x.ch.indexOf("re:") === 0 ? "thread=" + x.ch.slice(3)
        : x.ch.indexOf("geo:") === 0 ? "cell=" + x.ch.slice(4) : "subject=" + encodeURIComponent(x.ch.slice(1));
      fetch("/api/oln/stream?" + q, { credentials: "omit" }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (st) { if (!st) return;
          sideCounts[x.ch] = (st.counts && (st.counts.thread != null ? st.counts.thread : (st.counts.everywhere || st.counts.local))) || (st.lines || []).length;
          if (channel === x.ch) { x.seen = sideCounts[x.ch]; }
          drawSides(); }).catch(function () {});
    });
  }

  // 🔗 share this room (ticket #42): a clean /room/<topic> link to
  // post elsewhere and lure people in — landing there joins + opens
  // exactly this room. Native share where available, else copy.
  function roomSlug() {
    if (subject()) return subject();
    if (channel === "everywhere") return "everywhere";
    var c = channel.indexOf("geo:") === 0 ? channel.slice(4) : homeCell();
    return c ? "geo" + c : "everywhere";
  }
  function roomURL() { return location.origin + "/room/" + roomSlug(); }
  var shareBtn = root && root.querySelector(".banner-share");
  if (shareBtn) shareBtn.onclick = function () {
    var url = roomURL(), name = "#" + roomSlug();
    var text = tr("banner_share_text", "Come say hi in {chan} on Kafumu — strangers nearby, one conversation.").replace("{chan}", name);
    if (navigator.share) { navigator.share({ title: name + " · Kafumu", text: text, url: url }).catch(function () {}); return; }
    function copied() { sys(tr("banner_link_copied", "link copied — post it anywhere: {url}").replace("{url}", url)); }
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(url).then(copied, function () { window.prompt(text, url); });
    else window.prompt(text, url);
  };

  // ⛶ full screen (ticket #41): same toggle on every dock chat —
  // expands this window over the whole screen, again returns it to
  // its exact dock slot/room. Phone is already full-screen (CSS
  // hides the button there).
  var fullBtn = root && root.querySelector(".banner-full");
  function setFull(on) {
    if (!root) return;
    root.classList.toggle("chat-fullscreen", !!on);
    if (fullBtn) {
      var lab = on ? tr("banner_exit_fullscreen", "Exit full screen") : tr("banner_fullscreen", "Full screen");
      fullBtn.title = lab; fullBtn.setAttribute("aria-label", lab);
      fullBtn.setAttribute("aria-pressed", on ? "true" : "false");
      fullBtn.textContent = on ? "🗗" : "⛶";
    }
    if (log) requestAnimationFrame(function () { log.scrollTop = log.scrollHeight; });
  }
  if (fullBtn) fullBtn.onclick = function () { setFull(!root.classList.contains("chat-fullscreen")); };
  var minBtn = root && root.querySelector(".banner-min");
  if (minBtn) minBtn.onclick = dockChat; // ▁ dock/park in the bar; ✕ closes
  var closeBtn = root && root.querySelector(".banner-close");
  if (closeBtn) closeBtn.onclick = closeChat;
  // The bar redraws when personal/CoffeeBucks chats open, minimise or
  // close; opening one steps main aside (and openChat returns the favour).
  window.addEventListener("kafumu:chats-changed", drawSides);
  // Desktop: personal and main windows sit side by side in the dock
  // row. Phone: one surface at a time, main parks in the bar.
  window.addEventListener("kafumu:personal-open", function () {
    if (chatOpen && !matchMedia("(min-width: 800px)").matches) dockChat();
  });
  drawSides(); pollSides(); setInterval(function () { if (!document.hidden || notifyAwayOn()) pollSides(); }, 60000);

  // Main-page (and any page) elements toggle into chat: any
  // [data-open-chat] element opens it, optionally to a room
  // (data-chat-channel="everywhere" | "" local | "#topic") or via
  // 🎲 meet (data-chat-meet). Plain toggles close it again when open.
  // Feed cards etc. can call window.kafumuOpenChat("#topic").
  function openChatTo(ch) {
    if (ch != null) { if (ch === "" || ch === "local") setChannel(""); else join(ch); }
    openChat();
  }
  window.kafumuOpenChat = openChatTo;
  window.kafumuToggleChat = function () { chatOpen ? closeChat() : openChat(); };
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-open-chat]");
    if (!b) return;
    e.preventDefault();
    if (b.hasAttribute("data-chat-meet")) { meetSomeone(); return; }
    if (b.hasAttribute("data-chat-channel")) { openChatTo(b.getAttribute("data-chat-channel")); return; }
    chatOpen ? closeChat() : openChat();
  });

  drawTicker();
  // Shared room link (ticket #42): /room/<topic> lands joined + open
  // in that room, whatever channel this device was in before.
  var sharedRoom = document.body.dataset.room || "";
  if (sharedRoom === "everywhere") { setChannel("everywhere"); openChat(); }
  else if (/^geo[0-9a-z]{6}$/.test(sharedRoom)) { join(sharedRoom.slice(3)); openChat(); }
  else if (/^[a-z0-9][a-z0-9-]{1,39}$/.test(sharedRoom)) { join("#" + sharedRoom); openChat(); }
  else if (location.hash === "#chat") openChat();
  // Poll if either surface can show it; ticker off + chat closed = silent.
  else if (tickerOn || chatDocked) poll(); else drawTopic({ scope: "everywhere", counts: {} });
})();
