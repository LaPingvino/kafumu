// Chat interaction contract (tickets #34-#39 follow-up): the behaviours
// screenshots kept catching by eye — dock parks (not removes) the room,
// close returns to overview, theme/eye toggles work and persist, the
// channel menu offers everywhere/local/place/topic/nick, joining a
// topic threads a side chip, desktop main is a dock window in
// the personal-chat row over the overview (ticket #40). Phone + desktop.
// Usage: CHROME_BIN=... node test/chat_interaction_test.mjs http://localhost:18081
import { browser, sleep } from "./cdp.mjs";
const base = process.argv[2] || "http://localhost:18081";
const b = await browser(19342);
let fails = 0;
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? " — " + detail : ""));
  if (!ok) fails++;
};
const ev = (expr) => b.evaluate(expr);
try {
  await b.send("Emulation.setDeviceMetricsOverride",
    { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await b.goto(base + "/?cell=6fg222");
  await b.waitFor("!!document.querySelector('#ticker-eye')", "header");
  await sleep(1200);
  check("dock bar present", await ev("!document.querySelector('#side-bar').hidden"));
  check("main toggle present", await ev("!!document.querySelector('.chat-toggle-main')"));
  // Eye hides and re-shows the rolling line.
  await ev("document.querySelector('#ticker-eye').click()");
  check("eye hides ticker", await ev("document.querySelector('#ticker').classList.contains('off')"));
  await ev("document.querySelector('#ticker-eye').click()");
  check("eye re-shows ticker", await ev("!document.querySelector('#ticker').classList.contains('off')"));
  // Theme picker rectangle (ticket #46): 20 swatches, light/dark/system.
  await ev("document.querySelector('#theme-pick-btn').click()");
  await sleep(200);
  check("theme panel 20 swatches", await ev(
    "document.querySelectorAll('#theme-panel .theme-swatch').length===20 && !document.querySelector('#theme-panel').hidden"));
  check("theme modes light/dark/system", await ev(
    "document.querySelectorAll('#theme-panel .theme-modes button').length===3"));
  await ev("document.querySelector('#theme-panel .theme-swatch[data-theme=ocean]').click()");
  check("theme triggers", await ev("document.documentElement.dataset.chatTheme==='ocean' && localStorage.getItem('kafumu.chatTheme')==='ocean'"));
  await ev("document.querySelector('#theme-panel .theme-modes button[data-mode=dark]').click()");
  check("dark mode pins", await ev("document.documentElement.dataset.theme==='dark'"));
  await ev("document.querySelector('#theme-panel .theme-modes button[data-mode=system]').click()");
  check("system mode follows device", await ev("!document.documentElement.dataset.theme"));
  await ev("document.querySelector('#theme-panel .theme-swatch[data-theme=white]').click()");
  await ev("document.querySelector('#theme-pick-btn').click()");
  // Menu: everywhere, local, place, topic, nick.
  await ev("document.querySelector('#chan-menu-btn').click()");
  await sleep(300);
  const menu = await ev("document.querySelector('#chan-menu').innerText");
  check("menu has #everywhere", menu.includes("#everywhere"), menu.slice(0,120));
  check("menu place+topic forms", await ev(
    "document.querySelectorAll('#chan-menu form').length>=3"));
  check("menu nick form", await ev("!!document.querySelector('#chan-menu .chan-nick-input')"));
  check("menu away-notify toggle (ticket #45)", await ev(
    "[...document.querySelectorAll('#chan-menu .chan-row')].some(r=>r.textContent.includes('🔕')||r.textContent.includes('🔔'))"));
  // Ticket #47: notifications configurable — modes, per-room, everywhere.
  await ev("localStorage.setItem('kafumu.notifyAway','1');document.querySelector('#chan-menu-btn').click()");
  await sleep(200);
  await ev("document.querySelector('#chan-menu-btn').click()");
  await sleep(300);
  check("notify config modes", await ev(
    "document.querySelectorAll('#chan-menu .notify-modes button').length===3"));
  check("notify config everywhere+rooms", await ev(
    "!!document.querySelector('#chan-menu .notify-everywhere') && document.querySelectorAll('#chan-menu .notify-rooms button').length>=1"));
  await ev("document.querySelector('#chan-menu .notify-modes button[data-notify-mode=silent]').click()");
  await sleep(200);
  check("notify mode silent stored", await ev(
    "JSON.parse(localStorage.getItem('kafumu.notifyConfig')).mode==='silent'"));
  await ev("document.querySelector('#chan-menu .notify-everywhere').click()");
  await sleep(200);
  check("notify everywhere opt-in stored", await ev(
    "JSON.parse(localStorage.getItem('kafumu.notifyConfig')).everywhere===true"));
  await ev("document.querySelector('#chan-menu .notify-rooms button').click()");
  await sleep(200);
  check("notify room muted stored", await ev(
    "Object.values(JSON.parse(localStorage.getItem('kafumu.notifyConfig')).rooms).includes(false)"));
  await ev("localStorage.removeItem('kafumu.notifyConfig');localStorage.removeItem('kafumu.notifyAway')");
  // Ticket #44: one picker, fills the phone screen and scrolls.
  const pm = await ev(`(()=>{const m=document.querySelector('#chan-menu');
    const r=m.getBoundingClientRect();
    return {n:document.querySelectorAll('#chan-menu').length,
      copies:document.querySelectorAll('.banner-menu').length,
      l:r.left,t:r.top,w:r.width,h:r.height,vw:innerWidth,vh:innerHeight,
      oy:getComputedStyle(m).overflowY, x:!!m.querySelector('.chan-x')};})()`);
  check("phone picker one, fills screen", pm.n===1 && pm.copies===0 &&
    pm.l===0 && pm.t===0 && Math.abs(pm.w-pm.vw)<2 && Math.abs(pm.h-pm.vh)<2 && pm.x,
    JSON.stringify(pm));
  check("phone picker scrolls", pm.oy==="auto", pm.oy);
  await ev(`(()=>{const i=document.querySelector('#chan-menu .chan-nick-input');
    i.value='testnick'; i.form.requestSubmit();})()`);
  await sleep(300);
  check("nick set", await ev("localStorage.getItem('kafumu.nick')==='testnick'"));
  // Join topic via menu field -> side chip + title.
  await ev("document.querySelector('#chan-menu-btn').click()");
  await sleep(300);
  await ev(`(()=>{const forms=[...document.querySelectorAll('#chan-menu form')];
    const f=forms[forms.length-1]; f.querySelector('input').value='esperanto'; f.requestSubmit();})()`);
  await sleep(800);
  check("topic opens chat", await ev("document.body.classList.contains('chat-open')"));
  check("overview hidden while chat", await ev(
    "getComputedStyle(document.querySelector('main')).display==='none'"));
  check("topic is the room", await ev(
    "document.querySelector('.banner-topic').textContent.includes('#esperanto')"),
    await ev("document.querySelector('.banner-topic').textContent"));
  check("nick shown in head", await ev(
    "document.querySelector('.banner-nickbtn').textContent.includes('testnick')"));
  // Ticket #48: #languages is a subject room (not a #lang… tag), and
  // switching rooms renames topic + invite at once, no stale #esperanto.
  await ev("window.kafumuOpenChat('#languages')");
  await sleep(800);
  const langRoom = await ev(`(()=>({topic:document.querySelector('.banner-topic').textContent,
    invite:document.querySelector('.banner-invite').textContent}))()`);
  check("languages room names itself", langRoom.topic.includes("#languages") &&
    langRoom.invite.includes("#languages") && !langRoom.invite.includes("#esperanto"),
    JSON.stringify(langRoom));
  // Ticket #49: #nickname is a subject room too (protocol tags carry a
  // colon: #nick:<name>), not nick "name".
  await ev("window.kafumuOpenChat('#nickname')");
  await sleep(800);
  const nickRoom = await ev(`(()=>({topic:document.querySelector('.banner-topic').textContent,
    invite:document.querySelector('.banner-invite').textContent}))()`);
  check("nickname room names itself", nickRoom.topic.includes("#nickname") &&
    nickRoom.invite.includes("#nickname"),
    JSON.stringify(nickRoom));
  await ev("window.kafumuOpenChat('#esperanto')");
  await sleep(800);
  // Dock: parks exact room, chip restores it (ticket #34/#35).
  await ev("document.querySelector('.banner-min').click()");
  await sleep(400);
  check("dock closes surface", await ev("!document.body.classList.contains('chat-open')"));
  check("overview back", await ev(
    "getComputedStyle(document.querySelector('main')).display!=='none'"));
  const chip = await ev("document.querySelector('.side-chip.main').textContent");
  check("dock chip keeps room", chip.includes("esperanto"), chip);
  await ev("document.querySelector('.side-chip.main').click()");
  await sleep(600);
  check("chip restores room", await ev(
    "document.body.classList.contains('chat-open') && document.querySelector('.banner-topic').textContent.includes('#esperanto')"));
  // Close returns to overview, room not docked.
  await ev("document.querySelector('.banner-close').click()");
  await sleep(400);
  check("close returns", await ev("!document.body.classList.contains('chat-open')"));
  // Top-bar line opens chat.
  await ev("document.querySelector('.ticker-line').click()");
  await sleep(600);
  check("ticker line opens chat", await ev("document.body.classList.contains('chat-open')"));
  await ev("document.querySelector('.banner-close').click()");
  // Desktop round: geometry + no overflow.
  await b.send("Emulation.setDeviceMetricsOverride",
    { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await b.goto("about:blank"); await b.goto(base + "/?cell=6fg222#chat");
  await sleep(1800);
  const m = await ev(`(()=>{const q=s=>document.querySelector(s);
    const r=s=>{const x=q(s).getBoundingClientRect();return{l:x.left,r:x.right,t:x.top,b:x.bottom,w:x.width,h:x.height};};
    return {log:r('.banner-log'),win:r('.chat-main'),bar:r('#side-bar'),
      docW:document.documentElement.scrollWidth,vw:innerWidth,vh:innerHeight,
      overview:getComputedStyle(q('main')).display,
      bubbles:document.querySelectorAll('.banner-log .bubble').length,
      open:document.body.classList.contains('chat-open'),
      theme:document.documentElement.dataset.chatTheme};})()`);
  check("desktop #chat opens", m.open);
  // Ticket #40: a dock window like the personal chats, not full-screen.
  check("desktop chat is a dock window", m.win.w >= 330 && m.win.w <= 350 &&
    Math.abs(m.win.r - (m.vw - 16)) < 2 && m.win.h <= 490,
    `win ${Math.round(m.win.l)}..${Math.round(m.win.r)} h=${Math.round(m.win.h)}`);
  check("desktop window above bottom bar", Math.abs(m.win.b - m.bar.t) < 2,
    `win b=${Math.round(m.win.b)} bar t=${Math.round(m.bar.t)}`);
  check("desktop overview stays visible", m.overview !== "none", m.overview);
  check("desktop IRC log, no bubbles", m.bubbles === 0 && m.log.h > 200,
    `bubbles=${m.bubbles} log h=${Math.round(m.log.h)}`);
  check("desktop no h-overflow", m.docW <= m.vw + 1, `docW=${m.docW}`);
  check("theme persisted", m.theme === "white", m.theme);
  // Ticket #44: same picker floats under the header on desktop,
  // whichever trigger opened it — not full-width, not in the dock.
  const pickerRect = `(()=>{const m=document.querySelector('#chan-menu');
    const r=m.getBoundingClientRect();
    const head=document.querySelector('.headerbar').getBoundingClientRect();
    return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height,
      headB:head.bottom,vw:innerWidth,vh:innerHeight,hidden:m.hidden,
      oy:getComputedStyle(m).overflowY,
      inChat:!!document.querySelector('.chat-main #chan-menu'),
      inHead:!!document.querySelector('.headerbar #chan-menu')};})()`;
  await ev("document.querySelector('.banner-chan').click()");
  await sleep(300);
  const dp1 = await ev(pickerRect);
  check("desktop picker floats under header", !dp1.hidden && !dp1.inChat && !dp1.inHead &&
    dp1.w>=410 && dp1.w<=430 && dp1.l===12 && dp1.t>=dp1.headB && dp1.b<=dp1.vh-8,
    JSON.stringify(dp1));
  check("desktop picker scrolls inside", dp1.oy==="auto", dp1.oy);
  await ev("document.querySelector('#chan-menu .chan-x').click()");
  await sleep(200);
  check("picker close button", await ev("document.querySelector('#chan-menu').hidden"));
  await ev("document.querySelector('#chan-menu-btn').click()");
  await sleep(300);
  const dp2 = await ev(pickerRect);
  check("same picker from top bar", Math.abs(dp2.l-dp1.l)<2 && Math.abs(dp2.t-dp1.t)<2 &&
    Math.abs(dp2.w-dp1.w)<2, JSON.stringify(dp2));
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  await sleep(200);
  check("picker Escape closes, chat stays", await ev(
    "document.querySelector('#chan-menu').hidden && document.body.classList.contains('chat-open')"));
  // A personal-style window joins the same row, left of main, no overlap,
  // and opening it does not minimise main (nor the other way round).
  await ev("window.kafumuChat.open('r:0123456789')");
  await sleep(1500);
  const row = await ev(`(()=>{const q=s=>document.querySelector(s);
    const main=q('.chat-main').getBoundingClientRect();
    const w=q('.chat-window[data-thread="r:0123456789"]');
    const wr=w&&w.getBoundingClientRect();
    return {mainOpen:document.body.classList.contains('chat-open'),
      mainL:main.left, mainR:main.right,
      win:wr?{l:wr.left,r:wr.right,hidden:w.hidden}:null};})()`);
  check("personal window beside main", !!row.win && !row.win.hidden &&
    row.win.r <= row.mainL + 1 && row.mainOpen,
    JSON.stringify(row));
  // Ticket #41: ⛶ full screen on main and on the personal window,
  // toggling back to the exact dock slot; Escape exits full screen.
  await ev("document.querySelector('.banner-full').click()");
  await sleep(400);
  const fs = await ev(`(()=>{const r=document.querySelector('.chat-main').getBoundingClientRect();
    return {w:r.width,h:r.height,vw:innerWidth,vh:innerHeight,
      pressed:document.querySelector('.banner-full').getAttribute('aria-pressed')};})()`);
  check("main fullscreen fills screen", Math.abs(fs.w-fs.vw)<2 && Math.abs(fs.h-fs.vh)<2 && fs.pressed==="true", JSON.stringify(fs));
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  await sleep(400);
  check("main Escape exits fullscreen, stays open", await ev(
    "document.body.classList.contains('chat-open') && !document.querySelector('.chat-main').classList.contains('chat-fullscreen')"));
  await ev("document.querySelector('.chat-window[data-thread=\"r:0123456789\"] .win-full').click()");
  await sleep(400);
  const pf = await ev(`(()=>{const w=document.querySelector('.chat-window[data-thread="r:0123456789"]');
    const r=w.getBoundingClientRect();
    return {w:r.width,h:r.height,vw:innerWidth,vh:innerHeight,mainOpen:document.body.classList.contains('chat-open')};})()`);
  check("personal fullscreen fills screen", Math.abs(pf.w-pf.vw)<2 && Math.abs(pf.h-pf.vh)<2 && pf.mainOpen, JSON.stringify(pf));
  await ev("document.querySelector('.chat-window[data-thread=\"r:0123456789\"] .win-full').click()");
  await sleep(400);
  check("personal back in dock slot", await ev(`(()=>{const w=document.querySelector('.chat-window[data-thread="r:0123456789"]');
    const r=w.getBoundingClientRect(); return !w.classList.contains('chat-fullscreen') && r.width>=330 && r.width<=350;})()`));
  await ev("window.kafumuChat.close('r:0123456789')");
  await sleep(400);
  check("main survives personal close", await ev(
    "document.body.classList.contains('chat-open')"));
  // Ticket #42: share the theme chat — 🔗 hands out /room/<topic>,
  // and landing on that link joins + opens exactly that room.
  await ev(`window.__shared=null; Object.defineProperty(navigator,'share',
    {configurable:true,value:(d)=>{window.__shared=d; return Promise.resolve();}});`);
  await ev("window.kafumuOpenChat('#esperanto')");
  await sleep(600);
  check("share button present", await ev("!!document.querySelector('.banner-share')"));
  await ev("document.querySelector('.banner-share').click()");
  await sleep(300);
  const shared = await ev("window.__shared && window.__shared.url");
  check("share url is room link", !!shared && shared.endsWith("/room/esperanto"), String(shared));
  await b.goto(base + "/room/coffee");
  await b.waitFor("!!document.querySelector('.banner-topic')", "room page");
  await sleep(1200);
  check("room link opens chat", await ev("document.body.classList.contains('chat-open')"));
  check("room link joins topic", await ev(
    "document.querySelector('.banner-topic').textContent.includes('#coffee')"),
    await ev("document.querySelector('.banner-topic').textContent"));
  check("room link has og preview", await ev(
    "!!document.querySelector('meta[property=\"og:title\"]') && document.querySelector('meta[property=\"og:title\"]').content.includes('#coffee')"));
} finally { b.close(); }
if (fails) { console.error(fails + " interaction check(s) failed"); process.exit(1); }
console.log("chat interaction contract ok");
