package handler

import (
	"os"
	"strings"
	"testing"
)

// Ticket #37: phone chat head crowding truncated Meet to "et sor".
// Audit found no banner/chat-head tests at all; this pins the contract:
// Meet label is a hideable span (dice + aria/title remain on phone),
// the duplicate 📍 picker hides on phone, theme select clips not ellipsises.
func TestChatHeadPhoneContract(t *testing.T) {
	base, err := os.ReadFile("../../templates/base.html")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`class="meet-label"`,
		`aria-label="{{ts .Lang "js.banner_meet"}}"`,
		`class="banner-chan pill-sm"`,
		`class="banner-nickbtn pill-sm"`,
		`class="banner-close pill-sm"`,
	} {
		if !strings.Contains(string(base), want) {
			t.Errorf("base.html missing %q", want)
		}
	}
	css, err := os.ReadFile("../../static/kafumu.css")
	if err != nil {
		t.Fatal(err)
	}
	phone := string(css)
	if i := strings.LastIndex(phone, "Ticket #37"); i >= 0 {
		phone = phone[i:]
	} else {
		t.Fatal("kafumu.css missing ticket #37 phone block")
	}
	for _, want := range []string{
		".banner-head .banner-chan { display: none; }",
		".banner-head .meet-label { display: none; }",
		".banner-head .banner-meet { width: 40px;",
		"text-overflow: clip;",
	} {
		if !strings.Contains(phone, want) {
			t.Errorf("phone CSS missing %q", want)
		}
	}
}

func TestChatStretchTicket38(t *testing.T) {
	css, err := os.ReadFile("../../static/kafumu.css")
	if err != nil {
		t.Fatal(err)
	}
	i := strings.LastIndex(string(css), "Ticket #38")
	if i < 0 {
		t.Fatal("kafumu.css missing ticket #38 stretch block")
	}
	block := string(css)[i:]
	for _, want := range []string{
		".chat-main .banner-log",
		"flex: 1 1 0;",
		"max-height: none;",
		"align-self: stretch;",
		"text-align-last: left;",
		".banner-head .banner-chan { flex: 1 1 0;",
	} {
		if !strings.Contains(block, want) {
			t.Errorf("ticket #38 CSS missing %q", want)
		}
	}
}

// Ticket #39: visual QA found the log still a 16px sliver — the
// topic's row-flex (flex:1 1 12rem) grew vertically in the column
// chat, the invite overflowed both sides, the nick pill clipped its
// icons and then the title. Geometry is pinned for real by
// test/chat_visual_test.mjs; this pins the CSS contract in go test.
func TestChatVisualTicket39(t *testing.T) {
	css, err := os.ReadFile("../../static/kafumu.css")
	if err != nil {
		t.Fatal(err)
	}
	i := strings.LastIndex(string(css), "Ticket #39")
	if i < 0 {
		t.Fatal("kafumu.css missing ticket #39 visual block")
	}
	block := string(css)[i:]
	for _, want := range []string{
		".chat-main .banner-topic, .chat-main .banner-invite",
		"flex: 0 1 auto; min-width: 0; max-width: 100%;",
		"max-width: 7.2em;",
	} {
		if !strings.Contains(block, want) {
			t.Errorf("ticket #39 CSS missing %q", want)
		}
	}
}

// Ticket #40: main chat was still only full-screen on desktop; Joop
// meant the window model of the personal/group dock chats (three
// windows in a row over the overview), not their bubble style —
// style reverts to the IRC log. This pins: desktop dock-window
// geometry, overview hiding scoped to phone, IRC monospace log,
// ▁ dock button in the head, no personal-chat title/back anatomy.
// Real geometry/coexistence: test/chat_interaction_test.mjs.
func TestChatDockWindowTicket40(t *testing.T) {
	base, err := os.ReadFile("../../templates/base.html")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`class="banner-min pill-sm"`,
		`class="banner-log"`,
	} {
		if !strings.Contains(string(base), want) {
			t.Errorf("base.html missing %q", want)
		}
	}
	for _, gone := range []string{"banner-title", "banner-back", "win-head"} {
		// win-head still exists for personal windows in chatdock.js,
		// but the main chat section must not use it.
		sec := string(base)
		if i := strings.Index(sec, `id="banner"`); i >= 0 {
			sec = sec[i:]
		}
		if j := strings.Index(sec, "</section>"); j >= 0 {
			sec = sec[:j]
		}
		if strings.Contains(sec, gone) {
			t.Errorf("main chat section still has %q (personal-chat anatomy)", gone)
		}
	}
	css, err := os.ReadFile("../../static/kafumu.css")
	if err != nil {
		t.Fatal(err)
	}
	i := strings.LastIndex(string(css), "Ticket #40")
	if i < 0 {
		t.Fatal("kafumu.css missing ticket #40 dock-window block")
	}
	block := string(css)[i:]
	for _, want := range []string{
		"@media (min-width: 800px)",
		"width: 340px; height: min(480px, 70vh);",
		"right: 16px;",
		"bottom: 46px;",
	} {
		if !strings.Contains(block, want) {
			t.Errorf("ticket #40 CSS missing %q", want)
		}
	}
	if !strings.Contains(string(css), "@media (max-width: 799px) {\n  body.chat-open { overflow: hidden; }") {
		t.Error("overview hiding must be scoped to phone (max-width: 799px)")
	}
	if !strings.Contains(string(css), "font-family: ui-monospace") {
		t.Error("IRC monospace log missing")
	}
	js, err := os.ReadFile("../../static/banner.js")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(js), `"bubble"`) {
		t.Error("banner.js still renders personal-chat bubbles")
	}
	dock, err := os.ReadFile("../../static/chatdock.js")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(dock), "mainSlot") {
		t.Error("chatdock.js does not reserve the main window's dock slot")
	}
}

