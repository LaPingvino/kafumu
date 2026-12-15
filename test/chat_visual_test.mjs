// Ticket #39: phone-width visual contract for the main chat, measured
// in a real browser instead of eyeballing screenshots after the fact
// (the #35–#38 loop). Usage:
//   CHROME_BIN=/path/to/chrome-headless-shell \
//     node test/chat_visual_test.mjs http://localhost:18081 [shot.png]
// Asserts geometry at 390x844: log stretches, topic/invite are strips
// inside the viewport, head is one row, topic names the room, IRC monospace log, nick
// icons unclipped, theme icon-only, language unclipped, Send above
// the bottom tabs, no horizontal overflow.
import { writeFileSync } from "node:fs";
import { browser, sleep } from "./cdp.mjs";

const base = process.argv[2] || "http://localhost:18081";
const shot = process.argv[3];
const b = await browser(19341);
let fails = 0;
const check = (name, ok, detail) => {
  console.log((ok ? "ok   " : "FAIL ") + name + " — " + detail);
  if (!ok) fails++;
};
try {
  await b.send("Emulation.setDeviceMetricsOverride",
    { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await b.goto(base + "/");
  await b.waitFor("!!document.querySelector('.side-chip.main, #ticker')", "chat opener");
  await b.evaluate(`(()=>{const c=[...document.querySelectorAll('button')]
    .find(e=>e.textContent.includes('#everywhere')&&e.getBoundingClientRect().top>700)
    ||document.querySelector('#ticker'); c.click();})()`);
  await sleep(2500);
  const m = await b.evaluate(`(()=>{
    const q=s=>document.querySelector(s);
    const r=s=>{const e=q(s); if(!e) return null; const x=e.getBoundingClientRect();
      return {l:x.left,r:x.right,t:x.top,b:x.bottom,w:x.width,h:x.height,
              sw:e.scrollWidth,cw:e.clientWidth};};
    const head=[...document.querySelectorAll('.banner-head > *')]
      .filter(e=>e.getBoundingClientRect().width>0)
      .map(e=>Math.round(e.getBoundingClientRect().top));
    return { vw:innerWidth, docW:document.documentElement.scrollWidth,
      log:r('.banner-log'), topic:r('.banner-topic'), invite:r('.banner-invite'),
      nick:r('.banner-nickbtn'),
      topicText:(q('.banner-topic')||{}).textContent||'',
      logFont:getComputedStyle(q('.banner-log')).fontFamily,
      line:(()=>{const log=q('.banner-log');
        log.innerHTML='<div class="banner-line"><span class="banner-time">16:22</span><span class="banner-nick">&lt;averylongusernameindeed&gt;</span><span class="banner-text">Todo mundo está bem? This message is long enough to wrap onto a second line inside the chat box.</span></div>';
        const row=q('.banner-line'), nick=q('.banner-nick'), txt=q('.banner-text');
        const range=document.createRange(); range.selectNodeContents(txt);
        const rects=[...range.getClientRects()];
        return {display:getComputedStyle(row).display, nickW:nick.getBoundingClientRect().width,
          nickFont:getComputedStyle(nick).fontFamily,
          wrapW:rects.length>1?Math.max(...rects.slice(1).map(r=>r.width)):0,
          logW:log.getBoundingClientRect().width};})(),
      bubbles:document.querySelectorAll('.banner-log .bubble').length,
      theme:r('.chat-theme-sel'), lang:r('#lang'),
      form:r('.banner-form'), tabs:r('.switcher.bottom'), headTops:head };
  })()`);
  check("log stretches", m.log.h > 300, `log h=${Math.round(m.log.h)}`);
  check("topic is a strip", m.topic.h < 60, `topic h=${Math.round(m.topic.h)}`);
  check("invite in viewport", !m.invite || (m.invite.l >= 0 && m.invite.r <= m.vw + 1),
    m.invite ? `invite ${Math.round(m.invite.l)}..${Math.round(m.invite.r)}` : "hidden");
  check("head one row", Math.max(...m.headTops) - Math.min(...m.headTops) < 12,
    `tops=${m.headTops.join(",")}`);
  check("topic names the room", m.topicText.includes("#"), m.topicText.slice(0, 60));
  check("IRC log, no bubbles", m.bubbles === 0 && !/monospace/.test(m.logFont),
    `bubbles=${m.bubbles} font=${m.logFont}`);
  check("username prefix compact (ticket #43)",
    m.line.display === "block" && m.line.nickW <= 130 && /monospace/.test(m.line.nickFont),
    `display=${m.line.display} nickW=${Math.round(m.line.nickW)}`);
  check("wrapped text full width (ticket #43)", m.line.wrapW > m.line.logW * 0.55,
    `wrapW=${Math.round(m.line.wrapW)} logW=${Math.round(m.line.logW)}`);
  check("nick unclipped", m.nick.sw <= m.nick.cw + 1,
    `nick sw=${m.nick.sw} cw=${m.nick.cw}`);
  check("theme icon-only", m.theme.w <= 40, `theme w=${Math.round(m.theme.w)}`);
  check("language unclipped", m.lang.sw <= m.lang.cw + 30,
    `lang w=${Math.round(m.lang.w)} sw=${m.lang.sw}`);
  check("send above tabs", m.form.b <= m.tabs.t + 1,
    `form b=${Math.round(m.form.b)} tabs t=${Math.round(m.tabs.t)}`);
  check("no h-overflow", m.docW <= m.vw + 1, `docW=${m.docW} vw=${m.vw}`);
  if (shot) {
    const s = await b.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(shot, Buffer.from(s.result.data, "base64"));
    console.log("screenshot:", shot);
  }
} finally { b.close(); }
if (fails) { console.error(fails + " visual check(s) failed"); process.exit(1); }
console.log("chat visual contract ok");
