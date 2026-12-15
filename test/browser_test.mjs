// Two-browser test of the connect pages: A shows a code, B opens it, both
// end up connected. Drives headless Chromium over the DevTools protocol (no
// dependencies). Needs a running server and chromium on PATH:
//   PORT=18082 ./kafumu & node test/browser_test.mjs http://localhost:18082
import { browser, sleep } from "./cdp.mjs";

const base = process.argv[2] || "http://localhost:18082";
const fill = (form, values) => `(() => { const f = document.getElementById(${JSON.stringify(form)});
  ${Object.entries(values).map(([k, v]) => `f.elements[${JSON.stringify(k)}].value = ${JSON.stringify(v)};`).join("")}
  f.requestSubmit(); return true; })()`;

// Unique per run: production keeps earlier runs' messages for a while.
const RUN = Date.now().toString(36);
const A = await browser(9333), B = await browser(9334);
try {
  // Area picker: no location prompt on load; search, map, tap a block.
  await A.goto(base + "/around");
  await A.waitFor("!document.getElementById('place-edit').hidden", "the place search shown on first visit");
  await A.evaluate("(() => { const q = document.getElementById('place-q'); q.value = 'Barreiro'; q.dispatchEvent(new Event('input')); return true; })()");
  await A.waitFor("document.querySelectorAll('#place-results button').length > 0", "search results");
  await A.evaluate("document.querySelector('#place-results button').click()");
  // Picked: the heading names it; ✎ opens the search again, with the map (91f).
  await A.waitFor("document.getElementById('place-edit').hidden && /Barreiro/.test(document.getElementById('place-name').textContent)", "the heading names the place");
  await A.evaluate("document.getElementById('change-area').click(); true");
  await A.waitFor("!document.getElementById('place-edit').hidden && document.querySelectorAll('.area-map .cell').length === 49", "7×7 cell grid");
  // Pan east with the arrow: the grid moves, so its first block changes.
  const firstBefore = await A.evaluate("document.querySelector('.area-map .cell').title");
  await A.evaluate("[...document.querySelectorAll('.area-map .pan')].find(b => b.textContent === '→').click()");
  await A.waitFor(`document.querySelector('.area-map .cell').title !== ${JSON.stringify(firstBefore)}`, "map panned");
  const before = await A.evaluate("document.getElementById('cell-tag').textContent");
  await A.evaluate("document.querySelectorAll('.area-map .cell')[10].click()");
  await A.waitFor(`document.getElementById('cell-tag').textContent !== ${JSON.stringify(before)}`, "tapped block becomes the area");

  await A.goto(base + "/connect");
  await A.waitFor("!document.getElementById('name-form').hidden", "A's name form");
  await A.evaluate(fill("name-form", { name: "Ana", about: "open source" }));
  await A.waitFor("!!document.querySelector('#qr svg')", "A's QR code");
  // Untick "about" for this share: B must not receive it.
  await A.waitFor("document.querySelectorAll('#share-picker .chip').length > 0", "A's share picker");
  await A.evaluate("[...document.querySelectorAll('#share-picker .chip')].find(b => b.textContent.includes('open source')).click()");
  await A.waitFor("[...document.querySelectorAll('#share-picker .chip')].some(b => b.getAttribute('aria-pressed') === 'false')", "about unticked");
  // The QR is the short code by default (an hour); ∞ shows the long link.
  await A.waitFor("document.getElementById('short-code').textContent.includes('/j/') && document.getElementById('invite-link').value.includes('/j/')", "short code by default");
  await A.evaluate("document.querySelector('#qr-mode .chip[data-mode=long]').click(); true");
  await A.waitFor("/\\/c#v1\\./.test(document.getElementById('invite-link').value)", "∞: the long link");
  const url = await A.evaluate("document.getElementById('invite-link').value");
  await A.evaluate("document.querySelector('#qr-mode .chip[data-mode=short]').click(); true");

  // B follows the short code instead of the long link.
  await A.waitFor("document.getElementById('short-code').textContent.includes('/j/')", "short code");
  const short = await A.evaluate("document.getElementById('short-code').textContent");
  await B.goto(base + "/j/" + short.split("/j/")[1]);
  await B.waitFor("location.hash === '#' + " + JSON.stringify(url.split("#")[1]), "short code leads to the connect link");
  await B.waitFor("!document.getElementById('name-form').hidden", "B's name form");
  await B.evaluate(fill("name-form", { name: "Bea" }));
  await B.waitFor("!document.getElementById('accept-area').hidden", "B's connect button");
  await B.evaluate("document.getElementById('do-connect').click()");
  await B.waitFor("document.getElementById('accept-status').textContent.includes('Ana')", "B connected with Ana");
  await A.waitFor("document.getElementById('new-contacts').textContent.includes('Bea')", "A sees Bea");
  if (await B.evaluate("location.hash") !== "") throw new Error("code left in B's URL");
  await A.goto(base + "/contacts");
  await A.waitFor("document.getElementById('contacts').textContent.includes('Bea')", "Bea on A's contacts page");
  await B.goto(base + "/contacts");
  await B.waitFor("document.getElementById('contacts').textContent.includes('Ana')", "Ana on B's contacts page");
  if (await B.evaluate("document.getElementById('contacts').textContent.includes('open source')")) throw new Error("unticked field was shared");
  // Signals: B taps "Coffee?", A sees it in Around.
  await B.waitFor("!!document.querySelector('.signals button')", "B's signal buttons");
  await B.evaluate("document.querySelector('.signals button').click()");
  await B.waitFor("document.querySelector('.signals button').textContent.startsWith('✓')", "signal sent");
  await A.goto(base + "/?cell=6fg222");
  await A.waitFor("document.getElementById('feed').textContent.includes('Bea')", "B's signal in A's Around");
  // Chat: B writes to Ana; A opens the chat with Bea and reads it.
  // Chats live in the mailbox (85d): the contact card's 💬 links there.
  await B.goto(base + "/contacts");
  await B.waitFor("[...document.querySelectorAll('#contacts li a')].some(b => b.textContent.includes('Chat') && b.getAttribute('href').startsWith('/chat?k=c:'))", "B's chat link");
  await B.evaluate("location.href = [...[...document.querySelectorAll('#contacts li')].find(l => l.textContent.includes('Ana')).querySelectorAll('a')].find(b => b.textContent.includes('Chat')).href; true");
  // Chat windows live in a dock on every page (88a); pick one by who it's with.
  const win = (who) => "[...document.querySelectorAll('.chat-window')].find(w => !w.hidden && w.getAttribute('aria-label').includes('" + who + "'))"; // docked, or a phone's chat page
  const openWin = win("Ana");
  await B.waitFor("!!(" + openWin + ")?.querySelector('.chat-form')", "B's chat with Ana open in the mailbox");
  await B.evaluate("(() => { const f = " + openWin + ".querySelector('.chat-form'); f.querySelector('input').value = 'hallo " + RUN + "'; f.requestSubmit(); return true; })()");
  await B.waitFor("[...document.querySelectorAll('.bubble.me')].some(b => b.textContent === 'hallo " + RUN + "')", "B's message in the thread");
  await A.goto(base + "/contacts");
  await A.waitFor("[...document.querySelectorAll('#contacts li a')].some(b => b.textContent.includes('Chat (1)'))", "A sees an unread chat", 15000);
  // Contacts says what this device holds and where (never a silent empty list).
  await A.waitFor("/On this device: [1-9]\\d* contacts · localhost/.test(document.getElementById('store-info').textContent) && document.getElementById('storage-error').hidden", "what this device holds");
  // A saved "quiet" view with nobody quiet: the tools stay, never "nobody yet" (Joop's Chromebook).
  await A.evaluate("localStorage.setItem('kafumu.contactSort', 'quiet'); true");
  await A.goto(base + "/contacts");
  // An old saved "quiet" counts as everyone; choosing it shows the quiet ones (none here), with the menu.
  await A.waitFor("document.querySelectorAll('#contacts li.contact').length > 0 && document.getElementById('contacts-sort').value === 'new'", "a saved quiet view shows everyone");
  await A.evaluate("(() => { const s = document.getElementById('contacts-sort'); s.value = 'quiet'; s.dispatchEvent(new Event('change')); return true; })()");
  await A.waitFor("!document.getElementById('contacts-tools').hidden && document.getElementById('contacts-empty').hidden && !document.getElementById('quiet-tools').hidden && document.querySelectorAll('#contacts li.contact').length === 0", "an empty view, not an empty list");
  await A.goto(base + "/contacts");
  await A.waitFor("document.querySelectorAll('#contacts li.contact').length > 0", "not remembered: everyone again");
  // Contacts has its own tour (87b): 👀 Show me on its bar.
  await A.evaluate("localStorage.removeItem('kafumu.helpSeen.contacts'); true");
  await A.goto(base + "/contacts");
  await A.waitFor("!!document.getElementById('tour-start') && !document.getElementById('intro').hidden", "Contacts' bar with 👀 Show me");
  await A.evaluate("document.getElementById('tour-start').click(); true");
  await A.waitFor("(() => { const t = document.querySelector('.tour:not([hidden])'); return t && t.textContent.includes('/ ') && !!document.querySelector('.tour-focus'); })()", "the Contacts tour");
  await A.evaluate("document.querySelector('.tour .d').click(); true");
  await A.evaluate("location.href = [...[...document.querySelectorAll('#contacts li')].find(l => l.textContent.includes('Bea')).querySelectorAll('a')].find(b => b.textContent.includes('Chat')).href; true");
  await A.waitFor("[...document.querySelectorAll('.bubble:not(.me)')].some(b => b.textContent === 'hallo " + RUN + "')", "A reads B's message");
  await A.waitFor("[...document.querySelectorAll('.chat-window:not([hidden]) .chat-note')].some(n => n.textContent.startsWith('🤝')) && [...document.querySelectorAll('.chat-window:not([hidden]) .chat-note')].some(n => n.textContent.startsWith('📶'))", "the chat also shows when you connected and B's signal (85d)");
  // Local messages (OLN): A says something, mined in a worker; B sees it.
  await A.goto(base + "/?cell=6fg223");
  await A.evaluate("(() => { document.getElementById('say').click(); const f = document.getElementById('oln-form'); f.text.value = 'Browser test: hi from the OLN " + RUN + "'; f.requestSubmit(); return true; })()");
  await A.waitFor("document.getElementById('feed').textContent.includes('hi from the OLN " + RUN + "')", "A's message in Here now", 30000);
  // The reply box on a card (94b): type, send, and it answers right there.
  await A.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); const f = li && li.querySelector('form.reply-box'); if (!f) return false; f.text.value = 'Boxed reply " + RUN + "'; f.requestSubmit(); return true; })()", "a reply typed in the card's box");
  await A.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('hi from the OLN " + RUN + "') && li.querySelector('.replies') && li.querySelector('.replies').textContent.includes('Boxed reply " + RUN + "'))", "the reply under the card", 30000);
  await A.waitFor("(() => { const r = [...document.querySelectorAll('#feed .replies > li')].find(li => li.textContent.includes('Boxed reply " + RUN + "')); return r && !r.querySelector('form.reply-box') && !!r.querySelector('button.react'); })()", "a reply has reactions but no box of its own");
  // 💬 n opens the replies as a group chat (93a): there, and a line sent from it.
  await A.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); const b = li && li.querySelector(':scope > .group-chat'); if (!b) return false; b.click(); return true; })()", "💬 n on the card");
  await A.waitFor("[...document.querySelectorAll('.chat-window')].some(w => /^r:/.test(w.dataset.thread) && w.textContent.includes('Boxed reply " + RUN + "'))", "the replies as a chat", 20000);
  await A.evaluate("(() => { const w = [...document.querySelectorAll('.chat-window')].find(w => /^r:/.test(w.dataset.thread)); const f = w.querySelector('.chat-form'); f.querySelector('input').value = 'From the chat " + RUN + "'; f.requestSubmit(); return true; })()");
  await A.waitFor("[...document.querySelectorAll('.chat-window')].some(w => /^r:/.test(w.dataset.thread) && w.textContent.includes('From the chat " + RUN + "'))", "a line sent from the group chat", 30000);
  await A.goto(base + "/?cell=6fg223");
  await A.evaluate("localStorage.removeItem('kafumu.openChats'); document.querySelectorAll('.chat-window').forEach(w => w.remove()); true");
  // Its language tag reads as the language, never as a raw "#langeng".
  await A.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); return li && !/#lang/.test(li.textContent) && li.textContent.includes('🗣'); })()", "language shown as 🗣, not #lang…");
  // Every line has its permalink (86b): 🔗 among the 📤 sends.
  await A.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); return li && !!li.querySelector('.copy-link'); })()", "🔗 Link on a line");
  await A.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); const a = li && li.querySelector('.meta a.permalink'); return a && /\\/n\\/[0-9a-f]{40}$/.test(a.href); })()", "a line's own address in plain sight");
  // 🔁 keeps a line here (86d): a reaction, counted under it.
  await A.evaluate("[...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')).querySelector('.keep-alive').click(); true");
  await A.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); return li && li.querySelector('.keep-alive').textContent.includes('✓') && li.textContent.includes('🔁 1'); })()", "🔁 sent and counted", 30000);
  // The area on a public screen (84a): its own content, a QR code to add to it, no navigation.
  await B.goto(base + "/screen?cell=6fg223");
  await B.waitFor("!!document.querySelector('#screen-qr-code svg') && !document.querySelector('.switcher') && document.querySelectorAll('.screen-card').length > 0", "the public screen shows the area's lines", 20000);
  // Touch (84b): a tap opens a card large, with a code to take it along; ✕ closes it.
  await B.goto(base + "/screen?cell=6fg223&mode=touch");
  await B.waitFor("document.querySelectorAll('.screen-card').length > 0 && !!document.querySelector('.screen-nav')", "a touch screen with ‹ ›", 20000);
  await B.evaluate("document.querySelector('.screen-card').click(); true");
  await B.waitFor("!!document.querySelector('.screen-detail .screen-card.big .take svg')", "the card opened large, with a code");
  await B.evaluate("document.querySelector('.screen-close').click(); true");
  await B.waitFor("!document.querySelector('.screen-detail')", "✕ closes it");
  // Set up (84c): ⚙ on the screen itself makes the link for the screen device.
  await B.evaluate("document.querySelector('.screen-gear').click(); true");
  await B.waitFor("!!document.querySelector('.screen-settings') && document.querySelector('.screen-settings').cell.value === '6fg223'", "settings on the screen");
  await B.evaluate("(() => { const f = document.querySelector('.screen-settings'); f.querySelector('input[name=mode][value=\"\"]').checked = true; f.look.value = 'dark'; f.querySelector('input[name=show][value=posts]').checked = false; f.requestSubmit(); return true; })()");
  await B.waitFor("(() => { const v = document.querySelector('.screen-result input').value; return /\\/screen\\?cell=6fg223/.test(v) && v.includes('style=dark') && v.includes('show=meetups%2Cnotes%2Cnews') && !v.includes('mode=') && !!document.querySelector('.screen-result-qr svg'); })()", "the screen's link, with its QR code");
  // Take a line back (88b): only the device that sent it has the ✕, and it disappears for everyone.
  await A.evaluate("(() => { document.getElementById('oln-form').hidden = true; document.getElementById('say').click(); const f = document.getElementById('oln-form'); f.text.value = 'Oops, wrong area " + RUN + "'; f.requestSubmit(); return true; })()");
  await A.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('Oops, wrong area " + RUN + "') && li.querySelector('.take-back'))", "own line with ✕ Take back", 30000);
  await A.evaluate("window.confirm = () => true; [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('Oops, wrong area " + RUN + "')).querySelector('.take-back').click(); true");
  await A.waitFor("![...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('Oops, wrong area " + RUN + "'))", "taken back", 30000);
  // Reacting to a Bluesky post keeps it in OLN (81g): a 🦋 link line in this area (when Bluesky answers).
  const bskyPost = "[...document.querySelectorAll('#feed > li')].find(li => li.dataset.kind === 'posts' && li.querySelector('.actions button.react'))";
  if (await A.evaluate("!!(" + bskyPost + ")")) {
    await A.evaluate("(" + bskyPost + ").querySelector('.actions button.react').click(); true");
    await A.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.dataset.kind === 'here' && li.textContent.includes('🦋'))", "the Bluesky post kept as a line here", 60000);
  } else console.log("note: no Bluesky post here to react to (81g step skipped)");
  // The text field on top (91b): type, then 💬 sends it as a line here.
  await A.evaluate("(() => { document.getElementById('oln-form').hidden = true; document.getElementById('quick-text').value = 'Quick line " + RUN + "'; document.getElementById('say').click(); return true; })()");
  await A.waitFor("document.getElementById('feed').textContent.includes('Quick line " + RUN + "') && document.getElementById('quick-text').value === ''", "a line sent from the field on top", 30000);
  // Search what's here (91d): words narrow the list as you type.
  await A.evaluate("(() => { const q = document.getElementById('feed-search'); q.value = 'Quick line " + RUN + "'; q.dispatchEvent(new Event('input')); return true; })()");
  await A.waitFor("[...document.querySelectorAll('#feed > li')].length >= 1 && [...document.querySelectorAll('#feed > li')].every(li => li.textContent.includes('Quick line'))", "the search narrows the list");
  await A.evaluate("(() => { const q = document.getElementById('feed-search'); q.value = ''; q.dispatchEvent(new Event('input')); return true; })()");
  // Keyboard (92b): Esc closes the panel that's open; a skip link leads to the content.
  await A.evaluate("(() => { document.getElementById('oln-form').hidden = true; document.getElementById('quick-text').value = ''; document.getElementById('say').click(); return true; })()");
  await A.waitFor("!document.getElementById('oln-form').hidden", "the composer open");
  await A.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true");
  await A.waitFor("document.getElementById('oln-form').hidden && !!document.querySelector('a.skip-link[href=\"#main\"]')", "Esc closes it; skip link there");
  // The area as RSS and as a calendar (81a): the buttons point at this cell, the feed has the line.
  await A.waitFor("/^\\/rss\\/[0-9a-z]{6}$/.test(new URL(document.getElementById('rss-link').href).pathname) && document.getElementById('cal-link').href.startsWith('webcal://')", "📰 RSS and 📅 Calendar for this area");
  await A.waitFor("fetch(document.getElementById('rss-link').href, { cache: 'no-store' }).then(r => r.text()).then(x => x.includes('<rss') && x.includes('hi from the OLN " + RUN + "'))", "the area's RSS has the message", 20000);
  // 📰 Add a source (81c): without an @name and passkey, the form says what it takes.
  await A.evaluate("document.getElementById('source-open').click(); true");
  await A.waitFor("!document.getElementById('source-form').hidden && document.getElementById('source-form').textContent.includes('passkey') && !!document.querySelector('#source-form a[href=\"/account\"]')", "a source needs an @name and passkey");
  await A.evaluate("document.querySelector('#source-form .close-x').click(); true");
  // The device remembers it as one of your posts (77a), for Activity.
  await A.waitFor("window.kafumuDevice.store.get('myPosts').then(ps => (ps || []).some(p => p.kind === 'note' && p.text.includes('hi from the OLN " + RUN + "') && p.id && p.cell && p.reid))", "own post remembered on the device");
  // Joop saw messages twice: two loads in a row must still show each once.
  await A.evaluate("document.getElementById('view-apply').click(); document.getElementById('view-apply').click(); true");
  await sleep(3000);
  const copies = await A.evaluate("document.getElementById('feed').textContent.split('hi from the OLN " + RUN + "').length - 1");
  if (copies !== 1) throw new Error("message shown " + copies + " times");
  for (let i = 0; ; i++) { // B's browser may hold a 30-second-old bundle
    await B.goto(base + "/?cell=6fg223");
    try { await B.waitFor("document.getElementById('feed').textContent.includes('hi from the OLN " + RUN + "')", "B sees A's message", 8000); break; }
    catch (e) { if (i >= 6) throw e; }
  }
  // Private answers (slice 69): B answers A's anonymous post privately; A
  // sees it under Private answers and replies; B sees the reply.
  const pickPrivate = "[...[...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')).querySelectorAll('.actions button')].find(b => b.textContent.startsWith('🔒'))";
  await B.waitFor("!!" + pickPrivate, "Answer privately on A's post");
  await B.evaluate(pickPrivate + ".click(); true");
  await B.waitFor("!!document.querySelector('.answer-form input')", "private answer form");
  await B.evaluate("(() => { const f = document.querySelector('.answer-form'); f.text.value = 'Private hello back " + RUN + "'; f.requestSubmit(); return true; })()");
  await B.waitFor("document.getElementById('feed').textContent.includes('🔒')  && !document.querySelector('.answer-form')", "private answer sent", 30000);
  await A.goto(base + "/?cell=6fg223");
  // The area only links to the conversation; it lives in the mailbox (83b).
  await A.waitFor("!document.getElementById('answers-link').hidden && document.querySelector('#answers-link a').getAttribute('href') === '/activity#answers'", "🔒 Private answers link on the area", 30000);
  // The mailbox (85b): the answer is a chat in the list; its row opens it in place.
  const ansWin = "[...document.querySelectorAll('.chat-window')].find(w => !w.hidden && w.dataset.thread.startsWith('a:'))";
  const openAnswer = "(() => { if (" + ansWin + ") return true; const li = document.querySelector('#threads li[id^=\"answer-\"]'); if (!li) return false; li.querySelector('.thread-head').click(); return true; })()";
  await A.goto(base + "/activity#answers");
  await A.waitFor(openAnswer + " && !!(" + ansWin + ") && [...(" + ansWin + ").querySelectorAll('.bubble')].some(b => b.textContent.includes('Private hello back " + RUN + "'))", "A gets the private answer", 30000);
  await A.evaluate("(() => { const f = (" + ansWin + ").querySelector('.chat-form'); f.querySelector('input').value = 'Thanks, see you " + RUN + "'; f.requestSubmit(); return true; })()");
  await A.waitFor("[...(" + ansWin + ").querySelectorAll('.bubble.me')].some(b => b.textContent === 'Thanks, see you " + RUN + "')", "A's reply shown", 30000);
  await B.goto(base + "/activity");
  await B.waitFor(openAnswer + " && !!(" + ansWin + ") && [...(" + ansWin + ").querySelectorAll('.bubble:not(.me)')].some(b => b.textContent.includes('Thanks, see you " + RUN + "'))", "B gets A's reply", 30000);
  // A's own post offers no private answer to itself.
  await A.goto(base + "/?cell=6fg223");
  await A.waitFor("document.getElementById('feed').textContent.includes('hi from the OLN " + RUN + "')", "A back on the area", 30000);
  const selfAnswer = await A.evaluate("!![...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "'))?.textContent.includes('🔒')");
  if (selfAnswer) throw new Error("own post offers a private answer");
  // Questions: A asks; B gets it (with a private-answer button) and answers
  // publicly; the answer shows under the question.
  await A.evaluate("(() => { document.getElementById('ask').click(); const f = document.getElementById('oln-form'); f.text.value = 'Browser test: best pastel de nata nearby? " + RUN + "'; f.tags.value = 'food'; f.requestSubmit(); return true; })()");
  await A.waitFor("document.getElementById('feed').textContent.includes('pastel de nata')", "A's question", 30000);
  for (let i = 0; ; i++) {
    await B.goto(base + "/?cell=6fg223");
    try { await B.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('pastel de nata') && li.querySelector('a[href*=\"/c#v1.\"]'))", "B sees the question with a private-answer button", 8000); break; }
    catch (e) { if (i >= 8) throw e; }
  }
  await B.evaluate("(() => { [...[...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('pastel de nata')).querySelectorAll('button')].find(b => b.textContent.startsWith('💬')).click(); const f = document.getElementById('oln-form'); f.text.value = 'Browser test answer: Manteigaria " + RUN + "'; f.requestSubmit(); return true; })()");
  await B.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('pastel de nata') && li.querySelector('.replies') && li.querySelector('.replies').textContent.includes('Manteigaria'))", "answer threaded under the question", 30000);
  // Reactions to reactions (77g): B reacts 👍 to that answer; it shows under the answer.
  // Found and clicked in one go: the feed may redraw between a check and a click.
  await B.waitFor("(() => { const r = [...document.querySelectorAll('#feed .replies > li')].find(li => li.textContent.includes('Manteigaria')); const b = r && [...r.querySelectorAll('button.react')].find(b => b.textContent.startsWith('👍')); if (!b) return false; b.click(); return true; })()", "👍 on the answer", 20000);
  await B.waitFor("[...document.querySelectorAll('#feed .replies > li')].some(li => li.textContent.includes('Manteigaria') && li.querySelector(':scope > .reactions') && li.querySelector(':scope > .reactions').textContent.includes('👍 1'))", "👍 under the answer", 30000);
  // Tags that make sense here: B saw the #food question, so B's composer
  // suggests #food; a tap adds it.
  await B.evaluate("document.getElementById('oln-form').hidden = true; document.getElementById('say').click(); document.getElementById('oln-form').tags.value = ''; document.getElementById('oln-form').tags.dispatchEvent(new Event('input')); true");
  await B.waitFor("[...document.querySelectorAll('#tag-suggest .chip')].some(b => b.textContent === '#food')", "composer suggests #food");
  await B.evaluate("[...document.querySelectorAll('#tag-suggest .chip')].find(b => b.textContent === '#food').click(); true");
  await B.waitFor("document.getElementById('oln-form').tags.value === 'food' && ![...document.querySelectorAll('#tag-suggest .chip')].some(b => b.textContent === '#food')", "suggested tag added");
  await B.evaluate("document.getElementById('oln-form').hidden = true; true");

  // Activity (77c): B's public answer reaches A from any area. The 🔔
  // counts it, Activity lists it as new, and after that it's seen.
  await A.goto(base + "/?cell=6fg222");
  await A.waitFor("(() => { const b = document.querySelector('.bell-n'); return b && !b.hidden && +b.textContent >= 1; })()", "the bell counts the answer", 15000);
  // Replies by post id are cached a minute (server and browser): reload until the answer is in.
  for (let i = 0; ; i++) {
    await A.goto(base + "/activity");
    try { await A.waitFor("[...document.querySelectorAll('#threads > li.unread')].some(li => li.textContent.includes('Manteigaria') && li.textContent.includes('pastel de nata'))", "the mailbox has the answer as new, in the post's thread", 8000); break; }
    catch (e) { if (i >= 9) throw e; }
  }
  await A.waitFor("[...document.querySelectorAll('#threads > li[id^=\"chat-\"]')].some(li => li.textContent.includes('Bea'))", "the mailbox lists contacts too");
  await A.goto(base + "/activity");
  await A.waitFor("[...document.querySelectorAll('#threads > li')].some(li => li.textContent.includes('Manteigaria') && !li.classList.contains('unread'))", "and then as seen");
  // Its thread opens in place; "Open ↗" goes to the area at the post, which glows briefly.
  await A.evaluate("[...document.querySelectorAll('#threads > li')].find(li => li.textContent.includes('Manteigaria')).querySelector('.thread-head').click(); true");
  await A.waitFor("[...document.querySelectorAll('#threads > li')].some(li => li.textContent.includes('Manteigaria') && li.querySelector('.thread-body a[href^=\"/?cell=6fg223#re-\"]'))", "the post's thread links to its area");
  await A.evaluate("location.href = [...document.querySelectorAll('#threads > li')].find(li => li.textContent.includes('Manteigaria')).querySelector('.thread-body a').href; true");
  await A.waitFor("!!document.querySelector('#feed li.flash') && document.querySelector('#feed li.flash').textContent.includes('pastel de nata')", "opened at the post, highlighted", 20000);
  // A private answer opens at its thread, ready to answer.
  await A.goto(base + "/activity");
  await A.waitFor("!!document.querySelector('#threads li[id^=\"answer-\"]')", "the private answer in the mailbox", 15000);
  await A.evaluate("location.href = '/activity#' + document.querySelector('#threads li[id^=\"answer-\"]').id; true");
  await A.waitFor("!!(" + ansWin + ") && [...(" + ansWin + ").querySelectorAll('.bubble')].some(b => b.textContent.includes('Private hello back'))", "opened at the answer thread", 20000);

  // A line without a place about a subject (78a): B sees it from anywhere,
  // marked 🌍, when filtering on that subject.
  await A.goto(base + "/?cell=6fg222");
  await A.waitFor("!!window.kafumuOLN", "OLN ready");
  await A.evaluate("(() => { document.getElementById('oln-form').hidden = true; document.getElementById('say').click(); const f = document.getElementById('oln-form'); f.text.value = 'General line " + RUN + "'; f.tags.value = 'kafumutest'; f.tags.dispatchEvent(new Event('input')); return true; })()");
  await A.waitFor("!document.getElementById('oln-everywhere').hidden && document.getElementById('oln-everywhere').textContent.includes('#kafumutest')", "composer offers: everyone into #kafumutest");
  await A.evaluate("(() => { const f = document.getElementById('oln-form'); f.everywhere.checked = true; f.requestSubmit(); return true; })()");
  await A.waitFor("/Sent/.test(document.getElementById('status').textContent)", "general line sent", 30000);
  for (let i = 0; ; i++) {
    await B.goto(base + "/?cell=9c2v2v&tag=kafumutest");
    try { await B.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('General line " + RUN + "') && li.textContent.includes('🌍'))", "general line shown when filtering its subject", 8000); break; }
    catch (e) { if (i >= 9) throw e; }
  }

  // Carry a reaction home (78c): A's home is far away (9c2v2v); A reacts ☕
  // to its message here with 📍 on; B, looking at A's home, sees it there.
  await A.evaluate("localStorage.setItem('kafumu.cellCounts', JSON.stringify({ '9c2v2v': 9 })); true");
  await A.goto(base + "/?cell=6fg223");
  await A.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('hi from the OLN " + RUN + "') && [...li.querySelectorAll(':scope > .actions button')].some(b => b.textContent === '📍'))", "📍 offered on a card away from home", 15000);
  await A.evaluate("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); const bs = [...li.querySelectorAll(':scope > .actions button')]; bs.find(b => b.textContent === '📍').click(); bs.find(b => b.textContent === '☕').click(); return true; })()");
  await A.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('hi from the OLN " + RUN + "') && [...li.querySelectorAll('button.react')].some(b => b.textContent === '☕ ✓'))", "carried ☕ sent", 30000);
  await A.evaluate("localStorage.removeItem('kafumu.cellCounts'); true");
  for (let i = 0; ; i++) {
    await B.goto(base + "/?cell=9c2v2v");
    try { await B.waitFor("[...document.querySelectorAll('#feed > li.carried')].some(li => li.textContent.includes('hi from the OLN " + RUN + "') && li.textContent.includes('☕ 1') && li.querySelector('a[href*=\"/n/\"]'))", "the carried ☕ shows at A's home, linking to it", 8000); break; }
    catch (e) { if (i >= 9) throw e; }
  }
  // Its /n/<id> link (86c) opens the line in its own area, highlighted.
  await B.evaluate("location.href = [...document.querySelectorAll('#feed > li.carried')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')).querySelector('a[href*=\"/n/\"]').href; true");
  await B.waitFor("location.search.includes('cell=6fg223') && !!document.querySelector('#feed li.flash') && document.querySelector('#feed li.flash').textContent.includes('hi from the OLN " + RUN + "')", "/n/<id> lands on the line in its area", 20000);

  // Share a link (79a): A's note with a link is a reaction to that link;
  // B sees it as a 🔗 card (tracking and #fragment dropped) and reacts to it.
  await A.goto(base + "/?cell=6fg222");
  await A.evaluate("(() => { document.getElementById('oln-form').hidden = true; document.getElementById('say').click(); const f = document.getElementById('oln-form'); f.text.value = 'Worth reading " + RUN + " https://example.org/kafumu-" + RUN + "/?utm_source=x#top'; f.tags.value = ''; f.everywhere.checked = false; f.requestSubmit(); return true; })()");
  await A.waitFor("/Sent/.test(document.getElementById('status').textContent)", "link shared", 30000);
  for (let i = 0; ; i++) {
    await B.goto(base + "/?cell=6fg222");
    try { await B.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('Worth reading " + RUN + "') && (li.querySelector('a.link-line') || {}).href === 'https://example.org/kafumu-" + RUN + "')", "B sees the shared link as a card, cleaned up", 8000); break; }
    catch (e) { if (i >= 9) throw e; }
  }
  await B.evaluate("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('Worth reading " + RUN + "')); [...li.querySelectorAll('button.react')].find(b => b.textContent === '👍').click(); return true; })()");
  await B.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('Worth reading " + RUN + "') && (li.querySelector(':scope > .reactions') || {}).textContent === '👍 1')", "👍 on the link", 30000);
  // By site (79c): "🌐 example.org" on the card filters Around on that site.
  await B.evaluate("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('Worth reading " + RUN + "')); location.href = li.querySelector('a.site-link').href; return true; })()");
  await B.waitFor("location.search.includes('tag=site_example_org') && [...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('Worth reading " + RUN + "')) && document.body.textContent.includes('× 🌐 example.org')", "Around filtered on example.org, the share in it", 20000);
  await B.goto(base + "/?cell=6fg222");
  await B.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('Worth reading " + RUN + "'))", "back to the area", 20000);
  // "Did you see this?" (80a): B sends that link to A over their chat; A
  // gets it as a message (Contacts reads it, Activity lists it).
  await B.evaluate("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('Worth reading " + RUN + "')); const bs = [...li.querySelectorAll(':scope > .actions button')]; bs.find(b => b.textContent === '📤').click(); bs.find(b => b.textContent === '👀').click(); return true; })()");
  await B.waitFor("!!document.querySelector('#feed .seen-pick .chip')", "contacts to send it to");
  await B.evaluate("document.querySelector('#feed .seen-pick .chip').click(); true");
  await B.waitFor("document.querySelector('#feed .seen-pick .chip').textContent.startsWith('✓')", "sent to a contact", 30000);
  for (let i = 0; ; i++) {
    await A.goto(base + "/contacts"); await sleep(2500);
    await A.goto(base + "/activity");
    try { await A.waitFor("[...document.querySelectorAll('#threads > li[id^=\"chat-\"]')].some(li => li.textContent.includes('👀'))", "A has B's 👀 in the mailbox", 6000); break; }
    catch (e) { if (i >= 5) throw e; }
  }
  // Tapping it opens that contact's chat, at the message.
  await A.evaluate("location.href = '/activity#' + [...document.querySelectorAll('#threads > li[id^=\"chat-\"]')].find(li => li.textContent.includes('👀')).id; true");
  const beaWin = win("Bea");
  await A.waitFor("(() => { const w = " + beaWin + "; return w && w.textContent.includes('kafumu-" + RUN + "'); })()", "the mailbox opened that chat, in place (83c)", 20000);
  // And it answers from there, like on the contact card.
  await A.evaluate("(() => { const f = (" + beaWin + ").querySelector('.chat-form'); f.querySelector('input').value = 'From the mailbox " + RUN + "'; f.requestSubmit(); return true; })()");
  await A.waitFor("[...(" + beaWin + ").querySelectorAll('.bubble.me')].some(b => b.textContent === 'From the mailbox " + RUN + "')", "answered from the mailbox", 30000);
  // It's a chat window (85c): fixed on screen, ← closes it.
  // On a phone a chat is its own page, with ← back to the mailbox (88a).
  await A.waitFor("location.pathname === '/chat' || !!document.querySelector('#chat-dock')", "a chat page (phone) or the dock (desktop)");
  // On a desktop it's a window docked at the bottom that stays open across pages and pops out into its page.
  await A.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await A.goto(base + "/activity");
  await A.waitFor("!!document.querySelector('#threads > li[id^=\"chat-\"]')", "mailbox on a desktop");
  await A.evaluate("[...document.querySelectorAll('#threads > li[id^=\"chat-\"]')].find(li => li.textContent.includes('Bea')).querySelector('.thread-head').click(); true");
  await A.waitFor("(() => { const w = " + beaWin + "; return w && w.closest('#chat-dock') && getComputedStyle(w).position === 'fixed' && !!w.querySelector('a.pop-out[href^=\"/chat?k=c:\"]'); })()", "docked window with ⤢", 15000);
  await A.goto(base + "/about");
  await A.waitFor("!!(" + beaWin + ")", "the chat came along to another page", 15000);
  await A.evaluate("(" + beaWin + ").querySelector('.win-back').click(); true");
  await A.waitFor("!(" + beaWin + ")", "← closes it");
  await A.send("Emulation.clearDeviceMetricsOverride");
  // What a notification would say (83d): composed on the device, per box: who, and where it opens.
  await A.waitFor("window.kafumuPair.create({ fetch: window.fetch.bind(window), store: window.kafumuDevice.store, origin: location.origin }).labelled().then(ls => ls.some(l => /^💬 .*Bea/.test(l.body) && l.url.startsWith('/chat?k=c:')) && ls.some(l => l.body.startsWith('🔒') && (l.url.startsWith('/chat?k=a:') || l.url === '/activity#answers')))", "notification labels: 💬 from Bea, 🔒 an answer", 10000);
  // "Shall we go together?" (80b): such a line in A's chat offers Yes / Can't.
  await A.goto(base + "/contacts");
  await A.waitFor("!!document.querySelector('#contacts li.contact')", "contacts listed");
  await A.evaluate("window.kafumuDevice.store.contacts().then(cs => Promise.all(cs.map(c => { c.messages = (c.messages || []).concat([{ me: false, text: '🤝 Shall we go together?\\nKafo " + RUN + "\\n' + location.origin + '/meetups/x" + RUN + "', at: new Date().toISOString() }]); return window.kafumuDevice.store.putContact(c); })))");
  await A.goto(base + "/activity");
  await A.waitFor("!!document.querySelector('#threads > li[id^=\"chat-\"]')", "chats listed again");
  await A.evaluate("document.querySelector('#threads > li[id^=\"chat-\"] .thread-head').click(); true");
  await A.waitFor("[...document.querySelectorAll('.chat-log .actions button')].some(b => b.textContent === \"Can't make it\")", "Yes / Can't under the 🤝 line");
  await A.evaluate("[...document.querySelectorAll('.chat-log .actions button')].find(b => b.textContent === \"Can't make it\").click(); true");
  await A.waitFor("[...document.querySelectorAll('.chat-log .bubble.me')].some(b => b.textContent.includes(\"🙁 Can't make it\")) && !document.querySelector('.chat-log .actions')", "answered, buttons gone", 30000);

  // Card themes from local activity: the "food" question tag shows up as a
  // 📍 suggestion in A's card editor.
  // Reactions carry no place (78a): A's Around fetches them by id, B's
  // answer under A's question with B's 👍 under the answer (reload past the
  // one-minute cache).
  for (let i = 0; ; i++) {
    await A.goto(base + "/?cell=6fg223");
    try { await A.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('pastel de nata') && [...li.querySelectorAll('.replies > li')].some(r => r.textContent.includes('Manteigaria') && (r.querySelector(':scope > .reactions') || {}).textContent === '👍 1'))", "A sees B's answer and its 👍, fetched by id", 8000); break; }
    catch (e) { if (i >= 9) throw e; }
  }
  await A.goto(base + "/?cell=6fg223");
  await A.waitFor("document.getElementById('feed').textContent.includes('pastel de nata')", "Around loaded for tag counting", 15000);
  await A.goto(base + "/card");
  await A.waitFor("[...document.querySelectorAll('#tag-chips .chip')].some(c => c.textContent === '📍 food')", "local theme suggested");

  // Learn the local language: Lisbon (PT) with an English UI offers Portuguese.
  await A.goto(base + "/?cell=8ccgqx");
  // (merged into the filter chips): a 🗣 Portuguese chip, and an event chip.
  await A.waitFor("[...document.querySelectorAll('#filter-chips .chip')].some(c => c.textContent.includes('ortugu') && c.href.includes('lang=por'))", "🗣 Portuguese filter chip", 20000);
  // Event chip only while the event runs (events.json: 2026-11-09..12);
  // outside the window it must be absent, not a timeout.
  const evDay = new Date().toISOString().slice(0, 10);
  if (evDay >= "2026-11-09" && evDay <= "2026-11-12")
    await A.waitFor("[...document.querySelectorAll('#filter-chips .chip')].some(c => c.textContent.includes('#websummit'))", "#websummit event chip");
  else if (await A.evaluate("[...document.querySelectorAll('#filter-chips .chip')].some(c => c.textContent.includes('#websummit'))"))
    throw new Error("#websummit chip shown outside its event window");
  await A.evaluate("[...document.querySelectorAll('#filter-chips .chip')].find(c => c.textContent.includes('ortugu')).click(); true");
  await A.waitFor("document.getElementById('place-name').textContent.startsWith('🗣')", "heading shows the language filter", 20000);
  await A.waitFor("!document.getElementById('filter-note').hidden && document.getElementById('filter-note').textContent.includes('here')", "filter says what it shows");
  await A.waitFor("!document.getElementById('learn-card').hidden", "learn card comes along");
  // Your own subject: "# +" filters and pins it; edit mode (✎, ×) unpins it.
  await A.evaluate("[...document.querySelectorAll('#filter-chips button.chip')].find(b => b.textContent === '# +').click(); true");
  await A.waitFor("!!document.querySelector('#filter-chips .chip-subject')", "subject box opens");
  await A.evaluate("(() => { const f = document.querySelector('#filter-chips .chip-subject'); f.querySelector('input').value = 'opensource'; f.requestSubmit(); return true; })()");
  await A.waitFor("location.search.includes('tag=opensource') && [...document.querySelectorAll('#filter-chips .chip.pinned')].some(c => c.textContent.includes('#opensource'))", "#opensource pinned and filtering", 20000);
  await A.evaluate("[...document.querySelectorAll('#filter-chips button.chip')].find(b => b.textContent === '✎').click(); true");
  await A.evaluate("[...document.querySelectorAll('#filter-chips .chip.pinned')].find(c => c.textContent.includes('#opensource')).click(); true");
  await A.waitFor("![...document.querySelectorAll('#filter-chips .chip.pinned')].some(c => c.textContent.includes('#opensource'))", "#opensource unpinned");

  // Views: language and interest filters apply on the device, from the URL.
  await A.goto(base + "/?cell=6fg223&lang=eng");
  // Another instance may not have this run's message yet (60 s cache).
  for (let i = 0; ; i++) {
    try { await A.waitFor("document.getElementById('feed').textContent.includes('hi from the OLN " + RUN + "')", "message kept by lang=eng", 15000); break; }
    catch (e) { if (i >= 4) throw e; await A.goto(base + "/?cell=6fg223&lang=eng"); }
  }
  await A.goto(base + "/?cell=6fg223&tag=zzznothing&w=3");
  await A.waitFor("document.getElementById('views').textContent.includes('#zzznothing')", "active filter chip");
  await sleep(2500);
  if (await A.evaluate("document.getElementById('feed').textContent.includes('hi from the OLN " + RUN + "')")) throw new Error("tag filter didn't hide the message");
  await A.goto(base + "/?cell=6fg223&tag=zzznothing&w=1"); // a bias keeps everything
  await A.waitFor("document.getElementById('feed').textContent.includes('hi from the OLN " + RUN + "')", "message kept with a weak bias", 15000);
  // React to any card: 👍 on A's message shows as a count under it.
  await A.evaluate("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); li.querySelector('button.react').click(); return true; })()");
  for (let i = 0; ; i++) {
    try { await A.waitFor("[...document.querySelectorAll('#feed > li')].some(li => li.textContent.includes('hi from the OLN " + RUN + "') && ((li.querySelector(':scope > .reactions') || {}).textContent || '').includes('👍 1'))", "👍 under the message", 15000); break; }
    catch (e) { if (i >= 4) throw e; await A.goto(base + "/?cell=6fg223&lang=eng"); }
  }
  // A tag filter with little nearby fills up from elsewhere (same tag, anywhere).
  await A.goto(base + "/?cell=6fg223&tag=coffee&w=3");
  await A.waitFor("[...document.querySelectorAll('#feed > li')].some(li => (li.dataset.label || '').startsWith('Elsewhere'))", "Elsewhere posts for #coffee", 25000);
  await A.goto(base + "/?cell=6fg223&lang=eng");
  await A.waitFor("document.getElementById('feed').textContent.includes('hi from the OLN " + RUN + "')", "back to the message", 30000);
  // Travelling (home Barreiro, looking at Lunteren): offer to be findable there.
  await A.evaluate("localStorage.setItem('kafumu.cellCounts', JSON.stringify({ '8ccgmw': 9 })); true");
  await A.goto(base + "/?cell=9f473j");
  await A.waitFor("!document.getElementById('travel').hidden && !!document.querySelector('#travel a[href*=\"findable?cell=9f473j\"]')", "travel offers being findable here", 20000);
  await A.waitFor("document.getElementById('be-findable').hidden", "and the button above doesn't offer it a second time");
  await A.evaluate("localStorage.removeItem('kafumu.cellCounts'); true");
  await A.goto(base + "/?cell=6fg223&lang=eng");
  await A.waitFor("document.getElementById('feed').textContent.includes('hi from the OLN " + RUN + "')", "back to the message again", 30000);
  // "I'm confused": the tour highlights one part at a time and explains it.
  await A.evaluate("document.getElementById('tour-start').click(); true");
  await A.waitFor("!document.getElementById('tour').hidden && !!document.querySelector('.cell-tag.tour-focus') && document.getElementById('tour-step').textContent.startsWith('1 /')", "tour starts at the area");
  await A.evaluate("document.getElementById('tour-next').click(); true");
  await A.waitFor("!!document.querySelector('#say.tour-focus')", "tour step 2: say");
  for (let i = 0; i < 12 && !(await A.evaluate("!!document.querySelector('a.bell.tour-focus')")); i++) await A.evaluate("document.getElementById('tour-next').click(); true");
  await A.waitFor("!!document.querySelector('a.bell.tour-focus') && /Chats/.test(document.getElementById('tour').textContent)", "the tour ends at the Chats tab");
  await A.evaluate("document.getElementById('tour-done').click(); true");
  await A.waitFor("document.getElementById('tour').hidden && !document.querySelector('.tour-focus')", "tour done");
  // Panels opened in place close with their own ✕ (not only their opener).
  await A.evaluate("document.getElementById('say').click(); true");
  await A.waitFor("!document.getElementById('oln-form').hidden", "composer open");
  await A.evaluate("document.querySelector('#oln-form > .close-x').click(); true");
  await A.waitFor("document.getElementById('oln-form').hidden", "composer closed with ✕");
  await A.evaluate("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); li.querySelector('button.report').click(); [...li.querySelectorAll('.report-reasons .chip')].pop().click(); return true; })()");
  await A.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); return li && !li.querySelector('.report-reasons') && !!li.querySelector('button.report'); })()", "report cancelled with ✕, ⚑ back");
  // Report: ⚑ on the card, a reason, a stamped report; the card goes away here.
  await A.evaluate("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('hi from the OLN " + RUN + "')); li.querySelector('button.report').click(); li.querySelector('.report-reasons .chip').click(); return true; })()");
  await A.waitFor("document.getElementById('feed').textContent.includes('Reported')", "report sent");

  // No broadcast ☕ (95a): coffee goes to a contact who's around, from their card.
  await A.goto(base + "/?cell=6fg223");
  await A.waitFor("!document.getElementById('coffee') && document.getElementById('where-shared').hidden", "no ☕ broadcast; nothing shared without a location fix");
  // A location fix in a new area asks first (95c); yes, and it says what's shared.
  await A.send("Browser.grantPermissions", { permissions: ["geolocation"], origin: base }).catch(() => {});
  await A.send("Emulation.setGeolocationOverride", { latitude: 38.66, longitude: -9.07, accuracy: 50 });
  await A.evaluate("localStorage.removeItem('kafumu.shareCells'); localStorage.removeItem('kafumu.shareNoCells'); document.getElementById('locate').click(); true");
  await A.waitFor("!document.getElementById('where-shared').hidden && document.getElementById('where-shared').classList.contains('asking')", "a new area asks before sharing", 20000);
  await A.evaluate("document.getElementById('where-toggle').click(); true");
  await A.waitFor("/can see you're around here/.test(document.getElementById('where-shared').textContent) && !document.getElementById('where-shared').classList.contains('asking')", "shared after yes, and said plainly", 20000);
  await A.send("Emulation.clearGeolocationOverride");
  await A.evaluate("localStorage.removeItem('kafumu.autoLocate'); true"); // the rest of the run picks its areas

  // Meetups: A makes an account on the way to hosting, B sees it in Around.
  await A.goto(base + "/meetups/new");
  await A.waitFor("!!document.querySelector('form[action=\"/account/start\"]')", "account start form");
  await A.evaluate("document.querySelector('form[action=\"/account/start\"]').requestSubmit()");
  await A.waitFor("!!document.querySelector('a[href=\"/meetups/new\"].suggested')", "continue link after account");
  await A.goto(base + "/meetups/new");
  await A.waitFor("!!document.getElementById('meetup-form')", "meetup form");
  await A.evaluate("(() => { const f = document.getElementById('meetup-form'); f.title.value = 'Browser test kafo'; f.cell.value = '6fg222'; f.venue.value = 'Pavilion 2'; f.requestSubmit(); return true; })()");
  await A.waitFor("location.pathname.startsWith('/meetups/') && document.querySelector('h1').textContent.includes('Browser test kafo')", "meetup page");
  // The meetup's chat (93b), right on its page.
  await A.waitFor("/Public/.test(document.getElementById('meetup-chat').textContent) && !/only you two/i.test(document.getElementById('meetup-chat').textContent)", "an empty meetup chat says it's public", 15000);
  await A.waitFor("(() => { const f = document.querySelector('#meetup-chat .chat-form'); if (!f) return false; f.querySelector('input').value = 'At the door " + RUN + "'; f.requestSubmit(); return true; })()", "the meetup's chat on its page", 15000);
  await A.waitFor("document.getElementById('meetup-chat').textContent.includes('At the door " + RUN + "')", "a line in the meetup's chat", 30000);
  // Activity (77d): the device remembers a meetup you host; someone joining
  // since you last looked (here: the remembered count set one lower) shows.
  const meetupURL = await A.evaluate("location.href");
  await A.waitFor("window.kafumuDevice.store.get('myMeetups').then(ms => (ms || []).some(m => m.role === 'host' && m.title === 'Browser test kafo' && m.going === 1))", "hosted meetup remembered on the device");
  await A.evaluate("window.kafumuDevice.store.get('myMeetups').then(ms => window.kafumuDevice.store.set('myMeetups', ms.map(m => m.title === 'Browser test kafo' ? Object.assign(m, { going: 0 }) : m)))");
  await A.goto(base + "/activity");
  await A.waitFor("[...document.querySelectorAll('#threads > li')].some(li => li.textContent.includes('🙋') && li.textContent.includes('1 going now') && li.textContent.includes('Browser test kafo'))", "mailbox: someone joined your meetup", 15000);
  await A.goto(meetupURL);
  // Other instances cache a cell's meetups for up to a minute: reload until it shows.
  for (let i = 0; ; i++) {
    await B.goto(base + "/?cell=6fg222");
    try { await B.waitFor("document.getElementById('feed').textContent.includes('Browser test kafo')", "meetup in B's Around", 8000); break; }
    catch (e) { if (i >= 10) throw e; }
  }
  // One 💬 on the meetup card, however often its replies are redrawn.
  await B.evaluate("window.dispatchEvent(new Event('resize')); true");
  await sleep(1500);
  await B.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('Browser test kafo')); return li && li.querySelectorAll(':scope > .group-chat').length === 1; })()", "one 💬 on the meetup card, not one per redraw", 15000);
  // B opens the meetup's chat from its card and sees A's line.
  await B.waitFor("(() => { const li = [...document.querySelectorAll('#feed > li')].find(li => li.textContent.includes('Browser test kafo')); const b = li && li.querySelector(':scope > .group-chat'); if (!b) return false; b.click(); return true; })()", "💬 on the meetup card", 20000);
  await B.waitFor("[...document.querySelectorAll('.chat-window')].some(w => w.textContent.includes('At the door " + RUN + "'))", "B sees A's line in the meetup chat", 70000);
  await B.waitFor("[...document.querySelectorAll('.chat-window')].some(w => w.textContent.includes('At the door') && /^💬 Browser test kafo/.test(w.querySelector('.win-head strong').textContent))", "the chat's title is the meetup's name (no date glued on)");
  await B.evaluate("localStorage.removeItem('kafumu.openChats'); true");
  // Clean up (this test also runs against production).
  try { await A.evaluate("window.confirm = () => true; document.querySelector('form[action$=\"/delete\"]').requestSubmit(); true"); } catch (e) { console.log("DEBUG at", await A.evaluate("location.href + ' | ' + document.body.innerText.slice(0, 300)")); throw e; }
  await sleep(1000);

  // Business account (local only: it would stay behind in production): A
  // starts one, hosts a meetup as it, and the meetup says who hosts it.
  if (!/kafumu\.com/.test(base)) {
    await A.goto(base + "/business");
    await A.evaluate("(() => { const f = document.querySelector('form[action=\"/business\"]'); f.name.value = 'Café Teste " + RUN + "'; f.kind.value = 'cafe'; f.requestSubmit(); return true; })()");
    await A.waitFor("location.search.includes('new=1') && document.body.textContent.includes('Café Teste " + RUN + "')", "business account created");
    // Created means switched to it: the username button wears its name.
    await A.waitFor("(document.querySelector('nav a.acting') || {}).textContent?.includes('Café Teste " + RUN + "')", "switched to the business after creating it");
    // The account page swaps with it: the business's username is set there,
    // and what's about you is shown greyed (disabled).
    await A.goto(base + "/account");
    await A.waitFor("!!document.querySelector('form[action$=\"/name\"] input[name=next][value=\"/account\"]') && !!document.querySelector('fieldset.personal-only[disabled]')", "account page swapped to the business");
    // Its own Bluesky (76d): one connect form, active (outside the greyed part).
    await A.waitFor("document.querySelectorAll('#atproto').length === 1 && !!document.querySelector('form[action=\"/oauth/login\"] input[placeholder=\"business.bsky.social\"]') && !document.querySelector('fieldset[disabled] input[placeholder=\"business.bsky.social\"]')", "business Bluesky connect, active");
    await A.waitFor("!!document.querySelector('nav a.acting svg.wings:not(.off)')", "gold wings on the username button (trial = live)");
    await A.goto(base + "/meetups/new");
    await A.waitFor("!!document.querySelector('#meetup-form select[name=as]')", "host-as choice");
    await A.waitFor("document.querySelector('#meetup-form select[name=as]').selectedIndex === 1", "acting business preselected as host");
    await A.evaluate("(() => { const f = document.getElementById('meetup-form'); f.as.selectedIndex = 1; f.title.value = 'Business test kafo'; f.cell.value = '6fg222'; f.requestSubmit(); return true; })()");
    await A.waitFor("/^\\/meetups\\/[^/]+$/.test(location.pathname) && location.pathname !== '/meetups/new' && !!document.querySelector('main svg.wings') && document.querySelector('main').textContent.includes('Café Teste " + RUN + "')", "meetup hosted by the business, with its wings");
    await A.evaluate("window.confirm = () => true; document.querySelector('form[action$=\"/delete\"]').requestSubmit(); true");
    await sleep(1000);
    // The business's own @name and its public page, seen by someone else.
    const bizName = ("cafe-" + RUN).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30);
    await A.goto(base + "/business");
    await A.waitFor("(() => { const f = document.querySelector('form[action$=\"/name\"]'); if (!f) return false; f.username.value = '" + bizName + "'; f.requestSubmit(); return true; })()", "business name form");
    await A.waitFor("!!document.querySelector('a[href=\"/@" + bizName + "\"]')", "business username set");
    await B.goto(base + "/@" + bizName);
    await B.waitFor("!!document.querySelector('.biz-profile svg.wings') && document.querySelector('h1').textContent.includes('Café Teste " + RUN + "')", "business page at /@name");
    // Acting: the Card page is the business's (banner, its own empty card).
    await A.goto(base + "/card");
    await A.waitFor("!!document.querySelector('.biz-banner') && document.getElementById('card-form').name.value === ''", "business card kept apart from yours");
    // Sync between managers (75c, server mode): A turns it on and fills in
    // the business card; A on a second device, acting as the business,
    // gets the same card.
    await A.goto(base + "/business");
    await A.evaluate("(() => { const f = document.querySelector('form.biz-sync'); f.mode.value = 'server'; f.requestSubmit(); return true; })()");
    // Wait for the saved page, not the form we just filled in (it says 'server' before the POST lands).
    await A.waitFor("document.body.dataset.actingSync === 'server' && document.querySelector('form.biz-sync') && document.querySelector('form.biz-sync').mode.value === 'server'", "business sync on (server key)", 15000);
    await A.goto(base + "/card");
    await A.waitFor("!!document.querySelector('.biz-banner') && !!document.getElementById('card-form')", "business card page, synced");
    await A.evaluate("(() => { const f = document.getElementById('card-form'); f.name.value = 'Café card " + RUN + "'; f.requestSubmit(); return true; })()");
    { // sync until 'on'; on failure, say what sync kept answering
      const seen = [];
      for (let i = 0; ; i++) {
        const st = await A.evaluate("window.kafumuDevice.sync()");
        seen.push(st);
        if (st === "on") break;
        if (i >= 40) { // say why: the page's acting state and what the vault answers
          const why = await A.evaluate("(() => { const d = document.body.dataset; const v = '/api/business/' + d.actingId + '/vault'; return fetch(v, { credentials: 'same-origin' }).then(r => r.text().then(t => 'actingId=' + d.actingId + ' actingSync=' + d.actingSync + ' signedIn=' + d.signedIn + ' GET ' + v + ' → ' + r.status + ' ' + t.slice(0, 120))); })()");
          throw new Error("business card never synced: " + seen.slice(0, 3).join(" ") + "… | " + why);
        }
        await sleep(500);
      }
    }
    // The business's own named link (76b): on, then its @name page offers
    // Connect, which leads a visitor into connecting with the business.
    await A.goto(base + "/card");
    await A.waitFor("!!document.getElementById('handle-on') && document.getElementById('handle-url').value.endsWith('/@" + bizName + "')", "business named link offered on its card page");
    await A.evaluate("navigator.share = undefined; document.getElementById('handle-on').click(); true");
    await A.waitFor("document.getElementById('handle-on').textContent.startsWith('✓')", "business named link live");
    await B.goto(base + "/@" + bizName);
    await B.waitFor("!!document.querySelector('.biz-profile a[href^=\"/c?from=" + bizName + "\"]')", "Connect on the business's @name page");
    await B.evaluate("document.querySelector('.biz-profile a[href^=\"/c?from=\"]').click(); true");
    await B.waitFor("location.pathname === '/c' && location.search.includes('from=" + bizName + "')", "visitor lands on connecting with the business");
    await B.waitFor("(document.getElementById('accept-from') || {}).textContent?.includes('🏢 @" + bizName + "')", "connect page says it's a business");
    // Findable like a person (76c): the business shows up among the people
    // of its area, marked as a business.
    await A.goto(base + "/findable");
    await A.evaluate("(() => { const f = document.querySelector('form[action=\"/account/profile\"]'); f.cell.value = '6fg222'; f.bio.value = 'Kafo kaj libroj " + RUN + "'; f.visible_hours.value = '12'; f.requestSubmit(); return true; })()");
    await A.waitFor("location.pathname === '/findable' && document.querySelector('form[action=\"/account/profile\"]').bio.value === 'Kafo kaj libroj " + RUN + "'", "business profile saved");
    for (let i = 0; ; i++) { // B's browser may hold a 30-second-old bundle
      await B.goto(base + "/?cell=6fg222");
      try { await B.waitFor("document.getElementById('feed').textContent.includes('@" + bizName + " 🏢')", "business findable among the people", 8000); break; }
      catch (e) { if (i >= 6) throw e; }
    }
    // Its public inbox (76c-2): A opens it while acting; B writes to the
    // business; A, acting as it, reads it in the business's Contacts.
    await A.goto(base + "/findable");
    await A.evaluate("(() => { document.getElementById('inbox-bits').value = '3'; const on = document.getElementById('inbox-on'); on.checked = true; on.onchange(); return true; })()");
    await A.waitFor("document.getElementById('inbox-status').textContent.length > 1", "business inbox opened");
    for (let i = 0; ; i++) {
      await B.goto(base + "/?cell=6fg222");
      try { await B.waitFor("[...document.querySelectorAll('#feed li')].some(li => li.textContent.includes('@" + bizName + "') && li.textContent.includes('🏢') && [...li.querySelectorAll('button')].find(b => b.textContent.startsWith('✉️')))", "write button on the business", 8000); break; }
      catch (e) { if (i >= 8) throw e; }
    }
    await B.evaluate("(() => { const li = [...document.querySelectorAll('#feed li')].find(l => l.textContent.includes('@" + bizName + "') && l.textContent.includes('🏢')); [...li.querySelectorAll('button')].find(b => b.textContent.startsWith('✉️')).click(); li.querySelector('textarea').value = 'biz inbox hello " + RUN + "'; li.querySelector('form').requestSubmit(); return true; })()");
    await B.waitFor("[...document.querySelectorAll('#feed li form p')].some(p => /\\(\\d+ s/.test(p.textContent))", "message to the business sent", 60000);
    await A.goto(base + "/contacts");
    await A.waitFor("!!document.querySelector('.biz-banner') && document.getElementById('inbox-msgs').textContent.includes('biz inbox hello " + RUN + "')", "the business reads its inbox", 20000);
    const aLink = await (async () => { await A.goto(base + "/account"); return A.evaluate("document.querySelector('.magic input').value"); })();
    const A2 = await browser(9339);
    try {
      await A2.goto(aLink.replace(/^https?:\/\/[^/]+/, base));
      await A2.goto(base + "/account");
      await A2.waitFor("!![...document.querySelectorAll('form.use-as button')].find(b => b.textContent.includes('Café Teste " + RUN + "'))", "A's second device sees the business");
      await A2.evaluate("[...document.querySelectorAll('form.use-as button')].find(b => b.textContent.includes('Café Teste " + RUN + "')).click(); true");
      await A2.waitFor("!!document.querySelector('nav a.acting')", "second device acting as the business");
      await A2.goto(base + "/card");
      await A2.waitFor("document.getElementById('card-form').name.value === 'Café card " + RUN + "'", "business card arrived on the second device", 20000);
    } finally { A2.close(); }
    // Private mode (75c-2): the server forgets the key; a new device of a
    // manager asks with a code, a device that has the key sees the same code
    // and sends it; the new device then gets the business card.
    await A.goto(base + "/business");
    await A.evaluate("(() => { const f = document.querySelector('form.biz-sync'); f.mode.value = 'private'; f.requestSubmit(); return true; })()");
    await A.waitFor("document.querySelector('form.biz-sync') && document.querySelector('form.biz-sync').mode.value === 'private'", "business sync private");
    const A3 = await browser(9340);
    try {
      await A3.goto(aLink.replace(/^https?:\/\/[^/]+/, base));
      await A3.goto(base + "/account");
      await A3.waitFor("!![...document.querySelectorAll('form.use-as button')].find(b => b.textContent.includes('Café Teste " + RUN + "'))", "third device sees the business");
      await A3.evaluate("[...document.querySelectorAll('form.use-as button')].find(b => b.textContent.includes('Café Teste " + RUN + "')).click(); true");
      await A3.waitFor("!!document.querySelector('nav a.acting')", "third device acting");
      await A3.goto(base + "/business");
      try { await A3.waitFor("!!document.querySelector('#bizkey .bizkey-need')", "third device asks for the key, with a code", 20000); }
      catch (e) { // say why: the page's acting state, the key panel, and what the key-request API answers
        const why = await A3.evaluate("(() => { const d = document.body.dataset, k = document.getElementById('bizkey'); return fetch('/api/business/' + d.actingId + '/keyreq', { credentials: 'same-origin' }).then(r => r.text().then(t => 'actingSync=' + d.actingSync + ' bizkey=' + (k ? JSON.stringify(k.innerText.slice(0, 120)) + (k.hidden ? ' (hidden)' : '') : 'none') + ' GET keyreq → ' + r.status + ' ' + t.slice(0, 160))); })()");
        throw new Error(e.message.split(';')[0] + " | " + why);
      }
      const code = await A3.evaluate("document.querySelector('#bizkey .bizkey-need').textContent.match(/\\d{3} \\d{3}/)[0]");
      await A.goto(base + "/business");
      await A.waitFor("[...document.querySelectorAll('#bizkey p')].some(p => p.textContent.includes('" + code + "') && p.querySelector('button'))", "the key-holding device sees the same code", 30000);
      await A.evaluate("[...document.querySelectorAll('#bizkey p')].find(p => p.textContent.includes('" + code + "')).querySelector('button').click(); true");
      await A3.waitFor("window.kafumuDevice.store.get('syncKey').then(k => !!k)", "third device received the key", 30000);
      await A3.goto(base + "/card");
      await A3.waitFor("document.getElementById('card-form').name.value === 'Café card " + RUN + "'", "business card on the third device (private key)", 20000);
    } finally { A3.close(); }
    // Switch back to yourself from the account page.
    await A.goto(base + "/account");
    await A.evaluate("document.querySelector('form.use-as button[value=\"\"]').click(); true");
    await A.waitFor("location.pathname === '/account' && !document.querySelector('nav a.acting')", "switched back to yourself");
    await A.goto(base + "/card");
    await A.waitFor("!document.querySelector('.biz-banner') && document.getElementById('card-form').name.value !== ''", "your own card back after switching");
  }

  // Discoverable: A names itself, speaks Esperanto, becomes visible; B sees A.
  const nick = "bt" + Date.now().toString(36);
  await A.goto(base + "/account");
  await A.evaluate(`(() => { const f = document.querySelector('form[action="/account/name"]'); f.username.value = "${nick}"; f.requestSubmit(); return true; })()`);
  await A.waitFor(`document.body.textContent.includes("@${nick}")`, "username set");
  // Being findable lives in its own tab now.
  await A.goto(base + "/findable");
  await A.waitFor("!!document.getElementById('profile-form')", "Findable tab");
  await A.evaluate(`(() => { const s = document.getElementById('add-lang'); s.value = 'epo'; s.onchange(); const f = document.getElementById('profile-form');
    f.cell.value = '6fg222'; f.visible_hours.value = '12'; f.where.value = 'test stand'; f.requestSubmit(); return true; })()`);
  await A.waitFor("document.querySelector('[name=where]') && document.querySelector('[name=where]').value === 'test stand' && !!document.querySelector('select[name=level_epo]')", "profile saved");
  for (let i = 0; ; i++) {
    await B.goto(base + "/?cell=6fg222");
    try { await B.waitFor(`document.getElementById('feed').textContent.includes("${nick}")`, "A in B's People", 8000); break; }
    catch (e) { if (i >= 10) throw e; }
  }
  // Named link: A turns on kafumu.com/@nick; B following it lands on Connect, "from @nick".
  await A.goto(base + "/card");
  await A.waitFor("!!document.getElementById('handle-on') && document.getElementById('handle-off').hidden", "named link starts off (on My card)");
  await A.evaluate("navigator.share = undefined; document.getElementById('handle-on').click(); true");
  await A.waitFor("document.getElementById('handle-on').textContent.startsWith('✓')", "named link live");
  await B.goto(base + "/@" + nick);
  await B.waitFor(`/^#v1\\./.test(location.hash) && !document.getElementById('accept-from').hidden && document.getElementById('accept-from').textContent.includes("@${nick}")`, "named link leads to connect");
  // A fresh visitor (B's service worker fetches with headless Chrome's own
  // user agent, which counts as a bot): A then sees "👀 someone opened it".
  { const V = await browser(9337); try { await V.goto(base + "/@" + nick); await sleep(1500); } finally { V.close(); } }
  await A.goto(base + "/card");
  await A.waitFor("!document.getElementById('handle-views').hidden && document.getElementById('handle-views').textContent.includes('👀')", "A sees someone opened the link", 20000);
  // Public inbox: A opens one at 3 bits; B writes from People with a card;
  // A reads it in Contacts and connects back.
  await A.goto(base + "/findable");
  await A.evaluate("(() => { document.getElementById('inbox-bits').value = '3'; const on = document.getElementById('inbox-on'); on.checked = true; on.onchange(); return true; })()");
  await A.waitFor("document.getElementById('inbox-status').textContent.length > 1", "inbox opened");
  for (let i = 0; ; i++) {
    await B.goto(base + "/?cell=6fg222");
    try { await B.waitFor(`[...document.querySelectorAll('#feed li')].some(li => li.textContent.includes("${nick}") && [...li.querySelectorAll('button')].find(b => b.textContent.startsWith('✉️')))`, "write button on A", 8000); break; }
    catch (e) { if (i >= 10) throw e; }
  }
  await B.evaluate(`(() => { const li = [...document.querySelectorAll('#feed li')].find(l => l.textContent.includes("${nick}")); [...li.querySelectorAll('button')].find(b => b.textContent.startsWith('✉️')).click();
    li.querySelector('textarea').value = 'Browser test: inbox hello'; li.querySelector('form').requestSubmit(); return true; })()`);
  await B.waitFor("[...document.querySelectorAll('#feed li form p')].some(p => /\\(\\d+ s/.test(p.textContent))", "inbox message sent", 60000);
  await A.goto(base + "/contacts");
  await A.waitFor("document.getElementById('inbox-msgs').textContent.includes('inbox hello')", "A reads the inbox message", 20000);
  await A.evaluate("document.querySelector('#inbox-msgs button.suggested').click()");
  await A.waitFor("document.getElementById('contacts').textContent.includes('Bea')", "connected back with Bea");

  // Hide again.
  await A.goto(base + "/findable");
  await A.evaluate("(() => { const f = document.getElementById('profile-form'); f.visible_hours.value = '0'; f.requestSubmit(); return true; })()");
  await sleep(800);


  // Move to a new device, bound to the account: B makes an account; C signs
  // in with B's link and asks; B sees the request and sends; C gets B's data.
  const C = await browser(9335);
  try {
    await B.goto(base + "/account");
    await B.waitFor("!!document.querySelector('form[action=\"/account/start\"]')", "B account start form");
    await B.evaluate("document.querySelector('form[action=\"/account/start\"]').requestSubmit()");
    await B.waitFor("!!document.querySelector('.magic input')", "B's account");
    const link = await B.evaluate("document.querySelector('.magic input').value");
    await C.goto(link.replace(/^https?:\/\/[^/]+/, base));
    await C.goto(base + "/contacts");
    // Signed in, but the sync key is still on B: C is asked to get it once.
    await C.waitFor("!document.getElementById('sync-needs-key').hidden", "C asked to fetch the sync key");
    await C.evaluate("document.getElementById('move-start').click()");
    await C.waitFor("document.getElementById('move-code').textContent.length > 0", "C's move code");
    const emoji = await C.evaluate("document.getElementById('move-code').textContent");
    await B.goto(base + "/contacts");
    await B.waitFor("!document.getElementById('move-offer').hidden", "B sees the move request");
    if (await B.evaluate("document.getElementById('move-offer-code').textContent") !== emoji) throw new Error("emoji differ");
    await B.evaluate("document.getElementById('move-send').click()");
    await C.waitFor("!document.getElementById('move-apply').hidden", "C received", 30000);
    await C.evaluate("document.getElementById('move-apply').click()");
    await sleep(2000);
    await C.waitFor("document.getElementById('contacts').textContent.includes('Ana')", "Ana moved to C");
    // Cards came along (one merge for moves and sync), and a rename on B
    // reaches C.
    await C.goto(base + "/card");
    await C.waitFor("document.getElementById('card-form').elements.name.value === 'Bea'", "B's card on C");
    await B.goto(base + "/card");
    await B.waitFor("document.getElementById('card-form').elements.name.value === 'Bea'", "B's card form");
    await B.evaluate("(() => { const f = document.getElementById('card-form'); f.elements.name.value = 'Bea " + RUN + "'; f.requestSubmit(); return true; })()");
    await sleep(4000);
    for (let i = 0; ; i++) {
      await C.goto(base + "/card");
      try { await C.waitFor("document.getElementById('card-form').elements.name.value === 'Bea " + RUN + "'", "B's renamed card on C", 6000); break; }
      catch (e) { if (i >= 3) throw e; }
    }
    // From now on B and C stay in sync by themselves: a note B writes shows
    // up on C; a contact C removes stays removed on B (tombstone).
    await B.goto(base + "/contacts");
    await B.waitFor("!document.getElementById('sync-on').hidden", "B syncing");
    await B.evaluate("(() => { const i = document.querySelector('#contacts li input:not(.chip-input):not(.alias)'); i.value = 'synced " + RUN + "'; i.dispatchEvent(new Event('change')); return true; })()");
    await sleep(4000);
    for (let i = 0; ; i++) {
      await C.goto(base + "/contacts");
      try { await C.waitFor("[...document.querySelectorAll('#contacts input')].some(i => i.value === 'synced " + RUN + "')", "B's note synced to C", 6000); break; }
      catch (e) { if (i >= 3) throw e; }
    }
    await C.evaluate("(() => { window.confirm = () => true; [...document.querySelectorAll('#contacts li')].find(li => [...li.querySelectorAll('input')].some(i => i.value === 'synced " + RUN + "')).querySelector('button.contrast').click(); return true; })()");
    await sleep(4000);
    for (let i = 0; ; i++) {
      await B.goto(base + "/contacts");
      await sleep(2500);
      if (!(await B.evaluate("[...document.querySelectorAll('#contacts input')].some(i => i.value === 'synced " + RUN + "')"))) break;
      if (i >= 3) throw new Error("contact removed on C came back on B");
    }
  } finally { C.close(); }

  // Connecting needs no data (Joop): D scans A's code with no name at all;
  // A gives D a name; D's card follows later over the same connection.
  const D = await browser(9336);
  try {
    // First visit, no location: "Are you in or near …?" from App Engine's
    // city header (set by hand locally; production sets its own).
    if (!/kafumu\.com/.test(base)) await D.send("Network.enable"), await D.send("Network.setExtraHTTPHeaders", { headers: { "X-Appengine-Citylatlong": "52.040000,5.665000" } });
    await D.goto(base + "/around");
    if (!/kafumu\.com/.test(base)) await D.waitFor("!document.getElementById('guess').hidden", "area guess offered");
    else { await sleep(2500); if (await D.evaluate("document.getElementById('guess').hidden")) console.log("note: no area guess for this connection"); }
    if (!/kafumu\.com/.test(base)) {
      await D.waitFor("document.getElementById('guess-q').textContent.includes('Ede')", "guess names Ede");
      await D.evaluate("document.getElementById('guess-yes').click()");
      await D.waitFor("document.getElementById('place-name').textContent === 'Ede'", "Yes shows Ede");
      // A newcomer reads what this is (82a); ✕ closes it for good.
      await D.waitFor("!document.getElementById('intro').hidden && document.getElementById('intro').textContent.includes('notice board')", "what this is, for a newcomer");
      await D.evaluate("document.querySelector('#intro .no').click(); true");
      await D.goto(base + "/around");
      await D.waitFor("document.getElementById('place-name').textContent === 'Ede' && document.getElementById('intro').hidden && !document.getElementById('help-again').hidden", "closed intro stays closed, ? offers it again");
      // Every page explains itself (87a): Contacts has its own line, closed apart from Around's.
      await D.goto(base + "/contacts");
      await D.waitFor("!document.getElementById('intro').hidden && document.getElementById('intro').dataset.help === 'contacts' && document.getElementById('intro').textContent.includes('connected with')", "Contacts explains itself");
      await D.goto(base + "/around");
      await D.waitFor("document.getElementById('intro').hidden", "Around still closed");
      await D.evaluate("document.getElementById('help-again').click(); true");
      await D.waitFor("!document.getElementById('intro').hidden && !!document.getElementById('tour-start')", "? brings it back, with 👀 Show me");
      await D.send("Network.setExtraHTTPHeaders", { headers: {} });
    }

    await A.goto(base + "/connect");
    await A.waitFor("!!document.querySelector('#qr svg')", "A's QR again");
    // A leaves Connect (app "closed" for this code) before D uses it: D's
    // hello waits in the mailbox, and A takes it in on opening Contacts.
    await A.goto(base + "/about");
    await D.goto(url);
    await D.waitFor("!document.getElementById('accept-area').hidden", "D can connect without a name");
    await D.evaluate("document.getElementById('do-connect').click()");
    await sleep(2000);
    await A.goto(base + "/contacts");
    await A.waitFor("!!document.querySelector('#contacts input.alias')", "A takes in D's hello from the queue", 30000);
    await D.waitFor("document.getElementById('accept-status').textContent.includes('Ana')", "D gets A's card later", 30000);
    await A.evaluate("(() => { const i = document.querySelector('#contacts input.alias'); i.value = 'Dee from the queue'; i.dispatchEvent(new Event('change')); return true; })()");
    await sleep(1000);
    await A.goto(base + "/contacts");
    await A.waitFor("[...document.querySelectorAll('#contacts input.alias')].some(i => i.value === 'Dee from the queue')", "A's own name for D kept");
    await D.evaluate(fill("name-form", { name: "Dee Late" }));
    await sleep(2000);
    for (let i = 0; ; i++) {
      await A.goto(base + "/contacts");
      try { await A.waitFor("document.getElementById('contacts').textContent.includes('Dee Late')", "D's late card arrives", 6000); break; }
      catch (e) { if (i >= 3) throw e; }
    }
    // D has a contact and a card but no account: pages suggest making one.
    await D.goto(base + "/?cell=6fg223");
    await D.waitFor("!!document.getElementById('sync-bar') && document.getElementById('sync-bar').textContent.includes('passkey')", "account nudge for D", 10000);
  } finally { D.close(); }
  // Leave no test accounts behind in production (they cluttered /admin).
  for (const X of [A, B]) {
    await X.evaluate("fetch('/account/delete', { method: 'POST', body: new URLSearchParams({ confirm: 'yes' }), credentials: 'same-origin' }).then(() => true)");
  }
  console.log("ok  area picker (search, 7×7 map, tap a block)");
  // Phones (Joop: "doesn't fit on mobile… check other possible overflows"):
  // at 390 px nothing may widen the page.
  await A.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  for (const pg of ["/business", "/account", "/meetups/new", "/card", "/?cell=6fg222", "/activity", "/oln", "/privacy", "/about", "/patrons"]) {
    await A.goto(base + pg);
    await sleep(600);
    const w = await A.evaluate("document.documentElement.scrollWidth");
    if (w > 390) throw new Error(pg + " is " + w + " px wide on a 390 px phone");
    // Every visible control has a name a screen reader can say.
    const unnamed = await A.evaluate(`[...document.querySelectorAll('button, a[href], [role=button], input:not([type=hidden]), select, textarea')]
      .filter(el => !el.closest('[hidden]') && el.offsetParent !== null)
      .filter(el => !(el.getAttribute('aria-label') || el.getAttribute('title') || (el.labels && el.labels[0] && el.labels[0].textContent.trim()) || el.getAttribute('placeholder') || '').trim()
        && !(el.textContent || '').replace(/[\\p{Extended_Pictographic}\\uFE0F×✎+→↗⚑▶◀]/gu, '').trim()
        && !(el.tagName === 'INPUT' && el.value))
      .map(el => el.tagName + '.' + (typeof el.className === 'string' ? el.className.split(' ')[0] : '') + ' "' + el.textContent.trim().slice(0, 4) + '"')`);
    if (unnamed.length) throw new Error(pg + ": controls without a name: " + unnamed.join(", "));
  }
  await A.send("Emulation.clearDeviceMetricsOverride");
  console.log("ok  connect pages in two browsers (A shows, B follows a short code, both connected, both on Contacts, unticked field withheld, signal sent and seen, chat both ways, moved to a new device + synced both ways (card rename, note, removal), first-visit area guess + account nudge + connected without a card while A was away (queued) + named + late card, meetup hosted and seen, business account + switched to it (account page swaps) + host as preselected + own @name page + separate business card + its own named link (Connect on its page) + findable like a person + its public inbox + synced to a second manager device (server key) + handed the key to a third device with a matching code (private) + switched back, findable profile seen, named link, paid inbox message + connect back, OLN message + private answer both ways + reaction + elsewhere + travelling + tour + report + question/answer + composer tag suggestions + local themes + filter chips (event, language → learn, own subject pinned/unpinned) + views + coffee Join + fits a 390 px phone, every control named)");
} catch (e) {
  console.error("FAIL", e.message); process.exitCode = 1;
} finally { A.close(); B.close(); }
