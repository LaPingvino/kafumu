// Chat windows on every page (85c, 88a): a contact's chat, a private
// answer or a CoffeeBucks group board opens right where you are. They
// live in the same bottom bar as main + side chats (banner.js draws the
// chips from kafumu.openChats): ▁ minimises a window into that bar,
// its chip brings it back. On a desktop the main chat is a dock
// window in this same row (ticket #40, rightmost slot; these windows
// shift one slot left while it is open, oldest minimises if the row
// is full). On a phone one chat fills the screen as its own page,
// its chip waiting in the bar.
(function () {
  "use strict";
  var T = window.KAFUMU_T || {}, KEY = "kafumu.openChats", W = 356;
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function desktop() { return window.matchMedia("(min-width: 800px)").matches; }
  function saved() { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch (e) { return []; } }
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(order)); } catch (e) {} }
  // Bottom-bar state shared with banner.js: titles + which are minimised.
  function titles() { try { return JSON.parse(localStorage.getItem("kafumu.openChatTitles") || "{}"); } catch (e) { return {}; } }
  function rememberTitle(key, title) { try { var t = titles(); t[key] = String(title).slice(0, 60); localStorage.setItem("kafumu.openChatTitles", JSON.stringify(t)); } catch (e) {} }
  function minSet() { try { return JSON.parse(localStorage.getItem("kafumu.minChats") || "[]"); } catch (e) { return []; } }
  function saveMin(a) { try { localStorage.setItem("kafumu.minChats", JSON.stringify(a)); } catch (e) {} }
  function announce() { window.dispatchEvent(new CustomEvent("kafumu:chats-changed")); }
  function unfull(key) { var w = wins[key]; if (w) { w.classList.remove("chat-fullscreen");
    var b = w.querySelector(".win-full"); if (b) { b.textContent = "⛶"; b.setAttribute("aria-pressed", "false");
      b.title = T.banner_fullscreen || "Full screen"; b.setAttribute("aria-label", b.title); } } }
  function minimise(key) { unfull(key); var m = minSet(); if (m.indexOf(key) < 0) { m.push(key); saveMin(m); } layout(); announce(); }
  function unminimise(key) { saveMin(minSet().filter(function (k) { return k !== key; })); }

  // need loads what a chat needs on pages that don't have it yet.
  var loading;
  function need() {
    if (window.kafumuDevice && window.kafumuPair && window.kafumuOLN && window.kafumuBoard) return Promise.resolve();
    if (loading) return loading;
    var v = encodeURIComponent(window.KAFUMU_V || "");
    var files = [!window.kafumuDevice && "device.js", !window.kafumuSHA1 && "sha1.js", !window.kafumuPair && "pair.js", !window.kafumuOLN && "oln.js", !window.kafumuBoard && "board.js"].filter(Boolean);
    loading = files.reduce(function (p, f) {
      return p.then(function () {
        return new Promise(function (ok, fail) { var s = document.createElement("script"); s.src = "/static/" + f + "?v=" + v; s.onload = ok; s.onerror = fail; document.head.appendChild(s); });
      });
    }, Promise.resolve());
    return loading;
  }
  var pairInst;
  function pair() {
    if (!pairInst) pairInst = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: window.kafumuDevice.store, origin: location.origin,
      mine: function (t, kw, b) { return window.kafumuOLN.post(t, kw, b, function () {}); } });
    return pairInst;
  }
  function post(t, kw, b) { return window.kafumuOLN.post(t, kw, b, function () {}); }

  var dock, order = [], wins = {};
  function dockEl() {
    if (!dock) { dock = el("div", "chat-dock"); dock.id = "chat-dock"; document.body.appendChild(dock); }
    return dock;
  }
  // layout: on a desktop as many as fit from the right (the oldest closes),
  // on a phone only the newest.
  function layout() {
    var d = desktop(), min = minSet();
    // The main chat window (banner.js) holds the rightmost slot while
    // open on desktop; personal/group windows take the slots left of it.
    var mainSlot = d && document.body.classList.contains("chat-open") ? 1 : 0;
    var fit = Math.max(1, Math.floor((window.innerWidth - 16) / W) - mainSlot);
    var visible = order.filter(function (k) { return min.indexOf(k) < 0; });
    while (visible.length > (d ? fit : 1)) { var gone = visible.shift(); unfull(gone); if (min.indexOf(gone) < 0) min.push(gone); }
    saveMin(min);
    var vi = 0;
    Object.keys(wins).forEach(function (k) {
      var w = wins[k], show = order.indexOf(k) >= 0 && min.indexOf(k) < 0;
      w.hidden = !show;
      w.style.right = d && show ? (16 + (mainSlot + visible.length - 1 - vi++) * W) + "px" : "";
    });
    // body.chat-open belongs to the main chat window (banner.js);
    // personal / CoffeeBucks windows get their own class.
    document.body.classList.toggle("chat-dock-open", visible.length > 0);
    persist();
  }
  function close(key) {
    order = order.filter(function (k) { return k !== key; });
    unminimise(key);
    if (wins[key]) { wins[key].remove(); delete wins[key]; }
    layout(); announce();
    window.dispatchEvent(new CustomEvent("kafumu:chat-closed", { detail: key }));
  }
  var page = document.getElementById("chat-page"); // /chat?k=…: this chat is the page
  function chatURL(key) { return "/chat?k=" + key.slice(0, 2) + encodeURIComponent(key.slice(2)); } // like every other chat link
  // titles of public threads (93a), kept on this device: "r:<rid>" → what it's about.
  // seeds: a thread's lines the page already had, handed over through
  // sessionStorage (on a phone the chat is another page).
  function seedOf(rid) { try { return (JSON.parse(sessionStorage.getItem("kafumu.threadSeeds") || "{}"))[rid] || []; } catch (e) { return []; } }
  // a thread that belongs to a meetup reads through it (93b): the meetup
  // holds its lines until it ends. "rid" → meetup id, kept on this device.
  function meetupOf(rid) { try { return (JSON.parse(localStorage.getItem("kafumu.threadMeetups") || "{}"))[rid] || ""; } catch (e) { return ""; } }
  function setMeetup(rid, id) {
    try { var m = JSON.parse(localStorage.getItem("kafumu.threadMeetups") || "{}"); m[rid] = id; var ks = Object.keys(m); if (ks.length > 200) delete m[ks[0]]; localStorage.setItem("kafumu.threadMeetups", JSON.stringify(m)); } catch (e) {}
  }
  function threadTitle(rid) { try { return (JSON.parse(localStorage.getItem("kafumu.threadTitles") || "{}"))[rid] || ""; } catch (e) { return ""; } }
  // replyThread (93a): a post's, meetup's or event's public replies (#re) as
  // a group chat: oldest first, refreshed while open; what you write is a
  // reply (as you unless you post anonymously).
  function replyThread(rid) {
    var thread = el("div", "chat"), log = el("div", "chat-log"), form = el("form", "chat-form"), input = el("input"), st = el("span", "dim small");
    input.maxLength = 500; input.placeholder = T.reply_placeholder || "Reply…"; input.setAttribute("aria-label", input.placeholder);
    var sendBtn = el("button", "pill-sm suggested", T.chat_send || "Send"); sendBtn.type = "submit";
    form.appendChild(input); form.appendChild(sendBtn); form.appendChild(st);
    thread.appendChild(log); thread.appendChild(form);
    var shown = null; // nothing drawn yet (an empty thread draws its "no messages yet")
    function draw(ns) {
      var sig = ns.map(function (n) { return n.id; }).join(",");
      if (sig === shown) return;
      shown = sig;
      var atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
      log.textContent = "";
      if (!ns.length) log.appendChild(el("p", "dim small", T.public_chat_empty || "No messages yet.")); // public: not "only you two"
      ns.forEach(function (n) {
        var text = String(n.text || "").split("\n")[0];
        if (/^\s*(\p{Extended_Pictographic}|\u200d|\ufe0f|\s)+\s*$/u.test(text)) { // a reaction: a small note in between
          log.appendChild(el("div", "chat-note dim small", text.trim() + (n.author ? " · @" + n.author : "")));
          return;
        }
        var b = el("div", "bubble" + (n.mine ? " me" : ""), "");
        var nk = ""; (n.tags||[]).forEach(function(t){ if (t.indexOf("nick:")===0) nk=t.slice(5); });
        if (n.author || nk) b.appendChild(el("div", "dim small", n.author ? "@" + n.author : "<" + nk + ">"));
        b.appendChild(document.createTextNode(text));
        b.title = new Date(n.at).toLocaleString(window.KAFUMU_LOCALE);
        log.appendChild(b);
      });
      if (atEnd || !log.dataset.seen) log.scrollTop = log.scrollHeight;
      log.dataset.seen = "1";
    }
    var mine = seedOf(rid); // what the page already showed (the server's list may lag a minute)
    function load() {
      var mt = meetupOf(rid);
      return fetch(mt ? "/api/meetups/" + encodeURIComponent(mt) + "/chat" : "/api/oln/re?ids=" + rid, { credentials: "omit", cache: "no-store" }).then(function (r) { return r.ok ? r.json() : []; }, function () { return []; }).then(function (ns) {
        var ids = {};
        ns.forEach(function (n) { ids[n.id] = true; });
        mine = mine.filter(function (n) { return !ids[n.id]; });
        draw(ns.concat(mine).sort(function (a, z) { return new Date(a.at) - new Date(z.at); }));
      });
    }
    form.onsubmit = function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text) return;
      sendBtn.disabled = input.disabled = true; st.textContent = "…";
      var asMe = localStorage.getItem("kafumu.postAsMe") !== "0";
      window.kafumuOLN.post(text, "#re:" + rid + (function(){ try{ var c=localStorage.getItem("kafumu.lastCell")||"", n=localStorage.getItem("kafumu.nick")||"";
        return (/^[0-9a-z]{6}$/.test(c) ? " #geo:"+c : "") + (/^[a-z0-9][a-z0-9_-]{1,23}$/.test(n) ? " #nick:"+n : ""); }catch(e){ return ""; } })(), 4, function (n) { st.textContent = (T.oln_working || "{n}").replace("{n}", n); }, 0, asMe).then(function (n) {
        n.mine = true; mine.push(n); input.value = ""; st.textContent = ""; return load();
      }, function () { st.textContent = T.oln_failed || "!"; }).then(function () { sendBtn.disabled = input.disabled = false; input.focus(); });
    };
    load();
    var timer = setInterval(function () { if (!document.hidden && thread.isConnected) load(); else if (!thread.isConnected) clearInterval(timer); }, 20000);
    return { thread: thread, open: function () {} };
  }
  // boardThread (97g): a group's board as a group chat, read and written
  // with the group's key on this device; opening it counts as reading it.
  function boardThread(gid, key) {
    var dev = window.kafumuDevice, me = document.body.dataset.me || "";
    var thread = el("div", "chat"), log = el("div", "chat-log"), form = el("form", "chat-form"), input = el("input"), st = el("span", "dim small");
    input.maxLength = 500; input.placeholder = T.board_placeholder || T.reply_placeholder || "…"; input.setAttribute("aria-label", input.placeholder);
    var sendBtn = el("button", "pill-sm suggested", T.chat_send || "Send"); sendBtn.type = "submit";
    form.appendChild(input); form.appendChild(sendBtn); form.appendChild(st);
    if (!me) { input.disabled = sendBtn.disabled = true; st.textContent = T.board_need_name || ""; }
    thread.appendChild(log); thread.appendChild(form);
    var shown = null, today = function () { return new Date().toISOString().slice(0, 10); };
    function seen() { return dev.store.get("boardSeen").then(function (s) { s = s || {}; s[gid] = new Date().toISOString(); return dev.store.set("boardSeen", s); }); }
    function draw(ps) {
      ps = ps.filter(function (p) { return p.kind !== "here" || String(p.at).slice(0, 10) === today(); }).reverse(); // oldest first
      var sig = ps.map(function (p) { return p.id; }).join(",");
      if (sig === shown) return;
      shown = sig;
      var atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
      log.textContent = "";
      if (!ps.length) log.appendChild(el("p", "dim small", T.public_chat_empty || "No messages yet."));
      ps.forEach(function (p) {
        if (p.kind === "swap") {
          var sw = el("div", "chat-note small", "🤝 " + (T.swap_from || "@{name}").replace("{name}", p.by || "") + " ");
          if (p.connect) { var sc = el("a", "pill-sm suggested", T.board_connect_btn || "Connect"); sc.href = p.connect; sc.dataset.page = "1"; sw.appendChild(sc); }
          log.appendChild(sw); return;
        }
        if (p.kind === "here") { log.appendChild(el("div", "chat-note dim small", "📍 " + (T.board_here || "@{name}: {place}").replace("{name}", p.by || "").replace("{place}", p.text))); return; }
        var icon = p.kind === "offer" ? "🎁 " : p.kind === "request" ? "🙋 " : "";
        var b = el("div", "bubble" + (p.by && p.by === me ? " me" : ""), "");
        if (p.by && p.by !== me) b.appendChild(el("div", "dim small", "@" + p.by));
        b.appendChild(document.createTextNode(icon + String(p.text || "")));
        b.title = new Date(p.at).toLocaleString(window.KAFUMU_LOCALE);
        log.appendChild(b);
      });
      if (atEnd || !log.dataset.seen) log.scrollTop = log.scrollHeight;
      log.dataset.seen = "1";
    }
    function load() { return window.kafumuBoard.readFor(key, me).then(function (ps) { draw(ps); return seen(); }, function () {}); }
    form.onsubmit = function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text || !me) return;
      sendBtn.disabled = input.disabled = true; st.textContent = "…";
      window.kafumuBoard.post(key, { kind: "note", text: text, by: me }, function (t, kw, b) { return window.kafumuOLN.post(t, kw, b, function (n) { st.textContent = (T.oln_working || "{n}").replace("{n}", n); }); }).then(function () {
        input.value = ""; st.textContent = "";
        // your own post comes back as a push: shown silently (97e2)
        window.kafumuBoard.tag(key).then(function (t) { return dev.store.get("justPosted").then(function (m) { m = m || {}; m[t] = Date.now(); return dev.store.set("justPosted", m); }); });
        return load();
      }, function () { st.textContent = T.oln_failed || "!"; }).then(function () { sendBtn.disabled = input.disabled = false; input.focus(); });
    };
    load();
    var timer = setInterval(function () { if (!document.hidden && thread.isConnected) load(); else if (!thread.isConnected) clearInterval(timer); }, 20000);
    return { thread: thread, open: function () {} };
  }
  function build(key, asPage) {
    var dev = window.kafumuDevice, kind = key.slice(0, 2), id = key.slice(2), p = pair();
    if (kind === "b:") return Promise.all([dev.store.get("groupKeys"), dev.store.get("groupNames")]).then(function (r) {
      var k = (r[0] || {})[id];
      return k ? win(key, asPage, "👥 " + ((r[1] || {})[id] || id), boardThread(id, k)) : null;
    });
    if (kind === "r:") return /^[0-9a-f]{10}$/.test(id) ? Promise.resolve(win(key, asPage, "💬 " + (threadTitle(id) || "#re" + id), replyThread(id))) : Promise.resolve(null);
    var find = kind === "c:" ? dev.store.contacts() : p.threads();
    return find.then(function (all) {
      var src = all.filter(function (x) { return x.id === id; })[0];
      if (!src) return null;
      var title = kind === "c:" ? dev.nameOf(src, T) : "🔒 " + String((src.post && src.post.text) || "").slice(0, 60);
      var chat = kind === "c:"
        ? dev.chatPanel(src, T, { events: true,
            send: function (c, msg) { return msg.t === "msg" ? p.sendChat(c, msg.text, post) : p.send(c, msg); },
            check: function (c) { return p.checkContact(c).then(function (got) { return p.readChat(c).then(function (n) { return n ? got.concat([{ t: "msg" }]) : got; }); }); } })
        : dev.chatPanel(src, T, { save: p.putThread,
            send: function (x, msg) { return p.sendChat(x, msg.text, post); },
            check: function (x) { // new lines land in the stored thread: copy them into this one
              return p.readAnswers().then(function () { return p.threads(); }).then(function (ts) {
                var now = ts.filter(function (a) { return a.id === x.id; })[0];
                if (!now || (now.messages || []).length === (x.messages || []).length) return [];
                x.messages = now.messages; return [{ t: "msg" }];
              });
            } });
      return win(key, asPage, title, chat);
    });
  }
  function win(key, asPage, title, chat) {
    var kind = key.slice(0, 2), id = key.slice(2);
    rememberTitle(key, title);
    {
      var w = el("div", "chat-window"); w.dataset.thread = key;
      w.setAttribute("role", "dialog");
      w.setAttribute("aria-label", title);
      var head = el("div", "win-head"), back;
      if (asPage && kind === "r:") { back = el("a", "win-back", "←"); back.href = "/around"; back.onclick = function (e) { if (history.length > 1) { e.preventDefault(); history.back(); } }; back.setAttribute("aria-label", T.close || "Back"); }
      else if (asPage) { back = el("a", "win-back", "← 🔔"); back.href = "/activity"; back.setAttribute("aria-label", T.back_to_mailbox || "Back"); }
      else {
        back = el("button", "win-back", "←"); back.type = "button";
        back.setAttribute("aria-label", T.close || "Close"); back.title = T.close || "Close";
        back.onclick = function () { close(key); };
      }
      head.appendChild(back); head.appendChild(el("strong", "", title));
      if (kind === "c:") { var card = el("a", "dim small", "🪪 " + (T.contact_card || "Card")); card.href = "/contacts#c-" + encodeURIComponent(id); head.appendChild(card); }
      if (kind === "b:") { var gc = el("a", "dim small", "👥 " + (T.group_card || "Group")); gc.href = "/groups?g=" + encodeURIComponent(id) + "#g-" + encodeURIComponent(id); gc.dataset.page = "1"; head.appendChild(gc); }
      if (!asPage && kind !== "r:") { // ▁ minimises into the shared bottom bar
        var minB = el("button", "win-back", "▁"); minB.type = "button";
        minB.title = T.banner_minimize || "Minimize to the bottom bar"; minB.setAttribute("aria-label", minB.title);
        minB.onclick = function () { minimise(key); };
        head.appendChild(minB);
      }
      if (!asPage) { // ⛶ full screen (ticket #41), same as main chat
        var fullB = el("button", "win-back win-full", "⛶"); fullB.type = "button";
        fullB.title = T.banner_fullscreen || "Full screen"; fullB.setAttribute("aria-label", fullB.title);
        fullB.setAttribute("aria-pressed", "false");
        fullB.onclick = function () {
          var on = w.classList.toggle("chat-fullscreen");
          fullB.textContent = on ? "🗗" : "⛶";
          fullB.title = on ? (T.banner_exit_fullscreen || "Exit full screen") : (T.banner_fullscreen || "Full screen");
          fullB.setAttribute("aria-label", fullB.title);
          fullB.setAttribute("aria-pressed", on ? "true" : "false");
          var lg = w.querySelector(".chat-log"); if (lg) lg.scrollTop = lg.scrollHeight;
        };
        head.appendChild(fullB);
      }
      if (!asPage) { // a docked window pops out into its own page
        var pop = el("a", "dim small pop-out", "⤢"); pop.href = chatURL(key); pop.dataset.page = "1";
        pop.title = T.pop_out || "Open as a page"; pop.setAttribute("aria-label", pop.title);
        pop.onclick = function () { close(key); };
        head.appendChild(pop);
      }
      w.appendChild(head);
      w.appendChild(chat.thread);
      chat.thread.querySelectorAll(".close-chat").forEach(function (x) { x.hidden = true; }); // ← closes the window
      if (asPage) {
        w.classList.add("chat-page"); page.appendChild(w); chat.open();
        // A fixed screen, like any chat app: the header on top, the input at
        // the bottom, only the messages scroll. With the keyboard open the
        // input sits right above it (visualViewport), the tab bar out of the way.
        document.body.classList.add("chat-fullpage");
        var log = w.querySelector(".chat-log");
        var fit = function () {
          var head = document.querySelector(".headerbar"), nav = document.querySelector(".switcher.bottom");
          var vv = window.visualViewport, vh = vv ? vv.height : window.innerHeight, off = vv ? vv.offsetTop : 0;
          var keyboard = window.innerHeight - vh > 120;
          var top = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
          var below = !keyboard && nav && getComputedStyle(nav).display !== "none" ? nav.offsetHeight : 0;
          w.style.top = (top + off) + "px";
          w.style.height = Math.max(160, vh - top - below) + "px";
          document.body.classList.toggle("keyboard-open", keyboard);
          if (log) log.scrollTop = log.scrollHeight; // the newest stays in view
        };
        fit();
        window.addEventListener("resize", fit);
        if (window.visualViewport) { window.visualViewport.addEventListener("resize", fit); window.visualViewport.addEventListener("scroll", fit); }
        return w;
      }
      w.addEventListener("keydown", function (e) { if (e.key !== "Escape") return;
        if (w.classList.contains("chat-fullscreen")) unfull(key); else close(key); });
      dockEl().appendChild(w);
      chat.open();
      return w;
    }
  }
  // open shows the chat for key ("c:<contact id>", "a:<answer thread id>" or
  // "r:<reply id>", a public thread; title: what it's about, remembered).
  function open(key, focus, title, seed, meetup) {
    if (meetup && key.slice(0, 2) === "r:") setMeetup(key.slice(2), meetup);
    if (seed && key.slice(0, 2) === "r:") try {
      var ss = {}; ss[key.slice(2)] = seed.slice(-50).map(function (n) { return { id: n.id, text: n.text, at: n.at, author: n.author, mine: n.mine }; });
      sessionStorage.setItem("kafumu.threadSeeds", JSON.stringify(ss));
    } catch (e) {}
    if (title && key.slice(0, 2) === "r:") {
      try { var ts = JSON.parse(localStorage.getItem("kafumu.threadTitles") || "{}"); ts[key.slice(2)] = String(title).slice(0, 60); var ks = Object.keys(ts); if (ks.length > 200) delete ts[ks[0]]; localStorage.setItem("kafumu.threadTitles", JSON.stringify(ts)); } catch (e) {}
    }
    unminimise(key);
    if (focus !== false) window.dispatchEvent(new CustomEvent("kafumu:personal-open")); // phone: main steps aside; desktop: side by side
    if (!desktop()) { // a phone: the chat's own page, chip waiting in the bottom bar
      order = order.filter(function (k) { return k !== key; }).concat([key]); persist(); announce();
      location.href = chatURL(key); return Promise.resolve(null);
    }
    return need().then(function () {
      order = order.filter(function (k) { return k !== key; }).concat([key]);
      return wins[key] ? wins[key] : build(key).then(function (w) { if (w) wins[key] = w; else order = order.filter(function (k) { return k !== key; }); return w; });
    }).then(function (w) {
      layout(); announce();
      if (w && focus !== false) { var inp = w.querySelector(".chat-form input"); if (inp) inp.focus({ preventScroll: true }); }
      return w;
    });
  }
  // keyOf: the chat a link means (/chat?k=c:<id>; older /activity#chat-<id>).
  function keyOf(href) {
    var m = /\/chat\?k=([^&#]+)/.exec(href || "");
    if (m) return decodeURIComponent(m[1]);
    m = /\/activity#(chat|answer)-(.+)$/.exec(href || "");
    return m ? (m[1] === "chat" ? "c:" : "a:") + decodeURIComponent(m[2]) : "";
  }
  // Any link to a chat opens it in place instead of going to the mailbox.
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a || a.dataset.page || e.ctrlKey || e.metaKey || e.shiftKey || !desktop()) return; // phones follow the link
    var key = keyOf(a.getAttribute("href"));
    if (!key) return;
    e.preventDefault();
    open(key);
  });
  // A notification tapped while Kafumu is open: the service worker asks
  // this page to open the chat (88a).
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener("message", function (e) {
    var key = e.data && e.data.open && keyOf(e.data.open);
    if (key) open(key); else if (e.data && e.data.open) location.href = e.data.open;
  });
  window.addEventListener("resize", layout);
  // inline (93b): a public thread right in the page (a meetup's own page).
  function inline(box, rid, meetup) {
    if (meetup) setMeetup(rid, meetup);
    return need().then(function () { var t = replyThread(rid); t.thread.classList.add("inline-chat"); box.appendChild(t.thread); return t; });
  }
  window.kafumuChat = { open: open, close: close, keyOf: keyOf, inline: inline, minimise: minimise,
    isOpen: function (key) { return order.indexOf(key) >= 0; },
    list: function () { return order.slice(); } };
  // Opening main: on desktop it joins the dock row (layout shifts
  // these windows left, minimising the oldest if the row is full);
  // on a phone it is the surface, so these park in the bottom bar.
  window.addEventListener("kafumu:main-open", function () {
    if (!desktop()) {
      var m = minSet(); order.forEach(function (k) { if (m.indexOf(k) < 0) m.push(k); });
      saveMin(m);
    }
    layout(); announce();
  });
  window.addEventListener("kafumu:main-closed", function () { layout(); announce(); });
  // On /chat?k=…, this chat is the page.
  var pageKey = page ? new URLSearchParams(location.search).get("k") || "" : "";
  if (page) need().then(function () { return pageKey ? build(pageKey, true) : null; }).then(function (w) {
    if (!w) document.getElementById("chat-missing").hidden = false;
    else { var inp = w.querySelector(".chat-form input"); if (inp) inp.focus({ preventScroll: true }); }
  });
  // The chats you had open come back on this page: docked windows on
  // desktop; on a phone their chips wait in the bottom dock bar
  // (opening one is its own page there, so don't navigate on load).
  var was = saved().filter(function (k) { return k !== pageKey; });
  if (desktop()) was.reduce(function (p, k) { return p.then(function () { return open(k, false); }); }, Promise.resolve()).catch(function () {});
  else if (was.length) announce();
})();
