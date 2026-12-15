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