// Ticket #41: every dock chat gets a ⛶ full-screen button — main
// (base.html + banner.js) and personal/group/thread windows
// (chatdock.js) — with shared .chat-fullscreen geometry, Escape
// exiting full screen before close, labels translated (locale
// test pins js.banner_*). Real geometry: chat_interaction_test.mjs.
func TestChatFullscreenTicket41(t *testing.T) {
	read := func(p string) string {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	base := read("../../templates/base.html")
	if !strings.Contains(base, `class="banner-full pill-sm"`) ||
		!strings.Contains(base, "js.banner_fullscreen") {
		t.Error("base.html missing main-chat fullscreen button")
	}
	banner := read("../../static/banner.js")
	for _, want := range []string{"banner-full", "chat-fullscreen", "banner_exit_fullscreen"} {
		if !strings.Contains(banner, want) {
			t.Errorf("banner.js missing %q", want)
		}
	}
	dock := read("../../static/chatdock.js")
	for _, want := range []string{"win-full", "chat-fullscreen", "banner_exit_fullscreen", "unfull"} {
		if !strings.Contains(dock, want) {
			t.Errorf("chatdock.js missing %q", want)
		}
	}
	css := read("../../static/kafumu.css")
	i := strings.LastIndex(css, "Ticket #41")
	if i < 0 {
		t.Fatal("kafumu.css missing ticket #41 block")
	}
	for _, want := range []string{
		".chat-window.chat-fullscreen, .chat-main.chat-fullscreen",
		"inset: 0 !important;", "z-index: 90;",
		"@media (max-width: 799px) { .banner-head .banner-full { display: none; } }",
	} {
		if !strings.Contains(css[i:], want) {
			t.Errorf("ticket #41 CSS missing %q", want)
		}
	}
}

// Ticket #42: shareable theme chats — /room/<topic> landing (data-room
// + OG preview) and the 🔗 share button in the chat head.
func TestShareRoomTicket42(t *testing.T) {
	base, err := os.ReadFile("../../templates/base.html")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`class="banner-share pill-sm"`,
		`data-room="{{.Room}}"`,
		`property="og:title" content="#{{.Room}}`,
		`js.banner_share_text`,
	} {
		if !strings.Contains(string(base), want) {
			t.Errorf("base.html missing %q", want)
		}
	}
	js, err := os.ReadFile("../../static/banner.js")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"/room/", "navigator.share", "dataset.room", "banner_link_copied"} {
		if !strings.Contains(string(js), want) {
			t.Errorf("banner.js missing %q", want)
		}
	}
}

