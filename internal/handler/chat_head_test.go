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
		".banner-head .banner-title { flex: 1 1 0;",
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
