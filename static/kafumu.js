// Kafumu client. The cell is computed here; coordinates never leave the device.
(function () {
  "use strict";
  var G = window.kafumuGeo, cell = G.cell, rings = G.rings, validCell = G.validCell, parsePlace = G.parsePlace;

  var $ = function (id) { return document.getElementById(id); };

  // tr looks up a UI string handed over by the server (window.KAFUMU_T).
  function tr(key, vars) {
    var s = (window.KAFUMU_T || {})[key] || key;
    Object.keys(vars || {}).forEach(function (k) { s = s.split("{" + k + "}").join(vars[k]); });
    return s;
  }

  function setStatus(msg) { $("status").textContent = msg; }
  // Back from /post (Bluesky): say how it went, and remember the post (77a).
  (function () {
    var q = new URLSearchParams(location.search), done = q.get("posted");
    if (done === null) return;
    setTimeout(function () {
      setStatus(done === "1" ? tr("post_sent") : tr("oln_failed"));
      if (done === "1" && q.get("at")) rememberPost({ uri: q.get("at"), cell: q.get("cell") || "" }, "bsky", q.get("t") || "");
      q.delete("posted"); q.delete("at"); q.delete("t");
      history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : ""));
    }, 0);
  })();
  function note(msg) { $("list-note").textContent = msg; }

  // ---- One feed: every kind of card in one list, ranked on the device ----
  // Each renderer fills a "sink" (list-like: textContent = "" clears it,
  // appendChild adds a card); drawFeed merges the sinks by score. A card's
  // score is li.dataset.score if the renderer set one, else its kind's base
  // minus a step per position (keeping that kind's own order).
  var KINDS = ["contacts", "here", "meetups", "news", "people", "posts"];
  // Sinks by source; friends around and signals both count as "contacts".
  var KIND_OF = { friends: "contacts", signals: "contacts", here: "here", meetups: "meetups", people: "people", posts: "posts", elsewhere: "posts", news: "news", sources: "news" };
  var BASE = { contacts: 1000, here: 10, meetups: 7, news: 4, people: 4, posts: 3 }, STEP = { contacts: 1, here: 0.5, meetups: 0.6, news: 0.2, people: 0.8, posts: 0.15 };
  var feed = {}, drawTimer = null;
  Object.keys(KIND_OF).forEach(function (k) { feed[k] = []; });
  function feedKinds() {
    var on = null;
    try { on = JSON.parse(localStorage.getItem("kafumu.feedKinds") || "null"); } catch (e) {}
    return Array.isArray(on) && on.length ? on : KINDS.slice();
  }
  function setFeedKinds(on) { try { localStorage.setItem("kafumu.feedKinds", JSON.stringify(on)); } catch (e) {} drawFeed(); }
  function sink(src) {
    var kind = KIND_OF[src];
    var s = { hidden: false };
    Object.defineProperty(s, "textContent", { get: function () { return feed[src].map(function (li) { return li.textContent; }).join(" "); },
      set: function () { feed[src] = []; scheduleDraw(); } });
    Object.defineProperty(s, "innerHTML", { set: function () { feed[src] = []; scheduleDraw(); } });
    Object.defineProperty(s, "children", { get: function () { return feed[src]; } });
    s.appendChild = function (li) {
      var i = feed[src].length;
      li.dataset.kind = kind;
      li.dataset.label = tr("kind_" + kind);
      if (li.dataset.score === undefined) li.dataset.score = BASE[kind] - STEP[kind] * i;
      feed[src].push(li);
      scheduleDraw();
      return li;
    };
    s.prepend = function (li) { s.appendChild(li); };
    return s;
  }
  var sinks = {};
  Object.keys(KIND_OF).forEach(function (k) { sinks[k] = sink(k); });
  var noSection = { hidden: false };
  function cardsOf(kind) {
    var out = [];
    Object.keys(KIND_OF).forEach(function (src) { if (KIND_OF[src] === kind) out = out.concat(feed[src]); });
    return out;
  }
  function scheduleDraw() { clearTimeout(drawTimer); drawTimer = setTimeout(drawFeed, 0); }
  function drawFeed() {
    var on = feedKinds(), all = on.length === KINDS.length, ul = $("feed"), box = $("feed-kinds");
    // Chips: All, then each kind that has cards here, with its count.
    box.textContent = "";
    function chip(label, pressed, onclick) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "chip" + (pressed ? " on" : ""); b.textContent = label;
      b.setAttribute("aria-pressed", pressed); b.onclick = onclick;
      box.appendChild(b);
    }
    chip(tr("kind_all"), all, function () { setFeedKinds(KINDS.slice()); });
    var bySrc = on.length === 1 && /^src:/.test(on[0]) ? on[0].slice(4) : "";
    var pics = on.length === 1 && on[0] === "pics"; // only cards with pictures or videos (92d)
    KINDS.forEach(function (k) {
      var n = cardsOf(k).filter(function (li) { return !li.classList.contains("muted") && !li.classList.contains("source-line"); }).length; // a source's head isn't news
      if (!n) return;
      var pressed = !all && on.indexOf(k) >= 0;
      chip(tr("kind_" + k) + " " + n, pressed, function () {
        // From All, a kind chip shows just that kind; after that, chips
        // add and remove kinds; none left means All again.
        if (all || bySrc || pics) { setFeedKinds([k]); return; }
        var next = pressed ? on.filter(function (x) { return x !== k; }) : on.concat([k]);
        setFeedKinds(next.length ? next : KINDS.slice());
      });
    });
    // A chip per source (81j), next to the kinds: just what that source brought.
    var srcs = {};
    cardsOf("news").forEach(function (li) {
      var id = li.dataset.src;
      if (!id) return;
      var x = srcs[id] = srcs[id] || { name: "", n: 0 };
      if (li.dataset.srcName) x.name = li.dataset.srcName; else { x.n++; if (!x.name) x.name = li.dataset.host || ""; }
    });
    Object.keys(srcs).forEach(function (id) {
      if (!srcs[id].name) return;
      chip("📰 " + srcs[id].name + (srcs[id].n ? " " + srcs[id].n : ""), bySrc === id, function () { setFeedKinds(bySrc === id ? KINDS.slice() : ["src:" + id]); });
    });
    var withPics = []; // every card that shows a picture
    KINDS.forEach(function (k) { cardsOf(k).forEach(function (li) { if (li.querySelector(".media:not([hidden]) img")) withPics.push(li); }); });
    if (withPics.length) chip("🖼 " + tr("kind_pics") + " " + withPics.length, pics, function () { setFeedKinds(pics ? KINDS.slice() : ["pics"]); });
    var items = [];
    if (pics) items = withPics;
    if (bySrc) items = cardsOf("news").filter(function (li) { return li.dataset.src === bySrc; });
    KINDS.forEach(function (k) { if (on.indexOf(k) >= 0) items = items.concat(cardsOf(k)); });
    var real = items.filter(function (li) { return !li.classList.contains("muted"); });
    if (real.length) items = real;
    // The search box (91d): every word must be in the card (accents ignored).
    var words = fold($("feed-search") ? $("feed-search").value : "").split(/\s+/).filter(function (w) { return w && w[0] !== "#"; });
    if (words.length) items = items.filter(function (li) { var t = fold(li.textContent); return words.every(function (w) { return t.indexOf(w) >= 0; }); });
    items.sort(function (a, z) { return parseFloat(z.dataset.score) - parseFloat(a.dataset.score); });
    ul.classList.toggle("mixed", on.length > 1);
    ul.classList.toggle("pics", pics);
    ul.textContent = "";
    items.forEach(function (li) { attachReplies(li); ul.appendChild(li); });
    carriedCards(ul, items);
    showLinked();
    pullReactions();
  }

  // friendsAround: check in (only from a real location fix) and show which
  // of your contacts were in or next to this cell this week.
  function friendsAround(c, gps) {
    var dev = window.kafumuDevice;
    if (!dev || !window.kafumuPair) return;
    var pair = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: dev.store, origin: location.origin });
    Promise.all([dev.store.contacts(), dev.store.get("groupKeys")]).then(function (r0) {
      var cs = r0[0].filter(function (x) { return x.card; }), gkeys = r0[1] || {};
      if (!cs.length && !Object.keys(gkeys).length) return; // nobody to tell
      if (pref("kafumu.shareSeeded") !== "1") return dev.store.get("checkins").then(function (h) {
        (h || []).forEach(function (x) { toList("kafumu.shareCells", x.cell, true); });
        pref("kafumu.shareSeeded", "1");
        friendsAround(c, gps);
      });
      // Your contacts see the area you're in today (not the spot), from a
      // real location fix; said plainly on the page, with a pause (95a).
      var sharing = gps && pref("kafumu.shareWhere") !== "off";
      // 95c: an area you shared from before goes on by itself; a new one asks
      // first; one you said "not here" to stays quiet.
      var state = !gps ? "" : !sharing ? "off" : inList("kafumu.shareNoCells", c) ? "no" : inList("kafumu.shareCells", c) ? "on" : "ask";
      sharing = state === "on";
      // A group (95b): one of your own tags on contacts; the rest don't see you.
      var groups = [], group = pref("kafumu.shareGroup") || "";
      cs.forEach(function (x) { (x.tags || []).forEach(function (t) { if (groups.indexOf(t) < 0) groups.push(t); }); });
      if (groups.indexOf(group) < 0) group = "";
      var inGroup = function (x) { return !group || (x.tags || []).indexOf(group) >= 0; };
      drawWhere(state, groups.sort(), group, Object.keys(gkeys).length > 0);
      // Your CoffeeBucks groups (97d): "📍 around <area> today" on each board
      // you have the key for, once a day per area; same rules as contacts.
      if (sharing && Object.keys(gkeys).length && window.kafumuBoard) setTimeout(function () { tellGroups(c, gkeys); }, 4000);
      // Paused (95d): what they could see is emptied too, not just left to fade.
      return (sharing ? pair.checkIn(c, cs.filter(inGroup), null, cs.filter(function (x) { return !inGroup(x); })) : state === "off" ? pair.clearSlots(cs) : Promise.resolve()).then(function () {
        return pair.around(rings(c, 1).map(function (p) { return p[0]; }), cs.slice(0, 30));
      }).then(function (hits) {
        var sec = noSection, list = sinks.friends;
        sec.hidden = !hits.length;
        travel.friends = hits.length;
        drawTravel();
        // Remember where each friend was last seen (on this device only), for
        // "Nearest" in Contacts.
        hits.forEach(function (h) {
          var c = h.contact, ls = c.lastSeen || {};
          if (!ls.day || h.day > ls.day || (h.day === ls.day && !h.near)) {
            c.lastSeen = { cell: h.cell, day: h.day };
            window.kafumuDevice.store.putContact(c);
          }
        });
        list.textContent = "";
        var today = new Date().toISOString().slice(0, 10), yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
        hits.forEach(function (h) {
          var li = document.createElement("li"), a = document.createElement("a");
          a.href = "/contacts";
          a.className = "meetup-row";
          var who = document.createElement("strong");
          who.textContent = h.contact.card.name;
          var when = h.day === today ? tr("today") : h.day === yesterday ? tr("yesterday")
            : new Date(h.day + "T12:00:00Z").toLocaleDateString(window.KAFUMU_LOCALE, { weekday: "long" });
          var meta = document.createElement("div");
          meta.className = "meta";
          meta.textContent = tr(h.near ? "was_nearby" : "was_here", { when: when });
          a.appendChild(who); a.appendChild(meta); li.appendChild(a);
          if (h.day === today) { // around today: ☕ to just them (95a)
            var cb = document.createElement("button");
            cb.type = "button"; cb.className = "pill-sm suggested"; cb.textContent = tr("sig_btn_coffee");
            cb.onclick = function () {
              cb.disabled = true;
              pair.send(h.contact, { t: "signal", s: "coffee", text: (travel.place || "#geo" + c).slice(0, 140), at: new Date().toISOString() })
                .then(function () { cb.textContent = "✓ " + tr("sig_btn_coffee"); }, function () { cb.disabled = false; });
            };
            var row = document.createElement("div"); row.className = "actions"; row.appendChild(cb); li.appendChild(row);
          }
          list.appendChild(li);
        });
      });
    }).catch(function () {});
  }

  // drawWhere (95a): "📍 Your contacts can see you're around here today"
  // while it's shared, "⏸ … paused" when you paused it; nothing without a
  // location fix (then nothing is shared).
  function inList(key, c) { try { return JSON.parse(localStorage.getItem(key) || "[]").indexOf(c) >= 0; } catch (e) { return false; } }
  function toList(key, c, on) {
    var l = [];
    try { l = JSON.parse(localStorage.getItem(key) || "[]"); } catch (e) {}
    l = l.filter(function (x) { return x !== c; });
    if (on) l.push(c);
    try { localStorage.setItem(key, JSON.stringify(l.slice(-300))); } catch (e) {}
  }
  function tellGroups(c, gkeys) {
    var dev = window.kafumuDevice, day = new Date().toISOString().slice(0, 10), me = (window.KAFUMU_ME || {}).username || "";
    if (!dev || !me) return;
    dev.store.get("boardHere").then(function (done) {
      done = done || {};
      var todo = Object.keys(gkeys).filter(function (g) { return done[g] !== c + day; });
      return todo.reduce(function (p, g) {
        return p.then(function () {
          return window.kafumuBoard.post(gkeys[g], { kind: "here", text: travel.place || "#geo" + c, by: me }, function (t, kw, bits) { return window.kafumuOLN.post(t, kw, bits, function () {}); })
            .then(function () {
              done[g] = c + day;
              // your own post comes back as a push: shown silently (97e2)
              return window.kafumuBoard.tag(gkeys[g]).then(function (t) { return dev.store.get("justPosted").then(function (m) { m = m || {}; m[t] = Date.now(); return dev.store.set("justPosted", m); }); });
            }, function () {});
        });
      }, Promise.resolve()).then(function () { return dev.store.set("boardHere", done); });
    }).catch(function () {});
  }
  function drawWhere(state, groups, group, toGroups) {
    var el = $("where-shared");
    if (!el) return;
    var sharing = state === "on", c = currentCell;
    el.hidden = !state;
    el.classList.toggle("asking", state === "ask");
    el.querySelector("span").textContent = sharing ? "📍 " + (group ? tr("where_shared_group", { group: group }) : tr("where_shared")) + (toGroups ? " " + tr("where_groups_too") : "")
      : state === "ask" ? "📍 " + tr("where_ask") : state === "no" ? "📍 " + tr("where_not_here") : "⏸ " + tr("where_paused");
    var no = $("where-no");
    no.hidden = state !== "ask";
    no.textContent = tr("where_no");
    no.onclick = function () { toList("kafumu.shareNoCells", c, true); friendsAround(c, true); };
    var sel = $("where-group");
    sel.hidden = !sharing || !groups.length;
    sel.textContent = "";
    [""].concat(groups).forEach(function (g) {
      var o = document.createElement("option");
      o.value = g; o.textContent = g || tr("where_everyone"); o.selected = g === group;
      sel.appendChild(o);
    });
    sel.onchange = function () { pref("kafumu.shareGroup", sel.value); friendsAround(currentCell, true); };
    var b = $("where-toggle");
    b.classList.toggle("suggested", state === "ask");
    b.textContent = sharing ? "⏸ " + tr("where_pause") : state === "ask" ? "✓ " + tr("where_yes") : state === "no" ? "▶ " + tr("where_share_here") : "▶ " + tr("where_resume");
    b.onclick = function () {
      if (state === "ask" || state === "no") { toList("kafumu.shareNoCells", c, false); toList("kafumu.shareCells", c, true); }
      else pref("kafumu.shareWhere", sharing ? "off" : "on");
      friendsAround(c, true);
    };
  }

  // Travel: your "home" cell is the one you've used most; somewhere more
  // than 50 km away gets a short "you're in …" summary on top. All local.
  function homeCell(c, gps) {
    var counts = {};
    try { counts = JSON.parse(localStorage.getItem("kafumu.cellCounts") || "{}"); } catch (e) {}
    if (gps) {
      counts[c] = (counts[c] || 0) + 1;
      try { localStorage.setItem("kafumu.cellCounts", JSON.stringify(counts)); } catch (e) {}
    }
    var best = null;
    Object.keys(counts).forEach(function (k) { if (!best || counts[k] > counts[best]) best = k; });
    return best;
  }
  function kmBetween(a, b) {
    var p = window.kafumuGeo.center(a), q = window.kafumuGeo.center(b), r = Math.PI / 180;
    var x = (q[1] - p[1]) * r * Math.cos((p[0] + q[0]) / 2 * r), y = (q[0] - p[0]) * r;
    return Math.sqrt(x * x + y * y) * 6371;
  }
  var travel = { place: "", friends: 0, meetups: 0, away: false };
  function drawTravel() {
    var el = $("travel");
    if (!el) return;
    el.hidden = !travel.away;
    if ($("be-findable")) $("be-findable").hidden = travel.away; // the travel note offers it already, with context
    if (!travel.away) return;
    var parts = [tr("travel", { place: travel.place || $("cell-tag").textContent })];
    // One is its own form ("1 meetup here", not "1 meetups").
    if (travel.friends) parts.push(tr(travel.friends === 1 ? "travel_friends_one" : "travel_friends", { n: travel.friends }));
    if (travel.meetups) parts.push(tr(travel.meetups === 1 ? "travel_meetups_one" : "travel_meetups", { n: travel.meetups }));
    el.textContent = parts.join(" ");
    // Travelling: offer to be findable here for a while, and a look at your card.
    var p = document.createElement("p");
    p.textContent = tr("travel_visible") + " ";
    var go = document.createElement("a");
    go.setAttribute("role", "button"); go.className = "pill-sm suggested";
    go.href = "/findable?cell=" + currentCell; go.textContent = tr("travel_be_visible");
    var card = document.createElement("a");
    card.setAttribute("role", "button"); card.className = "pill-sm";
    card.href = "/card"; card.textContent = tr("travel_card");
    p.appendChild(go); p.appendChild(document.createTextNode(" ")); p.appendChild(card);
    el.appendChild(p);
  }

  // countLocalTags keeps a small, decaying tally of the tags seen around
  // here (on the device only), so the card editor can suggest local themes.
  function countLocalTags(b) {
    var counts = {}, seenIDs = [];
    try { counts = JSON.parse(localStorage.getItem("kafumu.localTags") || "{}"); seenIDs = JSON.parse(localStorage.getItem("kafumu.localTagIDs") || "[]"); } catch (e) {}
    var seen = {};
    seenIDs.forEach(function (id) { seen[id] = true; });
    var places = {};
    (b.places || []).forEach(function (p) { places[p.tag] = true; });
    // Each item counts once; Kafumu's own signals (local messages, meetups,
    // people) weigh more than Bluesky posts, which often carry many tags.
    function add(id, tags, weight, max) {
      if (!id || seen[id]) return;
      seen[id] = true; seenIDs.push(id);
      (tags || []).slice(0, max).forEach(function (t) {
        t = String(t || "").toLowerCase().replace(/^#/, "");
        if (!t || t.length > 30 || /^\d+$/.test(t) || places[t] ||
            /^(geo:.*|lang:.*|nick:.*|re:.*|wd:.*|rk[ab]:.*|geo[0-9a-z]{6}$|re[0-9a-f]{10}$|ask$|coffee$)/.test(t)) return;
        counts[t] = (counts[t] || 0) + weight;
      });
    }
    (b.posts || []).forEach(function (p) { if (!p.bot) add(p.uri, p.tags, 0.3, 3); });
    (b.meetups || []).forEach(function (m) { add("m" + m.id, m.tags, 3, 8); });
    (b.notes || []).forEach(function (n) { add("n" + n.id, n.tags, 3, 8); });
    (b.people || []).forEach(function (p) { add("p" + p.name, p.tags, 3, 8); });
    var top = Object.keys(counts).sort(function (a, z) { return counts[z] - counts[a]; }).slice(0, 60), keep = {};
    top.forEach(function (t) { keep[t] = Math.round(counts[t] * 10) / 10; });
    try {
      localStorage.setItem("kafumu.localTags", JSON.stringify(keep));
      localStorage.setItem("kafumu.localTagIDs", JSON.stringify(seenIDs.slice(-800)));
    } catch (e) {}
  }

  // CEFR: A1–B1 (and the old "learning") is learning; B2 and up, native or
  // the old "fluent" is speaking.
  function isLearner(level) { return /^(A1|A2|B1|learning)$/.test(level || ""); }

  // ---- Views: place + language + interest, filtered on the device ----
  var params = new URLSearchParams(location.search);
  // A brand (bahais.in…) starts Around from its own tag.
  var brandTag = params.has("tag") ? "" : (document.body.dataset.brandTag || "");
  var view = { lang: params.get("lang") || "", tag: (params.get("tag") || brandTag).toLowerCase().replace(/^#/, ""),
    // 0 off · 1 boost · 2 strong boost · 3 only matching
    strength: Math.max(0, Math.min(3, parseInt(params.get("w") || "2", 10))) };
  function viewURL(c) {
    var q = new URLSearchParams();
    if (c) q.set("cell", c);
    if (view.lang) q.set("lang", view.lang);
    if (view.tag) q.set("tag", view.tag);
    if ((view.lang || view.tag) && view.strength !== 2) q.set("w", String(view.strength));
    return "/?" + q.toString();
  }
  // langTagsFor: every hashtag that means language code (lang:epo → #langepo, #esperanto…).
  function langTagsFor(code) {
    var me = window.KAFUMU_ME || {}, out = { ["lang:" + code]: true, ["lang" + code]: true };
    Object.keys(me.langTags || {}).forEach(function (t) { if ((me.langTags[t].codes || []).indexOf(code) >= 0) out[t] = true; });
    return out;
  }
  // Interests linked like places: a tag matches its whole group.
  var TAG_GROUPS = [["opensource", "foss", "floss", "oss", "freesoftware"], ["ai", "artificialintelligence", "machinelearning", "ml", "genai", "llm"],
    ["coffee", "cafe", "café", "koffie", "kafo", "kaffee"], ["startup", "startups", "founders", "entrepreneur", "entrepreneurship"],
    ["photography", "photo", "fotografia", "fotografie", "photographie"], ["music", "musica", "música", "muziek", "musik", "livemusic"],
    ["running", "run", "hardlopen", "corrida", "laufen"], ["hiking", "wandelen", "caminhadas", "trekking", "wandern"],
    ["climate", "climatechange", "climatecrisis", "sustainability"], ["languages", "languagelearning", "polyglot", "languageexchange", "tandem"],
    ["websummit", "websummit2026", "ws26"], ["esperanto", "esperantujo"], ["design", "ux", "ui", "productdesign"],
    ["crypto", "bitcoin", "web3", "blockchain"], ["food", "foodie", "comida", "eten"], ["art", "arte", "kunst"]];
  function tagGroup(t) {
    t = String(t || "").toLowerCase();
    for (var i = 0; i < TAG_GROUPS.length; i++) if (TAG_GROUPS[i].indexOf(t) >= 0) return TAG_GROUPS[i];
    return [t];
  }

  // filterBundle marks what matches the view (_match) and, at full strength,
  // keeps only that; lower strengths become a ranking bias.
  function filterBundle(b) {
    if ((!view.lang && !view.tag) || view.strength === 0) return b;
    var only = view.strength === 3;
    var me = window.KAFUMU_ME || {}, lt = view.lang ? langTagsFor(view.lang) : null, tag = view.tag;
    function tagsOK(tags, text) {
      tags = (tags || []).map(function (t) { return String(t).toLowerCase(); });
      if (lt && !tags.some(function (t) { return lt[t]; })) return false;
      if (tag && !tagGroup(tag).some(function (g) { return tags.indexOf(g) >= 0 || new RegExp("#" + g.replace(/[^\p{L}\p{N}_]/gu, "") + "\\b", "iu").test(text || ""); })) return false;
      return true;
    }
    function mark(list, ok) {
      list = (list || []).map(function (x) { x._match = ok(x); return x; });
      if (only) return list.filter(function (x) { return x._match; });
      // Bias: matching items first, otherwise keep the existing order.
      return list.map(function (x, i) { return [x, i]; }).sort(function (a, z) {
        return (z[0]._match - a[0]._match) * view.strength || a[1] - z[1];
      }).map(function (p) { return p[0]; });
    }
    b.posts = mark(b.posts, function (p) {
      var langOK = lt && (p.langs || []).some(function (l) { return (me.from1 || {})[l.slice(0, 2)] === view.lang; });
      if (langOK && !tag) return true;
      return tagsOK(p.tags, p.text) || (langOK && tagsOK((p.tags || []).concat(["lang" + view.lang]), p.text));
    });
    b.meetups = mark(b.meetups, function (m) { return tagsOK(m.tags, m.title + " " + (m.text || "")); });
    b.notes = mark(b.notes, function (n) { return tagsOK(n.tags, n.text); });
    // News (90a): its source's tags, or the words of its title and summary
    // (news has no hashtags: "esperanto" in the text counts for #esperanto).
    var srcTags = {};
    (b.notes || []).forEach(function (n) { if ((n.tags || []).indexOf("feed") >= 0) srcTags[n.id] = n.tags; });
    b.news = mark(b.news, function (it) {
      var text = it.title + " " + (it.text || "");
      if (tagsOK(srcTags[it.src], text)) return true;
      // A language filter needs the source's language: its line's #lang, or what its feed says (90c).
      var il = it.lang && ((me.from1 || {})[it.lang] || it.lang);
      if (lt && !(srcTags[it.src] || []).some(function (t) { return lt[t]; }) && !(il && lt["lang" + il])) return false;
      return !!tag && tagGroup(tag).some(function (g) { return new RegExp("(^|[^\\p{L}\\p{N}])" + g.replace(/[^\p{L}\p{N}_]/gu, "") + "($|[^\\p{L}\\p{N}])", "iu").test(text); });
    });
    b.people = mark(b.people, function (p) {
      if (view.lang && !(p.langs || []).some(function (l) { return l.split("/")[0] === view.lang; })) return false;
      return !tag || tagGroup(tag).some(function (g) { return (p.tags || []).map(function (x) { return String(x).toLowerCase(); }).indexOf(g) >= 0; });
    });
    return b;
  }
  function savedViews() { try { return JSON.parse(pref("kafumu.views") || "[]"); } catch (e) { return []; } }
  function drawViews() {
    var box = $("views"), vs = savedViews(), cur = viewURL(currentCell);
    box.textContent = "";
    vs.forEach(function (v, i) {
      var a = document.createElement("a");
      a.className = "chip" + (v.url === cur ? " on" : "");
      a.href = v.url; a.textContent = "☆ " + v.name;
      a.oncontextmenu = function (e) { e.preventDefault(); if (confirm(tr("view_remove", { name: v.name }))) { vs.splice(i, 1); pref("kafumu.views", JSON.stringify(vs)); drawViews(); } };
      box.appendChild(a);
    });
    if (view.lang || view.tag) {
      var clear = document.createElement("a");
      clear.className = "chip"; clear.href = viewURL(currentCell).replace(/&?(lang|tag)=[^&]*/g, "").replace("?&", "?");
      clear.textContent = "× " + [view.lang ? ((window.KAFUMU_ME || {}).names || {})[view.lang] || view.lang : "", view.tag ? tagText(view.tag) : ""].filter(Boolean).join(" ");
      box.appendChild(clear);
    }
  }

  // ---- Local messages (OLN): Kafumu's own channel, first class ----
  var currentCell = "", requiredBits = 4, liveEvents = [], liveEventNames = [];
  // sayPlaceholder fits the moment: where (a running event, the place, or
  // just "around here") and what (coffee, lunch, a break, a drink).
  function sayPlaceholder() {
    var place = ($("place-name").textContent || "").split(",")[0].trim();
    var where = liveEventNames[0] ? tr("say_at", { event: liveEventNames[0] }) : place ? tr("say_in", { place: place }) : tr("say_here");
    var h = new Date().getHours();
    var slot = h < 11 ? "morning" : h < 14 ? "lunch" : h < 17 ? "afternoon" : "evening";
    return tr("say_ph_" + slot, { where: where });
  }
  // Argon2id attempts per second on this device (v2 work), measured while mining.
  function hashrate() { var r = parseFloat(pref("kafumu.workRate") || "0"); return r > 0.5 ? r : 12; }
  function estimate(bits) {
    var s = Math.pow(2, bits) / hashrate();
    return s < 1 ? "< 1 s" : s < 90 ? Math.round(s) + " s" : Math.round(s / 60) + " min";
  }
  function olnKeywords() {
    var me = window.KAFUMU_ME || {}, f = $("oln-form");
    var code = (f && f.lang.value) || (me.from1 || {})[document.documentElement.lang];
    var ks = ["#geo:" + currentCell];
    if (code) ks.push("#lang:" + code);
    ((f && f.tags.value) || "").split(/[,\s]+/).forEach(function (t) {
      t = t.trim().toLowerCase().replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, "");
      if (t && ks.length < 10) ks.push("#" + t);
    });
    liveEvents.forEach(function (t) { ks.push("#" + t); });
    return ks.join(" ");
  }
  function updateEstimate() {
    var f = $("oln-form");
    if (f) $("oln-status").textContent = tr("oln_cost", { time: estimate(requiredBits + parseInt(f.extra.value, 10)) });
  }
  // The composer has three modes: say, ask (a question with a connect code
  // for private answers), and a public answer to a question.
  var composeMode = {};
  // Tags that make sense here (LOOP-STATE 36b): the events around now, then
  // the tags most used locally (the device's own tally); tap to add.
  var eventsHere = [];
  function suggestTags() {
    var f = $("oln-form"), box = $("tag-suggest");
    if (!box) return;
    var have = {};
    f.tags.value.split(/[\s,]+/).forEach(function (t) { t = t.replace(/^#/, "").toLowerCase(); if (t) have[t] = true; });
    var local = {};
    try { local = JSON.parse(localStorage.getItem("kafumu.localTags") || "{}"); } catch (e) {}
    var tags = eventsHere.map(function (e) { return e.tag; })
      .concat(Object.keys(local).sort(function (a, z) { return local[z] - local[a]; }))
      .filter(function (t, i, all) { return t && !have[t] && all.indexOf(t) === i; }).slice(0, 8);
    box.textContent = "";
    box.hidden = !tags.length;
    if (!tags.length) return;
    var lab = document.createElement("span"); lab.className = "dim"; lab.textContent = tr("tags_here") + " ";
    box.appendChild(lab);
    tags.forEach(function (t) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "chip"; b.textContent = tagText(t);
      b.onclick = function () {
        f.tags.value = (f.tags.value.trim() ? f.tags.value.trim().replace(/,$/, "") + ", " : "") + t; updateEverywhere();
        updateEstimate(); suggestTags();
      };
      box.appendChild(b);
    });
  }
  $("oln-form").tags.addEventListener("input", suggestTags);

  function openComposer(mode) {
    composeMode = mode || {};
    var f = $("oln-form");
    if (f.asme) f.asme.checked = pref("kafumu.postAsMe") !== "0"; // named by default: it ranks higher and lasts longer
    f.hidden = false;
    $("oln-mode").textContent = composeMode.ask ? "❓ " + tr("ask_label") : composeMode.re ? "💬 " + tr("ask_answering", { q: (composeMode.about || "").replace(/https?:\/\/\S+/, "").slice(0, 80) }) : "";
    f.text.placeholder = composeMode.ask ? tr("ask_placeholder") : sayPlaceholder();
    if (!f.lang.value) f.lang.value = view.lang || ((window.KAFUMU_ME || {}).from1 || {})[document.documentElement.lang] || "";
    if (!f.tags.value && view.tag) f.tags.value = view.tag;
    updateEverywhere();
    updateEstimate(); suggestTags(); f.text.focus();
    f.scrollIntoView({ block: "nearest" });
  }
  // Search what's here (91d): as you type, the list narrows; "#tag" and
  // Enter makes it the area's filter (a language name works too).
  if ($("feed-search")) {
    var fsT;
    $("feed-search").addEventListener("input", function () { clearTimeout(fsT); fsT = setTimeout(drawFeed, 150); });
    $("feed-search").addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      var v = this.value.trim(), names = (window.KAFUMU_ME || {}).names || {}, lang = "";
      Object.keys(names).forEach(function (code) { if (fold(names[code]) === fold(v)) lang = code; });
      if (lang) { e.preventDefault(); location.href = chipURL("lang", lang, false); return; }
      if (/^#\S+/.test(v)) { e.preventDefault(); location.href = chipURL("tag", normTag(v), false); }
    });
  }

  // The text field on top (91b): with text, a button sends it as that kind;
  // empty, it opens that kind's form (all the options are there).
  function quickText() { return ($("quick-text").value || "").trim(); }
  function quickSend(mode) {
    var f = $("oln-form"), q = quickText();
    openComposer(mode);
    f.text.value = q;
    $("quick-text").value = ""; $("quick-text").style.height = "";
    f.requestSubmit();
  }
  $("quick-text").addEventListener("input", function () { var t = this; t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 160) + "px"; });
  $("ask").onclick = function () {
    if (quickText()) { quickSend({ ask: true }); return; }
    if ($("oln-form").hidden || !composeMode.ask) openComposer({ ask: true }); else $("oln-form").hidden = true;
  };
  $("say").onclick = function () {
    if (quickText()) { quickSend({}); return; }
    var f = $("oln-form");
    if (!f.hidden && !composeMode.ask && !composeMode.re) { f.hidden = true; return; }
    openComposer({}); // starts from the current view's language and interest
  };
  $("oln-form").extra.onchange = updateEstimate;
  $("oln-form").tags.addEventListener("input", updateEverywhere);
  $("oln-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = this, text = f.text.value.trim(), bits = requiredBits + parseInt(f.extra.value, 10);
    if (!text || !currentCell) return;
    f.querySelector("button[type=submit]").disabled = true;
    var t0 = Date.now(), keywords = olnKeywords(), ready = Promise.resolve();
    // A reply carries "#re" (and its language) only: no place, no other tags (78a).
    if (composeMode.re) keywords = keywords.split(" ").filter(function (k) { return /^#lang:[a-z]{3}$/.test(k); }).concat(["#re:" + composeMode.re.slice(0, 10)]).join(" ");
    var shared = !composeMode.re && urlIn(text);
    if (shared) keywords += " #re:" + reID("link", shared) + (siteTag(shared) ? " #" + siteTag(shared) : ""); // sharing a link: a reaction to it (79a), and its site (79c)
    if (composeMode.re && composeMode.carry) { // carried home (78c): your area too, and what it's about
      keywords = "#geo:" + composeMode.carry.cell + " " + keywords;
      text = carryText(text, composeMode.carry.about, composeMode.carry.link);
    }
    // "Everyone into #tag": no place, a general line about its subjects (78a/b).
    var everywhere = !composeMode.re && f.everywhere && f.everywhere.checked && subjectsTyped().length;
    if (everywhere) keywords = keywords.split(" ").filter(function (k) { return !/^#geo:/.test(k); }).join(" ");
    if (composeMode.ask) {
      keywords += " #ask";
      // A question carries a connect code, so answers can also come privately.
      var dev = window.kafumuDevice, pair = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: dev.store, origin: location.origin });
      ready = pair.invite(false).then(function (inv) { text += "\n" + inv.url; });
    }
    // Every top-level post can be answered privately: a reply key rides along.
    if (!composeMode.re && answersPair()) ready = ready.then(function () {
      return answersPair().replyKey(text, 7 * 864e5).then(function (kw) { keywords += " " + kw; myReplyPubs = null; });
    });
    var asMe = !!(f.asme && f.asme.checked);
    if (f.asme) pref("kafumu.postAsMe", asMe ? "1" : "0");
    var wd; // you can take it back later (88b)
    ready = ready.then(withdrawTag).then(function (w) { wd = w; keywords += " " + w.tag; });
    ready.then(function () { return window.kafumuOLN.post(text, keywords, bits, function (tries, ms) {
      if (ms > 0) pref("kafumu.workRate", String(Math.round(tries / ms * 10000) / 10));
      $("oln-status").textContent = tr("oln_working", { n: tries });
    }, 0, asMe); }).then(function (n) {
      if (n && n.id) (n.cell === "000000" ? ownGeneral : ownNotes).push(n);
      if (composeMode.re) showOwnReaction(composeMode.re.slice(0, 10), n);
      if (composeMode.keep) keepItem(composeMode.keep);
      rememberPost(n, composeMode.re ? "reply" : composeMode.ask ? "ask" : "note", text.split("\n")[0], wd && wd.secret);
      if (!composeMode.re && aPair) aPair.pushSubscribe(false).catch(function () {}); // its answers can wake you now
      composeMode = {};
      f.text.value = "";
      f.hidden = true;
      setStatus(tr("oln_sent", { s: Math.round((Date.now() - t0) / 1000) }));
      load(currentCell, true);
    }).catch(function (err) {
      $("oln-status").textContent = tr("oln_failed") + " " + err.message;
    }).then(function () { f.querySelector("button[type=submit]").disabled = false; });
  });

  // "Who's up for coffee?": a local message carrying your connect code, so
  // whoever taps Join swaps cards with you (only what your persona shares).
  // A brand's own call (e.g. "🙏 Who wants to pray with me?"): a public line
  // here, your words if you typed some. Plain Kafumu has no such button (95a).
  if ($("coffee")) $("coffee").onclick = function () {
    var q = quickText(), call = $("coffee").textContent.trim();
    if (q) $("quick-text").value = "";
    postCoffee($("coffee"), $("quick-status"), function () { return q || call; }, function () { return olnKeywords() + " #coffee"; });
  };
  // 📍 I'm here! (94a): findable in this area for a while, set right here;
  // once on, it's one line ("findable here until 18:00 · change").
  function drawHere() {
    var f = $("here-card"), line = $("here-line");
    if (!f || !line) return;
    var until = f.dataset.until, on = until && new Date(until) > Date.now() && f.dataset.cell === currentCell;
    line.hidden = !on;
    if (on) line.querySelector("span").textContent = "👁 " + tr("here_until", { time: new Date(until).toLocaleString(window.KAFUMU_LOCALE, { weekday: "short", hour: "2-digit", minute: "2-digit" }) });
  }
  $("here-open").onclick = function () { var f = $("here-card"); f.hidden = !f.hidden; if (!f.hidden) f.scrollIntoView({ block: "nearest", behavior: "smooth" }); };
  $("here-change").onclick = function () { $("here-card").hidden = false; };
  if ($("here-card") && $("here-card").hours) $("here-card").onsubmit = function (e) {
    e.preventDefault();
    var f = this, st = $("here-status"), body = new URLSearchParams({ cell: currentCell, hours: f.hours.value, where: f.where.value });
    st.textContent = "…";
    fetch("/account/here", { method: "POST", credentials: "same-origin", body: body }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
      .then(function (j) { f.dataset.cell = j.cell || currentCell; f.dataset.until = j.until || ""; st.textContent = ""; f.hidden = true; drawHere(); load(currentCell, true); },
        function () { st.textContent = tr("network_retry"); });
  };
  $("coffee-go").onclick = function () {
    postCoffee(this, $("coffee-status"), function (card) { return tr("coffee_text", { name: card.name || "" }); }, function () { return olnKeywords() + " #coffee"; });
  };
  // postCoffee: a local message with your connect code; then listen a while
  // for people who join.
  function postCoffee(btn, statusEl, textFor, keywords) {
    var dev = window.kafumuDevice;
    if (!dev || !window.kafumuPair || !currentCell) return;
    btn.disabled = true;
    var pair = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: dev.store, origin: location.origin });
    var wd;
    dev.personas.shareCard().then(function (card) {
      return Promise.all([pair.invite(false), withdrawTag()]).then(function (r) {
        var text = textFor(card).trim() + "\n" + r[0].url;
        wd = r[1];
        return window.kafumuOLN.post(text, keywords() + " " + wd.tag, requiredBits, function (tries) {
          statusEl.textContent = tr("oln_working", { n: tries });
        });
      });
    }).then(function (n) {
      if (n && n.id) ownNotes.push(n);
      rememberPost(n, "coffee", "☕", wd.secret);
      statusEl.textContent = tr("coffee_sent") + " ";
      // Changed your mind: take it back, and stop listening (88b).
      var back = document.createElement("button");
      back.type = "button"; back.className = "pill-sm"; back.textContent = "✕ " + tr("take_back");
      back.onclick = function () {
        back.disabled = true;
        takeBack(n.id).then(function () { until = 0; statusEl.textContent = tr("taken_back"); btn.disabled = false; }, function () { back.disabled = false; });
      };
      statusEl.appendChild(back);
      load(currentCell, true);
      // Keep listening for people who join, like the Connect page does.
      var pairer = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: dev.store, origin: location.origin });
      var until = Date.now() + 30 * 60 * 1000;
      (function listen() {
        dev.personas.shareCard().then(function (card) { return pairer.checkInvite(card); }).then(function (added) {
          if (added.length) statusEl.textContent = tr("coffee_joined", { names: added.map(function (c) { return dev.nameOf(c, window.KAFUMU_T); }).join(", ") });
        }).catch(function () {}).then(function () { if (Date.now() < until) setTimeout(listen, 10000); });
      })();
    }).catch(function (err) { statusEl.textContent = tr("oln_failed") + " " + err.message; btn.disabled = false; });
  }

  // ---- News from the area's sources (81e) ----
  // Items the feeds job read from sources people here added; each carries
  // the value of the line that added its source, which ranks it (below what
  // locals say), with fresher first. ⚑ reports the source itself.
  // sourceItem: a source line, compact: its name, site and who added it;
  // reactions on it are its votes (81h), behind one button.
  function sourceItem(n) {
    var li = document.createElement("li");
    li.className = "source-line";
    var link = (String(n.text).match(/https?:\/\/\S+/) || [""])[0], host = "";
    try { host = new URL(link).hostname.replace(/^www\./, ""); } catch (e) {}
    var name = String(n.text).replace(link, "").replace(/^📰\s*/, "").trim() || host;
    li.dataset.src = n.id; li.dataset.srcName = name;
    li.dataset.score = BASE.news + 3;
    var meta = document.createElement("div"); meta.className = "meta";
    meta.textContent = "📰 " + tr("source_label") + " · " + host + (n.author ? " · " + tr("news_by", { name: "@" + n.author }) : "");
    var title = document.createElement("p"); title.className = "text";
    var site = link; try { site = new URL(link).origin + "/"; } catch (e) {}
    var a = document.createElement("a"); a.href = site; a.target = "_blank"; a.rel = "noopener"; a.textContent = name + " ↗"; // the site, not its feed file
    title.appendChild(a);
    var row = document.createElement("div"); row.className = "actions";
    reactRow("note", n.id, name, row, null);
    foldRow(row);
    row.appendChild(reportButton("note", n.id, "📰 " + name + " " + link, li));
    foldMore(row); // ⚑ behind ⋯, as on every card
    li.appendChild(meta); li.appendChild(title); li.appendChild(row);
    // Also in my area / another one (Joop): a source can cover a bigger
    // region when people there opt in, each area by someone of that area.
    if (document.body.dataset.sources) {
      var also = document.createElement("div"); also.className = "actions";
      var home = homeCell(currentCell, false);
      var addTo = function (cell, btn) {
        btn.disabled = true;
        fetch("/api/oln/required?cell=" + cell).then(function (r) { return r.json(); }).then(function (j) {
          var lt = (n.tags || []).filter(function (t) { return /^lang:?[a-z]{3}$/.test(t); })[0]; // the source's language goes along
          return window.kafumuOLN.post(n.text, "#geo:" + cell + " #feed" + (lt ? " #lang:" + lt.replace(/^lang:?/, "") : ""), (j.bits || 4) + 8, function (t) { btn.textContent = tr("oln_working", { n: t }); }, 0, true);
        }).then(function (m) {
          btn.textContent = "✓ #geo" + cell;
          if (m && m.id) fetch("/api/oln/source/pull?id=" + m.id, { method: "POST", credentials: "omit" }).catch(function () {});
        }, function (err) { btn.disabled = false; btn.textContent = /already here/.test(err.message) ? tr("source_there") : tr("network_retry"); });
      };
      if (home && home !== n.cell) {
        var mine = document.createElement("button"); mine.type = "button"; mine.className = "pill-sm"; mine.textContent = "📍 " + tr("source_add_home");
        mine.onclick = function () { addTo(home, mine); };
        also.appendChild(mine);
      }
      var other = document.createElement("button"); other.type = "button"; other.className = "pill-sm"; other.textContent = "🗺 " + tr("source_add_other");
      other.onclick = function () {
        var where = prompt(tr("source_where"));
        var c = where && window.kafumuGeo && window.kafumuGeo.parsePlace(where);
        if (c && window.kafumuGeo.validCell(c) && c !== n.cell) addTo(c, other);
      };
      also.appendChild(other);
      li.appendChild(also);
    }
    li.dataset.reid = reID("note", n.id);
    return li;
  }

  // placeNames: the names of this area's places (its own and those around),
  // folded for matching: news that mentions one is local news.
  function fold(t) { return String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); }
  function placeNames(b) {
    var out = {};
    (b.places || []).forEach(function (pt) { if (pt.place && !pt.ambiguous) out[fold(pt.place)] = pt.place; });
    if (b.near && b.near.name) out[fold(b.near.name)] = b.near.name;
    Object.keys(out).forEach(function (k) { if (k.length < 4) delete out[k]; });
    return out;
  }
  function localTo(names, text) {
    var t = " " + fold(text).replace(/[^a-z0-9]+/g, " ") + " ";
    for (var k in names) if (t.indexOf(" " + k.replace(/[^a-z0-9]+/g, " ") + " ") >= 0) return names[k];
    return "";
  }
  // pullMissing: a source here whose news isn't in yet (added before sources
  // were read on the spot, or the cache let it go) is read now, once.
  var pullAsked = {};
  function pullMissing(b) {
    var have = {};
    (b.news || []).forEach(function (it) { have[it.src] = true; });
    var todo = (b.notes || []).filter(function (n) { return (n.tags || []).indexOf("feed") >= 0 && !have[n.id] && !pullAsked[n.id]; }).slice(0, 3);
    if (!todo.length) return;
    todo.forEach(function (n) { pullAsked[n.id] = true; });
    Promise.all(todo.map(function (n) { return fetch("/api/oln/source/pull?id=" + n.id, { method: "POST", credentials: "omit" }).then(function (r) { return r.ok && r.status !== 204 ? r.json() : null; }, function () { return null; }); }))
      .then(function (rs) { if (rs.some(function (r) { return r && (r.news || r.calendar); })) load(currentCell, true); });
  }

  function showNews(items, names) {
    names = names || {};
    var list = sinks.news;
    list.textContent = "";
    var seen = {};
    items.forEach(function (it) {
      if (!it.link || seen[it.link] || linkLines[normURL(it.link)]) return; // kept in OLN already (81g): that line shows it
      seen[it.link] = true;
      var li = document.createElement("li");
      li.className = "news";
      li.dataset.src = it.src || ""; li.dataset.host = it.host || "";
      var ageD = (Date.now() - new Date(it.at).getTime()) / 864e5;
      // Local first (Joop: the area's own news, not the EU pages of a local paper).
      var here = localTo(names, it.title + " " + (it.text || ""));
      li.dataset.score = BASE.news + Math.min(it.bits || 0, 24) / 12 - ageD * 0.4 + (here ? 3 : -1) + (it._match ? view.strength * 3 : 0);
      var meta = document.createElement("div"); meta.className = "meta";
      meta.textContent = (here ? "📍 " + here + " · " : "") + "📰 " + it.host + (it.by ? " · " + tr("news_by", { name: "@" + it.by }) : "") + " · " + ago(it.at);
      var a = document.createElement("a"); a.href = it.link; a.target = "_blank"; a.rel = "noopener"; a.className = "news-title";
      a.textContent = it.title + " ↗";
      var p = document.createElement("p"); p.className = "text";
      p.appendChild(a);
      li.appendChild(meta); li.appendChild(p);
      if (it.text) li.appendChild(Object.assign(document.createElement("p"), { className: "dim small", textContent: it.text }));
      var row = document.createElement("div"); row.className = "actions";
      var nl = normURL(it.link) || it.link;
      li.dataset.reid = reactRow("link", nl, it.title, row, { link: nl, cell: it.cell, keep: "📰 " + it.title });
      row.appendChild(reportButton("note", it.src, "📰 " + it.host + ": " + it.title, li));
      foldMore(row); // ⚑ behind ⋯, as on every card
      li.appendChild(row);
      list.appendChild(li);
    });
  }

  // ---- Suggested sources (81f): a site people here share often ----
  function showSuggest(list) {
    var box = $("suggest-source");
    if (!box) return;
    var no = [];
    try { no = JSON.parse(localStorage.getItem("kafumu.suggestNo") || "[]"); } catch (e) {}
    var sg = list.filter(function (x) { return no.indexOf(x.host) < 0; })[0];
    box.hidden = !sg;
    if (!sg) return;
    $("suggest-text").textContent = "📰 " + tr("suggest_source", { host: sg.host });
    $("suggest-add").textContent = tr("suggest_add");
    $("suggest-add").onclick = function () {
      var f = $("source-form");
      f.hidden = false;
      if (f.url) { f.url.value = sg.feed; f.name.value = sg.host; }
      box.hidden = true;
      f.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    $("suggest-no").onclick = function () {
      no.push(sg.host);
      try { localStorage.setItem("kafumu.suggestNo", JSON.stringify(no.slice(-100))); } catch (e) {}
      showSuggest(list);
    };
  }

  // ---- "I'm confused": a short tour of the page, one thing at a time ----
  var TOUR = [[".cell-tag", "tour_area"], ["#say", "tour_say"], ["#ask", "tour_ask"],
    ["#filter-chips", "tour_chips"], ["#feed-kinds", "tour_feed"], ["#change-area", "tour_change"], [".switcher.bottom", "tour_tabs"], ["a.bell", "tour_bell"]];
  var tourAt = -1;
  // visible: the first match that's on screen (the tabs are twice in the page:
  // top bar on wide screens, bottom on phones); fixed ones count too.
  function visible(sel) { return Array.prototype.filter.call(document.querySelectorAll(sel), function (e) { return !e.hidden && e.getClientRects().length > 0; })[0] || null; }
  // placeTour: the box goes where it doesn't cover what it points at.
  function placeTour(box, el) {
    var put = function () { var r = el.getBoundingClientRect(); box.classList.toggle("at-top", r.top + r.height / 2 > window.innerHeight / 2); };
    put(); setTimeout(put, 400); // again once the smooth scroll has settled
  }
  function tourShow(i) {
    var old = document.querySelector(".tour-focus");
    if (old) old.classList.remove("tour-focus");
    var steps = TOUR.filter(function (s) { return !!visible(s[0]); });
    if (i < 0 || i >= steps.length) { $("tour").hidden = true; tourAt = -1; pref("kafumu.tourSeen", "1"); return; }
    tourAt = i;
    var el = visible(steps[i][0]);
    el.classList.add("tour-focus");
    el.scrollIntoView({ block: "start", behavior: "smooth" }); // near the top: the box fits below it
    placeTour($("tour"), el);
    $("tour-text").textContent = tr(steps[i][1]);
    $("tour-step").textContent = (i + 1) + " / " + steps.length;
    $("tour-back").disabled = i === 0;
    $("tour-next").hidden = i === steps.length - 1;
    $("tour").hidden = false;
  }
  $("tour-start").onclick = function () { tourShow(0); };
  // Add a source to this area (81c): a #feed line with the link, posted
  // under your name (the server only takes it from a named passkey account).
  if ($("source-open")) $("source-open").onclick = function () {
    var f = $("source-form"); f.hidden = !f.hidden;
    var q = quickText(), u = (q.match(/https?:\/\/\S+/) || [""])[0]; // a link typed on top is the source
    if (!f.hidden && f.url && u) { f.url.value = u; f.name.value = q.replace(u, "").trim(); $("quick-text").value = ""; }
    if (!f.hidden && f.url) f.url.focus();
  };
  if ($("source-form") && $("source-form").url) $("source-form").onsubmit = function (e) {
    e.preventDefault();
    var f = this, url = f.url.value.trim(), name = f.name.value.trim().replace(/\s+/g, " "), st = $("source-status"), go = f.querySelector("button[type=submit]");
    if (!/^https?:\/\/\S+$/.test(url) || !currentCell || !window.kafumuOLN) return;
    go.disabled = true;
    var text = "📰 " + (name ? name + " " : "") + url, kw = "#geo:" + currentCell + " #feed", extra = parseInt(f.extra.value, 10) || 0;
    window.kafumuOLN.post(text, kw, requiredBits + extra, function (tries) { st.textContent = tr("oln_working", { n: tries }); }, 0, true).then(function (n) {
      rememberPost(n, "note", "📰");
      // Read it now (81i): its news shows at once, not after the next feeds run.
      if (n && n.id) fetch("/api/oln/source/pull?id=" + n.id, { method: "POST", credentials: "same-origin" }).then(function () { load(currentCell, true); }, function () {});
      // Kept on the device for Account's "Your sources" (renew, remove).
      var dev = window.kafumuDevice;
      if (dev && n && n.id) dev.store.get("mySources").then(function (ms) {
        ms = (ms || []).filter(function (m) { return new Date(m.expires) > Date.now() - 30 * 864e5; });
        ms.push({ id: n.id, cell: currentCell, text: text, kw: kw, extra: extra, expires: n.expires });
        return dev.store.set("mySources", ms.slice(-40));
      }).catch(function () {});
      st.textContent = tr("source_added"); f.url.value = ""; f.name.value = ""; go.disabled = false;
      load(currentCell, true);
    }, function (err) { st.textContent = /source/.test(err.message) ? tr("source_refused") : tr("network_retry"); go.disabled = false; });
  };
  $("tour-next").onclick = function () { tourShow(tourAt + 1); };
  $("tour-back").onclick = function () { tourShow(tourAt - 1); };
  $("tour-done").onclick = function () { tourShow(-1); };

  // ---- "Learn the local language" ----
  // The area's main language (by country); offered when you don't speak it.
  var COUNTRY_LANG = { PT: "por", BR: "por", AO: "por", MZ: "por", NL: "nld", SR: "nld", DE: "deu", AT: "deu", FR: "fra",
    ES: "spa", MX: "spa", AR: "spa", CO: "spa", CL: "spa", PE: "spa", UY: "spa", IT: "ita", PL: "pol", RU: "rus", UA: "ukr",
    TR: "tur", GR: "ell", SE: "swe", NO: "nor", DK: "dan", FI: "fin", IS: "isl", CZ: "ces", SK: "slk", HU: "hun", RO: "ron",
    BG: "bul", HR: "hrv", RS: "srp", SI: "slv", EE: "est", LV: "lav", LT: "lit", JP: "jpn", KR: "kor", CN: "cmn", TW: "cmn",
    VN: "vie", TH: "tha", ID: "ind", MY: "msa", IL: "heb", EG: "ara", MA: "ara", SA: "ara", AE: "ara", IR: "fas", IN: "hin",
    PK: "urd", BD: "ben", KE: "swa", TZ: "swa", GE: "kat", AM: "hye", AL: "sqi", CV: "por", CU: "spa", DO: "spa", VE: "spa" };
  var learnLang = "", learnNeeded = false;
  // ---- Filter chips: events, the local language, interests ----
  // Tapping one narrows Around to it (another tap clears it). Events and
  // interests filter strictly; a language boosts (it's broader).
  var editChips = false, lastBundle = null;
  function chipURL(kind, value, on) {
    var next = { lang: view.lang, tag: view.tag, strength: view.strength };
    if (kind === "tag") { next.tag = on ? "" : value; next.strength = on ? 2 : 3; }
    else { next.lang = on ? "" : value; next.strength = on ? 2 : 3; }
    var q = new URLSearchParams();
    q.set("cell", currentCell);
    if (next.lang) q.set("lang", next.lang);
    if (next.tag) q.set("tag", next.tag);
    if ((next.lang || next.tag) && next.strength !== 2) q.set("w", String(next.strength));
    return "/?" + q.toString();
  }
  function chipCfg() { var d = window.kafumuDevice; return d && d.chips ? d.chips.get() : { pinned: [], hidden: [] }; }
  function saveChips(c) { var d = window.kafumuDevice; if (d && d.chips) return d.chips.set(c); return Promise.resolve(); }
  function pin(key) { var c = chipCfg(); c.pinned = (c.pinned || []).filter(function (k) { return k !== key; }).concat([key]).slice(-20); c.hidden = (c.hidden || []).filter(function (k) { return k !== key; }); return saveChips(c); }
  function normTag(t) { return String(t || "").toLowerCase().replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, ""); }
  function drawFilterChips(b) {
    if (b) lastBundle = b; else b = lastBundle || {};
    var box = $("filter-chips"), me = window.KAFUMU_ME || {}, cfg = chipCfg();
    box.textContent = "";
    var chips = [], seen = {};
    function short(code) { return String((me.names || {})[code] || code).split(" (")[0]; }
    function add(kind, value, label, pinned) {
      var k = kind + ":" + value;
      if (!value || seen[k] || (!pinned && (cfg.hidden || []).indexOf(k) >= 0)) return;
      seen[k] = true; chips.push({ kind: kind, value: value, label: label, key: k, pinned: !!pinned });
    }
    // Yours first (pinned), then suggestions: events, the local language,
    // what's popular here, your profile interests.
    (cfg.pinned || []).forEach(function (k) {
      var p = k.split(":"), kind = p[0], v = p.slice(1).join(":");
      add(kind, v, kind === "lang" ? "🗣 " + short(v) : "#" + v, true);
    });
    (b.events || []).forEach(function (e) { add("tag", e.tag, (e.live ? "🔴 " : "📅 ") + "#" + e.tag); });
    if (learnLang && (me.names || {})[learnLang]) add("lang", learnLang, "🗣 " + short(learnLang));
    if (view.lang) add("lang", view.lang, "🗣 " + short(view.lang));
    var counts = {};
    try { counts = JSON.parse(localStorage.getItem("kafumu.localTags") || "{}"); } catch (e) {}
    Object.keys(counts).sort(function (a, z) { return counts[z] - counts[a]; }).slice(0, 6).forEach(function (t) { add("tag", t, tagText(t)); });
    (me.tags || []).slice(0, 6).forEach(function (t) { add("tag", normTag(t), tagText(normTag(t))); });
    if (view.tag) add("tag", view.tag, tagText(view.tag));
    chips.forEach(function (c) {
      var on = c.kind === "tag" ? view.tag === c.value : view.lang === c.value;
      var a = document.createElement("a");
      a.className = "chip" + (on ? " on" : "") + (c.pinned ? " pinned" : "");
      a.setAttribute("aria-pressed", on);
      a.textContent = (editChips ? "× " : on ? "✓ " : "") + c.label;
      a.href = chipURL(c.kind, c.value, on);
      if (editChips) a.onclick = function (e) {
        // Edit: a pinned chip is unpinned; a suggestion is hidden from now on.
        e.preventDefault();
        var cf = chipCfg();
        if (c.pinned) cf.pinned = (cf.pinned || []).filter(function (k) { return k !== c.key; });
        else cf.hidden = (cf.hidden || []).concat([c.key]);
        saveChips(cf).then(function () { drawFilterChips(); });
      };
      box.appendChild(a);
      // Element toggle: a tag chip filters, its 💬 companion steps
      // into that subject's chat room (banner.js delegation).
      if (c.kind === "tag" && !editChips) {
        var cb = document.createElement("button");
        cb.type = "button"; cb.className = "chip chip-chat"; cb.textContent = "💬";
        cb.title = "Chat #" + c.value; cb.setAttribute("aria-label", "Chat #" + c.value);
        cb.setAttribute("data-open-chat", ""); cb.setAttribute("data-chat-channel", "#" + c.value);
        box.appendChild(cb);
      }
    });
    // 🗣 +: any language. # +: any subject (pinned, then filtered).
    var langs = document.createElement("select");
    langs.className = "chip chip-select";
    langs.setAttribute("aria-label", tr("chip_lang"));
    var first = document.createElement("option"); first.value = ""; first.textContent = "🗣 +"; langs.appendChild(first);
    Object.keys(me.names || {}).sort(function (x, y) { return short(x).localeCompare(short(y)); }).forEach(function (code) {
      var o = document.createElement("option"); o.value = code; o.textContent = short(code); langs.appendChild(o);
    });
    langs.onchange = function () { var v = langs.value; if (!v) return; pin("lang:" + v).then(function () { location.href = chipURL("lang", v, false); }); };
    // Small until tapped: "🗣 +" and "# +" open their picker in place.
    function opener(label, title, open) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "chip"; b.textContent = label; b.title = title;
      b.onclick = function () { b.replaceWith(open()); };
      return b;
    }
    var langOpen = opener("🗣 +", tr("chip_lang"), function () {
      langs.hidden = false;
      setTimeout(function () { langs.focus(); try { langs.showPicker(); } catch (e) {} }, 0);
      return langs;
    });
    var subj = document.createElement("form");
    subj.className = "chip-subject";
    var inp = document.createElement("input");
    inp.placeholder = "# +"; inp.setAttribute("aria-label", tr("chip_subject")); inp.setAttribute("list", "chip-suggest"); inp.size = 6;
    var dl = document.createElement("datalist"); dl.id = "chip-suggest";
    TAG_GROUPS.forEach(function (g) { var o = document.createElement("option"); o.value = "#" + g[0]; dl.appendChild(o); });
    subj.appendChild(inp); subj.appendChild(dl);
    subj.onsubmit = function (e) { e.preventDefault(); var t = normTag(inp.value); if (!t) return; pin("tag:" + t).then(function () { location.href = chipURL("tag", t, false); }); };
    var subjOpen = opener("# +", tr("chip_subject"), function () { setTimeout(function () { inp.focus(); }, 0); return subj; });
    var edit = document.createElement("button");
    edit.type = "button"; edit.className = "chip" + (editChips ? " on" : "");
    edit.textContent = editChips ? "✓" : "✎"; edit.title = tr("chip_edit");
    edit.onclick = function () { editChips = !editChips; drawFilterChips(); };
    // ⚙: the view's settings (how strongly to filter, save it as a ☆ view).
    var gear = document.createElement("button");
    gear.type = "button"; gear.className = "chip"; gear.textContent = "⚙"; gear.title = tr("view_settings"); gear.setAttribute("aria-label", tr("view_settings"));
    gear.onclick = function () { var p = $("picker"); p.hidden = !p.hidden; if (!p.hidden) p.scrollIntoView({ block: "nearest", behavior: "smooth" }); };
    // Editing and adding come first on the line, easy to find (Joop): ✎ 🗣+ #+, then the chips.
    box.insertBefore(subjOpen, box.firstChild);
    box.insertBefore(langOpen, box.firstChild);
    box.insertBefore(edit, box.firstChild);
    box.insertBefore(gear, box.firstChild);
    box.hidden = false;
    // Looking at a language you don't speak: the learn card comes along.
    if (view.lang && view.lang === learnLang && learnNeeded) $("learn-card").hidden = false;
  }
  function offerLearn(country) {
    var me = window.KAFUMU_ME || {}, code = COUNTRY_LANG[country] || "", b = $("learn");
    var speaks = (me.langs || []).some(function (l) { var p = l.split("/"); return p[0] === code && !isLearner(p[1]); }) ||
      (me.from1 || {})[document.documentElement.lang] === code;
    learnLang = code;
    learnNeeded = !!code && !speaks && !!(me.names || {})[code];
    b.hidden = true; // offered as the language chip in the filter row instead
    if (!learnNeeded) return;
    var name = me.names[code];
    b.textContent = "🗣 " + tr("learn_btn", { lang: name });
    $("learn-title").textContent = "🗣 " + tr("learn_btn", { lang: name });
    $("learn-explain").textContent = tr("learn_explain", { lang: name });
    $("learn-view").href = "/?cell=" + currentCell + "&lang=" + code + "&w=2";
  }
  $("learn").onclick = function () { var c = $("learn-card"); c.hidden = !c.hidden; };
  $("learn-go").onclick = function () {
    var name = ((window.KAFUMU_ME || {}).names || {})[learnLang] || learnLang;
    postCoffee(this, $("learn-status"), function (card) { return tr("learn_text", { lang: name, name: card.name || "" }); },
      function () { return ["#geo:" + currentCell, "#lang:" + learnLang, "#learn", "#coffee"].concat(liveEvents.map(function (t) { return "#" + t; })).join(" "); });
  };

  function hiddenNotes() { try { return JSON.parse(pref("kafumu.hiddenNotes") || "[]"); } catch (e) { return []; } }
  var ownNotes = []; // shown at once, even if another instance's cache lags
  // rememberPost (77a): the device keeps a list of your own posts, in any
  // area, so Activity can gather what came back to them. Kept until a week
  // after the post expires; ids are public anyway (they're in the cell).
  // withdrawTag (88b): a fresh secret and the #wd tag that commits to it;
  // the secret stays on this device, so only it can take the line back.
  function withdrawTag() {
    var b = crypto.getRandomValues(new Uint8Array(16)), secret = Array.from(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)).then(function (h) {
      var hx = Array.from(new Uint8Array(h), function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
      return { secret: secret, tag: "#wd:" + hx.slice(0, 16) };
    });
  }
  var mySecrets = {};
  if (window.kafumuDevice) window.kafumuDevice.store.get("myPosts").then(function (ps) { (ps || []).forEach(function (p) { if (p.secret && p.id) mySecrets[p.id] = p.secret; }); }).catch(function () {});
  // takeBack: withdraw one of your lines; the node hides it for everyone.
  function takeBack(id) {
    var secret = mySecrets[id];
    if (!secret) return Promise.reject(new Error("not from this device"));
    return fetch("/api/oln/withdraw?id=" + encodeURIComponent(id) + "&secret=" + secret, { method: "POST", credentials: "omit" }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      delete mySecrets[id];
      ownNotes = ownNotes.filter(function (x) { return x.id !== id; });
      load(currentCell, true);
    });
  }
  function rememberPost(n, kind, text, secret) {
    var dev = window.kafumuDevice;
    if (!dev || !n || !(n.id || n.uri)) return;
    if (secret && n.id) mySecrets[n.id] = secret;
    var until = (n.expires ? new Date(n.expires).getTime() : Date.now() + 30 * 864e5) + 7 * 864e5;
    dev.store.get("myPosts").then(function (ps) {
      var now = Date.now();
      ps = (ps || []).filter(function (p) { return p.until > now; });
      var lk = n.id && n.text ? linkOf(n) : "";
      ps.push({ id: n.id || "", uri: n.uri || "", cell: n.cell || "", reid: lk ? reID("link", lk) : n.id ? reID("note", n.id) : "",
        kind: kind, text: String(text || "").slice(0, 80), at: now, until: until, secret: secret || undefined });
      return dev.store.set("myPosts", ps.slice(-200));
    }).catch(function () {});
  }

  // ---- Private answers (LOOP-STATE 69) ----
  // Posts carry a reply key; anyone can answer privately, and the
  // conversation shows in "Private answers" above the feed, on both sides.
  var aPair = null, myReplyPubs = null, replyPubsReady = Promise.resolve();
  function answerMine(t, kw, b) { return window.kafumuOLN.post(t, kw, b, function () {}); }
  function answersPair() {
    if (!aPair && window.kafumuDevice && window.kafumuPair) aPair = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: window.kafumuDevice.store, origin: location.origin, mine: answerMine });
    if (aPair && !myReplyPubs) {
      var pubs = myReplyPubs = {};
      replyPubsReady = window.kafumuDevice.store.get("replyKeys").then(function (ks) { (ks || []).forEach(function (k) { pubs[k.pub] = true; }); }, function () {});
    }
    return aPair;
  }
  // The conversations themselves live in the mailbox (/activity, 83b); the
  // area only says they're there, and how many are new.
  function drawAnswers() {
    if (!answersPair()) return Promise.resolve();
    return aPair.threads().then(function (ts) {
      var box = $("answers-link");
      if (!box) return;
      box.hidden = !ts.length;
      var n = ts.reduce(function (s, t) { return s + (t.unreadMsgs || 0); }, 0), a = box.querySelector("a");
      a.textContent = "🔒 " + tr("answers_title") + " →";
      if (n) { var nb = document.createElement("span"); nb.className = "badge new-count"; nb.textContent = String(n); a.appendChild(document.createTextNode(" ")); a.appendChild(nb); }
    });
  }
  function pollAnswers() {
    if (!answersPair()) return;
    aPair.readAnswers().then(drawAnswers, drawAnswers).then(function () {
      setTimeout(function () { if (!document.hidden) pollAnswers(); }, 60000);
    });
  }
  setTimeout(pollAnswers, 1500);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) pollAnswers(); });
  // Notes, questions and answers. A question is a note tagged #ask (with a
  // connect code for private answers); a public answer is tagged #re<id>
  // and shown under it. Questions matching your own tags come first.
  function noteItem(n, opts) {
    var li = document.createElement("li");
    var meta = document.createElement("div");
    meta.className = "meta";
    var left = Math.max(0, (new Date(n.expires) - Date.now()) / 36e5);
    if (n.biz) { // posted as a business: its name with the wings (grey when not paid up)
      var bz = document.createElement("span"); bz.className = "biz-by";
      bz.innerHTML = '<svg class="wings' + (n.biz_live ? "" : " off") + '"><use href="#i-wings"/></svg> ';
      bz.appendChild(document.createTextNode(n.biz + " · "));
      meta.appendChild(bz);
    }
    if (n.patron && n.author) { // a patron of Kafumu: the wings
      var pw = document.createElement("span"); pw.innerHTML = '<svg class="wings"><use href="#i-wings"/></svg> ';
      meta.appendChild(pw);
    }
    if ((n.tags || []).indexOf("feed") >= 0) meta.appendChild(document.createTextNode("📰 " + tr("source_label") + " · ")); // a source (81c)
    meta.appendChild(document.createTextNode((n.author ? "@" + n.author + " ✓ · " : "") + (opts.forYou ? "★ " + tr("ask_for_you") + " · " : "") + ago(n.at) + " · ⚡" + n.bits + " · " +
      tr("oln_left", { h: left < 1 ? "<1" : Math.round(left) }) + (n.via ? " · ↪ " + n.via.replace(/^https?:\/\//, "") : "") +
      (n.tags || []).filter(function (t) { return !/^(geo|re:?[0-9a-f]{10}$|ask$|rk[ab]:?[0-9a-f]{33}$|wd:?[0-9a-f]{16}$|nick:)/.test(t); }).map(function (t) { return " " + tagText(t); }).join("")));
    if (n.id) { // its own address, in plain sight (Joop: no way to find it); long-press or right-click to copy
      var pl = document.createElement("a");
      pl.href = "/n/" + n.id; pl.className = "permalink"; pl.textContent = " 🔗"; pl.title = tr("copy_link"); pl.setAttribute("aria-label", tr("copy_link"));
      pl.onclick = function (e) {
        if (e.ctrlKey || e.metaKey || e.shiftKey || !navigator.clipboard) return;
        e.preventDefault();
        navigator.clipboard.writeText(location.origin + "/n/" + n.id).then(function () { pl.textContent = " ✓ " + tr("link_copied"); setTimeout(function () { pl.textContent = " 🔗"; }, 2000); }, function () { location.href = pl.href; });
      };
      meta.appendChild(pl);
    }
    var text = document.createElement("p");
    text.className = "text";
    var m = n.text.match(/https?:\/\/[^\s]+\/c#v1\.[A-Za-z0-9_-]+/);
    var shown = opts.reply ? firstLine(n.text) : n.text; // a carried reaction's context lines aren't shown at its target
    text.textContent = (opts.question ? "❓ " : "") + (m ? shown.replace(m[0], "").trim() : shown);
    li.appendChild(meta); li.appendChild(text);
    var lm = linkMedia(n.text); if (lm) li.appendChild(lm); // a picture or video it links to (92c)
    var row = document.createElement("div");
    row.className = "actions";
    if (m && m[0].indexOf(location.origin + "/c#") === 0) {
      var join = document.createElement("a");
      join.href = m[0]; join.setAttribute("role", "button"); join.className = "pill-sm suggested";
      join.textContent = opts.question ? "🔒 " + tr("ask_private") : "☕ " + tr("coffee_join");
      row.appendChild(join);
    }
    if (mySecrets[n.id]) { // sent from this device: ✕ takes it back (88b)
      var tb = document.createElement("button");
      tb.type = "button"; tb.className = "pill-sm take-back"; tb.textContent = "✕ " + tr("take_back");
      tb.onclick = function () { if (!confirm(tr("take_back_confirm"))) return; tb.disabled = true; takeBack(n.id).catch(function () { tb.disabled = false; }); };
      row.appendChild(tb);
    }
    var rk = answersPair() && answersPair().replyKeyOf(n.tags);
    if (rk && !opts.reply) {
      var pa = document.createElement("button");
      pa.type = "button"; pa.className = "pill-sm answer-private"; pa.textContent = "🔒"; // beside the reply box: public or private, one row
      pa.title = tr("answer_private"); pa.setAttribute("aria-label", tr("answer_private"));
      pa.onclick = function () {
        if (li.querySelector(".answer-form")) return;
        var form = document.createElement("form"); form.className = "answer-form inline-row";
        var inp = document.createElement("input"); inp.name = "text"; inp.maxLength = 500; inp.placeholder = tr("answer_placeholder"); inp.required = true;
        var go = document.createElement("button"); go.type = "submit"; go.className = "pill-sm suggested"; go.textContent = tr("answer_send");
        var st = document.createElement("p"); st.className = "dim small"; st.setAttribute("role", "status");
        form.appendChild(inp); form.appendChild(go); li.appendChild(form); li.appendChild(st);
        form.onsubmit = function (e) {
          e.preventDefault(); go.disabled = true; st.textContent = tr("oln_working", { n: 0 });
          answersPair().answer(n, inp.value, answerMine).then(function () { form.remove(); st.textContent = "🔒 " + tr("answer_sent"); drawAnswers(); },
            function () { go.disabled = false; st.textContent = tr("answer_failed"); });
        };
        inp.focus();
      };
      // Only on others' posts: added once we know which keys are ours.
      replyPubsReady.then(function () { if (!myReplyPubs[rk]) row.insertBefore(pa, row.firstChild); });
    }
    if (opts.question) {
      var ans = document.createElement("button");
      ans.type = "button"; ans.className = "pill-sm"; ans.textContent = "💬 " + tr("ask_public");
      ans.onclick = function () { openComposer({ re: n.id, about: n.text }); };
      row.appendChild(ans);
    }
    function hideIt() { var h = hiddenNotes(); h.push(n.id); pref("kafumu.hiddenNotes", JSON.stringify(h.slice(-500))); li.remove(); }
    var hide = document.createElement("button");
    hide.type = "button"; hide.className = "pill-sm hide-btn"; hide.textContent = tr("oln_hide");
    hide.onclick = hideIt;
    // Replies can be reacted to as well (77g), one level deep: a reaction to a reply shows under it.
    var link = !opts.reply && linkOf(n);
    if (link) { // a shared link: its host as a link line; reactions go to the link, from every share
      var la = document.createElement("a");
      la.className = "link-line"; la.href = link; la.rel = "noopener nofollow ugc"; la.target = "_blank";
      la.textContent = "🔗 " + link.replace(/^https?:\/\//, "").slice(0, 60) + " ↗";
      li.insertBefore(la, row.parentNode === li ? row : null);
      var st = siteTag(link);
      if (st && view.tag !== st) { // everything shared from this site (79c)
        var sa = document.createElement("a");
        sa.className = "pill-sm site-link"; sa.setAttribute("role", "button");
        sa.href = chipURL("tag", st, false); sa.textContent = tagText(st);
        li.insertBefore(sa, row.parentNode === li ? row : null);
      }
      li.dataset.self = n.id;
    }
    if (!opts.question && !opts.nested) li.dataset.reid = link ? reactRow("link", link, firstLine(n.text), row, { link: link })
      : reactRow("note", n.id, firstLine(n.text), row, n.id ? { cell: n.cell && n.cell !== "000000" ? n.cell : "", link: location.origin + "/n/" + n.id, reply: !!opts.reply } : null); // its permalink (86c): /n/<id> opens it in its area, or says it faded
    else if (opts.question) li.dataset.reid = reID("note", n.id);
    row.appendChild(hide);
    row.appendChild(reportButton("note", n.id, n.text, li, hideIt));
    foldMore(row);
    li.appendChild(row);
    swipeAway(li, hideIt);
    return li;
  }

  // ---- Reactions: react to any card with a local message ----
  // A reaction is an OLN message tagged #re<10 hex>: a local message's own id,
  // or for anything else (Bluesky post, meetup, person) a hash of what it is.
  // Emoji-only reactions show as counts; text ones as a thread under the card.
  var olnReplies = {};
  // Reactions carry no place (78a: "#re<id>" alone), so the cards on screen
  // fetch theirs by id: fetchedRe[rid] is what came back (plus your own,
  // shown at once), fetchedAt[rid] when it was asked.
  var fetchedRe = {}, fetchedAt = {};
  function repliesFor(rid) {
    var seen = {}, out = [];
    (olnReplies[rid] || []).concat(fetchedRe[rid] || []).forEach(function (n) { if (!seen[n.id]) { seen[n.id] = true; out.push(n); } });
    return out;
  }
  function reattach() {
    Array.prototype.forEach.call(document.querySelectorAll("#feed > li[data-reid], #online-events li[data-reid]"), function (li) { attachReplies(li); });
  }
  // pullReactions asks /api/oln/re for the cards (and replies) on screen
  // whose reactions weren't asked for in the last minute, 20 ids a call.
  function pullReactions() {
    var now = Date.now(), ids = [];
    Array.prototype.forEach.call(document.querySelectorAll("#feed li[data-reid], #online-events li[data-reid]"), function (li) {
      var rid = li.dataset.reid;
      if (ids.indexOf(rid) < 0 && !(fetchedAt[rid] > now - 60000)) ids.push(rid);
    });
    if (!ids.length) return;
    ids.forEach(function (rid) { fetchedAt[rid] = now; });
    var calls = [];
    for (var i = 0; i < ids.length; i += 20) {
      calls.push(fetch("/api/oln/re?ids=" + ids.slice(i, i + 20).join(","), { credentials: "omit" })
        .then(function (r) { return r.ok ? r.json() : []; }, function () { return []; }));
    }
    Promise.all(calls).then(function (lists) {
      var got = {};
      lists.forEach(function (ns) { ns.forEach(function (n) {
        (n.tags || []).forEach(function (t) { var m = /^re:?([0-9a-f]{10})$/.exec(t); if (m) (got[m[1]] = got[m[1]] || []).push(n); });
      }); });
      ids.forEach(function (rid) { // keep your own until the server's (cached) answer has them
        var mine = (fetchedRe[rid] || []).filter(function (n) { return n.mine; });
        fetchedRe[rid] = (got[rid] || []).concat(mine);
      });
      reattach();
      pullReactions(); // replies just drawn may have reactions of their own
    });
  }
  // carriedCards: reactions carried here from elsewhere (78c) whose thing
  // isn't on screen: one small card per thing, "👍 2 · its title", linking to it.
  function carriedCards(ul, items) {
    var on = {};
    items.forEach(function (li) { if (li.dataset.reid) on[li.dataset.reid] = true; });
    Object.keys(olnReplies).forEach(function (rid) {
      if (on[rid]) return;
      var rs = olnReplies[rid].filter(function (n) { var l = String(n.text).split("\n"); return l.length >= 3 && /^https?:\/\//.test(l[l.length - 1]); });
      if (!rs.length) return;
      var lines = String(rs[0].text).split("\n"), counts = {}, texts = [];
      rs.forEach(function (n) { var t = firstLine(n.text); if (isEmojiOnly(t)) counts[t.trim()] = (counts[t.trim()] || 0) + 1; else texts.push(t); });
      var li = document.createElement("li"), a = document.createElement("a");
      li.className = "carried";
      a.href = lines[lines.length - 1];
      if (!a.href.startsWith(location.origin)) { a.rel = "noopener"; a.target = "_blank"; }
      var why = document.createElement("div"); why.className = "why"; why.textContent = "📍 " + tr("carried");
      var title = document.createElement("strong"); title.textContent = lines[1];
      var what = document.createElement("div"); what.className = "reactions";
      what.textContent = Object.keys(counts).map(function (k) { return k + " " + counts[k]; }).concat(texts.slice(0, 2)).join("  ");
      a.appendChild(title);
      li.appendChild(why); li.appendChild(a); li.appendChild(what);
      ul.appendChild(li);
    });
  }
  // showLinked: opened from Activity ("#re-<id>"), the card it's about is
  // scrolled to and glows briefly, once it's drawn (cards arrive in waves).
  var linkedDone = false;
  function showLinked() {
    var m = /^#re-([0-9a-f]{10})$/.exec(location.hash);
    if (!m || linkedDone) return;
    var li = document.querySelector('#feed li[data-reid="' + m[1] + '"]');
    if (!li) return;
    linkedDone = true;
    li.scrollIntoView({ block: "center", behavior: "smooth" });
    li.classList.add("flash");
    setTimeout(function () { li.classList.remove("flash"); }, 2500);
  }
  // showOwnReaction: what you just posted, under its card, right away.
  function showOwnReaction(rid, n) {
    if (!n || !n.id) return;
    n.mine = true;
    (fetchedRe[rid] = fetchedRe[rid] || []).push(n);
    reattach();
    Array.prototype.forEach.call(document.querySelectorAll('li[data-reid="' + rid + '"] > .reactions'), function (r) { r.classList.add("bump"); });
  }
  function reID(kind, id) {
    if (kind === "note") return String(id).slice(0, 10);
    var h = window.kafumuSHA1.sha1(new TextEncoder().encode(kind + ":" + id));
    return h.slice(0, 2).map(function (w) { return (w >>> 0).toString(16).padStart(8, "0"); }).join("").slice(0, 10);
  }
  var QUICK = ["👍", "❤️", "😂", "☕"];
  function isEmojiOnly(t) { return /^\s*(\p{Extended_Pictographic}\uFE0F?\s*){1,3}$/u.test(t || ""); }
  // Links (79a): a note sharing a web link carries "#re" of the link, so it
  // is itself a reaction to the link, found with all others from anywhere.
  // normURL: the link as one id: no #fragment, no tracking parameters.
  function normURL(u) {
    try {
      var x = new URL(u);
      if (!/^https?:$/.test(x.protocol)) return "";
      x.hash = "";
      Array.from(x.searchParams.keys()).filter(function (k) { return /^(utm_|fbclid$|gclid$|mc_eid$)/.test(k); }).forEach(function (k) { x.searchParams.delete(k); });
      return x.protocol + "//" + x.host + x.pathname.replace(/\/+$/, "") + x.search;
    } catch (e) { return ""; }
  }
  // urlIn: the first web link in a text that isn't a connect code.
  function urlIn(text) {
    var m = String(text || "").match(/https?:\/\/[^\s<>"]+/g) || [];
    for (var i = 0; i < m.length; i++) if (m[i].indexOf("/c#v1.") < 0) return normURL(m[i].replace(/[.,;:!?)\]]+$/, ""));
    return "";
  }
  // siteTag (79c): a link's site as a tag, so everything shared from one
  // site can be browsed: "#site_example_org" (no www., dots as _).
  function siteTag(u) {
    try { return ("site_" + new URL(u).hostname.replace(/^www\./, "").replace(/[^a-z0-9]/g, "_")).slice(0, 40); } catch (e) { return ""; }
  }
  // tagText: how a tag reads: a site tag as "🌐 example.org", others as "#tag".
  // A language tag ("langepo" on a message, "lang:epo" on a meetup) reads as
  // the language, named in yours: "🗣 Esperanto".
  function tagText(t) {
    var l = /^lang:([a-z]{3})$/.exec(t);
    if (l) return "🗣 " + String(((window.KAFUMU_ME || {}).names || {})[l[1]] || l[1]).split(" (")[0];
    return /^site_/.test(t) ? "🌐 " + t.slice(5).replace(/_/g, ".") : "#" + t;
  }
  // linkOf: the link a note shares (its #re is that link's), or "".
  // keepItem (81g): the first reaction to a news item or a Bluesky post also
  // puts the item itself into OLN, as a link line in its area (title + link,
  // its site tag), unless one is there already: it then outlives the cache
  // and travels to other nodes, and its reactions hang on it (same #re).
  var linkLines = {}, keptLinks = {};
  function keepItem(ctx) {
    var link = normURL(ctx.link), cell = ctx.cell || currentCell;
    if (!link || !cell || !window.kafumuOLN || linkLines[link] || keptLinks[link]) return;
    keptLinks[link] = true;
    var site = siteTag(link);
    window.kafumuOLN.post(String(ctx.keep).slice(0, 300) + "\n" + link, "#geo:" + cell + " #re:" + reID("link", link) + (site ? " #" + site : ""), requiredBits, function () {})
      .then(function (n) { if (n && n.id) { ownNotes.push(n); linkLines[link] = true; if (cell === currentCell) load(currentCell, true); } }, function () { delete keptLinks[link]; });
  }
  // Pictures and videos (92c): shown unless switched off on this device (Me → Look).
  function mediaOn() { try { return localStorage.getItem("kafumu.media") !== "off"; } catch (e) { return true; } }
  function mediaBox(list, href) {
    var box = document.createElement("div");
    box.className = "media n" + Math.min(list.length, 4);
    if (!mediaOn()) { box.hidden = true; return box; }
    list.slice(0, 4).forEach(function (m) {
      var a = document.createElement("a");
      a.href = m.video ? href : (m.full || m.thumb); a.target = "_blank"; a.rel = "noopener";
      if (m.video) a.className = "video";
      var img = document.createElement("img");
      img.src = m.thumb; img.alt = m.alt || ""; img.loading = "lazy"; img.decoding = "async";
      img.onerror = function () { a.remove(); };
      a.appendChild(img); box.appendChild(a);
    });
    return box;
  }
  // linkMedia: a picture link shows the picture, a YouTube link its still
  // with ▶ (opens YouTube; nothing plays or loads from it here otherwise).
  function linkMedia(text) {
    if (!mediaOn()) return null;
    var urls = String(text || "").match(/https?:\/\/[^\s<>"]+/g) || [];
    for (var i = 0; i < urls.length; i++) {
      var u = urls[i].replace(/[.,;:!?)\]]+$/, ""), y;
      if (/\.(jpe?g|png|gif|webp|avif)(\?\S*)?$/i.test(u)) return mediaBox([{ thumb: u, full: u }], u);
      if ((y = /(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([\w-]{11})/.exec(u))) return mediaBox([{ thumb: "https://i.ytimg.com/vi/" + y[1] + "/hqdefault.jpg", video: true }], u);
    }
    return null;
  }
  function linkOf(n) {
    var u = urlIn(n.text);
    return u && (n.tags || []).indexOf("re" + reID("link", u)) >= 0 ? u : "";
  }
  // seenButton: 👀 "Did you see this?" — send the thing to a contact, as a
  // line in your encrypted chat with them: the question, its title, its link (80a).
  // With "🤝"/"go_together" it asks "Shall we go together?" (80b): their
  // chat then offers Yes / Can't.
  function seenButton(about, link, row, icon, key, box) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "pill-sm"; b.textContent = icon;
    b.title = tr(key); b.setAttribute("aria-label", tr(key));
    b.onclick = function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      var open = row.parentNode.querySelector(":scope > .seen-pick");
      if (open) { open.remove(); return; }
      var dev = window.kafumuDevice;
      if (!dev || !answersPair()) return;
      dev.store.contacts().then(function (cs) {
        var pick = document.createElement("div");
        pick.className = "chips seen-pick";
        if (!cs.length) pick.appendChild(Object.assign(document.createElement("span"), { className: "dim small", textContent: tr("seen_none") }));
        cs.sort(function (a, z) { return (z.lastChat || z.createdAt || "").localeCompare(a.lastChat || a.createdAt || ""); }).slice(0, 12).forEach(function (c) {
          var chip = document.createElement("button");
          chip.type = "button"; chip.className = "chip"; chip.textContent = dev.nameOf(c, window.KAFUMU_T);
          chip.onclick = function (e2) {
            e2.preventDefault(); e2.stopPropagation();
            chip.disabled = true;
            var said = box ? box.text.value.trim() : ""; // your words, typed in the reply box (94b)
            var text = icon + " " + (said || tr(key)) + "\n" + String(about || "").replace(/\s+/g, " ").slice(0, 80) + "\n" + link;
            aPair.sendChat(c, text, answerMine).then(function (at) {
              c.messages = (c.messages || []).concat([{ me: true, text: text, at: at }]).slice(-200);
              c.lastChat = at;
              return dev.store.putContact(c);
            }).then(function () { chip.textContent = "✓ " + chip.textContent; if (said) box.text.value = ""; }, function () { chip.disabled = false; });
          };
          pick.appendChild(chip);
        });
        pick.appendChild(closeChip(function () { pick.remove(); }));
        row.parentNode.insertBefore(pick, row.nextSibling);
      });
    };
    return b;
  }
  // ✕ on a panel that opens in place closes it (Joop: closing shouldn't mean
  // finding the button that opened it). The composer forgets what it was answering.
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-close]");
    if (!b) return;
    e.preventDefault();
    b.parentElement.hidden = true;
    if (b.parentElement.id === "oln-form") composeMode = {};
  });
  // closeChip: a ✕ chip ending a row of choices; onClose runs on a tap.
  function closeChip(onClose) {
    var x = document.createElement("button");
    x.type = "button"; x.className = "chip"; x.textContent = "✕";
    x.setAttribute("aria-label", tr("close")); x.title = tr("close");
    x.onclick = function (e) { e.preventDefault(); e.stopPropagation(); onClose(); };
    return x;
  }
  // foldRow: the row's buttons behind one "😊 React"; a tap pops them open,
  // one after another (CSS: .react-more).
  function foldRow(row) {
    var more = document.createElement("span");
    more.className = "react-more";
    more.hidden = true;
    Array.prototype.slice.call(row.children).forEach(function (b, i) { b.style.setProperty("--i", i); more.appendChild(b); });
    var open = document.createElement("button");
    open.type = "button"; open.className = "pill-sm"; open.textContent = "😊 " + tr("react");
    open.setAttribute("aria-expanded", "false");
    open.onclick = function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      more.hidden = !more.hidden;
      open.setAttribute("aria-expanded", String(!more.hidden));
      open.textContent = more.hidden ? "😊 " + tr("react") : "✕"; // open: the same button closes
      open.setAttribute("aria-label", more.hidden ? tr("react") : tr("close"));
    };
    row.appendChild(open);
    row.appendChild(more);
  }
  // firstLine: what a reply says; further lines are context (78c).
  function firstLine(t) { return String(t || "").split("\n")[0]; }
  // carryText: a reaction carried home says what it's about, on the lines
  // after it: the thing's title and link (78c).
  function carryText(text, about, link) { return text + "\n" + String(about || "").replace(/\s+/g, " ").slice(0, 80) + "\n" + link; }
  function replyBox(rid, carryOf, ctx) {
    var f = document.createElement("form");
    f.className = "reply-box inline-row";
    var inp = document.createElement("input");
    inp.name = "text"; inp.maxLength = 500; inp.placeholder = "💬 " + tr("reply_placeholder"); inp.setAttribute("aria-label", tr("react"));
    var go = document.createElement("button");
    go.type = "submit"; go.className = "pill-sm suggested"; go.textContent = tr("answer_send"); go.hidden = true;
    var st = document.createElement("span"); st.className = "dim small"; st.setAttribute("role", "status");
    inp.oninput = function () { go.hidden = !inp.value.trim(); };
    f.appendChild(inp); f.appendChild(go); f.appendChild(st);
    f.onclick = function (ev) { ev.stopPropagation(); };
    f.onsubmit = function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      var text = inp.value.trim(), carry = carryOf();
      if (!text || !currentCell || !window.kafumuOLN) return;
      go.disabled = inp.disabled = true;
      var keywords = olnKeywords().split(" ").filter(function (k) { return /^#lang:[a-z]{3}$/.test(k); }).concat(["#re:" + rid]).join(" "); // a reply: "#re" and its language only (78a)
      if (carry) { keywords = "#geo:" + carry.cell + " " + keywords; text = carryText(text, carry.about, carry.link); }
      window.kafumuOLN.post(text, keywords, requiredBits, function (tries) { st.textContent = tr("oln_working", { n: tries }); }, 0, pref("kafumu.postAsMe") !== "0")
        .then(function (n) {
          showOwnReaction(rid, n);
          if (ctx && ctx.keep) keepItem(ctx);
          rememberPost(n, "reply", text.split("\n")[0]);
          inp.value = ""; go.hidden = true; st.textContent = "✓";
        }, function () { st.textContent = tr("oln_failed"); })
        .then(function () { go.disabled = inp.disabled = false; });
    };
    return f; // f.text is the input (its name)
  }
  // foldMore (94b): the rarely used buttons of a card (hide, report, keep)
  // behind one ⋯, so a card shows few, obvious controls.
  function foldMore(row) {
    var extra = row.querySelectorAll(":scope > .hide-btn, :scope > .report, :scope > .keep-alive");
    if (!extra.length) return;
    var more = document.createElement("span");
    more.className = "card-more"; more.hidden = true;
    Array.prototype.forEach.call(extra, function (b) { more.appendChild(b); });
    var dots = document.createElement("button");
    dots.type = "button"; dots.className = "pill-sm more-btn"; dots.textContent = "⋯";
    dots.title = tr("more"); dots.setAttribute("aria-label", tr("more")); dots.setAttribute("aria-expanded", "false");
    dots.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); more.hidden = !more.hidden; dots.setAttribute("aria-expanded", String(!more.hidden)); };
    row.appendChild(dots); row.appendChild(more);
  }
  function reactRow(kind, id, about, row, ctx) {
    var rid = reID(kind, id), home = currentCell && homeCell(currentCell, false), carry = null, pin = null;
    // 📍: also show the reaction in your home area, so friends there see
    // what you found elsewhere (78c). Offered for things away from home.
    if (home && ctx && ctx.link && (!ctx.cell || kmBetween(home, ctx.cell) > 20)) {
      pin = document.createElement("button");
      pin.type = "button"; pin.className = "pill-sm"; pin.textContent = "📍"; pin.title = tr("carry_home");
      pin.setAttribute("aria-label", tr("carry_home")); pin.setAttribute("aria-pressed", "false");
      pin.onclick = function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        carry = carry ? null : { cell: home, about: about, link: ctx.link };
        pin.setAttribute("aria-pressed", carry ? "true" : "false");
        pin.classList.toggle("suggested", !!carry);
      };
    }
    QUICK.forEach(function (e) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "pill-sm react"; b.textContent = e; b.title = tr("react");
      b.onclick = function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        if (!currentCell || !window.kafumuOLN) return;
        b.disabled = true;
        window.kafumuOLN.post(carry ? carryText(e, carry.about, carry.link) : e, (carry ? "#geo:" + carry.cell + " " : "") + "#re:" + rid, requiredBits, function () {}) // "#re" alone: no place needed (78a)
          .then(function (n) { b.textContent = e + " ✓"; b.classList.add("sent"); showOwnReaction(rid, n); if (ctx && ctx.keep) keepItem(ctx); }, function () { b.disabled = false; });
      };
      row.appendChild(b);
    });
    if (pin) row.appendChild(pin); // right after the reactions it changes
    // 🔁 keep a line here (86d): a reaction mined for a day; the node keeps
    // a line alive while something live refers to it.
    if (kind === "note") {
      var keep = document.createElement("button");
      keep.type = "button"; keep.className = "pill-sm keep-alive"; keep.textContent = "🔁";
      keep.title = tr("keep_alive_title"); keep.setAttribute("aria-label", tr("keep_alive"));
      keep.onclick = function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        if (!window.kafumuOLN) return;
        keep.disabled = true;
        window.kafumuOLN.post("🔁", "#re:" + rid, requiredBits + 4, function () {})
          .then(function (n) { keep.textContent = "🔁 ✓"; showOwnReaction(rid, n); }, function () { keep.disabled = false; });
      };
      row.appendChild(keep);
    }
    var t = document.createElement("button");
    t.type = "button"; t.className = "pill-sm"; t.textContent = "💬 " + tr("react");
    t.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); openComposer({ re: rid, about: about, carry: carry, keep: ctx && ctx.keep ? ctx : null }); };
    // A reply box that's simply there (94b): type and it answers here; what
    // you typed also rides along as your comment when you 📤 it to a friend.
    var box = null;
    if (!(ctx && (ctx.compact || ctx.reply))) { // a reply under a card: its reactions and a small 💬, no box of its own
      box = replyBox(rid, function () { return carry; }, ctx);
      row.insertBefore(box, row.firstChild);
    } else { if (ctx && ctx.reply) t.textContent = "💬"; t.setAttribute("aria-label", tr("react")); row.appendChild(t); }
    // 👀 / 🤝 to a contact: behind one 📤, so the reactions stay one row.
    if (ctx && ctx.link) {
      var sends = [seenButton(about, ctx.link, row, "👀", "did_you_see", box)];
      if (kind === "meetup") sends.push(seenButton(about, ctx.link, row, "🤝", "go_together", box)); // 80b
      // 🔗 its permalink, for anywhere else (86b): the share sheet, or copied.
      var cp = document.createElement("button");
      cp.type = "button"; cp.className = "pill-sm copy-link"; cp.textContent = "🔗 " + tr("copy_link");
      cp.onclick = function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        if (navigator.share) navigator.share({ text: String(about || "").slice(0, 120), url: ctx.link }).catch(function () {});
        else if (navigator.clipboard) navigator.clipboard.writeText(ctx.link).then(function () { cp.textContent = "✓ " + tr("link_copied"); }, function () {});
      };
      sends.push(cp);
      var more = document.createElement("span");
      more.className = "react-more"; more.hidden = true;
      sends.forEach(function (b, i) { b.style.setProperty("--i", i); more.appendChild(b); });
      var send = document.createElement("button");
      send.type = "button"; send.className = "pill-sm"; send.textContent = "📤";
      send.title = tr("send_to_contact"); send.setAttribute("aria-label", tr("send_to_contact")); send.setAttribute("aria-expanded", "false");
      send.onclick = function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        more.hidden = !more.hidden;
        send.textContent = more.hidden ? "📤" : "✕";
        send.setAttribute("aria-expanded", String(!more.hidden));
        send.setAttribute("aria-label", more.hidden ? tr("send_to_contact") : tr("close"));
        if (more.hidden) { var p = row.parentNode && row.parentNode.querySelector(":scope > .seen-pick"); if (p) p.remove(); }
      };
      row.appendChild(send); row.appendChild(more);
    }
    if (ctx && ctx.compact) { // a long list (online events): one button, opened on a tap
      t.textContent = "💬"; t.setAttribute("aria-label", tr("react")); // "React" is on the opener already
      foldRow(row);
    }
    return rid;
  }
  // cardTitle: what a card is, for its chat window's title: a meetup's or
  // news item's title, a line's text (not the date glued to it).
  function cardTitle(li) {
    var t = li.querySelector(".meetup-row strong, :scope > .text, :scope > a strong, :scope > strong");
    return firstLine((t || li).textContent);
  }
  // attachReplies puts a card's reactions under it: emoji counts, then texts.
  function attachReplies(li, nested) {
    var rid = li.dataset.reid;
    if (!rid) return;
    Array.prototype.forEach.call(li.querySelectorAll(":scope > .reactions, :scope > .replies, :scope > .group-chat"), function (x) { x.remove(); }); // redrawn each time replies come in
    var rs = repliesFor(rid).filter(function (r) { return r.id !== li.dataset.self; }); // a link share isn't its own reaction
    if (!rs.length && !nested && li.dataset.kind === "meetups" && window.kafumuChat) { // a meetup's chat, also before anyone wrote (93b)
      var mc = document.createElement("button");
      mc.type = "button"; mc.className = "pill-sm group-chat"; mc.textContent = "💬 " + tr("open_chat");
      mc.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); window.kafumuChat.open("r:" + rid, true, cardTitle(li), null, li.dataset.meetup); };
      li.appendChild(mc);
    }
    if (!rs.length) return;
    var counts = {}, texts = [];
    rs.forEach(function (r) { var t = firstLine(r.text); if (isEmojiOnly(t)) { var k = t.trim(); counts[k] = (counts[k] || 0) + 1; } else texts.push(r); });
    if (Object.keys(counts).length) {
      var c = document.createElement("div");
      c.className = "reactions";
      c.textContent = Object.keys(counts).map(function (k) { return k + " " + counts[k]; }).join("  ");
      li.appendChild(c);
    }
    if (!nested && window.kafumuChat) { // 💬 n: the replies as a group chat (93a)
      var gc = document.createElement("button");
      gc.type = "button"; gc.className = "pill-sm group-chat"; gc.textContent = "💬 " + rs.length + " · " + tr("open_chat");
      gc.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); window.kafumuChat.open("r:" + rid, true, cardTitle(li), repliesFor(rid), li.dataset.meetup); };
      li.appendChild(gc);
    }
    if (texts.length) {
      var ul = document.createElement("ul");
      ul.className = "replies";
      if (!nested && texts.length > 3) texts = texts.slice(-3); // the newest few here; all of them in the chat
      texts.slice().reverse().forEach(function (r) {
        var item = noteItem(r, { reply: true, nested: !!nested });
        if (!nested) attachReplies(item, true); // its own reactions, one level down
        ul.appendChild(item);
      });
      li.appendChild(ul);
    }
  }

  // reportButton: ⚑ → reason chips → a stamped report; the card then goes
  // away on this device. Moderators see it in /admin.
  var REASONS = ["spam", "scam", "harassment", "wrong-place", "other"];
  function reportButton(kind, item, snippet, li, onHidden) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "pill-sm report"; b.textContent = "⚑"; b.title = tr("report");
    b.setAttribute("aria-label", tr("report"));
    b.onclick = function (e) {
      e.preventDefault(); e.stopPropagation();
      var row = document.createElement("div");
      row.className = "chips report-reasons";
      row.appendChild(Object.assign(document.createElement("span"), { className: "dim small", textContent: tr("report_why") }));
      REASONS.forEach(function (r) {
        var c = document.createElement("button");
        c.type = "button"; c.className = "chip"; c.textContent = tr("reason_" + r.replace("-", "_"));
        c.onclick = function (e) {
          e.preventDefault(); e.stopPropagation();
          row.textContent = tr("report_sending");
          var pair = window.kafumuPair && window.kafumuPair.create({ fetch: window.fetch.bind(window), store: window.kafumuDevice.store, origin: location.origin });
          pair.report({ kind: kind, item: item, reason: r, snippet: String(snippet || "").slice(0, 200), cell: currentCell })
            .then(function () { row.textContent = "✓ " + tr("reported"); setTimeout(function () { if (onHidden) onHidden(); else li.remove(); }, 1200); },
              function () { row.textContent = tr("oln_failed"); });
        };
        row.appendChild(c);
      });
      row.appendChild(closeChip(function () { row.replaceWith(b); }));
      b.replaceWith(row);
    };
    return b;
  }

  // swipeAway: drag an item sideways past a third of its width to hide it.
  function swipeAway(el, done) {
    var x0 = null, y0 = 0, dx = 0;
    el.addEventListener("touchstart", function (e) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; el.style.transition = "none"; }, { passive: true });
    el.addEventListener("touchmove", function (e) {
      if (x0 === null) return;
      dx = e.touches[0].clientX - x0;
      if (Math.abs(e.touches[0].clientY - y0) > Math.abs(dx)) { x0 = null; el.style.transform = ""; return; } // scrolling
      el.style.transform = "translateX(" + dx + "px)";
      el.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / el.offsetWidth));
    }, { passive: true });
    el.addEventListener("touchend", function () {
      if (x0 === null) return;
      x0 = null;
      el.style.transition = "transform .2s, opacity .2s";
      if (Math.abs(dx) > el.offsetWidth / 3) {
        el.style.transform = "translateX(" + (dx > 0 ? "" : "-") + "110%)"; el.style.opacity = "0";
        setTimeout(done, 200);
      } else { el.style.transform = ""; el.style.opacity = ""; }
    });
  }

  function showNotes(notes) {
    var have = {};
    notes.forEach(function (n) { have[n.id] = true; });
    ownNotes = ownNotes.filter(function (n) { return new Date(n.expires) > Date.now() && n.cell && currentCell && rings(currentCell, 3).some(function (p) { return p[0] === n.cell; }); });
    notes = ownNotes.filter(function (n) { return !have[n.id]; }).concat(notes);
    var hidden = hiddenNotes(), list = sinks.here, mySeq = loadSeq;
    notes.forEach(function (n) { var u = n.text && linkOf(n); if (u) linkLines[u] = true; });
    notes = notes.filter(function (n) { return hidden.indexOf(n.id) < 0; });
    if (!notes.length) list.textContent = "";
    loadMyTags().then(function (mine) {
      if (mySeq !== loadSeq) return; // a newer load will draw the list
      list.textContent = ""; // cleared only now, right before drawing
      var me = window.KAFUMU_ME || {};
      (me.tags || []).forEach(function (t) { mine[t.toLowerCase().replace(/\s+/g, "")] = true; });
      (me.langs || []).forEach(function (l) { mine["lang" + l.split("/")[0]] = true; });
      var replies = {};
      notes.forEach(function (n) {
        (n.tags || []).forEach(function (t) { var r = /^re:?([0-9a-f]{10})$/.exec(t); if (r) (replies[r[1]] = replies[r[1]] || []).push(n); });
      });
      olnReplies = replies;
      var isReply = function (n) { return !linkOf(n) && (n.tags || []).some(function (t) { return /^re:?[0-9a-f]{10}$/.test(t); }); };
      var isAsk = function (n) { return (n.tags || []).indexOf("ask") >= 0; };
      var forYou = function (n) { return isAsk(n) && (n.tags || []).some(function (t) { return t !== "ask" && mine[t]; }); };
      // Sources (81j) aren't messages: each is a compact head of its own news.
      var isSrc = function (n) { return (n.tags || []).indexOf("feed") >= 0; };
      sinks.sources.textContent = "";
      notes.filter(isSrc).forEach(function (n) { sinks.sources.appendChild(sourceItem(n)); });
      var top = notes.filter(function (n) { return !isReply(n) && !isSrc(n); });
      top.sort(function (a, z) { return forYou(z) - forYou(a); }); // stable: keeps the ranking otherwise
      top.forEach(function (n) {
        var li = noteItem(n, { question: isAsk(n), forYou: forYou(n) });
        list.appendChild(li);
      });
    });
  }

  function show(c, how, gps) {
    var tag = "#geo" + c;
    $("cell-tag").textContent = tag;
    $("place-name").textContent = "";
    // The picker stays open while you click around the map (91f): its field
    // stands in for the heading, so it shows where you are now — the #geo
    // code until the name arrives (Joop: picking showed no name till reload).
    if (document.querySelector(".cell-tag.editing")) $("place-q").value = "#geo" + c;
    $("place-also").hidden = true;
    document.querySelector(".cell-tag").classList.remove("named");
    document.querySelector(".cell-tag").hidden = false;
    $("cell-actions").hidden = false;
    setTimeout(function () { $("quick-text").placeholder = sayPlaceholder(); drawHere(); }, 0);
    $("compose").href = "https://bsky.app/intent/compose?text=" + encodeURIComponent("\n\n" + tag);
    $("be-findable").href = "/findable?cell=" + c;
    $("quick-meetup").onclick = function (e) { // the field's text as its title
      e.preventDefault();
      location.href = "/meetups/new?cell=" + c + (quickText() ? "&title=" + encodeURIComponent(quickText().slice(0, 100)) : "");
    };
    // Follow the area elsewhere, like Eventa Servo does per country (81a):
    // its meetups as a calendar subscription, everything as RSS.
    $("cal-link").href = "webcal://" + location.host + "/cal/" + c + ".ics";
    $("rss-link").href = "/rss/" + c;
    if ($("screen-link")) $("screen-link").href = "/screen?cell=" + c; // this area on a public screen (84d)
    var alt = document.querySelector('link[rel=alternate][type="application/rss+xml"]');
    if (!alt) { alt = document.createElement("link"); alt.rel = "alternate"; alt.type = "application/rss+xml"; document.head.appendChild(alt); }
    alt.href = "/rss/" + c; alt.title = tag;
    // Connected to ATproto: Bluesky posts from here, into your own account.
    var comp = $("composer");
    if (comp) {
      comp.cell.value = c;
      $("compose").onclick = function (e) { e.preventDefault(); comp.hidden = !comp.hidden; if (!comp.hidden) comp.text.focus(); };
    }
    currentCell = c;
    $("share").onclick = function (e) {
      e.preventDefault();
      var url = location.origin + "/?cell=" + c;
      if (navigator.share) navigator.share({ title: tag, url: url }).catch(function () {});
      else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { setStatus(tr("link_copied")); });
    };
    setStatus(how);
    try { localStorage.setItem("kafumu.lastCell", c); } catch (e) {}
    // Home's "Your places" (99a): the areas opened lately, newest first, on this device only.
    try {
      var recent = JSON.parse(localStorage.getItem("kafumu.recentCells") || "[]").filter(function (x) { return x !== c; });
      recent.unshift(c);
      localStorage.setItem("kafumu.recentCells", JSON.stringify(recent.slice(0, 8)));
    } catch (e) {}
    currentCell = c;
    drawViews();
    var home = homeCell(c, gps);
    travel = { place: "", friends: 0, meetups: 0, away: !!home && home !== c && kmBetween(home, c) > 50 };
    drawTravel();
    load(c);
    friendsAround(c, !!gps);
  }

  // fresh skips the browser's 30-second cache (after your own post). Only
  // the newest load renders: an older one finishing late is dropped, or two
  // quick loads (last area, then your location) would show things twice.
  var loadSeq = 0;
  // Online events per tag (90b): when you look at a subject (#esperanto, or
  // a language that has one), its online events, from anywhere. Eventa
  // Servo's online calendar is the one for #esperanto.
  var onlineEvents = {}, ONLINE_LANG = { epo: "esperanto" };
  function drawOnline() {
    var box = $("online-events");
    if (!box) return;
    var tag = view.tag || ONLINE_LANG[view.lang] || (document.documentElement.lang === "eo" ? "esperanto" : "");
    if (!tag) { box.hidden = true; return; }
    (onlineEvents[tag] || (onlineEvents[tag] = fetch("/api/online?tag=" + encodeURIComponent(tag)).then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; })))
      .then(function (evs) {
        var ul = box.querySelector("ul");
        ul.textContent = "";
        evs.slice(0, 8).forEach(function (e) {
          var li = document.createElement("li"), a = document.createElement("a");
          a.href = e.link; a.rel = "noopener"; a.target = "_blank"; a.textContent = e.title;
          var when = document.createElement("div"); when.className = "dim small";
          when.textContent = new Date(e.start).toLocaleString(window.KAFUMU_LOCALE, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + (e.host ? " · " + e.host : "");
          li.appendChild(a); li.appendChild(when);
          var row = document.createElement("div"); // reactions: "#re" of the event's link, from anywhere (78b)
          row.className = "actions";
          li.dataset.reid = reactRow("event", e.link, e.title, row, { link: e.link, compact: true });
          li.appendChild(row);
          attachReplies(li);
          ul.appendChild(li);
        });
        $("online-title").textContent = tr("online_tag", { tag: tagText(tag) });
        box.hidden = !evs.length;
        pullReactions();
      });
  }

  function load(c, fresh) {
    drawOnline();
    var seq = ++loadSeq;
    // Three rings around you to start (7×7 cells, ~15 km); a quiet area
    // then widens ring by ring until there's enough to see (widen, below).
    var near = rings(c, 3);
    var ringOf = {};
    near.forEach(function (p) { ringOf["geo" + p[0]] = p[1]; });
    ["here", "meetups", "people", "posts"].forEach(function (k) { feed[k] = []; });
    scheduleDraw();
    note(tr("looking"));
    fetch("/bundle?cells=" + near.map(function (p) { return p[0]; }).join(","), fresh ? { cache: "reload" } : {})
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (b) {
        if (seq !== loadSeq) return;
        countLocalTags(b);
        b = filterBundle(b);
        var places = {};
        (b.places || []).forEach(function (pt) { places[pt.tag] = pt; });
        // Event tags (#websummit) count as local as a #geo tag while they run.
        (b.events || []).forEach(function (e) { ringOf[e.tag] = e.live ? 0 : 1; });
        showEvents(b.events || [], c);
        requiredBits = b.requiredBits || 4;
        liveEvents = (b.events || []).filter(function (e) { return e.live; }).map(function (e) { return e.tag; });
        liveEventNames = (b.events || []).filter(function (e) { return e.live; }).map(function (e) { return e.name; });
        showNotes(b.notes || []);
        showNews(b.news || [], placeNames(b));
        pullMissing(b);
        showSuggest(b.suggest || []);
        showMeetups(b.meetups || [], b.events || []);
        travel.meetups = (b.meetups || []).length;
        travel.place = ((b.places || [])[0] || {}).place || "";
        // A human heading: "Barreiro" or "Areeiro, Lisbon", the cell tag below.
        if (b.near && b.near.country) { try { localStorage.setItem("kafumu.country", b.near.country); } catch (e) {} }
        offerLearn(b.near ? b.near.country : "");
        drawFilterChips(b);
        if (b.near && b.near.name) {
          var placeText = b.near.name + (b.near.city ? ", " + b.near.city : "");
          // Home names its places by this (99a), kept on this device only.
          try {
            var names = JSON.parse(localStorage.getItem("kafumu.cellNames") || "{}");
            if (names[c] !== placeText) { names[c] = placeText; localStorage.setItem("kafumu.cellNames", JSON.stringify(names)); }
          } catch (e) {}
          // With a filter on, the heading says what you're looking at here.
          var langName = view.lang ? (((window.KAFUMU_ME || {}).names || {})[view.lang] || view.lang) : "";
          $("place-name").textContent = view.tag ? tagText(view.tag) + " · " + placeText : langName ? "🗣 " + langName + " · " + placeText : placeText;
          document.querySelector(".cell-tag").classList.add("named");
          if (document.querySelector(".cell-tag.editing")) $("place-q").value = b.near.name;
          // The cloud: neighbourhoods and villages around, small.
          var also = $("place-also");
          also.textContent = (b.near.also || []).join(" · ");
          also.hidden = !(b.near.also || []).length;
          travel.place = travel.place || b.near.name;
        }
        drawTravel();
        showPeople(b.people || []);
        render(b.posts || [], ringOf, places, c);
        elsewhere(b, c);
        asksForMe(b, c);
        generalFor(b);
        var named = (b.places || []).filter(function (pt) { return pt.weight >= 0.5; })
          .slice(0, 3).map(function (pt) { return tagText(pt.tag); });
        $("list-note").textContent = named.length
          ? tr("also_tags", { tags: named.join(", ") })
          : "";
        b._places = places; b._names = placeNames(b);
        widen(c, seq, ringOf, b, 4);
      })
      .catch(function () { feed.posts = []; scheduleDraw(); note(tr("load_failed")); });
  }

  // widen: like a spiral outwards (Joop; eolnpoc's Ulam spiral): while
  // fewer than WIDEN_ENOUGH things show, fetch the next two rings (local
  // messages, meetups, people only: no upstream calls), up to ring 8.
  var WIDEN_ENOUGH = 15, WIDEN_MAX = 8;
  function widen(c, seq, ringOf, acc, from) {
    var have = (acc.notes || []).length + (acc.meetups || []).length + (acc.people || []).length + (acc.posts || []).length + (acc.news || []).length;
    if (have >= WIDEN_ENOUGH || seq !== loadSeq) return;
    if (from > WIDEN_MAX) {
      // Still quiet: the server fetches the outer rings' Bluesky posts slowly
      // while idle; look once more in a while (once per load).
      if (!acc._again) { acc._again = true; setTimeout(function () { widen(c, seq, ringOf, acc, 4); }, 25000); }
      return;
    }
    var to = Math.min(from + 1, WIDEN_MAX);
    var band = rings(c, to).filter(function (p) { return p[1] >= from; });
    band.forEach(function (p) { ringOf["geo" + p[0]] = p[1]; });
    fetch("/bundle?wide=1&cells=" + band.map(function (p) { return p[0]; }).join(","))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (wb) {
        if (!wb || seq !== loadSeq) return;
        wb = filterBundle(wb);
        function merge(a, b, key) {
          var seen = {}; (a || []).forEach(function (x) { seen[key(x)] = true; });
          return (a || []).concat((b || []).filter(function (x) { return !seen[key(x)]; }));
        }
        acc.notes = merge(acc.notes, wb.notes, function (x) { return x.id; });
        acc.meetups = merge(acc.meetups, wb.meetups, function (x) { return x.id; });
        acc.people = merge(acc.people, wb.people, function (x) { return x.name; });
        acc.posts = merge(acc.posts, wb.posts, function (x) { return x.uri; });
        acc.news = merge(acc.news, wb.news, function (x) { return x.link; }); // further out too (90a)
        if ((wb.notes || []).length) showNotes(acc.notes);
        if ((wb.meetups || []).length) showMeetups(acc.meetups, acc.events || []);
        if ((wb.people || []).length) showPeople(acc.people);
        if ((wb.posts || []).length) render(acc.posts, ringOf, acc._places || {}, c);
        if ((wb.news || []).length) showNews(acc.news, acc._names || {});
        widen(c, seq, ringOf, acc, to + 1);
      }).catch(function () {});
  }

  // myTags: the tags on your personas, used only here on the device to
  // rank meetups — the server never learns them.
  var myTags = null;
  function loadMyTags() {
    if (myTags || !window.kafumuDevice) return Promise.resolve(myTags || {});
    return window.kafumuDevice.personas.list().then(function (ps) {
      myTags = {};
      ps.forEach(function (p) { ((p.card && p.card.tags) || []).forEach(function (t) { myTags[t.toLowerCase().replace(/\s+/g, "")] = true; }); });
      return myTags;
    }).catch(function () { return (myTags = {}); });
  }

  function showMeetups(ms, events) {
    var sec = noSection, list = sinks.meetups;
    sec.hidden = !ms.length;
    if (!ms.length) return;
    loadMyTags().then(function (mine) {
      var live = {};
      events.forEach(function (e) { live[e.tag] = true; });
      function rank(m) {
        var hits = (m.tags || []).filter(function (t) { return mine[t.replace(/\s+/g, "")] || live[t]; }).length;
        var hours = (new Date(m.start) - Date.now()) / 36e5;
        return hits * 24 - Math.max(hours, 0);
      }
      ms.sort(function (a, b) { return rank(b) - rank(a); });
      list.textContent = "";
      ms.slice(0, 12).forEach(function (m) {
        var li = document.createElement("li"), a = document.createElement("a");
        var hoursTo = (new Date(m.start) - Date.now()) / 36e5, live = hoursTo <= 0 && new Date(m.end) > Date.now();
        li.dataset.score = live ? 12 : 8 + rank(m) / 24; // rank: 24 per tag match, minus hours to go
        a.href = "/meetups/" + m.id;
        a.className = "meetup-row";
        var s = new Date(m.start), e = new Date(m.end), now = Date.now();
        var when = document.createElement("div");
        when.className = "when";
        when.textContent = (s <= now && e > now ? tr("now") + " · " : s.toLocaleDateString(window.KAFUMU_LOCALE, { weekday: "short", day: "numeric", month: "short" }) + " · ") +
          s.toLocaleTimeString(window.KAFUMU_LOCALE, { hour: "2-digit", minute: "2-digit" });
        var title = document.createElement("strong");
        title.textContent = m.title;
        var meta = document.createElement("div");
        meta.className = "meta";
        meta.textContent = [m.venue, m.via ? tr("via", { site: m.via }) : tr("going_n", { n: m.going })].concat((m.tags || []).map(function (t) { // "lang:epo" is a language, not a hashtag
          return tagText(t); })).filter(Boolean).join(" · ");
        a.appendChild(when); a.appendChild(title); a.appendChild(meta);
        li.appendChild(a);
        var mrow = document.createElement("div");
        mrow.className = "actions";
        li.dataset.reid = reactRow("meetup", m.id, m.title, mrow, { cell: m.cell, link: location.origin + "/meetups/" + m.id });
        li.dataset.meetup = m.id; // its chat reads through the meetup, which holds it (93b)
        mrow.appendChild(reportButton("meetup", m.id, m.title, li));
        foldMore(mrow); // ⚑ behind ⋯, as on every card
        li.appendChild(mrow);
        list.appendChild(li);
      });
    });
  }

  // People ranking, on the device (amikumu's insight): someone who speaks
  // what you learn and learns what you speak first; then a shared language,
  // weighted by how rare it is here; then shared interests.
  function showPeople(people) {
    var me = window.KAFUMU_ME || { langs: [], tags: [], names: {} };
    var sec = noSection, list = sinks.people;
    sec.hidden = !people.length;
    if (!people.length) return;
    function split(ls) {
      var speak = {}, learn = {};
      (ls || []).forEach(function (l) { var p = l.split("/"); if (isLearner(p[1])) learn[p[0]] = true; else speak[p[0]] = true; });
      return { speak: speak, learn: learn };
    }
    var mine = split(me.langs), myTags = {};
    (me.tags || []).forEach(function (t) { myTags[t] = true; });
    var count = {};
    people.forEach(function (p) { (p.langs || []).forEach(function (l) { var c = l.split("/")[0]; count[c] = (count[c] || 0) + 1; }); });
    var name = function (c) { return c.indexOf("x:") === 0 ? c.slice(2) : (me.names || {})[c] || c; };
    people.forEach(function (p) {
      var th = split(p.langs), score = 0, why = [];
      var teach = Object.keys(th.speak).filter(function (c) { return mine.learn[c]; });
      var learnFromMe = Object.keys(th.learn).filter(function (c) { return mine.speak[c]; });
      if (teach.length && learnFromMe.length) { score += 10; why.push(tr("exchange", { a: name(teach[0]), b: name(learnFromMe[0]) })); }
      else if (teach.length) { score += 5; why.push(tr("speaks_learning", { lang: name(teach[0]) })); }
      else if (learnFromMe.length) { score += 4; why.push(tr("learns_speak", { lang: name(learnFromMe[0]) })); }
      Object.keys(th.speak).forEach(function (c) {
        if (mine.speak[c]) { score += 4 / count[c]; if (count[c] <= 3) why.push(tr("rare_shared", { lang: name(c) })); }
      });
      (p.tags || []).forEach(function (t) { if (myTags[t]) { score += 1; why.push(tagText(t)); } });
      p._score = score; p._why = why;
    });
    people.sort(function (a, b) { return b._score - a._score; });
    list.textContent = "";
    people.slice(0, 20).forEach(function (p) {
      var li = document.createElement("li");
      var head = document.createElement("strong");
      head.textContent = "@" + p.name + (p.inbox ? " ✉️" : "");
      if (p.patron) { var pw = document.createElement("span"); pw.innerHTML = '<svg class="wings"><use href="#i-wings"/></svg> '; head.prepend(pw); }
      if (p.biz) head.appendChild(document.createTextNode(" 🏢")); // a business, findable like a person
      li.appendChild(head);
      if (p._why.length) { var w = document.createElement("div"); w.className = "why"; w.textContent = p._why.slice(0, 3).join(" · "); li.appendChild(w); }
      var meta = document.createElement("div");
      meta.className = "meta";
      meta.textContent = [p.bio, p.where ? "📍 " + p.where : "", (p.langs || []).map(function (l) {
        var x = l.split("/"); return name(x[0]) + (isLearner(x[1]) ? " (" + tr("learning") + " " + (x[1] === "learning" ? "" : x[1]) + ")" : x[1] && x[1] !== "native" && x[1] !== "fluent" ? " " + x[1] : "");
      }).join(", ")].filter(Boolean).join(" · ");
      li.appendChild(meta);
      if (p.inbox && window.kafumuPair && window.kafumuOLN) li.appendChild(writeBox(p));
      var prow = document.createElement("div");
      prow.className = "actions";
      li.dataset.reid = reactRow("person", p.name, "@" + p.name + (p.bio ? ": " + p.bio : ""), prow, /^[a-z0-9_-]{3,30}$/.test(p.name || "") ? { link: location.origin + "/@" + p.name } : null);
      prow.appendChild(reportButton("person", p.name, "@" + p.name + (p.bio ? ": " + p.bio : ""), li));
      foldMore(prow); // ⚑ behind ⋯, as on every card
      li.appendChild(prow);
      list.appendChild(li);
    });
  }

  // writeBox: write to someone's public inbox, paying their price in work.
  function writeBox(p) {
    var wrap = document.createElement("div"), btn = document.createElement("button");
    btn.type = "button"; btn.className = "pill-sm";
    var s = Math.pow(2, p.inbox.bits) / hashrate();
    btn.textContent = "✉️ " + tr("inbox_write", { cost: s < 90 ? Math.max(1, Math.round(s)) + " s" : Math.round(s / 60) + " min" });
    wrap.appendChild(btn);
    btn.onclick = function () {
      btn.hidden = true;
      var f = document.createElement("form");
      f.innerHTML = '<textarea rows="2" maxlength="1000"></textarea><label class="small"><input type="checkbox" checked> ' +
        tr("inbox_share_card") + '</label><div class="actions"><button type="submit" class="pill-sm suggested"></button></div><p class="dim small"></p>';
      f.querySelector("button").textContent = tr("answer_send"); // "Send", in your language
      wrap.appendChild(f);
      f.querySelector("textarea").focus();
      f.onsubmit = function (e) {
        e.preventDefault();
        var text = f.querySelector("textarea").value.trim(), st = f.querySelector("p");
        if (!text) return;
        f.querySelector("button").disabled = true;
        var dev = window.kafumuDevice, pair = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: dev.store, origin: location.origin });
        var t0 = Date.now();
        (f.querySelector("input").checked ? dev.personas.shareCard() : Promise.resolve(null)).then(function (card) {
          st.textContent = tr("oln_working", { n: "…" });
          return pair.writeTo(p.inbox, text, card, function (tail, bits) {
            return window.kafumuOLN.mineTail(tail, bits, function (tries, ms) {
              if (ms > 0) pref("kafumu.workRate", String(Math.round(tries / ms * 10000) / 10));
              st.textContent = tr("oln_working", { n: tries });
            });
          });
        }).then(function () {
          st.textContent = tr("inbox_sent", { s: Math.round((Date.now() - t0) / 1000) });
          f.querySelector("textarea").value = "";
        }).catch(function (err) { st.textContent = tr("oln_failed") + " " + err.message; f.querySelector("button").disabled = false; });
      };
    };
    return wrap;
  }

  function showEvents(events, c) {
    eventsHere = events || [];
    var box = $("events");
    box.textContent = "";
    // ✕ hides an event's card on this device (Joop); its chip and tag stay.
    var closed = []; try { closed = JSON.parse(localStorage.getItem("kafumu.eventsClosed") || "[]"); } catch (e) {}
    var shownEv = (events || []).filter(function (e) { return closed.indexOf(e.tag) < 0; });
    box.hidden = !shownEv.length;
    if (shownEv.length) {
      var x = document.createElement("button");
      x.type = "button"; x.className = "close-x"; x.textContent = "✕"; x.setAttribute("aria-label", tr("close")); x.title = tr("close");
      x.onclick = function () {
        try { localStorage.setItem("kafumu.eventsClosed", JSON.stringify(closed.concat(shownEv.map(function (e) { return e.tag; })).slice(-50))); } catch (e2) {}
        box.hidden = true;
      };
      box.appendChild(x);
    }
    shownEv.forEach(function (e) {
      var p = document.createElement("p");
      var strong = document.createElement("strong");
      strong.textContent = e.name;
      p.appendChild(strong);
      p.appendChild(document.createTextNode(e.found
        ? " " + tr("event_found", { n: e.n })
        : e.live ? " " + tr("event_live", { name: "", tag: "#" + e.tag }).trim()
        : " " + tr("event_upcoming", { name: "", from: e.from, to: e.to, tag: "#" + e.tag }).trim()));
      box.appendChild(p);
      // Local first: say it here (an OLN message with the tag); Bluesky second.
      var row = document.createElement("p");
      row.className = "actions";
      var say = document.createElement("button");
      say.type = "button"; say.className = "pill-sm suggested";
      say.textContent = "💬 " + tr("say_with", { tag: "#" + e.tag });
      say.onclick = function () { openComposer({}); var f = $("oln-form"); f.tags.value = e.tag; updateEverywhere(); updateEstimate(); f.text.focus(); };
      var a = document.createElement("a");
      a.href = "https://bsky.app/intent/compose?text=" + encodeURIComponent("\n\n#geo" + c + " #" + e.tag);
      a.target = "_blank"; a.rel = "noopener"; a.className = "pill-sm"; a.setAttribute("role", "button");
      a.textContent = tr("also_bsky");
      row.appendChild(say); row.appendChild(a);
      box.appendChild(row);
      var ad = document.createElement("p");
      ad.className = "dim small";
      var al = document.createElement("a");
      al.href = "/business"; al.textContent = tr("biz_ad");
      ad.appendChild(al);
      box.appendChild(ad);
    });
  }

  // myLangs: the languages to favour, as 639-3 codes — from your profile, or
  // from the browser's languages when you have none. Never sent anywhere.
  var myLangs = (function () {
    var me = window.KAFUMU_ME || {}, out = {};
    (me.langs || []).forEach(function (l) { out[l.split("/")[0]] = true; });
    if (!Object.keys(out).length) (navigator.languages || []).forEach(function (l) {
      var c = (me.from1 || {})[l.slice(0, 2).toLowerCase()];
      if (c) out[c] = true;
    });
    return out;
  })();

  // langMatch: a language hashtag or the post's own language in your list.
  function langMatch(p) {
    var me = window.KAFUMU_ME || {}, tags = me.langTags || {}, from1 = me.from1 || {}, hit = "";
    (p.tags || []).forEach(function (t) {
      var lt = tags[t];
      if (lt && (lt.codes.length === 0 ? false : lt.codes.some(function (c) { return myLangs[c]; }))) hit = tagText(t);
    });
    var postLang = ((p.langs || [])[0] || "").slice(0, 2);
    return { tag: hit, lang: !!myLangs[from1[postLang]] };
  }

  // score ranks on the device: #geo posts before place-tag posts, nearer
  // rings and fresher posts first, your languages up, noisy posts last.
  function score(p, ringOf, places) {
    var ageH = (Date.now() - new Date(p.createdAt).getTime()) / 36e5;
    var lm = langMatch(p);
    var s = -ageH / 24 - (p.bot ? 5 : 0) + (lm.tag ? 2 : 0) + (lm.lang ? 0.5 : 0) + (p._match ? view.strength * 3 : 0);
    // Reliability: posts aimed at many cities at once, brand-new accounts and
    // moderation labels weigh less; real engagement a little more.
    if ((p.placeTags || 0) >= 5) s -= 8;
    if (p.since && Date.now() - new Date(p.since) < 30 * 864e5) s -= 1;
    if ((p.labels || []).length) s -= 3;
    s += Math.min(1, Math.log10(1 + (p.likes || 0) + 2 * (p.reposts || 0) + (p.replies || 0)) / 2);
    if (p.via in ringOf) return s - ringOf[p.via] * 0.5;
    var pt = places[p.via];
    // A place-tag post that also carries a #geo tag of this area is strong.
    var geoToo = (p.tags || []).some(function (t) { return t in ringOf; });
    return s - (geoToo ? 0.5 : 2) - (1 - (pt ? pt.weight : 0)) * 3;
  }

  function render(posts, ringOf, places, c) {
    var list = sinks.posts;
    list.textContent = "";
    if (!posts.length) {
      var li = document.createElement("li");
      li.className = "muted";
      li.textContent = tr("empty", { tag: "#geo" + c });
      list.appendChild(li);
      return;
    }
    posts.sort(function (a, b) { return score(b, ringOf, places) - score(a, ringOf, places); });
    // At most two posts per author, so one busy account (news feeds, flight
    // trackers on #ams) can't fill the list.
    var perAuthor = {};
    posts = posts.filter(function (p) {
      perAuthor[p.handle] = (perAuthor[p.handle] || 0) + 1;
      return perAuthor[p.handle] <= 2;
    });
    var hidden = hiddenNotes();
    posts.filter(function (p) { return hidden.indexOf(p.uri) < 0; }).slice(0, 50).forEach(function (p) {
      var li = postItem(p, ringOf, places);
      li.dataset.score = 3 + score(p, ringOf, places);
      list.appendChild(li);
    });
  }

  // postItem draws a Bluesky post as a card like a local message: who
  // (with what helps judge them: own-domain handle, account age), when,
  // engagement, where it was found, labels; then the actions. No avatar
  // images: loading them would tell Bluesky's CDN who looks at what.
  var ADULT = ["porn", "sexual", "nudity", "graphic-media", "gore"];
  function postItem(p, ringOf, places) {
    var li = document.createElement("li");
    li.className = "post" + (p.bot ? " bot" : "");
    function span(cls, text) { var e = document.createElement("span"); if (cls) e.className = cls; e.textContent = text; return e; }
    var head = document.createElement("div");
    head.className = "post-head";
    var initial = span("avatar", ((p.name || p.handle || "?").trim()[0] || "?").toUpperCase());
    head.appendChild(initial);
    var who = document.createElement("div");
    who.className = "who";
    who.appendChild(span("name", p.name || p.handle));
    var own = !/\.bsky\.social$/.test(p.handle || "");
    var handle = span("dim small", "@" + p.handle + (own ? " ✓" : ""));
    if (own) handle.title = tr("own_domain");
    who.appendChild(handle);
    head.appendChild(who);
    li.appendChild(head);

    var meta = document.createElement("div");
    meta.className = "meta";
    var bits = [ago(p.createdAt)];
    if (p.likes) bits.push("♥ " + p.likes);
    if (p.reposts) bits.push("🔁 " + p.reposts);
    if (p.replies) bits.push("💬 " + p.replies);
    if (p.since) {
      var days = (Date.now() - new Date(p.since)) / 864e5;
      bits.push(days < 30 ? "🆕 " + tr("new_account") : tr("on_bsky_since", { when: new Date(p.since).toLocaleDateString(window.KAFUMU_LOCALE, { month: "short", year: "numeric" }) }));
    }
    meta.appendChild(document.createTextNode(bits.join(" · ") + " "));
    var via = span("badge", "");
    if (p.via in ringOf) via.textContent = "#" + p.via + (ringOf[p.via] ? "" : " · " + tr("here"));
    else via.textContent = tr("from", { tag: "#" + p.via }) + (places[p.via] && places[p.via].ambiguous ? " " + tr("maybe_elsewhere") : "");
    meta.appendChild(via);
    if (p.bot) meta.appendChild(span("badge", tr("bot")));
    if ((p.placeTags || 0) >= 5) meta.appendChild(span("badge warn", tr("tags_n_cities", { n: p.placeTags })));
    var lm = langMatch(p);
    if (lm.tag) meta.appendChild(span("badge lang", lm.tag));
    (p.labels || []).forEach(function (l) { meta.appendChild(span("badge warn", "⚠ " + l)); });
    li.appendChild(meta);

    var text = document.createElement("p");
    text.className = "text";
    text.textContent = p.text;
    var row = document.createElement("div");
    row.className = "actions";
    if ((p.labels || []).some(function (l) { return ADULT.indexOf(l) >= 0; })) {
      text.hidden = true;
      var reveal = document.createElement("button");
      reveal.type = "button"; reveal.className = "pill-sm"; reveal.textContent = tr("show_anyway");
      reveal.onclick = function () { text.hidden = false; reveal.remove(); };
      row.appendChild(reveal);
    }
    li.appendChild(text);
    if (p.media && p.media.length) li.appendChild(mediaBox(p.media, p.url)); // its pictures (92c)
    var open = document.createElement("a");
    open.href = p.url; open.target = "_blank"; open.rel = "noopener";
    open.setAttribute("role", "button"); open.className = "pill-sm";
    open.textContent = "💬 " + tr("reply_on_bsky") + " ↗";
    row.appendChild(open);
    function hideIt() { var h = hiddenNotes(); h.push(p.uri); pref("kafumu.hiddenNotes", JSON.stringify(h.slice(-500))); li.remove(); }
    var hide = document.createElement("button");
    hide.type = "button"; hide.className = "pill-sm hide-btn"; hide.textContent = tr("oln_hide");
    hide.onclick = hideIt;
    row.appendChild(hide);
    // With its address, a post is reacted to like any link (81g): the first
    // reaction keeps it in OLN, and its reactions hang on that line.
    var pAbout = (p.handle ? "@" + p.handle + ": " : "") + p.text, pl = p.url && normURL(p.url);
    li.dataset.reid = pl ? reactRow("link", pl, pAbout, row, { link: pl, cell: currentCell, keep: "🦋 " + firstLine(pAbout) })
      : reactRow("post", p.uri, pAbout, row, null);
    row.appendChild(reportButton("post", p.uri, (p.handle ? "@" + p.handle + ": " : "") + p.text, li, hideIt));
    foldMore(row);
    li.appendChild(row);
    swipeAway(li, hideIt);
    return li;
  }

  // elsewhere: a tag filter that finds little here also shows that tag's
  // posts from anywhere, at the bottom.
  function elsewhere(b, c) {
    feed.elsewhere = [];
    // The tag to look for elsewhere: the filter's tag, or the language's own
    // hashtag (#tokipona for toki pona).
    var etag = view.tag;
    if (!etag && view.lang) etag = Object.keys(langTagsFor(view.lang)).filter(function (t) { return t !== "lang:" + view.lang && t !== "lang" + view.lang; })[0] || "lang" + view.lang;
    var matched = ["posts", "notes", "meetups", "people"].reduce(function (n, k) { return n + (b[k] || []).filter(function (x) { return x._match !== false; }).length; }, 0);
    var fn = $("filter-note");
    fn.hidden = !(view.tag || view.lang);
    if (view.tag || view.lang) {
      var what = view.tag ? tagText(view.tag) : "🗣 " + String(((window.KAFUMU_ME || {}).names || {})[view.lang] || view.lang).split(" (")[0];
      fn.textContent = tr(matched >= 5 ? "filter_here" : "filter_few", { what: what, n: matched, tag: "#" + etag });
    }
    if (!etag) return;
    var here = (b.posts || []).filter(function (p) { return p._match !== false; }).length;
    if (here >= 5) return;
    var seq = loadSeq, uris = {};
    (b.posts || []).forEach(function (p) { uris[p.uri] = true; });
    fetch("/tagposts?tag=" + encodeURIComponent(etag)).then(function (r) { return r.ok ? r.json() : []; }).then(function (ps) {
      if (seq !== loadSeq) return;
      var hidden = hiddenNotes();
      ps.filter(function (p) { return !uris[p.uri] && hidden.indexOf(p.uri) < 0; }).slice(0, 20).forEach(function (p, i) {
        var li = postItem(p, {}, {});
        li.dataset.score = -100 - i;
        sinks.elsewhere.appendChild(li);
        li.dataset.label = tr("elsewhere", { tag: "#" + etag });
      });
    }).catch(function () {});
  }

  // subjectsTyped: the subjects in the composer's tags field.
  function subjectsTyped() {
    var f = $("oln-form");
    return ((f && f.tags.value) || "").split(/[,\s]+/).map(function (t) { return t.trim().toLowerCase().replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, ""); })
      .filter(function (t) { return t && !/^(geo|lang|re[0-9a-f]{10}$|ask$)/.test(t); });
  }
  // The "everyone into #tag" choice shows once a subject is typed (not for replies).
  function updateEverywhere() {
    var f = $("oln-form"), box = $("oln-everywhere");
    if (!f || !box) return;
    var subj = subjectsTyped();
    box.hidden = !subj.length || !!composeMode.re;
    box.querySelector("span").textContent = "🌍 " + tr("post_everywhere", { tag: subj.map(tagText).join(" ") });
    if (box.hidden) f.everywhere.checked = false;
  }
  var ownGeneral = []; // your own general lines, shown at once while filtering
  // generalFor: lines without a place about the subject you filter on
  // (78a), from anywhere; marked 🌍. Only when filtering: they belong to a
  // subject, not to this area.
  function generalFor(b) {
    if (!view.tag) return;
    var seq = loadSeq, have = {}, hidden = hiddenNotes();
    (b.notes || []).forEach(function (n) { have[n.id] = true; });
    fetch("/api/oln/general?tags=" + encodeURIComponent(view.tag), { credentials: "omit" }).then(function (r) { return r.ok ? r.json() : []; }).then(function (ns) {
      if (seq !== loadSeq) return;
      var got = {};
      ns.forEach(function (n) { got[n.id] = true; });
      ns = ownGeneral.filter(function (n) { return !got[n.id] && (n.tags || []).indexOf(view.tag) >= 0 && new Date(n.expires) > Date.now(); }).concat(ns);
      ns.filter(function (n) { return !have[n.id] && hidden.indexOf(n.id) < 0; }).slice(0, 10).forEach(function (n, i) {
        var li = noteItem(n, {});
        var why = document.createElement("div");
        why.className = "why";
        why.textContent = "🌍 " + tr("general_for", { tag: tagText(view.tag) });
        li.insertBefore(why, li.firstChild);
        li.dataset.score = 9 - i * 0.3;
        sinks.here.appendChild(li);
      });
      scheduleDraw();
    }).catch(function () {});
  }

  // asksForMe: questions about your interests from further away (up to
  // ASK_KM), found by subject; nearest first, marked with how far.
  var ASK_KM = 200;
  function asksForMe(b, c) {
    var me = window.KAFUMU_ME || {}, tags = {};
    (me.tags || []).forEach(function (t) { var n = normTag(t); if (n) tags[n] = true; });
    (chipCfg().pinned || []).forEach(function (k) { if (k.indexOf("tag:") === 0) tags[k.slice(4)] = true; });
    var list = Object.keys(tags).slice(0, 8);
    if (!list.length) return;
    var seq = loadSeq, have = {};
    (b.notes || []).forEach(function (n) { have[n.id] = true; });
    fetch("/api/asks?tags=" + encodeURIComponent(list.join(","))).then(function (r) { return r.ok ? r.json() : []; }).then(function (ns) {
      if (seq !== loadSeq) return;
      var hidden = hiddenNotes();
      ns.map(function (n) { n._km = kmBetween(c, n.cell); return n; })
        .filter(function (n) { return !have[n.id] && hidden.indexOf(n.id) < 0 && n._km <= ASK_KM; })
        .sort(function (a, z) { return a._km - z._km; }).slice(0, 10)
        .forEach(function (n, i) {
          var li = noteItem(n, { question: true, forYou: true });
          var subj = (n.tags || []).filter(function (t) { return tags[t]; }).map(tagText).join(" ");
          var far = document.createElement("div");
          far.className = "why";
          far.textContent = "❓ " + tr("ask_far", { tags: subj, km: Math.max(1, Math.round(n._km)) });
          li.insertBefore(far, li.firstChild);
          li.dataset.score = 9.5 - i * 0.3;
          sinks.here.appendChild(li);
        });
    }).catch(function () {});
  }

  function ago(iso) {
    var s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 3600) return tr("min_ago", { n: Math.max(1, Math.round(s / 60)) });
    if (s < 86400) return tr("h_ago", { n: Math.round(s / 3600) });
    return tr("d_ago", { n: Math.round(s / 86400) });
  }

  // Location is only asked for after a tap. Once you've used it, later
  // visits locate silently (the browser remembers the permission).
  function pref(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) {}
    return null;
  }
  function locate(silent) {
    if (!navigator.geolocation) { if (!silent) setStatus(tr("no_location")); return; }
    if (!silent) setStatus(tr("locating"));
    navigator.geolocation.getCurrentPosition(function (pos) {
      pref("kafumu.autoLocate", "1");
      // Round immediately: only the 5 km cell is kept.
      var c = cell(pos.coords.latitude, pos.coords.longitude);
      closePicker();
      show(c, tr("your_cell"), true);
    }, function () {
      if (!silent) { setStatus(tr("unavailable")); openPicker(); }
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
  }

  function choose(c, how) {
    history.replaceState(null, "", viewURL(c));
    show(c, how || tr("chosen_cell"));
  }

  function drawMap(around, selected) {
    $("map-hint").hidden = false;
    window.kafumuArea.render($("area-map-box"), around, selected, function (c) {
      drawMap(around, c);
      choose(c);
    }, function (next) { drawMap(next, selected); });
  }

  // openPicker: the heading becomes the place search (91f), the name as
  // its starting text, the map of around here under it.
  function openPicker() {
    var ed = $("place-edit"), q = $("place-q");
    ed.hidden = false;
    $("change-area").classList.add("on");
    document.querySelector(".cell-tag").classList.add("editing"); // the field takes the name's place
    q.value = $("place-name").textContent.split(",")[0] || "";
    setTimeout(function () { q.focus(); q.select(); }, 0);
    var cur = $("cell-tag").textContent.replace("#geo", "");
    if (validCell(cur)) drawMap(cur, cur);
  }
  function closePicker() { $("place-edit").hidden = true; $("change-area").classList.remove("on"); document.querySelector(".cell-tag").classList.remove("editing"); $("place-results").textContent = ""; }

  var searchTimer;
  $("place-q").addEventListener("input", function () {
    var q = this.value.trim();
    clearTimeout(searchTimer);
    if (q.length < 2) { $("place-results").textContent = ""; return; }
    searchTimer = setTimeout(function () {
      fetch("/places?q=" + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (ms) {
        var ul = $("place-results");
        ul.textContent = "";
        ms.forEach(function (m) {
          var li = document.createElement("li"), b = document.createElement("button");
          b.type = "button";
          b.textContent = m.name + (m.country ? " · " + m.country : "") + (m.tag ? "  #" + m.tag : "");
          b.onclick = function () {
            ul.textContent = "";
            $("place-q").value = m.name;
            choose(m.cell, tr("chosen_place", { place: m.name }));
            closePicker(); // picked: back to the heading, with its new name
          };
          li.appendChild(b); ul.appendChild(li);
        });
      }).catch(function () {});
    }, 250);
  });
  $("locate").onclick = function () { locate(false); };
  var strengthNames = [tr("w0"), tr("w1"), tr("w2"), tr("w3")];
  $("view-strength").value = String(view.strength);
  $("view-strength-label").textContent = strengthNames[view.strength];
  $("view-strength").oninput = function () { $("view-strength-label").textContent = strengthNames[this.value]; };
  $("view-lang").value = view.lang;
  $("view-tag").value = view.tag;
  $("view-apply").onclick = function () {
    view.lang = $("view-lang").value;
    view.tag = $("view-tag").value.trim().toLowerCase().replace(/^#/, "").replace(/\s+/g, "");
    view.strength = parseInt($("view-strength").value, 10);
    if (currentCell) choose(currentCell, $("status").textContent);
    drawViews();
  };
  $("view-save").onclick = function () {
    $("view-apply").onclick();
    var place = travel.place || ((window.kafumuGeo && currentCell) ? "#geo" + currentCell : "");
    var name = prompt(tr("view_name"), [place, view.lang ? ((window.KAFUMU_ME || {}).names || {})[view.lang] : "", view.tag ? tagText(view.tag) : ""].filter(Boolean).join(" · "));
    if (!name) return;
    var vs = savedViews().filter(function (v) { return v.name !== name; });
    vs.push({ name: name.slice(0, 40), url: viewURL(currentCell) });
    pref("kafumu.views", JSON.stringify(vs.slice(-12)));
    drawViews();
  };
  $("change-area").onclick = function () { if ($("place-edit").hidden) openPicker(); else closePicker(); };
  $("place-q").addEventListener("keydown", function (e) { if (e.key === "Escape") closePicker(); });

  $("manual-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var c = parsePlace(this.where.value);
    if (!c) { setStatus(tr("bad_place")); return; }
    drawMap(c, c);
    choose(c);
  });

  // Signals from people you've connected with. Only recent contacts are
  // checked on open (one mailbox read each), to keep this cheap.
  function checkSignals() {
    var dev = window.kafumuDevice;
    if (!dev || !window.kafumuPair) return;
    var pair = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: dev.store, origin: location.origin });
    dev.store.contacts().then(function (cs) {
      var recent = cs.filter(function (c) { return c.card; }).sort(function (a, b) {
        var la = ((a.signals || [])[0] || {}).at || a.createdAt || "", lb = ((b.signals || [])[0] || {}).at || b.createdAt || "";
        return lb.localeCompare(la);
      }).slice(0, 10);
      return Promise.all(recent.map(function (c) { return pair.checkContact(c).catch(function () { return []; }); })).then(function () {
        var unread = recent.filter(function (c) { return (c.signals || []).some(function (x) { return x.unread; }); });
        var list = sinks.signals;
        list.textContent = "";
        unread.forEach(function (c) {
          var li = document.createElement("li"), a = document.createElement("a");
          a.href = "/contacts";
          a.className = "meetup-row";
          var who = document.createElement("strong");
          who.textContent = dev.nameOf(c, window.KAFUMU_T);
          var what = document.createElement("div");
          what.className = "meta";
          what.textContent = dev.signalText(c.signals[0], window.KAFUMU_T || {});
          a.appendChild(who); a.appendChild(what); li.appendChild(a); list.appendChild(li);
        });
      });
    }).catch(function () {});
  }
  checkSignals();
  // Hellos from people who used your code while the app was closed.
  (function takeInvites() {
    var dev = window.kafumuDevice;
    if (!dev || !window.kafumuPair) return;
    var pair = window.kafumuPair.create({ fetch: window.fetch.bind(window), store: dev.store, origin: location.origin,
      mine: function (t, kw, b) { return window.kafumuOLN.post(t, kw, b, function () {}); } });
    // What waited for a network (outbox) goes out now, and when it's back.
    pair.flush().catch(function () {});
    window.addEventListener("online", function () { pair.flush().catch(function () {}); });
    dev.personas.shareCard().then(function (card) { return Promise.all([pair.checkInvite(card), pair.checkInvite(card, "badge"), dev.personas.linkCard().then(function (lc) { return pair.checkInvite(lc, "named"); })]); })
      .then(function (r) { if (r[0].length + r[1].length + r[2].length) checkSignals(); }).catch(function () {});
  })();

  var given = $("here").dataset.cell, last = pref("kafumu.lastCell");
  if (given && validCell(given)) show(given, ""); // the heading says where (the old "Showing a shared cell:" said nothing more)
  else if (pref("kafumu.autoLocate") === "1") { if (last && validCell(last)) show(last, ""); locate(true); }
  else if (last && validCell(last)) show(last, "");
  else if (validCell($("here").dataset.guess || "") && $("here").dataset.guessName) {
    // First visit, no location yet: "Are you in Ede?" from the server's
    // city guess. Yes shows it; nothing is remembered until you choose.
    var g = $("here").dataset.guess, box = $("guess");
    $("guess-q").textContent = tr("guess_q", { place: $("here").dataset.guessName });
    box.hidden = false;
    $("guess-yes").onclick = function () { box.hidden = true; show(g, ""); };
    $("guess-locate").onclick = function () { box.hidden = true; pref("kafumu.autoLocate", "1"); locate(false); };
    $("guess-pick").onclick = function () { box.hidden = true; setStatus(tr("pick_first")); openPicker(); };
  }
  else { setStatus(tr("pick_first")); openPicker(); }

})();
