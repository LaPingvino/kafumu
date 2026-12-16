// Kafumu pairing: "scan to connect" without the server learning who met whom.
//
//   A shows a QR: origin/c#v1.<A's ephemeral P-256 public key>.
//   B opens it, makes its own ephemeral key, and both sides derive the same
//   pair key with ECDH + HKDF. B posts a hello (its public key in clear, its
//   card encrypted) to A's invite box; A answers with its card in B's box.
//
// Every scanner of the same QR gets its own pair key, so scanners can't read
// each other's hellos. Box ids are HMACs of the pair key; the direction is
// bound into the AES-GCM additional data. The server only ever sees random
// ids and ciphertext (VISION.md, rules 1 and 3).
(function (root) {
  "use strict";
  var enc = new TextEncoder(), dec = new TextDecoder();
  var INVITE_TTL = 60 * 60 * 1000;

  function b64(bytes) {
    var s = "";
    new Uint8Array(bytes).forEach(function (b) { s += String.fromCharCode(b); });
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function hex(bytes) {
    return Array.from(new Uint8Array(bytes)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
  }
  function concat(a, b) { var o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

  function create(opts) {
    var subtle = (opts.crypto || root.crypto).subtle, cryptoObj = opts.crypto || root.crypto;
    var fetchFn = opts.fetch, store = opts.store, base = opts.origin || "";
    // opts.mine(text, keywords, bits): the OLN miner, for chat lines waiting
    // in the outbox (pages that chat pass it).
    var olnMine = opts.mine;
    var ECDH = { name: "ECDH", namedCurve: "P-256" };

    function genKey(extractable) { return subtle.generateKey(ECDH, !!extractable, ["deriveBits"]); }
    // privOf: an invite's private key; the named link's is kept as a JWK so
    // it can travel (encrypted) to your other devices with the vault.
    function privOf(inv) { return inv.priv ? Promise.resolve(inv.priv) : subtle.importKey("jwk", inv.privJwk, ECDH, false, ["deriveBits"]); }
    function rawPub(k) { return subtle.exportKey("raw", k.publicKey).then(function (r) { return new Uint8Array(r); }); }

    // pairKey: ECDH → HKDF, salted with both public keys (A's first).
    function pairKey(priv, theirRaw, aRaw, bRaw) {
      return subtle.importKey("raw", theirRaw, ECDH, false, []).then(function (pub) {
        return subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256);
      }).then(function (shared) {
        return subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
      }).then(function (ikm) {
        return subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: concat(aRaw, bRaw), info: enc.encode("kafumu pair v1") }, ikm, 256);
      }).then(function (bits) { return new Uint8Array(bits); });
    }

    function hmacHex(keyBytes, label) {
      return subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
        .then(function (k) { return subtle.sign("HMAC", k, enc.encode(label)); }).then(hex);
    }
    // inbox of a role: 0 = the one who showed the QR, 1 = the scanner.
    function boxOf(key, role) { return hmacHex(key, "box" + role); }
    function contactID(key) { return hmacHex(key, "id").then(function (h) { return h.slice(0, 32); }); }

    function aesKey(key) {
      return subtle.importKey("raw", key, "HKDF", false, ["deriveKey"]).then(function (ikm) {
        return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode("kafumu enc v1") },
          ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      });
    }
    function seal(key, box, obj) {
      var iv = cryptoObj.getRandomValues(new Uint8Array(12));
      return aesKey(key).then(function (k) {
        return subtle.encrypt({ name: "AES-GCM", iv: iv, additionalData: enc.encode("kafumu|" + box) }, k, enc.encode(JSON.stringify(obj)));
      }).then(function (ct) { return b64(concat(iv, new Uint8Array(ct))); });
    }
    function open(key, box, data) {
      var raw = unb64(data);
      return aesKey(key).then(function (k) {
        return subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: enc.encode("kafumu|" + box) }, k, raw.slice(12));
      }).then(function (pt) { return JSON.parse(dec.decode(pt)); });
    }

    // Every write carries a small proof of work (pow.MinBits: 4 Argon2id
    // attempts, v2), bound to the body and the box/slot: a moment for a
    // person, a real cost for bots.
    var MIN_BITS = 2, WSALT = enc.encode("OLN-v2-proofwork");
    function argon(raw) {
      var hw = root.hashwasm || (typeof self !== "undefined" && self.hashwasm);
      return hw.argon2id({ password: raw, salt: WSALT, parallelism: 1, iterations: 1, memorySize: 4096, hashLength: 32, outputType: "binary" });
    }
    function zeros(h) { for (var i = 0, n = 0; i < h.length; i++, n += 8) if (h[i]) return n + Math.clz32(h[i]) - 24; return n; }
    // stamp mines at MIN_BITS here; with bits and an async miner (opts.mineTail,
    // a Web Worker) it can pay a public inbox's price.
    function stamp(body, scope, bits, mineTail) {
      return subtle.digest("SHA-256", enc.encode(body)).then(function (h) {
        var date = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
        var hb = new Uint8Array(h), s = "";
        hb.forEach(function (b) { s += String.fromCharCode(b); });
        var tail = ";" + date + ";" + btoa(s).replace(/\+/g, "-").replace(/\//g, "_") + ";#" + scope;
        if (bits && bits > MIN_BITS && mineTail) return mineTail(tail, bits).then(function (raw) { return "v2;" + raw.split(";")[1] + ";" + date; });
        var want = bits || MIN_BITS, start = Math.floor(Math.random() * 1e9);
        return (function tryN(i) {
          return argon("v2;" + (start + i) + tail).then(function (h) { return zeros(h) >= want ? "v2;" + (start + i) + ";" + date : tryN(i + 1); });
        })(0);
      });
    }

    // Box API. No cookies: the server must not link boxes to accounts.
    // quiet: don't wake the owner with a push (the weekly "alive").
    function post(box, body, quiet) {
      return stamp(body, "box" + box).then(function (work) {
        var h = { "X-Kafumu-Work": work };
        if (quiet) h["X-Kafumu-Quiet"] = "1";
        return fetchFn(base + "/api/box/" + box, { method: "POST", body: body, credentials: "omit", headers: h });
      })
        .then(function (r) { if (!r.ok) throw new Error("box post " + r.status); });
    }
    function list(box) {
      return fetchFn(base + "/api/box/" + box, { credentials: "omit", cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("box get " + r.status); return r.json(); })
        .then(function (j) { return j.messages || []; });
    }
    function ack(box, ids) {
      if (!ids.length) return Promise.resolve();
      return fetchFn(base + "/api/box/" + box + "/ack", { method: "POST", body: JSON.stringify(ids), credentials: "omit" });
    }

    function inviteBox(pubRaw, kind) {
      return subtle.digest("SHA-256", concat(enc.encode("kafumu " + (kind || "invite") + " v1|"), pubRaw)).then(hex);
    }

    // invite returns the current invite (new one if none or expired). Its
    // private key stays in the device store, so late hellos still arrive
    // after the page is closed and reopened within the hour.
    // kind "move" is a share-with-self code: same keys, its own box and URL.
    // kind "badge" is a connect code meant for printing: same box and URL as
    // a normal invite, but it lives two weeks.
    // kind "named" is the code behind kafumu.com/@name: like a badge, lives 90 days.
    var TTL = { invite: INVITE_TTL, badge: 14 * 864e5, named: 90 * 864e5, move: INVITE_TTL };
    function invite(fresh, kind) {
      kind = kind || "invite";
      var key = kind === "invite" ? "invite" : "invite:" + kind;
      return store.get(key).then(function (inv) {
        if (!fresh && inv && Date.now() - inv.createdAt < TTL[kind]) return inv;
        // Keep the code being replaced (its private key): a link shared an
        // hour or a week ago must still turn into a contact when used.
        var keepOld = inv && kind !== "move" ? store.get("invites:old").then(function (old) {
          old = (old || []).filter(function (o) { return Date.now() - o.createdAt < TTL[o.kind || "invite"] + 7 * 864e5; });
          old.push(Object.assign({}, inv, { kind: kind }));
          return store.set("invites:old", old.slice(-20));
        }) : Promise.resolve();
        return keepOld.then(function () { return genKey(kind === "named"); }).then(function (k) {
          return rawPub(k).then(function (pub) {
            return inviteBox(pub, kind === "badge" || kind === "named" ? "invite" : kind).then(function (box) {
              var inv = { priv: k.privateKey, pub: b64(pub), box: box, createdAt: Date.now() };
              if (kind !== "named") return store.set(key, inv).then(function () { return inv; });
              return subtle.exportKey("jwk", k.privateKey).then(function (jwk) {
                var keep = { privJwk: jwk, pub: inv.pub, box: box, createdAt: inv.createdAt };
                return store.set(key, keep).then(function () { return inv; });
              });
            });
          });
        });
      }).then(function (inv) {
        inv.payload = "v1." + inv.pub;
        inv.url = base + (kind === "move" ? "/m#" : "/c#") + inv.payload;
        return inv;
      });
    }

    var CHUNK = 5000; // characters of JSON per message; ciphertext stays under the 8 KB box limit

    // moveSend runs on the old device: send obj (a backup) to the new
    // device that shows the move code, in encrypted chunks.
    function moveSend(payload, obj) {
      var m = /^v1\.([A-Za-z0-9_-]{80,100})$/.exec((payload || "").trim());
      if (!m) return Promise.reject(new Error("not a Kafumu code"));
      var aRaw = unb64(m[1]), text = JSON.stringify(obj), parts = [];
      for (var i = 0; i < text.length; i += CHUNK) parts.push(text.slice(i, i + CHUNK));
      if (parts.length > 30) return Promise.reject(new Error("too big to move by code; use a backup file"));
      return genKey().then(function (k) {
        return rawPub(k).then(function (bRaw) {
          return Promise.all([pairKey(k.privateKey, aRaw, aRaw, bRaw), inviteBox(aRaw, "move")]).then(function (r) {
            var key = r[0], box = r[1], pub = b64(bRaw);
            return parts.reduce(function (p, part, i) {
              return p.then(function () {
                return seal(key, box, { t: "move", i: i, n: parts.length, part: part })
                  .then(function (ct) { return post(box, JSON.stringify({ v: 1, pub: pub, ct: ct })); });
              });
            }, Promise.resolve()).then(function () { return parts.length; });
          });
        });
      });
    }

    // moveReceive runs on the new device: returns the received object once
    // every chunk from one sender has arrived, else null.
    function moveReceive() {
      return store.get("invite:move").then(function (inv) {
        if (!inv) return null;
        var aRaw = unb64(inv.pub);
        return list(inv.box).then(function (msgs) {
          var bySender = {}, ids = {};
          return msgs.reduce(function (p, msg) {
            return p.then(function () {
              var env = JSON.parse(msg.data), bRaw = unb64(env.pub);
              return privOf(inv).then(function (pk) { return pairKey(pk, bRaw, aRaw, bRaw); }).then(function (key) { return open(key, inv.box, env.ct); })
                .then(function (body) {
                  if (body.t !== "move") return;
                  (bySender[env.pub] = bySender[env.pub] || { n: body.n, parts: {} }).parts[body.i] = body.part;
                  (ids[env.pub] = ids[env.pub] || []).push(msg.id);
                }).catch(function () {});
            });
          }, Promise.resolve()).then(function () {
            for (var pub in bySender) {
              var s = bySender[pub], got = Object.keys(s.parts).length;
              if (got < s.n) continue;
              var text = "";
              for (var i = 0; i < s.n; i++) text += s.parts[i];
              return ack(inv.box, ids[pub]).then(function () { return JSON.parse(text); });
            }
            return null;
          });
        });
      });
    }

    // ---- Outbox: what couldn't go out without a network ----
    // A post that fails because the device is offline (not because the
    // server said no) waits here and goes out on flush(): when the network
    // is back, or a page opens. Stamps and work are made again at send time
    // (they carry a time that must be within ten minutes).
    function isNetErr(e) { return !!e && (e.name === "TypeError" || /Failed to fetch|NetworkError|fetch failed|network/i.test(e.message || "")); }
    function enqueue(item) {
      return store.get("outbox").then(function (q) {
        q = (q || []).concat([Object.assign({ at: Date.now() }, item)]).slice(-200);
        return store.set("outbox", q);
      });
    }
    var flushing = null;
    function flush() {
      if (flushing) return flushing;
      flushing = store.get("outbox").then(function (q) {
        q = q || [];
        var sent = 0;
        return q.reduce(function (p, item, i) {
          return p.then(function (stop) {
            if (stop) return true;
            var go = item.kind === "oln" ? (olnMine ? olnMine(item.text, item.keywords, item.bits) : Promise.reject(new Error("no miner")))
              : post(item.box, item.body, item.quiet);
            return go.then(function () {
              sent++; item.done = true;
              if (!item.contact) return false;
              return store.contacts().then(function (cs) {
                var c = cs.filter(function (x) { return x.id === item.contact; })[0];
                if (c && c.pending) { delete c.pending; return store.putContact(c); }
              }).then(function () { return false; });
            }, function (e) {
              if (isNetErr(e) || /no miner/.test(e.message)) return true; // still offline: try again later, in order
              item.done = true; return false; // the server said no: it won't get better by waiting
            });
          });
        }, Promise.resolve(false)).then(function () {
          return store.get("outbox").then(function (now) {
            // Keep what's left, plus anything queued meanwhile.
            var left = (now || []).filter(function (x) { return !q.some(function (y) { return y.done && y.at === x.at && y.box === x.box && y.text === x.text; }); });
            return store.set("outbox", left);
          });
        }).then(function () { return sent; });
      }).then(function (n) { flushing = null; return n; }, function (e) { flushing = null; throw e; });
      return flushing;
    }
    function outboxSize() { return store.get("outbox").then(function (q) { return (q || []).length; }); }
    // postOrQueue: post now, or (offline) into the outbox.
    function postOrQueue(box, body, quiet, contact) {
      return post(box, body, quiet).then(function () { return false; }, function (e) {
        if (!isNetErr(e)) throw e;
        return enqueue({ kind: "box", box: box, body: body, quiet: !!quiet, contact: contact || "" }).then(function () { return true; });
      });
    }

    // ---- One person, one contact ----
    // myPid: a random id for "me" (synced to my own devices with the vault),
    // sent inside hello and card messages (encrypted: the server never sees
    // it), so two connections with the same person fold into one contact.
    function myPid() {
      return store.get("me").then(function (me) {
        if (me && me.pid) return me.pid;
        me = { pid: hex(cryptoObj.getRandomValues(new Uint8Array(12))), createdAt: new Date().toISOString() };
        return store.set("me", me).then(function () { return me.pid; });
      });
    }
    function uniqBy(list, key) { var seen = {}; return list.filter(function (x) { var k = key(x); if (seen[k]) return false; seen[k] = true; return true; }); }
    // fold merges c with another contact of the same person: the older one
    // stays, keeping the other's key to read from; everything else merges.
    function fold(c) {
      if (!c || !c.pid) return Promise.resolve(c);
      return store.contacts().then(function (cs) {
        var other = cs.filter(function (x) { return x.id !== c.id && x.pid === c.pid; })[0];
        if (!other) return c;
        var a = (other.createdAt || "") <= (c.createdAt || "") ? other : c, b = a === other ? c : other;
        a.altKeys = uniqBy((a.altKeys || []).concat([{ id: b.id, key: b.key, role: b.role }], b.altKeys || []), function (k) { return k.key; })
          .filter(function (k) { return k.key !== a.key; });
        a.messages = uniqBy((a.messages || []).concat(b.messages || []), function (m) { return (m.me ? "1" : "0") + m.at + "|" + m.text; })
          .sort(function (x, y) { return (x.at || "").localeCompare(y.at || ""); }).slice(-200);
        a.signals = (a.signals || []).concat(b.signals || []).sort(function (x, y) { return (y.at || "").localeCompare(x.at || ""); }).slice(0, 10);
        a.chatSeen = uniqBy((a.chatSeen || []).concat(b.chatSeen || []), String).slice(-300);
        a.unreadMsgs = (a.unreadMsgs || 0) + (b.unreadMsgs || 0);
        if ((b.lastHeard || "") > (a.lastHeard || "")) a.lastHeard = b.lastHeard;
        if ((!a.card || !a.card.name) && b.card) a.card = b.card;
        a.cardSent = a.cardSent || b.cardSent;
        a.note = a.note || b.note; a.alias = a.alias || b.alias;
        a.tags = uniqBy((a.tags || []).concat(b.tags || []), String);
        return store.putContact(a).then(function () { return store.deleteContact ? store.deleteContact(b.id) : null; }).then(function () { return a; });
      });
    }
    // keysOf: every connection to this contact (the main one, then folded ones).
    function keysOf(c) { return [{ key: c.key, role: c.role }].concat(c.altKeys || []); }

    // accept is run by the scanner: send our card to the inviter.
    function accept(payload, myCard) {
      var m = /^v1\.([A-Za-z0-9_-]{80,100})$/.exec((payload || "").trim());
      if (!m) return Promise.reject(new Error("not a Kafumu code"));
      var aRaw = unb64(m[1]);
      return genKey().then(function (k) {
        return rawPub(k).then(function (bRaw) {
          return Promise.all([pairKey(k.privateKey, aRaw, aRaw, bRaw), inviteBox(aRaw)]).then(function (r) {
            var key = r[0], ibox = r[1];
            var queued = false;
            return contactID(key).then(function (id) {
              return myPid().then(function (pid) { return seal(key, ibox, { t: "hello", card: myCard || {}, pid: pid }); }).then(function (ct) {
                return postOrQueue(ibox, JSON.stringify({ v: 1, pub: b64(bRaw), ct: ct }), false, id);
              }).then(function (q) { queued = q; return id; });
            }).then(function (id) {
              var c = { id: id, key: b64(key), role: 1, card: null, note: "", createdAt: new Date().toISOString(), cardSent: !!(myCard && myCard.name) };
              if (queued) c.pending = true; // offline: the hello waits in the outbox
              return store.putContact(c).then(function () { return c; });
            });
          });
        });
      });
    }

    // checkInvite is run by the inviter: turn hellos into contacts and answer
    // each with our card. Returns the new contacts.
    function checkInvite(myCard, kind) {
      var key = kind && kind !== "invite" ? "invite:" + kind : "invite";
      // The current code, plus (for screen codes) the ones it replaced.
      return Promise.all([store.get(key), kind && kind !== "invite" ? Promise.resolve([]) : store.get("invites:old")]).then(function (r) {
        var all = [r[0]].concat(r[1] || []).filter(Boolean);
        return all.reduce(function (p, inv) {
          return p.then(function (acc) { return checkOne(inv, inv.kind || kind).then(function (got) { return acc.concat(got); }); });
        }, Promise.resolve([]));
      });
      function checkOne(inv, kind) {
        if (!inv || Date.now() - inv.createdAt > TTL[kind || "invite"] + 7 * 864e5) return Promise.resolve([]);
        var aRaw = unb64(inv.pub);
        return list(inv.box).then(function (msgs) {
          var done = [], added = [];
          return msgs.reduce(function (p, msg) {
            return p.then(function () {
              done.push(msg.id);
              var hello = JSON.parse(msg.data), bRaw = unb64(hello.pub);
              return privOf(inv).then(function (pk) { return pairKey(pk, bRaw, aRaw, bRaw); }).then(function (key) {
                return open(key, inv.box, hello.ct).then(function (body) {
                  if (body.t !== "hello") return;
                  return contactID(key).then(function (id) {
                    return store.get("tombstones").then(function (ts) { return (ts || {})[id] ? null : id; });
                  }).then(function (id) {
                    if (!id) return; // you removed this contact: a late hello must not bring it back
                    var c = { id: id, key: b64(key), role: 0, card: body.card || {}, note: "", createdAt: new Date().toISOString(), cardSent: !!(myCard && myCard.name), pid: body.pid || undefined };
                    return boxOf(key, 1).then(function (theirs) {
                      return myPid().then(function (pid) { return seal(key, theirs, { t: "card", card: myCard || {}, pid: pid }); }).then(function (ct) { return post(theirs, ct); });
                    }).then(function () { return store.putContact(c); }).then(function () { return fold(c); }).then(function (kept) { added.push(kept); });
                  });
                });
              }).catch(function () { /* junk or not for us: drop it */ });
            });
          }, Promise.resolve()).then(function () { return ack(inv.box, done); }).then(function () { return added; });
        });
      }
    }

    // checkContact reads a contact's inbox for us; returns the messages and
    // applies card updates to the stored contact.
    function checkContact(c) {
      return keysOf(c).reduce(function (p, k) {
        return p.then(function (all) { return checkKey(c, k.key, k.role).then(function (got) { return all.concat(got); }); });
      }, Promise.resolve([])).then(function (got) {
        var pidCard = got.filter(function (b) { return (b.t === "card" || b.t === "alive") && b.pid; }).pop();
        if (pidCard && c.pid !== pidCard.pid) { c.pid = pidCard.pid; return store.putContact(c).then(function () { return fold(c); }).then(function () { return got; }); }
        return got;
      });
    }
    function checkKey(c, keyB64, role) {
      var key = unb64(keyB64);
      return boxOf(key, role).then(function (mine) {
        return list(mine).then(function (msgs) {
          var done = [], got = [];
          return msgs.reduce(function (p, msg) {
            return p.then(function () {
              done.push(msg.id);
              return open(key, mine, msg.data).then(function (body) {
                got.push(body);
                if (body.t === "card") c.card = body.card || {};
                if (body.t === "msg" && body.text) {
                  // Chat: kept in the contact (so it syncs to your devices), last 200.
                  c.messages = (c.messages || []).concat([{ me: false, text: String(body.text).slice(0, 2000), at: body.at || new Date().toISOString() }]).slice(-200);
                  c.unreadMsgs = (c.unreadMsgs || 0) + 1;
                }
                if (body.t === "signal") {
                  // Keep the last ten, newest first; "unread" until seen.
                  c.signals = [{ s: String(body.s || "").slice(0, 20), text: String(body.text || "").slice(0, 140), at: body.at || new Date().toISOString(), unread: true }]
                    .concat(c.signals || []).slice(0, 10);
                }
              })
                .catch(function () {});
            });
          }, Promise.resolve()).then(function () {
            // Anything from them (card, signal, chat, the weekly "alive")
            // means the connection still works.
            if (got.length) c.lastHeard = new Date().toISOString();
            return (got.length ? store.putContact(c) : Promise.resolve()).then(function () { return ack(mine, done); });
          }).then(function () { return got; });
        });
      });
    }

    // send delivers a message to a paired contact.
    function send(c, obj) {
      var key = unb64(c.key);
      // Cards and the weekly "alive" carry the person id: existing duplicate
      // contacts fold within a week.
      var withPid = obj && (obj.t === "card" || obj.t === "alive") ? myPid().then(function (pid) { return Object.assign({}, obj, { pid: pid }); }) : Promise.resolve(obj);
      return Promise.all([boxOf(key, 1 - c.role), withPid]).then(function (r) {
        return seal(key, r[0], r[1]).then(function (ct) { return postOrQueue(r[0], ct, obj && obj.t === "alive"); });
      });
    }

    // ---- Friends around: day-level, cell-level, compared on the device ----
    function day(d) { return (d || new Date()).toISOString().slice(0, 10); }
    function beacon(key, role, cell, dayStr) {
      return hmacHex(key, "beacon|" + role + "|" + cell + "|" + dayStr).then(function (h) { return h.slice(0, 32); });
    }
    function slotID(key, role) { return hmacHex(key, "slot" + role); }

    // checkIn records that we were in cell today and, for every contact whose
    // slot doesn't reflect that yet, rewrites our slot for them: the tokens of
    // each (cell, day) of the last week. Returns the number of slots written.
    // others (95b): contacts outside the group you share with; a slot they
    // could read is emptied, once.
    function checkIn(cell, contacts, now, others) {
      now = now || new Date();
      var cleared = clearSlots(others || []);
      var today = day(now), weekAgo = day(new Date(now.getTime() - 7 * 864e5));
      return store.get("checkins").then(function (hist) {
        hist = (hist || []).filter(function (h) { return h.day > weekAgo; });
        if (!hist.some(function (h) { return h.cell === cell && h.day === today; })) hist.push({ cell: cell, day: today });
        hist = hist.slice(-40);
        var sig = hist.map(function (h) { return h.cell + h.day; }).join(",");
        return store.set("checkins", hist).then(function () {
          var due = contacts.filter(function (c) { return c.card && c.slotSig !== sig; });
          return Promise.all(due.map(function (c) {
            var key = unb64(c.key);
            return Promise.all(hist.map(function (h) { return beacon(key, c.role, h.cell, h.day); })).then(function (toks) {
              return slotID(key, c.role).then(function (id) {
                var body = JSON.stringify(toks);
                return stamp(body, "slot" + id).then(function (work) {
                  return fetchFn(base + "/api/slot/" + id, { method: "PUT", body: body, credentials: "omit", headers: { "X-Kafumu-Work": work } });
                });
              });
            }).then(function (r) {
              if (r.ok) { c.slotSig = sig; return store.putContact(c); }
            }).catch(function () {});
          })).then(function () { return cleared.then(function () { return due.length; }); });
        });
      });
    }

    // clearSlots empties the slots these contacts read (95b/d: outside the
    // group, or paused): they stop seeing where you were. Each once.
    function clearSlots(contacts) {
      var clearing = contacts.filter(function (c) { return c.card && c.slotSig && c.slotSig !== "none"; });
      return Promise.all(clearing.map(function (c) {
        var key = unb64(c.key);
        return slotID(key, c.role).then(function (id) {
          return stamp("[]", "slot" + id).then(function (work) {
            return fetchFn(base + "/api/slot/" + id, { method: "PUT", body: "[]", credentials: "omit", headers: { "X-Kafumu-Work": work } });
          });
        }).then(function (r) { if (r.ok) { c.slotSig = "none"; return store.putContact(c); } }).catch(function () {});
      })).then(function () { return clearing.length; });
    }

    // around reports which contacts were in or next to cells during the last
    // week, most recent first: [{contact, day, near}] (near: a neighbour
    // cell rather than cells[0]). One slot read per contact.
    function around(cells, contacts, now) {
      now = now || new Date();
      var days = [];
      for (var i = 0; i < 7; i++) days.push(day(new Date(now.getTime() - i * 864e5)));
      return Promise.all(contacts.filter(function (c) { return c.card; }).map(function (c) {
        var key = unb64(c.key), theirs = 1 - c.role;
        return slotID(key, theirs).then(function (id) {
          return fetchFn(base + "/api/slot/" + id, { credentials: "omit", cache: "no-store" });
        }).then(function (r) { return r.ok ? r.json() : { tokens: [] }; }).then(function (j) {
          var have = {};
          (j.tokens || []).forEach(function (t) { have[t] = true; });
          if (!(j.tokens || []).length) return null;
          var tries = [];
          days.forEach(function (d) { cells.forEach(function (cl, ci) { tries.push({ d: d, near: ci > 0, cl: cl }); }); });
          return Promise.all(tries.map(function (t) { return beacon(key, theirs, t.cl, t.d); })).then(function (toks) {
            for (var i = 0; i < toks.length; i++) if (have[toks[i]]) return { contact: c, day: tries[i].d, near: tries[i].near, cell: tries[i].cl };
            return null;
          });
        }).catch(function () { return null; });
      })).then(function (rs) { return rs.filter(Boolean).sort(function (a, b) { return b.day.localeCompare(a.day); }); });
    }

    // ---- Public inbox: strangers who found you can write, paying your price ----
    function inbox() {
      return store.get("publicInbox").then(function (ib) {
        if (ib) return ib;
        // Exportable (kept as a JWK), so the inbox syncs to your other
        // devices (and a business's to its managers') with the vault.
        return genKey(true).then(function (k) {
          return Promise.all([rawPub(k), subtle.exportKey("jwk", k.privateKey)]).then(function (r) {
            var box = hex(cryptoObj.getRandomValues(new Uint8Array(32)));
            ib = { privJwk: r[1], pub: b64(r[0]), box: box, createdAt: Date.now() };
            return store.set("publicInbox", ib).then(function () { return ib; });
          });
        });
      });
    }

    // writeTo sends text (and, if given, a card) to someone's public inbox.
    // With a card it's also a hello: a pending contact waits for theirs.
    function writeTo(target, text, card, mineTail) {
      var aRaw = unb64(target.pub);
      return genKey().then(function (k) {
        return rawPub(k).then(function (bRaw) {
          return pairKey(k.privateKey, aRaw, aRaw, bRaw).then(function (key) {
            return seal(key, target.box, { t: "inbox", text: text, card: card || null }).then(function (ct) {
              var body = JSON.stringify({ v: 1, pub: b64(bRaw), ct: ct });
              return stamp(body, "box" + target.box, target.bits, mineTail).then(function (work) {
                return fetchFn(base + "/api/box/" + target.box, { method: "POST", body: body, credentials: "omit", headers: { "X-Kafumu-Work": work } });
              }).then(function (r) {
                if (!r.ok) throw new Error("inbox " + r.status);
                if (!card) return null;
                return contactID(key).then(function (id) {
                  var c = { id: id, key: b64(key), role: 1, card: null, note: "", createdAt: new Date().toISOString() };
                  return store.putContact(c).then(function () { return c; });
                });
              });
            });
          });
        });
      });
    }

    // readInbox decrypts new messages to our public inbox, keeps them in the
    // device store ("inboxMsgs") and acks them. Returns all kept messages.
    function readInbox() {
      return store.get("publicInbox").then(function (ib) {
        if (!ib) return [];
        var aRaw = unb64(ib.pub);
        return Promise.all([list(ib.box), store.get("inboxMsgs")]).then(function (r) {
          var msgs = r[0], kept = r[1] || [], done = [];
          return msgs.reduce(function (p, msg) {
            return p.then(function () {
              done.push(msg.id);
              var env = JSON.parse(msg.data), bRaw = unb64(env.pub);
              return privOf(ib).then(function (pk) { return pairKey(pk, bRaw, aRaw, bRaw); }).then(function (key) {
                return open(key, ib.box, env.ct).then(function (body) {
                  if (body.t !== "inbox") return;
                  kept.unshift({ id: msg.id, at: msg.at, text: String(body.text || "").slice(0, 2000), card: body.card || null, key: b64(key) });
                });
              }).catch(function () {});
            });
          }, Promise.resolve()).then(function () {
            kept = kept.slice(0, 100);
            return store.set("inboxMsgs", kept).then(function () { return ack(ib.box, done); }).then(function () { return kept; });
          });
        });
      });
    }

    // connectBack turns an inbox message with a card into a contact and
    // answers with our card, like a scanned hello.
    function connectBack(m, myCard) {
      var key = unb64(m.key);
      return contactID(key).then(function (id) {
        var c = { id: id, key: m.key, role: 0, card: m.card || {}, note: "", createdAt: new Date().toISOString() };
        return boxOf(key, 1).then(function (theirs) {
          return myPid().then(function (pid) { return seal(key, theirs, { t: "card", card: myCard || {}, pid: pid }); }).then(function (ct) { return post(theirs, ct); });
        }).then(function () { return store.putContact(c); }).then(function () { return c; });
      });
    }

    // shortLink asks for a short code for an invite payload (minimal work).
    function shortLink(payload) {
      var body = JSON.stringify({ payload: payload });
      return stamp(body, "short").then(function (work) {
        return fetchFn(base + "/api/short", { method: "POST", body: body, credentials: "omit", headers: { "X-Kafumu-Work": work } });
      }).then(function (r) { if (!r.ok) throw new Error("short " + r.status); return r.json(); })
        .then(function (j) { return { code: j.code, url: base + "/j/" + j.code }; });
    }

    // report flags a card for the moderators, paying minimal work, no account.
    function report(obj) {
      var body = JSON.stringify(obj);
      return stamp(body, "report").then(function (work) {
        return fetchFn(base + "/api/report", { method: "POST", body: body, credentials: "omit", headers: { "X-Kafumu-Work": work } });
      }).then(function (r) { if (!r.ok) throw new Error("report " + r.status); });
    }

    // namedLink registers (or renews) this device's long-lived code as your
    // kafumu.com/@name link. Signed-in, named accounts only.
    function namedLink() {
      return invite(false, "named").then(function (inv) {
        return fetchFn(base + "/api/handle", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ payload: inv.payload }) });
      }).then(function (r) { if (!r.ok) throw new Error("handle " + r.status); return r.json(); })
        .then(function (j) {
          return store.get("handle").then(function (old) {
            var h = { url: j.url, at: Date.now(), persona: old && !old.off ? old.persona : undefined };
            return store.set("handle", h).then(function () { return j.url; });
          });
        });
    }

    // ---- Chat over encrypted OLN ----
    // A chat line to role r is a private OLN message under #p<hmac(pair key,
    // "chat"+r)>, its text sealed with the pair key. mine(text, keywords,
    // bits) is the OLN miner (passed in; it runs in a worker).
    function chatTag(key, role) { return hmacHex(key, "chat" + role).then(function (h) { return "p" + h.slice(0, 32); }); }
    function sendChat(c, text, mine) {
      var key = unb64(c.key), at = new Date().toISOString();
      return Promise.all([chatTag(key, 1 - c.role), seal(key, "chat", { text: Array.from(String(text)).slice(0, 500).join(""), at: at })]).then(function (r) {
        return mine(r[1], "#p:" + r[0].slice(1), 4).catch(function (e) { // oln.BaseBits (v2): about a second
          if (!isNetErr(e)) throw e;
          return enqueue({ kind: "oln", text: r[1], keywords: "#p:" + r[0].slice(1), bits: 4 }); // offline: waits in the outbox
        });
      }).then(function () { return at; });
    }
    // readChat folds new lines from them into c.messages; returns how many.
    function readChat(c) {
      return keysOf(c).reduce(function (p, k) {
        return p.then(function (n) { return readChatKey(c, k.key, k.role).then(function (m) { return n + m; }); });
      }, Promise.resolve(0));
    }
    function readChatKey(c, keyB64, role) {
      var key = unb64(keyB64);
      return chatTag(key, role).then(function (tag) {
        return fetchFn(base + "/api/oln/pair/" + tag, { credentials: "omit" }).then(function (r) { return r.ok ? r.json() : []; });
      }).then(function (ms) {
        var seen = {};
        (c.chatSeen || []).forEach(function (id) { seen[id] = true; });
        var fresh = ms.filter(function (m) { return !seen[m.id]; });
        return fresh.reduce(function (p, m) {
          return p.then(function (n) {
            c.chatSeen = (c.chatSeen || []).concat([m.id]).slice(-300);
            return open(key, "chat", m.text).then(function (body) {
              c.messages = (c.messages || []).concat([{ me: false, text: String(body.text || "").slice(0, 2000), at: body.at || m.at }]).slice(-200);
              c.unreadMsgs = (c.unreadMsgs || 0) + 1;
              c.lastHeard = new Date().toISOString();
              return n + 1;
            }, function () { return n; }); // not for us, or tampered
          });
        }, Promise.resolve(0)).then(function (n) { return (fresh.length ? saveThing(c) : Promise.resolve()).then(function () { return n; }); });
      });
    }

    // ---- Private answers to anonymous posts (LOOP-STATE 69) ----
    // Posting, the device makes a reply key for that post; its public half
    // rides along as two keywords (#rka/#rkb: the compressed P-256 point in
    // hex, split to fit keyword limits). Anyone can answer: a one-off key,
    // a pair key as between contacts, the first line on a tag derived from
    // the reply key (its one-off public key in front), and from then on the
    // ordinary private chat on that pair key. The server sees ciphertext;
    // neither side learns who the other is unless they choose to.
    var P256 = BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
    var P256B = BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");
    function modpow(b, e, m) { var r = BigInt(1); b %= m; while (e > 0) { if (e & BigInt(1)) r = r * b % m; b = b * b % m; e >>= BigInt(1); } return r; }
    function bigOf(bytes) { return BigInt("0x" + hex(bytes)); }
    function bytesOf(n) { var h = n.toString(16).padStart(64, "0"), o = new Uint8Array(32); for (var i = 0; i < 32; i++) o[i] = parseInt(h.substr(i * 2, 2), 16); return o; }
    function compress(raw) { var o = new Uint8Array(33); o[0] = 2 + (raw[64] & 1); o.set(raw.slice(1, 33), 1); return o; }
    function decompress(c) {
      var x = bigOf(c.slice(1)), rhs = ((x * x % P256 - BigInt(3)) * x + P256B) % P256;
      if (rhs < 0) rhs += P256;
      var y = modpow(rhs, (P256 + BigInt(1)) / BigInt(4), P256);
      if (Number(y & BigInt(1)) !== (c[0] & 1)) y = P256 - y;
      var o = new Uint8Array(65); o[0] = 4; o.set(c.slice(1), 1); o.set(bytesOf(y), 33);
      return o;
    }
    function unhex(h) { var o = new Uint8Array(h.length / 2); for (var i = 0; i < o.length; i++) o[i] = parseInt(h.substr(i * 2, 2), 16); return o; }
    function answerTag(rkRaw) {
      return subtle.digest("SHA-256", concat(enc.encode("kafumu answer v1|"), rkRaw)).then(function (h) { return "p" + hex(new Uint8Array(h)).slice(0, 32); });
    }
    // replyKey makes a post's reply key; returns the keywords to add. The
    // key is kept (with the post's text, to show answers next to it) until
    // the post's life is over plus a week.
    function replyKey(text, lifeMs) {
      return genKey(true).then(function (k) {
        return Promise.all([rawPub(k), subtle.exportKey("jwk", k.privateKey)]).then(function (r) {
          var h = hex(compress(r[0]));
          return answerTag(r[0]).then(function (tag) {
            return store.get("replyKeys").then(function (ks) {
              var until = Date.now() + (lifeMs || 864e5) + 7 * 864e5;
              ks = (ks || []).filter(function (x) { return x.until > Date.now(); })
                .concat([{ tag: tag, pub: h, privJwk: r[1], text: String(text || "").slice(0, 140), until: until }]).slice(-100);
              return store.set("replyKeys", ks).then(function () { return "#rka:" + h.slice(0, 33) + " #rkb:" + h.slice(33); });
            });
          });
        });
      });
    }
    // replyKeyOf: a post's reply key from its tags, or null.
    function replyKeyOf(tags) {
      var a = (tags || []).filter(function (t) { return /^rka:?[0-9a-f]{33}$/.test(t); })[0], b = (tags || []).filter(function (t) { return /^rkb:?[0-9a-f]{33}$/.test(t); })[0];
      return a && b ? a.replace(/^rka:?/, "") + b.replace(/^rkb:?/, "") : null;
    }
    function threads() { return store.get("answers").then(function (t) { return t || []; }); }
    function putThread(c) {
      return threads().then(function (ts) {
        ts = ts.filter(function (x) { return x.id !== c.id; }).concat([c]);
        return store.set("answers", ts.slice(-200));
      });
    }
    function saveThing(c) { return c.answer ? putThread(c) : store.putContact(c); }
    // answer sends a private answer to a post (note: {id, text, tags}).
    function answer(note, text, mine) {
      var h = replyKeyOf(note.tags);
      if (!h) return Promise.reject(new Error("this post takes no private answers"));
      var rkRaw = decompress(unhex(h)), at = new Date().toISOString(), body = Array.from(String(text)).slice(0, 500).join("");
      return genKey().then(function (k) {
        return rawPub(k).then(function (ephRaw) {
          return pairKey(k.privateKey, rkRaw, rkRaw, ephRaw).then(function (key) {
            return Promise.all([answerTag(rkRaw), seal(key, "answer", { text: body, at: at }), contactID(key)]).then(function (r) {
              return mine(b64(ephRaw) + "." + r[1], "#p:" + r[0].slice(1), 4).then(function () {
                var c = { answer: true, id: r[2], key: b64(key), role: 1, post: { id: note.id, text: String(note.text || "").slice(0, 140) },
                  messages: [{ me: true, text: body, at: at }], createdAt: at };
                return putThread(c).then(function () { return c; });
              });
            });
          });
        });
      });
    }
    // readAnswers takes in new answers to your posts and new lines in every
    // answer thread (yours and theirs); returns how many are new.
    function readAnswers() {
      return Promise.all([store.get("replyKeys"), threads()]).then(function (r) {
        var keys = (r[0] || []).filter(function (x) { return x.until > Date.now(); }), known = {}, fresh = 0;
        r[1].forEach(function (t) { known[t.id] = t; });
        return keys.reduce(function (p, rk) {
          return p.then(function () {
            return fetchFn(base + "/api/oln/pair/" + rk.tag, { credentials: "omit" }).then(function (res) { return res.ok ? res.json() : []; }).then(function (ms) {
              return ms.reduce(function (q, m) {
                return q.then(function () {
                  var dot = m.text.indexOf("."), ephRaw = unb64(m.text.slice(0, dot));
                  return subtle.importKey("jwk", rk.privJwk, ECDH, false, ["deriveBits"]).then(function (priv) {
                    var rkRaw = decompress(unhex(rk.pub));
                    return pairKey(priv, ephRaw, rkRaw, ephRaw);
                  }).then(function (key) {
                    return contactID(key).then(function (id) {
                      if (known[id]) return;
                      return open(key, "answer", m.text.slice(dot + 1)).then(function (body) {
                        var c = { answer: true, id: id, key: b64(key), role: 0, post: { text: rk.text },
                          messages: [{ me: false, text: String(body.text || "").slice(0, 2000), at: body.at || m.at }], unreadMsgs: 1, createdAt: m.at };
                        known[id] = c; fresh++;
                        return putThread(c);
                      });
                    });
                  }).catch(function () { /* junk on the tag: not for us */ });
                });
              }, Promise.resolve());
            });
          });
        }, Promise.resolve()).then(function () {
          return threads().then(function (ts) {
            return ts.reduce(function (p, t) { return p.then(function () { return readChat(t).then(function (n) { fresh += n; }); }); }, Promise.resolve());
          });
        }).then(function () { return fresh; });
      });
    }

    // ---- Push: what wakes this phone ----
    // watched: our own inboxes (one per contact, plus invite codes and the
    // public inbox) and the private tags where chat lines and answers to
    // our posts arrive (77f). All random ids: the server learns endpoint ↔
    // ids, never who or what.
    // labelled: every box and tag this device watches, each with what its
    // notification should say and open (83d). The words are composed here,
    // in your language, from what only this device knows (names, your post);
    // the server's push only says which box woke up.
    function labelled() {
      var T = (typeof window !== "undefined" && window.KAFUMU_T) || {};
      function tr(k, d, v) { var x = T[k] || d; for (var n in v || {}) x = x.split("{" + n + "}").join(v[n]); return x; }
      function short(x) { x = String(x || "").replace(/\s+/g, " ").trim(); return x.length > 60 ? x.slice(0, 59) + "…" : x; }
      return Promise.all([store.contacts(), store.get("invite"), store.get("invite:badge"), store.get("publicInbox"), store.get("replyKeys"), threads(), store.get("groupKeys"), store.get("groupNames")]).then(function (r) {
        var out = [];
        function add(p, body, url, silent) { out.push(Promise.resolve(p).then(function (id) { return id ? { id: id, body: body, url: url, silent: !!silent } : null; })); }
        r[0].forEach(function (c) {
          var name = (c.alias || "").trim() || (c.card && c.card.name) || tr("inbox_anonymous", "Someone");
          add(boxOf(unb64(c.key), c.role), tr("push_signal", "☕ {name} sent you something", { name: name }), "/contacts#c-" + encodeURIComponent(c.id));
          keysOf(c).forEach(function (k) { add(chatTag(unb64(k.key), k.role), tr("push_chat", "💬 A message from {name}", { name: name }), "/chat?k=c:" + encodeURIComponent(c.id)); });
        });
        [r[1], r[2]].forEach(function (x) { if (x && x.box) add(x.box, tr("push_invite", "🤝 Someone used your code"), "/contacts"); });
        if (r[3] && r[3].box) add(r[3].box, tr("push_inbox", "📥 A message in your public inbox"), "/contacts#inbox-section");
        var now = Date.now();
        (r[4] || []).filter(function (k) { return k.until > now; }).forEach(function (k) {
          add(k.tag, tr("push_answer", "🔒 A private answer to “{post}”", { post: short(k.text) }), "/activity#answers");
        });
        r[5].forEach(function (t) {
          keysOf(t).forEach(function (k) {
            add(chatTag(unb64(k.key), k.role), tr("push_answer", "🔒 A private answer to “{post}”", { post: short(t.post && t.post.text) }), "/chat?k=a:" + encodeURIComponent(t.id));
          });
        });
        // Group boards (97e2): a new post wakes you like a chat line.
        var gk = r[6] || {}, gn = r[7] || {};
        Object.keys(gk).forEach(function (g) {
          add(hmacHex(unb64(gk[g]), "board").then(function (h) { return "p" + h.slice(0, 32); }),
            tr("push_board", "📋 New on the board of {group}", { group: gn[g] || g }), "/chat?k=b:" + encodeURIComponent(g));
          var me = typeof document !== "undefined" && document.body && document.body.dataset.me;
          if (me) add(hmacHex(unb64(gk[g]), "swap:" + me).then(function (h) { return "p" + h.slice(0, 32); }),
            tr("push_swap", "🤝 Someone in {group} would like to swap cards", { group: gn[g] || g }), "/chat?k=b:" + encodeURIComponent(g));
        });
        // Public rooms (tickets #45/#47): only when away notifications
        // are on, and only as configured on this device
        // (kafumu.notifyConfig): delivery mode (title-only registers
        // no room watches at all, silent labels them silent),
        // per-room off switches, and #everywhere only when explicitly
        // opted in — the firehose must not buzz by default. Rooms are
        // hashed the way the server hashes them (oln.RoomWatchID);
        // the label (room name + where to open) stays here.
        try {
          if (typeof localStorage !== "undefined" && localStorage.getItem("kafumu.notifyAway") === "1") {
            var cfg = {};
            try { cfg = JSON.parse(localStorage.getItem("kafumu.notifyConfig") || "{}") || {}; } catch (e2) {}
            if (cfg.mode !== "title") {
              var rooms = [], seenRoom = {}, muted = cfg.rooms || {};
              function addRoom(ch) {
                if (ch == null) return;
                if (ch === "") { var c = localStorage.getItem("kafumu.lastCell") || ""; if (/^[0-9a-z]{6}$/.test(c)) ch = "geo:" + c; else return; }
                if (ch === "everywhere" ? !cfg.everywhere : muted[ch] === false) return;
                if (seenRoom[ch]) return; seenRoom[ch] = 1; rooms.push(ch);
              }
              addRoom(localStorage.getItem("kafumu.bannerChannel") || "");
              JSON.parse(localStorage.getItem("kafumu.sideChats") || "[]").forEach(function (x) { if (x && Date.now() - x.at < 86400000) addRoom(x.ch); });
              if (cfg.everywhere) addRoom("everywhere");
              rooms.slice(0, 8).forEach(function (ch) {
                var name = ch === "everywhere" ? "#everywhere" : ch.indexOf("geo:") === 0 ? "#geo" + ch.slice(4) : ch.indexOf("re:") === 0 ? "💬" : ch;
                var url = ch === "everywhere" ? "/room/everywhere" : ch.charAt(0) === "#" ? "/room/" + ch.slice(1) : ch.indexOf("geo:") === 0 ? "/room/geo" + ch.slice(4) : "/#chat";
                add(subtle.digest("SHA-256", enc.encode("kafumu room v1|" + ch)).then(function (h) { return "r" + hex(new Uint8Array(h)).slice(0, 32); }),
                  tr("push_room", "💬 New line in {chan}", { chan: name }), url, cfg.mode === "silent");
              });
            }
          }
        } catch (e) {}
        return Promise.all(out).then(function (ls) { return ls.filter(Boolean).slice(0, 300); });
      });
    }
    function watched() { return labelled().then(function (ls) { return ls.map(function (l) { return l.id; }); }); }
    // saveLabels keeps box → {body, url} where the service worker reads it:
    // the main device database's "kv" store, key "pushLabels".
    function saveLabels(ls) {
      if (typeof indexedDB === "undefined") return Promise.resolve();
      return new Promise(function (resolve) {
        var req = indexedDB.open("kafumu");
    req.onupgradeneeded = function () { req.transaction.abort(); }; // never create it here: device.js owns its shape
        req.onerror = function () { resolve(); };
        req.onsuccess = function () {
          var d = req.result;
          if (!d.objectStoreNames.contains("kv")) { d.close(); resolve(); return; }
          var tx = d.transaction("kv", "readwrite"), kv = tx.objectStore("kv"), get = kv.get("pushLabels");
          get.onsuccess = function () {
            var m = get.result || {}, now = Date.now();
            ls.forEach(function (l) { m[l.id] = { body: l.body, url: l.url, silent: !!l.silent, at: now }; });
            Object.keys(m).forEach(function (k) { if (now - (m[k].at || 0) > 60 * 864e5) delete m[k]; }); // forget after two months unseen
            kv.put(m, "pushLabels");
          };
          tx.oncomplete = tx.onerror = function () { d.close(); resolve(); };
        };
      });
    }
    function b64ToBytes(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); }
    // pushSubscribe: (re)register what this device watches; ask=true may
    // prompt for a new subscription, false only refreshes an existing one.
    function pushSubscribe(ask) {
      if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) return Promise.reject(new Error("unsupported"));
      return navigator.serviceWorker.ready.then(function (reg) {
        return reg.pushManager.getSubscription().then(function (sub) {
          if (sub) return sub;
          if (!ask) return null;
          return fetchFn(base + "/api/push/key").then(function (r) { return r.json(); }).then(function (k) {
            return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(k.publicKey) });
          });
        });
      }).then(function (sub) {
        if (!sub) return false;
        return labelled().then(function (ls) {
          return saveLabels(ls).then(function () {
            return fetchFn(base + "/api/push/subscribe", { method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ subscription: sub.toJSON(), boxes: ls.map(function (l) { return l.id; }), lang: document.documentElement.lang }) });
          });
        }).then(function () { return true; });
      });
    }
    return { pushSubscribe: pushSubscribe, watched: watched, labelled: labelled, replyKey: replyKey, replyKeyOf: replyKeyOf, answer: answer, readAnswers: readAnswers, threads: threads, putThread: putThread,
      flush: flush, clearSlots: clearSlots, outboxSize: outboxSize, sendChat: sendChat, readChat: readChat, report: report, namedLink: namedLink, shortLink: shortLink, inbox: inbox, writeTo: writeTo, readInbox: readInbox, connectBack: connectBack, checkIn: checkIn, around: around, invite: invite, accept: accept, moveSend: moveSend, moveReceive: moveReceive, checkInvite: checkInvite, checkContact: checkContact, send: send,
      _open: open, _boxOf: boxOf, _inviteBox: inviteBox, _unb64: unb64 };
  }

  root.kafumuPair = { create: create };
})(typeof window !== "undefined" ? window : globalThis);