// Ticket #43: usernames covered a lot of space, text hard to read —
// flex line made time+<nick> a permanent column and the message
// wrapped in the narrow remainder, monospace. Pins flowing text:
// block line, small mono prefix, truncated nick, same-sender
// de-emphasis. Real geometry: test/chat_visual_test.mjs.
func TestChatReadableTicket43(t *testing.T) {
	read := func(p string) string {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	css := read("../../static/kafumu.css")
	i := strings.LastIndex(css, "Ticket #43")
	if i < 0 {
		t.Fatal("kafumu.css missing ticket #43 block")
	}
	for _, want := range []string{
		".banner-log { font-family: inherit;",
		".banner-line { display: block;",
		"max-width: 15ch;",
		".banner-same .banner-time, .banner-same .banner-nick { opacity: .38; }",
	} {
		if !strings.Contains(css[i:], want) {
			t.Errorf("ticket #43 CSS missing %q", want)
		}
	}
	js := read("../../static/banner.js")
	for _, want := range []string{"banner-same", "prevNick", "nickEl.title = name", "name.length > 14"} {
		if !strings.Contains(js, want) {
			t.Errorf("banner.js missing %q", want)
		}
	}
}

// Ticket #44: picker too big for the top bar, too cramped in the
// chat window. One picker for every trigger, outside header/chat:
// floats under the header on desktop, fills the screen (scrolling)
// on mobile. Real geometry: test/chat_interaction_test.mjs.
func TestChatPickerTicket44(t *testing.T) {
	read := func(p string) string {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	base := read("../../templates/base.html")
	if n := strings.Count(base, `id="chan-menu"`); n != 1 {
		t.Errorf("base.html has %d chan-menu pickers, want exactly 1", n)
	}
	if strings.Contains(base, "banner-menu") {
		t.Error("base.html still has the cramped in-chat picker copy")
	}
	css := read("../../static/kafumu.css")
	i := strings.LastIndex(css, "Ticket #44")
	if i < 0 {
		t.Fatal("kafumu.css missing ticket #44 block")
	}
	for _, want := range []string{
		"#chan-menu {",
		"position: fixed; left: 12px;",
		"width: min(420px, calc(100vw - 24px));",
		"overflow-y: auto;",
		"z-index: 95;",
		"@media (max-width: 799px)",
		"#chan-menu { inset: 0;",
	} {
		if !strings.Contains(css[i:], want) {
			t.Errorf("ticket #44 CSS missing %q", want)
		}
	}
	js := read("../../static/banner.js")
	for _, want := range []string{"positionMenu", "chan-x", "menuOpen"} {
		if !strings.Contains(js, want) {
			t.Errorf("banner.js missing %q", want)
		}
	}
	if strings.Contains(js, "chatMenu") || strings.Contains(js, "openMenuEl") {
		t.Error("banner.js still has the two-picker model")
	}
}

// Tickets #45/#46: away notifications (picker 🔔 toggle, hidden-tab
// polling, title count, room push labels) and the theme picker
// rectangle (20 swatches, light/dark/system). Real geometry and
// clicks: chat_interaction_test.mjs / chat_visual_test.mjs.
func TestAwayNotifyAndThemePickerTicket45_46(t *testing.T) {
	read := func(p string) string {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	banner := read("../../static/banner.js")
	for _, want := range []string{
		"banner_notify", "kafumu.notifyAway", "awayCheck", "seenLineIds",
		"document.title = \"(\" + awayUnread", "showNotification",
		"theme-panel", "theme-swatch", "banner_mode_", "applyMode",
	} {
		if !strings.Contains(banner, want) {
			t.Errorf("banner.js missing %q", want)
		}
	}
	if n := strings.Count(banner, `, emoji: "`); n != 20 {
		t.Errorf("theme options = %d, want 20", n)
	}
	pair := read("../../static/pair.js")
	for _, want := range []string{"kafumu.notifyAway", "kafumu room v1|", "push_room"} {
		if !strings.Contains(pair, want) {
			t.Errorf("pair.js missing %q", want)
		}
	}
	base := read("../../templates/base.html")
	for _, want := range []string{`id="theme-pick-btn"`, `id="theme-panel"`} {
		if !strings.Contains(base, want) {
			t.Errorf("base.html missing %q", want)
		}
	}
	if strings.Contains(base, "chat-theme-sel") {
		t.Error("base.html still has the cramped theme select")
	}
	css := read("../../static/kafumu.css")
	for _, want := range []string{
		"#theme-panel", ".theme-grid", "grid-template-columns: repeat(4, 1fr)",
		`[data-chat-theme="ocean"]`, `[data-chat-theme="mono"]`,
		".chat-main.chat-fullscreen .banner-head .banner-chan",
	} {
		if !strings.Contains(css, want) {
			t.Errorf("kafumu.css missing %q", want)
		}
	}
}

// Ticket #47: notifications configurable — delivery mode
// (push/silent/title-only), per-room on/off, #everywhere opt-in.
// Config lives on the device (kafumu.notifyConfig); pair.js must
// honour it when registering room push watches.
func TestNotifyConfigurableTicket47(t *testing.T) {
	read := func(p string) string {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	banner := read("../../static/banner.js")
	for _, want := range []string{
		"kafumu.notifyConfig", "notifyCfg", "roomNotifyOn", "notifyRoomList",
		"banner_notify_head", "banner_notify_mode_", "banner_notify_everywhere",
		"banner_notify_rooms", "dataset.notifyMode", "dataset.notifyRoom",
		`cfg.mode === "title"`, `cfg.mode === "silent"`,
	} {
		if !strings.Contains(banner, want) {
			t.Errorf("banner.js missing %q", want)
		}
	}
	pair := read("../../static/pair.js")
	for _, want := range []string{
		"kafumu.notifyConfig", `cfg.mode !== "title"`, `cfg.mode === "silent"`,
		"cfg.everywhere", "muted[ch] === false", "silent: !!l.silent",
	} {
		if !strings.Contains(pair, want) {
			t.Errorf("pair.js missing %q", want)
		}
	}
}
