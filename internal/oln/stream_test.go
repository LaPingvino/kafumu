package oln

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func streamService(t *testing.T, notes ...*Note) *Service {
	t.Helper()
	s := NewService(NewMemoryStore())
	now := time.Date(2026, 12, 15, 14, 0, 0, 0, time.UTC)
	s.Now = func() time.Time { return now }
	for i, n := range notes {
		if n.ID == "" {
			n.ID = fmt.Sprintf("id%08d", i)
		}
		if n.Raw == "" {
			n.Raw = "v2;x"
		}
		if n.At.IsZero() {
			n.At = now.Add(-time.Duration(len(notes)-i) * time.Minute)
		}
		n.ExpiresAt = now.Add(time.Hour)
		if err := s.Store.Put(context.Background(), n); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

func lines(cell string, n int, tags ...string) []*Note {
	var out []*Note
	for i := 0; i < n; i++ {
		out = append(out, &Note{Text: fmt.Sprintf("line %d", i), Cell: cell, Tags: tags})
	}
	return out
}

// Barreiro-ish cell and a far one (Amsterdam-ish): many rings apart.
const (
	homeCell = "9f469g"
	farCell  = "9g8f4m"
)

func TestStreamNarrowsToLocalWhenBusy(t *testing.T) {
	ns := append(lines(homeCell, StreamTarget), lines(farCell, 5)...)
	st, err := streamService(t, ns...).StreamFor(context.Background(), homeCell, 0)
	if err != nil {
		t.Fatal(err)
	}
	if st.Scope != "local" || len(st.Lines) != StreamTarget {
		t.Fatalf("scope=%s lines=%d, want local/%d", st.Scope, len(st.Lines), StreamTarget)
	}
	if st.Counts["everywhere"] != StreamTarget+5 {
		t.Fatalf("counts=%v", st.Counts)
	}
	// Chat order: oldest first.
	if !st.Lines[0].At.Before(st.Lines[len(st.Lines)-1].At) {
		t.Fatal("lines not in chat order")
	}
}

func TestStreamShowsEverythingWhenQuiet(t *testing.T) {
	ns := append(lines(homeCell, 2), lines(farCell, 3)...)
	st, err := streamService(t, ns...).StreamFor(context.Background(), homeCell, 0)
	if err != nil {
		t.Fatal(err)
	}
	if st.Scope != "everywhere" || len(st.Lines) != 5 {
		t.Fatalf("scope=%s lines=%d, want everywhere/5", st.Scope, len(st.Lines))
	}
	for _, l := range st.Lines {
		if l.Cell == farCell && l.Ring <= 30 {
			t.Fatalf("far line ring=%d, want >30 (labelled, not pretending local)", l.Ring)
		}
	}
}

func TestStreamNoCellIsEverywhere(t *testing.T) {
	st, err := streamService(t, lines(homeCell, StreamTarget+3)...).
		StreamFor(context.Background(), "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if st.Scope != "everywhere" {
		t.Fatalf("scope=%s, want everywhere before an area is chosen", st.Scope)
	}
}

func TestStreamSubjectChannel(t *testing.T) {
	ns := append(lines(homeCell, StreamTarget, "esperanto"),
		lines(homeCell, StreamTarget, "surf")...)
	ns = append(ns, lines(farCell, 4, "esperanto")...)
	s := streamService(t, ns...)
	st, err := s.StreamSubject(context.Background(), homeCell, "esperanto", 0)
	if err != nil {
		t.Fatal(err)
	}
	if st.Scope != "local" || len(st.Lines) != StreamTarget || st.Subject != "esperanto" {
		t.Fatalf("scope=%s lines=%d subject=%q", st.Scope, len(st.Lines), st.Subject)
	}
	// A subject with no local talk shows the worldwide subject room.
	st, err = s.StreamSubject(context.Background(), farCell, "surf", 0)
	if err != nil {
		t.Fatal(err)
	}
	if st.Scope != "everywhere" || len(st.Lines) != StreamTarget {
		t.Fatalf("surf from far: scope=%s lines=%d", st.Scope, len(st.Lines))
	}
}

func TestStreamExcludesPrivateAndSources(t *testing.T) {
	ns := lines(homeCell, 2)
	ns = append(ns,
		&Note{Text: "secret", Cell: homeCell, Pair: "abc"},
		&Note{Text: "feed", Cell: homeCell, Tags: []string{"feed"}},
	)
	st, err := streamService(t, ns...).StreamFor(context.Background(), homeCell, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Lines) != 2 {
		t.Fatalf("lines=%d, want 2 public only: %+v", len(st.Lines), st.Lines)
	}
}

func TestStreamCommentsAreSidechatThreads(t *testing.T) {
	parent := &Note{ID: "parentline1", Text: "coffee?", Cell: homeCell}
	rid := ReID("note", parent.ID)
	comment := &Note{Text: "yes!", Cell: homeCell, Re: rid, Tags: []string{"geo" + homeCell, "re" + rid, "nick:joop"}}
	s := streamService(t, parent, comment)
	st, err := s.StreamFor(context.Background(), homeCell, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Lines) != 1 || st.Lines[0].Reid != rid || st.Lines[0].Replies != 1 {
		t.Fatalf("main lines=%+v, want parent only, reid %s, 1 reply", st.Lines, rid)
	}
	th, err := s.StreamThread(context.Background(), rid)
	if err != nil {
		t.Fatal(err)
	}
	if th.Scope != "thread" || len(th.Lines) != 1 || th.Lines[0].Text != "yes!" || th.Lines[0].Nick != "joop" || th.Counts["thread"] != 1 {
		t.Fatalf("thread=%+v", th)
	}
}

// Ticket #48: "#languages" is a subject, not a language tag. The overview
// feed showed "Hello language lovers!" under #languages while the room
// said quiet, because HandleStream rejected subject=languages as a
// #lang… tag. Same trap for #geography. (Ticket #49 then gave protocol
// tags a colon separator; see TestSeparatorProtocolTicket49.)
func TestStreamSubjectLanguagesTicket48(t *testing.T) {
	for tag, want := range map[string]bool{
		"languages": true, "geography": true, "esperanto": true,
		"langeng": true, "langepo": true, "geo" + homeCell: false,
		"nickjoop": true, "everywhere": false, "ask": false,
		"rka" + strings.Repeat("a", 33): false,
		"rkb" + strings.Repeat("b", 33): false,
	} {
		if got := isSubject(tag); got != want {
			t.Errorf("isSubject(%q) = %v, want %v", tag, got, want)
		}
	}
	note := &Note{Text: "Hello language lovers!", Cell: homeCell,
		Tags: []string{"everywhere", "geo" + homeCell, "languages"}}
	s := streamService(t, note)
	rec := httptest.NewRecorder()
	s.HandleStream(rec, httptest.NewRequest(http.MethodGet,
		"/api/oln/stream?subject=languages", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Hello language lovers!") {
		t.Fatalf("subject=languages: code=%d body=%s", rec.Code, rec.Body.String())
	}
	// The reserved shapes themselves stay rejected as subjects.
	for _, subject := range []string{"lang:eng", "geo" + homeCell} {
		rec = httptest.NewRecorder()
		s.HandleStream(rec, httptest.NewRequest(http.MethodGet,
			"/api/oln/stream?subject="+subject, nil))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("subject=%s: code=%d, want 400", subject, rec.Code)
		}
	}
}

// Ticket #49: protocol tags carry a colon separator (#geo:<cell>,
// #lang:<code>, #nick:<name>, #re:<id>…), so a subject that exactly fits
// the old unseparated shape is a subject again: #nickname is not nick
// "name", #languid is not lang "uid" (both stream-400ed live). Legacy
// unseparated machine tags (geo/re/wd/rk/p — hex/cell shapes) still read
// during the transition; legacy nick/lang no longer reserve anything.
func TestSeparatorProtocolTicket49(t *testing.T) {
	for tag, want := range map[string]bool{
		"nickname": true, "nicknames": true, "languid": true,
		"languages": true, "geography": true, "langeng": true, "nickjoop": true,
		"geo:" + homeCell: false, "lang:eng": false, "nick:joop": false,
		"re:0123456789": false, "wd:" + strings.Repeat("a", 16): false,
		"rka:" + strings.Repeat("a", 33): false, "p:" + strings.Repeat("a", 32): false,
		"geo" + homeCell: false, "re0123456789": false,
		"wd" + strings.Repeat("a", 16): false, "p" + strings.Repeat("a", 32): false,
		"everywhere": false, "ask": false,
	} {
		if got := isSubject(tag); got != want {
			t.Errorf("isSubject(%q) = %v, want %v", tag, got, want)
		}
	}
	now := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	// Canonical line: place, language and nick all read through the colon,
	// and #nickname rides along as the subject it is.
	n, err := Parse(mine(0, now, "names are fun", "#everywhere #geo:"+homeCell+" #nickname #lang:eng #nick:joop"), now)
	if err != nil {
		t.Fatal(err)
	}
	if n.Cell != homeCell {
		t.Fatalf("cell=%q, want %q", n.Cell, homeCell)
	}
	if got := streamLine(n, 0).Nick; got != "joop" {
		t.Fatalf("nick=%q, want joop", got)
	}
	s := streamService(t, &Note{Text: "names are fun", Cell: homeCell,
		Tags: []string{"everywhere", "geo:" + homeCell, "nickname", "lang:eng", "nick:joop"}})
	for _, subject := range []string{"nickname", "languid"} {
		rec := httptest.NewRecorder()
		s.HandleStream(rec, httptest.NewRequest(http.MethodGet, "/api/oln/stream?subject="+subject, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("subject=%s: code=%d, want 200", subject, rec.Code)
		}
	}
	rec := httptest.NewRecorder()
	s.HandleStream(rec, httptest.NewRequest(http.MethodGet, "/api/oln/stream?subject=nickname", nil))
	if !strings.Contains(rec.Body.String(), "names are fun") {
		t.Fatalf("nickname room missing its line: %s", rec.Body.String())
	}
	// Legacy machine tags still parse (in-flight lines, peers).
	old, err := Parse(mine(0, now, "old line", "#geo"+homeCell+" #re0123456789"), now)
	if err != nil || old.Cell != homeCell || old.Re != "0123456789" {
		t.Fatalf("legacy geo/re: %+v err=%v", old, err)
	}
	// Canonical pair tag normalises to the derived pair id (API unchanged).
	pair, err := Parse(mine(0, now, "ciphertext", "#p:"+strings.Repeat("a", 32)), now)
	if err != nil || pair.Pair != "p"+strings.Repeat("a", 32) {
		t.Fatalf("canonical pair: %+v err=%v", pair, err)
	}
	// Canonical reaction needs no place, like the legacy one.
	re, err := Parse(mine(0, now, "👍", "#re:0123456789"), now)
	if err != nil || re.Re != "0123456789" || re.Cell != Everywhere {
		t.Fatalf("canonical re: %+v err=%v", re, err)
	}
}
