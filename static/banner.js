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
    fitChat(); drawSides(); poll();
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
  var themeSels = document.querySelectorAll(".chat-theme-sel");
  function applyTheme(v) {
    if (["sunny", "white", "cheery"].indexOf(v) < 0) v = "sunny";
    if (root) root.dataset.chatTheme = v;
    // Page-wide, not just the chat card: a theme that only tints one
    // card (cream -> white) looks like it didn't trigger at all.
    document.documentElement.dataset.chatTheme = v;
    themeSels.forEach(function (sel) { if (sel.value !== v) sel.value = v; });
    store("kafumu.chatTheme", v);
  }
  applyTheme(store("kafumu.chatTheme") || "sunny");
  themeSels.forEach(function (sel) {
    sel.addEventListener("change", function () { applyTheme(sel.value); });
    sel.addEventListener("input", function () { applyTheme(sel.value); });
  });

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
    if (document.hidden || (!tickerOn && !chatOpen && !chatDocked)) return;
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
        var key = lines.map(function (l) { return l.id; }).join(",");
        if (key !== lastKey || pending.length !== hadPending) { lastKey = key; render(lines); }
      }).catch(function () {});
  }
  document.addEventListener("visibilitychange", function () { if (!document.hidden) poll(); });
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
  function setChannel(ch) { channel = ch; store("kafumu.bannerChannel", channel); scope = ""; gen++; lastKey = null;
    lastLines = []; pending = []; drawChanLabels(); render([]);
    if (topic) { topic.textContent = ""; topic.appendChild(el("strong", "", chanName())); }
    sys(tr("banner_joined", "you joined {chan}").replace("{chan}", chanName()));
    if (typeof drawSides === "function") drawSides(); poll(); }
  function join(arg) {
    arg = (arg || "").trim().toLowerCase();
    if (arg === "everywhere" || arg === "#everywhere") return setChannel("everywhere");
    var m = /^#?geo([0-9a-z]{6})$/.exec(arg) || /^([0-9a-z]{6})$/.exec(arg);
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
    // a location adds that tag after it (#everywhere #geo… #esperanto).
    var kw = "#everywhere #geo" + cell + (subject() ? " #" + subject() : "") +
      (thread() ? " #re" + thread() : "") +
      (!asMe && myNick() ? " #nick" + myNick() : "");
    // Optimistic echo: mining + the stream cache can take a while,
    // but saying something should look instant. The echo is dimmed
    // until the stream confirms it (see poll), removed on failure.
    var echo = { id: "pending-" + Date.now(), text: text.slice(0, 500), cell: cell, nick: asMe ? "" : myNick(), author: asMe ? (document.body.dataset.me || "") : "", at: new Date().toISOString(), pending: true };
    pending.push(echo); render(lastLines);
    needOLN().then(function () {
      return window.kafumuOLN.post(echo.text, kw, 4, function () {}, 0, asMe);
    }).then(function () { lastKey = null; poll(true); },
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
  var menuBtn = document.getElementById("chan-menu-btn"), menu = document.getElementById("chan-menu");
  var chatChanBtn = root && root.querySelector(".banner-chan"),
      chatNickBtn = root && root.querySelector(".banner-nickbtn"),
      chatMenu = root && root.querySelector(".banner-menu");
  var openMenuEl = null;
  function menuRow(label, sub, on, fn) {
    var b = el("button", "chan-row" + (on ? " on" : "")); b.type = "button";
    b.appendChild(el("span", "chan-row-label", (on ? "✓ " : "") + label));
    if (sub) b.appendChild(el("span", "chan-row-sub", sub));
    b.onclick = function () { closeMenu(); fn(); openChat(); };
    return b;
  }
  function closeMenu() { [menu, chatMenu].forEach(function(m){ if (m) m.hidden = true; });
    [menuBtn, chatChanBtn].forEach(function(b){ if (b) b.setAttribute("aria-expanded", "false"); }); openMenuEl = null; }
  function drawMenu(menu) {
    if (!menu) return;
    menu.textContent = "";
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
  }
  function toggleMenu(container, btn, focusNick) {
    var wasOpen = openMenuEl === container;
    closeMenu();
    if (wasOpen || !container) return;
    drawMenu(container); container.hidden = false; openMenuEl = container;
    if (btn) btn.setAttribute("aria-expanded", "true");
    if (focusNick) { var ni = container.querySelector(".chan-nick-input"); if (ni) { ni.focus(); ni.select(); } }
  }
  function drawNickBtn() {
    if (chatNickBtn) chatNickBtn.textContent = "👤 " + (document.body.dataset.named === "1"
      ? "@" + (document.body.dataset.me || "") : (myNick() || tr("banner_anon", "anon"))) + " ✎";
    drawChanLabels();
  }
  if (menuBtn) menuBtn.onclick = function (e) { e.stopPropagation(); toggleMenu(menu, menuBtn); };
  if (chatChanBtn) chatChanBtn.onclick = function (e) { e.stopPropagation(); toggleMenu(chatMenu, chatChanBtn); };
  if (chatNickBtn) chatNickBtn.onclick = function (e) { e.stopPropagation(); toggleMenu(chatMenu, chatChanBtn, true); };
  document.addEventListener("click", function (e) {
    if (openMenuEl && !openMenuEl.contains(e.target)) closeMenu(); });
  document.addEventListener("keydown", function (e) { if (e.key !== "Escape") return; if (openMenuEl) closeMenu(); else if (root && root.classList.contains("chat-fullscreen")) setFull(false); else if (chatOpen) closeChat(); });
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
    // An open channel menu is part of the header; don't let it push
    // the chat down — it overlays the chat instead.
    var cm = document.getElementById("chan-menu");
    if (cm && !cm.hidden) top -= cm.offsetHeight;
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
    add.onclick = function (e) { e.stopPropagation(); openChat(); toggleMenu(chatMenu, chatChanBtn); };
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
  drawSides(); pollSides(); setInterval(function () { if (!document.hidden) pollSides(); }, 60000);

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
