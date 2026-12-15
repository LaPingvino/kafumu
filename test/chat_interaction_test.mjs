// Chat interaction contract (tickets #34-#39 follow-up): the behaviours
// screenshots kept catching by eye — dock parks (not removes) the room,
// close returns to overview, theme/eye toggles work and persist, the
// channel menu offers everywhere/local/place/topic/nick, joining a
// topic threads a side chip. Phone + desktop rounds.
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
  // Theme switch triggers + persists.
  await ev(`(()=>{const s=document.querySelector('.chat-theme-sel');s.value='white';
    s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  check("theme triggers", await ev("document.documentElement.dataset.chatTheme==='white'"));
  // Menu: everywhere, local, place, topic, nick.
  await ev("document.querySelector('#chan-menu-btn').click()");
  await sleep(300);
  const menu = await ev("document.querySelector('#chan-menu').innerText");
  check("menu has #everywhere", menu.includes("#everywhere"), menu.slice(0,120));
  check("menu place+topic forms", await ev(
    "document.querySelectorAll('#chan-menu form').length>=3"));
  check("menu nick form", await ev("!!document.querySelector('#chan-menu .chan-nick-input')"));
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
  check("title is topic", await ev(
    "document.querySelector('.banner-title').textContent.includes('esperanto')"),
    await ev("document.querySelector('.banner-title').textContent"));
  check("nick shown in head", await ev(
    "document.querySelector('.banner-nickbtn').textContent.includes('testnick')"));
  // Dock: parks exact room, chip restores it (ticket #34/#35).
  await ev("document.querySelector('.banner-back').click()");
  await sleep(400);
  check("dock closes surface", await ev("!document.body.classList.contains('chat-open')"));
  check("overview back", await ev(
    "getComputedStyle(document.querySelector('main')).display!=='none'"));
  const chip = await ev("document.querySelector('.side-chip.main').textContent");
  check("dock chip keeps room", chip.includes("esperanto"), chip);
  await ev("document.querySelector('.side-chip.main').click()");
  await sleep(600);
  check("chip restores room", await ev(
    "document.body.classList.contains('chat-open') && document.querySelector('.banner-title').textContent.includes('esperanto')"));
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
    const r=s=>{const x=q(s).getBoundingClientRect();return{w:x.width,h:x.height,b:x.bottom};};
    return {log:r('.banner-log'),docW:document.documentElement.scrollWidth,vw:innerWidth,
      open:document.body.classList.contains('chat-open'),
      theme:document.documentElement.dataset.chatTheme};})()`);
  check("desktop #chat opens", m.open);
  check("desktop log stretches", m.log.h > 300, `h=${Math.round(m.log.h)}`);
  check("desktop no h-overflow", m.docW <= m.vw + 1, `docW=${m.docW}`);
  check("theme persisted", m.theme === "white", m.theme);
} finally { b.close(); }
if (fails) { console.error(fails + " interaction check(s) failed"); process.exit(1); }
console.log("chat interaction contract ok");
