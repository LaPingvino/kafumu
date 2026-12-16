// Local messages in Joop's Open Location Network format: no account,
// paid for with proof of work, mined in a Web Worker.
(function (root) {
  "use strict";
  function b64url(text) {
    var bytes = new TextEncoder().encode(text), s = "";
    bytes.forEach(function (b) { s += String.fromCharCode(b); });
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_"); // padded, like Go's URLEncoding
  }
  // Versioned like every asset, or a cached old worker answers new requests.
  // (read at use: the version is set at the end of the page)
  function workerURL() { return "/static/olnworker.js?v=" + encodeURIComponent(root.KAFUMU_V || ""); }
  function utcStamp(d) { return d.toISOString().replace(/[-:T]/g, "").slice(0, 14); }

  // mine resolves with the raw message; onProgress(tries, ms) while working.
  function mine(text, keywords, bits, onProgress) {
    return new Promise(function (resolve, reject) {
      var w = new Worker(workerURL());
      w.onmessage = function (e) {
        if (e.data.done) { w.terminate(); resolve(e.data); } else if (onProgress) onProgress(e.data.tries, e.data.ms);
      };
      w.onerror = function (e) { w.terminate(); reject(e); };
      w.postMessage({ date: utcStamp(new Date()), b64: b64url(text), keywords: keywords, bits: bits });
    });
  }

  // post mines at `bits` and sends; when the area got busier meanwhile
  // (402), it mines again with one more bit, up to twice.
  // asMe: post under your name (signed in, named); otherwise anonymous,
  // without cookies.
  // deviceID: this browser's push subscription id (hex SHA-256 of its
  // endpoint, as the server's push.DeviceID), "" without one. Sent with a
  // post so the line does not wake the device that said it; the server
  // only compares it, it keeps nothing.
  function deviceID() {
    try {
      if (!navigator.serviceWorker || !crypto.subtle) return Promise.resolve("");
      return navigator.serviceWorker.getRegistration().then(function (reg) {
        return reg && reg.pushManager ? reg.pushManager.getSubscription() : null;
      }).then(function (sub) {
        if (!sub) return "";
        return crypto.subtle.digest("SHA-256", new TextEncoder().encode(sub.endpoint)).then(function (h) {
          return Array.prototype.map.call(new Uint8Array(h), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
        });
      }).catch(function () { return ""; });
    } catch (e) { return Promise.resolve(""); }
  }

  function post(text, keywords, bits, onProgress, tries, asMe) {
    tries = tries || 0;
    return Promise.all([mine(text, keywords, bits, onProgress), deviceID()]).then(function (got) {
      var m = got[0], headers = asMe ? { "X-Kafumu-As": "1" } : {};
      if (got[1]) headers["X-Kafumu-Device"] = got[1];
      var opts = asMe ? { method: "POST", body: m.raw, credentials: "same-origin", headers: headers } : { method: "POST", body: m.raw, credentials: "omit", headers: headers };
      return fetch("/api/oln", opts).then(function (r) {
        // 402: mine again at what the node asks (busier area, or a repeat).
        if (r.status === 402 && tries < 2) return r.json().then(function (j) { return post(text, keywords, Math.max(bits + 1, j.need || 0), onProgress, tries + 1, asMe); });
        return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; });
      });
    });
  }

  // mineTail mines any "<nonce><tail>" in the worker (for priced inboxes).
  function mineTail(tail, bits, onProgress) {
    return new Promise(function (resolve, reject) {
      var w = new Worker(workerURL());
      w.onmessage = function (e) { if (e.data.done) { w.terminate(); resolve(e.data.raw); } else if (onProgress) onProgress(e.data.tries, e.data.ms); };
      w.onerror = function (e) { w.terminate(); reject(e); };
      w.postMessage({ tail: tail, bits: bits });
    });
  }

  root.kafumuOLN = { mineTail: mineTail, mine: mine, post: post, b64url: b64url, utcStamp: utcStamp };
})(window);
