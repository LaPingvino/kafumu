package oln

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

// mine is eolnpoc's CreatePoWMessage, with a fixed time.
func mine(bitsWanted int, at time.Time, msg, keywords string) string {
	format := "v2;%d;" + at.UTC().Format("20060102150405") + ";" + base64.URLEncoding.EncodeToString([]byte(msg)) + ";" + keywords
	for i := 0; ; i++ {
		raw := fmt.Sprintf(format, i)
		if Bits(raw) >= bitsWanted {
			return raw
		}
	}
}

// mineExact is mine with exactly bitsWanted: luck can give mine a few
// extra bits, and each doubles the lifetime, which a test about expiry
// can't have.
func mineExact(bitsWanted int, at time.Time, msg, keywords string) string {
	format := "v2;%d;" + at.UTC().Format("20060102150405") + ";" + base64.URLEncoding.EncodeToString([]byte(msg)) + ";" + keywords
	for i := 0; ; i++ {
		raw := fmt.Sprintf(format, i)
		if Bits(raw) == bitsWanted {
			return raw
		}
	}
}

func TestPostAndRank(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 11, 10, 15, 0, 0, 0, time.UTC)
	s := NewService(NewMemoryStore())
	s.Now = func() time.Time { return now }

	raw := mine(BaseBits, now, "Kafo ĉe Pavilono 2?", "#geo8ccgqw #lang:epo #WebSummit")
	n, err := s.Post(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	if n.Cell != "8ccgqw" || n.Text != "Kafo ĉe Pavilono 2?" || len(n.Tags) != 3 || n.Tags[2] != "websummit" {
		t.Errorf("note = %+v", n)
	}
	// Anonymous: half the life its work would buy (Joop).
	if got := n.ExpiresAt.Sub(n.At); got != BaseTTL*time.Duration(1<<(n.Bits-BaseBits))/2 && got != MaxTTL/2 {
		t.Errorf("ttl = %v for %d bits", got, n.Bits)
	}
	if again, err := s.Post(ctx, raw); err != nil || again.ID != n.ID {
		t.Errorf("repost: %v", err)
	}
	for _, bad := range []struct {
		raw  string
		want error
	}{
		{"nonsense", ErrFormat},
		{mine(BaseBits, now.Add(-20*time.Minute), "old", "#geo8ccgqw"), ErrClock},
		{mine(BaseBits, now, "where?", "#lang:eng"), ErrPlace}, // no place, no subject, no #re
		{func() string { // too little work: find a hash with exactly 0 leading zero bits
			for i := 0; ; i++ {
				r := fmt.Sprintf("v2;%d;%s;%s;#geo8ccgqw", i, now.Format("20060102150405"), base64.URLEncoding.EncodeToString([]byte("x")))
				if Bits(r) == 0 {
					return r
				}
			}
		}(), ErrWork},
	} {
		if _, err := s.Post(ctx, bad.raw); !errors.Is(err, bad.want) {
			t.Errorf("Post(%.30q) err = %v, want %v", bad.raw, err, bad.want)
		}
	}
	strong, _ := s.Post(ctx, mine(BaseBits+4, now, "Lasting notice", "#geo8ccgqw"))
	list, _ := s.InCells(ctx, []string{"8ccgqw"})
	if len(list) != 2 || list[0].ID != strong.ID {
		t.Errorf("more work should rank first: %+v", list)
	}
	s.Hide(ctx, strong.ID)
	if list, _ = s.InCells(ctx, []string{"8ccgqw"}); len(list) != 1 {
		t.Errorf("hidden note still listed")
	}
	now = now.Add(2 * time.Hour)
	s.cells = map[string]cellEntry{}
	if list, _ = s.InCells(ctx, []string{"8ccgqw"}); len(list) != 0 && list[0].Bits == BaseBits {
		t.Errorf("1-hour note still listed after 2 hours: %+v", list)
	}
}

func TestRequiredAndTTL(t *testing.T) {
	if Required(0, 0) != BaseBits || Required(30, 0) != BaseBits+1 || Required(90, 0) != BaseBits+2 || Required(1e9, 0) != MaxBits {
		t.Errorf("Required: %d %d %d", Required(0, 0), Required(30, 0), Required(90, 0))
	}
	// A burst: 75 messages in ten minutes → 4 doublings.
	if Required(75, 75) != BaseBits+4 {
		t.Errorf("burst Required = %d, want %d", Required(75, 75), BaseBits+4)
	}
	if TTL(14, 14) != time.Hour || TTL(18, 14) != 16*time.Hour || TTL(30, 14) != MaxTTL || TTL(13, 14) != 0 {
		t.Error("TTL")
	}
}

func TestHandlePost(t *testing.T) {
	s := NewService(NewMemoryStore())
	now := time.Now().UTC()
	for _, c := range []struct {
		raw  string
		code int
	}{
		{mine(BaseBits, now, "Olá Barreiro", "#geo8ccgmw #lang:por"), 200},
		{"garbage", 400},
	} {
		w := httptest.NewRecorder()
		s.HandlePost(w, httptest.NewRequest("POST", "/api/oln", strings.NewReader(c.raw)))
		if w.Code != c.code {
			t.Errorf("%.20q → %d, want %d: %s", c.raw, w.Code, c.code, w.Body)
		}
	}
}

func TestExport(t *testing.T) {
	s := NewService(NewMemoryStore())
	now := time.Now().UTC()
	n, err := s.Post(context.Background(), mine(BaseBits, now, "Olá", "#geo8ccgmw #coffee"))
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	s.Export("https://kafumu.test", "Kafumu")(w, httptest.NewRequest("GET", "/oln.json?cell=8ccgmw", nil))
	var f Format
	if err := json.Unmarshal(w.Body.Bytes(), &f); err != nil {
		t.Fatal(err)
	}
	m, ok := f.Messages[n.ID]
	if !ok || m.Raw != n.Raw || Bits(m.Raw) < BaseBits || len(f.Index["#coffee"]) != 1 || f.Push[0] != "https://kafumu.test/api/oln" {
		t.Errorf("export = %+v", f)
	}
}

// Questions are findable by subject from anywhere; ordinary notes are not.
func TestAsks(t *testing.T) {
	s := NewService(NewMemoryStore())
	now := time.Now().UTC()
	q, err := s.Post(context.Background(), mine(BaseBits, now, "Anyone into Go here?", "#geo8ccgmw #ask #opensource #lang:eng"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Post(context.Background(), mine(BaseBits, now, "Just a note", "#geo8ccgmw #opensource")); err != nil {
		t.Fatal(err)
	}
	got, _ := s.Asks(context.Background(), []string{"opensource"})
	if len(got) != 1 || got[0].ID != q.ID || !slices.Equal(q.Asks, []string{"opensource"}) {
		t.Fatalf("asks = %+v (q.Asks %v)", got, q.Asks)
	}
}

// Replies and reactions are found by what they answer, from any area
// (77b): a reply posted far from the post still comes back to its author.
func TestReplies(t *testing.T) {
	s := NewService(NewMemoryStore())
	ctx, now := context.Background(), time.Now().UTC()
	post, err := s.Post(ctx, mine(BaseBits, now, "Coffee at the square?", "#geo8ccgmw"))
	if err != nil {
		t.Fatal(err)
	}
	re := post.ID[:10]
	near, _ := s.Post(ctx, mine(BaseBits, now, "👍", "#geo8ccgmw #re"+re))
	far, _ := s.Post(ctx, mine(BaseBits, now.Add(time.Second), "Count me in", "#geo9c2v2v #re"+re))
	if _, err := s.Post(ctx, mine(BaseBits, now, "unrelated", "#geo8ccgmw")); err != nil {
		t.Fatal(err)
	}
	if near.Re != re || far.Re != re || post.Re != "" {
		t.Fatalf("re = %q %q %q", near.Re, far.Re, post.Re)
	}
	got, err := s.Replies(ctx, []string{re, "0123456789"})
	if err != nil || len(got) != 2 || got[0].ID != near.ID || got[1].ID != far.ID {
		t.Fatalf("replies = %+v, %v", got, err)
	}
}

// A meetup's chat (93b): expired replies still come back, held for it;
// ReID is the device's id for a thing ("meetup:<id>").
func TestRepliesHeld(t *testing.T) {
	if id := ReID("meetup", "abc"); !reTag.MatchString("re" + id) {
		t.Fatalf("ReID = %q", id)
	}
	s := NewService(NewMemoryStore())
	ctx, then := context.Background(), time.Now().UTC()
	re := ReID("meetup", "m1")
	n, err := s.Post(ctx, mine(BaseBits, then, "At the door", "#re"+re))
	if err != nil {
		t.Fatal(err)
	}
	s.Now = func() time.Time { return then.Add(3 * time.Hour) } // past its hour
	if got, _ := s.Replies(ctx, []string{re}); len(got) != 0 {
		t.Fatal("expired line still live")
	}
	got, err := s.RepliesHeld(ctx, re)
	if err != nil || len(got) != 1 || got[0].ID != n.ID {
		t.Fatalf("held = %+v, %v", got, err)
	}
}

// Private messages: no place, one pair tag; a week's life at base work;
// fetched by tag, never in an area's list.
func TestPairMessages(t *testing.T) {
	s := NewService(NewMemoryStore())
	now := time.Now().UTC()
	tag := "p0123456789abcdef0123456789abcdef"
	n, err := s.Post(context.Background(), mine(BaseBits, now, "c2VjcmV0", "#"+tag))
	if err != nil {
		t.Fatal(err)
	}
	if n.Cell != "" || n.ExpiresAt.Sub(n.At) != PairTTL {
		t.Fatalf("pair note = %+v", n)
	}
	got, _ := s.ForPair(context.Background(), tag)
	if len(got) != 1 || got[0].ID != n.ID {
		t.Fatalf("for pair = %+v", got)
	}
	if _, err := s.Post(context.Background(), mine(BaseBits, now, "no place", "#lang:eng")); err != ErrPlace { // "#coffee" alone would be a general line (78a)
		t.Fatalf("placeless public note = %v", err)
	}
}

// Anonymous messages live half as long and rank below named ones (Joop).
func TestAuthor(t *testing.T) {
	s := NewService(NewMemoryStore())
	now := time.Now().UTC()
	anon, _ := s.Post(context.Background(), mine(BaseBits, now, "anon", "#geo8ccgmw"))
	named, _ := s.PostAs(context.Background(), mine(BaseBits, now, "named", "#geo8ccgmw"), "lapingvino")
	if anon.Author != "" || named.Author != "lapingvino" {
		t.Fatalf("authors %q %q", anon.Author, named.Author)
	}
	// Each against the life its own work buys (mining can overshoot the bits).
	if got, want := anon.ExpiresAt.Sub(anon.At), TTL(anon.Bits, BaseBits)/2; got != want {
		t.Fatalf("anon life %v, want half of %v", got, 2*want)
	}
	if got, want := named.ExpiresAt.Sub(named.At), TTL(named.Bits, BaseBits); got != want {
		t.Fatalf("named life %v, want %v", got, want)
	}
	// Same work, the name ranks higher.
	a2, n2 := *anon, *named
	a2.Bits, n2.Bits, a2.ExpiresAt, n2.ExpiresAt = BaseBits, BaseBits, now.Add(time.Hour), now.Add(time.Hour)
	if Priority(&n2, now) <= Priority(&a2, now) {
		t.Fatal("named should rank above anonymous")
	}
}

// Node policy: a repeat in the same cell is dropped; elsewhere it costs more.
func TestRepeats(t *testing.T) {
	s := NewService(NewMemoryStore())
	now := time.Now().UTC()
	ctx := context.Background()
	text := "Cheap sunglasses at the main square!"
	if _, err := s.Post(ctx, mine(BaseBits, now, text, "#geo8ccgmw")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Post(ctx, mine(BaseBits, now, text+" ", "#geo8ccgmw")); !errors.Is(err, ErrRepeat) {
		t.Fatalf("same cell repeat = %v", err)
	}
	_, err := s.Post(ctx, mineExact(BaseBits, now, text, "#geo9f469w")) // exact: luck could give it the extra bits
	var ne *NeedError
	if !errors.As(err, &ne) || ne.Need != BaseBits+RepeatBits {
		t.Fatalf("other cell repeat = %v", err)
	}
	if _, err := s.Post(ctx, mine(BaseBits, now, "👍", "#geo8ccgmw #re0123456789")); err != nil {
		t.Fatalf("reaction: %v", err)
	}
	if _, err := s.Post(ctx, mine(BaseBits, now, "👍", "#geo8ccgmw #re0123456789")); err != nil {
		t.Fatalf("second identical reaction: %v", err)
	}
}

// A mass release (Joop): a batch mined ahead of time for one moment, all
// posted at once in one area. Mining early doesn't make it cheaper: the
// node prices each message on arrival against what's already there, so
// as the area fills the cheap ones are refused (402 with a higher
// need) and the rest of the batch was work for nothing.
func TestMassRelease(t *testing.T) {
	s := NewService(NewMemoryStore())
	at := time.Now().UTC().Add(24 * time.Hour) // the target moment, a day ahead
	batch := make([]string, 30)
	for i := range batch {
		batch[i] = mine(BaseBits, at, fmt.Sprintf("Big sale, stall %d!", i), "#geo8ccgmw")
	}
	s.Now = func() time.Time { return at.Add(time.Minute) } // released inside the window
	ok := 0
	var need *NeedError
	for _, raw := range batch {
		_, err := s.Post(context.Background(), raw)
		switch {
		case err == nil:
			ok++
		case errors.As(err, &need):
		default:
			t.Fatalf("unexpected: %v", err)
		}
	}
	// Mining "at base" overshoots (half the lines have a bit more), so about
	// half the batch gets in before the price outruns it; the rest is lost.
	if ok >= 22 || need == nil || need.Need <= BaseBits {
		t.Fatalf("mass release: %d of 30 pre-mined messages accepted (last need %+v)", ok, need)
	}
	t.Logf("mass release: %d of 30 accepted, then the node asked for %d bits", ok, need.Need)
}

// The same attack, offset (Joop: "you can offset a little and still
// defend"): every line claims a time 9:50 in the past (still inside the
// window) and they arrive one every 20 seconds. Counted by claimed time,
// each would leave the ten-minute count within seconds and the price would
// never rise; counted by arrival, it rises as with a plain burst.
func TestOffsetTrickle(t *testing.T) {
	s := NewService(NewMemoryStore())
	start := time.Now().UTC()
	now := start
	s.Now = func() time.Time { return now }
	ok := 0
	for i := 0; i < 30; i++ {
		now = start.Add(time.Duration(i) * 20 * time.Second)
		raw := mine(BaseBits, now.Add(-9*time.Minute-50*time.Second), fmt.Sprintf("Cheap watches %d", i), "#geo8ccgmw")
		if _, err := s.Post(context.Background(), raw); err == nil {
			ok++
		} else if _, isNeed := err.(*NeedError); !isNeed {
			t.Fatalf("unexpected: %v", err)
		}
	}
	if ok >= 22 {
		t.Fatalf("offset trickle: %d of 30 accepted; the price should rise with arrivals", ok)
	}
	t.Logf("offset trickle: %d of 30 accepted", ok)
}

// A full 500-character chat line is ciphertext in base64, far longer than
// 500: private messages take it; public notes keep the readable limit.
func TestSizes(t *testing.T) {
	now := time.Now().UTC()
	if _, err := Parse(mine(0, now, strings.Repeat("A", 2800), "#p0123456789abcdef0123456789abcdef"), now); err != nil {
		t.Fatalf("long private message: %v", err)
	}
	if _, err := Parse(mine(0, now, strings.Repeat("A", 501), "#geo8ccgmw"), now); !errors.Is(err, ErrFormat) {
		t.Fatalf("501-character public note: %v", err)
	}
	if _, err := Parse(mine(0, now, strings.Repeat("ĉ", 500), "#geo8ccgmw"), now); err != nil {
		t.Fatalf("500 characters (1000 bytes) public: %v", err)
	}
}

// Posting under your name while acting as a business: the note carries the
// business and whether it was live (gold wings) or not (grey). Anonymous
// posts never do.
func TestBizByline(t *testing.T) {
	s := NewService(NewMemoryStore())
	s.AuthorFor = func(r *http.Request) string {
		if r.Header.Get("X-Kafumu-As") == "1" {
			return "joop"
		}
		return ""
	}
	live := true
	s.BizFor = func(*http.Request) (string, bool) { return "Café Teste", live }
	post := func(text string, named bool) *Note {
		r := httptest.NewRequest("POST", "/api/oln", strings.NewReader(mine(BaseBits, time.Now().UTC(), text, "#geo8ccgmw")))
		if named {
			r.Header.Set("X-Kafumu-As", "1")
		}
		w := httptest.NewRecorder()
		s.HandlePost(w, r)
		var n Note
		json.Unmarshal(w.Body.Bytes(), &n)
		return &n
	}
	if n := post("Fresh croissants", true); n.Biz != "Café Teste" || !n.BizLive || n.Author != "" {
		t.Fatalf("named as business: %+v", n)
	}
	live = false
	if n := post("Still here", true); n.Biz != "Café Teste" || n.BizLive {
		t.Fatalf("after the trial: %+v", n)
	}
	if n := post("Anonymous", false); n.Biz != "" || n.Author != "" {
		t.Fatalf("anonymous: %+v", n)
	}
	// The manager is on record (moderation) but not in public, and the post
	// ranks and lives as a named one.
	ns, _ := s.InCells(context.Background(), []string{"8ccgmw"})
	for _, n := range ns {
		if n.Biz != "" && (n.By != "joop" || n.ExpiresAt.Sub(n.At) != TTL(n.Bits, BaseBits)) {
			t.Fatalf("business post: by %q, life %v", n.By, n.ExpiresAt.Sub(n.At))
		}
	}
}

// A patron's named post wears the wings; an anonymous one never does.
func TestPatronPost(t *testing.T) {
	s := NewService(NewMemoryStore())
	s.AuthorFor = func(r *http.Request) string {
		if r.Header.Get("X-Kafumu-As") == "1" {
			return "joop"
		}
		return ""
	}
	s.PatronFor = func(*http.Request) bool { return true }
	for _, named := range []bool{true, false} {
		r := httptest.NewRequest("POST", "/api/oln", strings.NewReader(mine(BaseBits, time.Now().UTC(), fmt.Sprint("patron ", named), "#geo8ccgmw")))
		if named {
			r.Header.Set("X-Kafumu-As", "1")
		}
		w := httptest.NewRecorder()
		s.HandlePost(w, r)
		var n Note
		json.Unmarshal(w.Body.Bytes(), &n)
		if n.Patron != named {
			t.Fatalf("named=%v: patron=%v", named, n.Patron)
		}
	}
}

// A private message (chat line, answer) wakes whoever watches its tag (77f).
func TestOnPair(t *testing.T) {
	s := NewService(NewMemoryStore())
	var woke []string
	s.OnPair = func(_ context.Context, tag string) { woke = append(woke, tag) }
	tag := "p0123456789abcdef0123456789abcdef"
	for _, raw := range []string{mine(BaseBits, time.Now().UTC(), "c2VjcmV0", "#"+tag), mine(BaseBits, time.Now().UTC(), "public", "#geo8ccgmw")} {
		w := httptest.NewRecorder()
		s.HandlePost(w, httptest.NewRequest("POST", "/api/oln", strings.NewReader(raw)))
		if w.Code != 200 {
			t.Fatalf("post: %d %s", w.Code, w.Body)
		}
	}
	if len(woke) != 1 || woke[0] != tag {
		t.Fatalf("woke = %v", woke)
	}
}

// A reaction needs no place (78a): "#re<id>" alone is filed under
// Everywhere, found by what it answers, and priced by that thing's replies.
func TestReactionWithoutPlace(t *testing.T) {
	s := NewService(NewMemoryStore())
	ctx, now := context.Background(), time.Now().UTC()
	post, err := s.Post(ctx, mine(BaseBits, now, "Coffee at the square?", "#geo8ccgmw"))
	if err != nil {
		t.Fatal(err)
	}
	re := post.ID[:10]
	r, err := s.Post(ctx, mine(BaseBits, now, "👍", "#re"+re))
	if err != nil || r.Cell != Everywhere || r.Re != re {
		t.Fatalf("reaction = %+v, %v", r, err)
	}
	if got, _ := s.Replies(ctx, []string{re}); len(got) != 1 || got[0].ID != r.ID {
		t.Fatalf("replies = %+v", got)
	}
	if got, _ := s.InCells(ctx, []string{"8ccgmw"}); len(got) != 1 {
		t.Fatalf("the area's list has %d, want just the post", len(got))
	}
	if _, err := s.Post(ctx, mine(BaseBits, now, "no place, no subject", "#lang:epo")); err != ErrPlace {
		t.Fatalf("no place, only a language: %v", err)
	}
	w := httptest.NewRecorder()
	s.HandleRequired(w, httptest.NewRequest("GET", "/api/oln/required?re="+re, nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"bits"`) {
		t.Fatalf("required?re: %d %s", w.Code, w.Body)
	}
}

// A line without a place about a subject (78a): filed Everywhere, found
// by its subject from anywhere, never in an area's list.
func TestGeneral(t *testing.T) {
	s := NewService(NewMemoryStore())
	ctx, now := context.Background(), time.Now().UTC()
	g, err := s.Post(ctx, mine(BaseBits, now, "Online kafumado ĉi-vespere", "#esperanto #lang:epo"))
	if err != nil || g.Cell != Everywhere || !slices.Equal(g.Subj, []string{"esperanto"}) {
		t.Fatalf("general = %+v, %v", g, err)
	}
	if _, err := s.Post(ctx, mine(BaseBits, now, "local", "#geo8ccgmw #esperanto")); err != nil {
		t.Fatal(err)
	}
	got, err := s.General(ctx, []string{"esperanto", "go"})
	if err != nil || len(got) != 1 || got[0].ID != g.ID {
		t.Fatalf("General = %+v, %v", got, err)
	}
	w := httptest.NewRecorder()
	s.HandleGeneral(w, httptest.NewRequest("GET", "/api/oln/general?tags=esperanto", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), g.ID) {
		t.Fatalf("handler: %d %s", w.Code, w.Body)
	}
}

// A source (81c) is a line with a link and #feed: only a named account with
// a passkey (SourceOK) adds one, always in an area, at most MaxSources live.
func TestSources(t *testing.T) {
	s := NewService(NewMemoryStore())
	now := time.Now().UTC()
	ok := true
	s.SourceOK = func(*http.Request) bool { return ok }
	ctx := withReq(httptest.NewRequest("POST", "/api/oln", nil))
	src := func(i int, kw string) string {
		return mine(s.RequiredFor(ctx, "8ccgmw"), now, fmt.Sprintf("📰 Stadskrant https://krant.example/rss/%d", i), kw) // the area gets busier
	}
	if _, err := s.PostAs(ctx, src(0, "#geo8ccgmw #feed"), ""); err != ErrSource {
		t.Fatalf("anonymous source: %v", err)
	}
	if _, err := s.PostAs(ctx, mine(BaseBits, now, "📰 no link here", "#geo8ccgmw #feed"), "joop"); err != ErrSource {
		t.Fatalf("source without a link: %v", err)
	}
	if _, err := s.PostAs(ctx, src(1, "#feed #lokaj"), "joop"); err != ErrSource && err != ErrPlace {
		t.Fatalf("source without an area: %v", err)
	}
	ok = false
	if _, err := s.PostAs(ctx, src(2, "#geo8ccgmw #feed"), "joop"); err != ErrSource {
		t.Fatalf("source without a passkey: %v", err)
	}
	ok = true
	n, err := s.PostAs(ctx, src(3, "#geo8ccgmw #feed"), "joop")
	if err != nil || n.Src != "joop" || !IsSource(n) {
		t.Fatalf("source = %+v, %v", n, err)
	}
	for i := 4; i < 3+MaxSources; i++ {
		if _, err := s.PostAs(ctx, src(i, "#geo8ccgmw #feed"), "joop"); err != nil {
			t.Fatalf("source %d: %v", i, err)
		}
	}
	if _, err := s.PostAs(ctx, src(99, "#geo8ccgmw #feed"), "joop"); err != ErrSourceCap {
		t.Fatalf("source over the cap: %v", err)
	}
	// Only who added it takes it down.
	s.AuthorFor = func(r *http.Request) string { return r.Header.Get("X-Test-User") }
	rm := func(user string) int {
		req := httptest.NewRequest("POST", "/api/oln/source/remove?id="+n.ID, nil)
		req.Header.Set("X-Test-User", user)
		w := httptest.NewRecorder()
		s.HandleRemoveSource(w, req)
		return w.Code
	}
	if c := rm("someone"); c != http.StatusForbidden {
		t.Fatalf("someone else removing: %d", c)
	}
	if c := rm("joop"); c != http.StatusNoContent {
		t.Fatalf("removing your own: %d", c)
	}
	if got, _ := s.InCells(ctx, []string{"8ccgmw"}); slices.ContainsFunc(got, func(x *Note) bool { return x.ID == n.ID }) {
		t.Fatal("a removed source still shows")
	}
	if plain, err := s.PostAs(ctx, mine(s.RequiredFor(ctx, "8ccgmw"), now, "just a line https://x.example", "#geo8ccgmw"), "joop"); err != nil || plain.Src != "" {
		t.Fatalf("a line with a link but no #feed is no source: %+v %v", plain, err)
	}
}

// A line stays while something live refers to it (86d): a later-expiring
// reply carries its expiry back to the line it answers, also one that had
// just expired; a private line is never touched.
func TestKeepAlive(t *testing.T) {
	store := NewMemoryStore()
	s := NewService(store)
	ctx, now := context.Background(), time.Now().UTC()
	post, err := s.Post(ctx, mine(BaseBits, now, "Market today, 10:00", "#geo8ccgmw"))
	if err != nil {
		t.Fatal(err)
	}
	r, err := s.Post(ctx, mine(s.requiredForRe(ctx, post.ID[:10])+6, now, "↻", "#re"+post.ID[:10]))
	if err != nil || !r.ExpiresAt.After(post.ExpiresAt) {
		t.Fatalf("reply = %+v, %v", r, err)
	}
	if got, _ := store.Get(ctx, post.ID); !got.ExpiresAt.Equal(r.ExpiresAt) {
		t.Fatalf("the line lives until %v, its reply until %v", got.ExpiresAt, r.ExpiresAt)
	}
	// Expired but still stored: a reply brings it back.
	got, _ := store.Get(ctx, post.ID)
	got.ExpiresAt = now.Add(-time.Minute)
	store.Put(ctx, got)
	s.ForgetAll()
	r2, err := s.Post(ctx, mine(s.requiredForRe(ctx, post.ID[:10])+2, now, "still on?", "#re"+post.ID[:10]))
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := s.InCells(ctx, []string{"8ccgmw"}); len(got) != 1 || got[0].ID != post.ID || !got[0].ExpiresAt.Equal(r2.ExpiresAt) {
		t.Fatalf("revived: %+v", got)
	}
}

// Taking a line back (88b): only with the secret behind its #wd tag.
func TestWithdraw(t *testing.T) {
	s := NewService(NewMemoryStore())
	ctx, now := context.Background(), time.Now().UTC()
	secret := "0123456789abcdef0123456789abcdef"
	h := sha256.Sum256([]byte(secret))
	n, err := s.Post(ctx, mine(BaseBits, now, "☕ Who's up for coffee?", "#geo8ccgmw #wd"+hex.EncodeToString(h[:])[:16]))
	if err != nil || len(n.Subj) != 0 {
		t.Fatalf("post = %+v, %v (a #wd tag is no subject)", n, err)
	}
	if err := s.Withdraw(ctx, n.ID, "ffffffffffffffffffffffffffffffff"); err != ErrNotYours {
		t.Fatalf("wrong secret: %v", err)
	}
	if got, _ := s.InCells(ctx, []string{"8ccgmw"}); len(got) != 1 {
		t.Fatal("a wrong secret took it down")
	}
	if err := s.Withdraw(ctx, n.ID, secret); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.InCells(ctx, []string{"8ccgmw"}); len(got) != 0 {
		t.Fatal("withdrawn line still shows")
	}
	// Taken back, it can be said again here (it was "already here").
	if _, err := s.Post(ctx, mine(BaseBits, now, "☕ Who's up for coffee?", "#geo8ccgmw #wd"+hex.EncodeToString(h[:])[:16])); err != nil {
		t.Fatalf("resent after taking back: %v", err)
	}
	// The same across instances: said on one, taken back on another.
	st := NewMemoryStore()
	s1, s2 := NewService(st), NewService(st)
	n, err = s1.Post(ctx, mine(BaseBits, now, "☕ Anyone for a coffee here?", "#geo8ccgmw #wd"+hex.EncodeToString(h[:])[:16]))
	if err != nil {
		t.Fatal(err)
	}
	if err := s2.Withdraw(ctx, n.ID, secret); err != nil {
		t.Fatal(err)
	}
	if _, err := s1.Post(ctx, mine(BaseBits, now, "☕ Anyone for a coffee here?", "#geo8ccgmw")); err != nil {
		t.Fatalf("resent on the other instance: %v", err)
	}
	if _, err := s1.Post(ctx, mine(BaseBits, now, "☕ Anyone for a coffee here?", "#geo8ccgmw #cafe")); err != ErrRepeat {
		t.Fatalf("a live repeat still drops: %v", err)
	}
}

// Stopping sources (81c2): an account, or a network by its keyed hash (the
// address itself is never kept); either way they can still post lines.
func TestStopSources(t *testing.T) {
	s := NewService(NewMemoryStore())
	now := time.Now().UTC()
	s.SourceOK = func(*http.Request) bool { return true }
	from := func(ip string) context.Context {
		r := httptest.NewRequest("POST", "/api/oln", nil)
		r.Header.Set("X-Appengine-User-Ip", ip)
		return withReq(r)
	}
	src := func(ctx context.Context, i int) string {
		return mine(s.RequiredFor(ctx, "8ccgmw"), now, fmt.Sprintf("📰 Krant https://krant.example/%d", i), "#geo8ccgmw #feed")
	}
	n, err := s.PostAs(from("2001:db8:1:2::5"), src(from("2001:db8:1:2::5"), 1), "ana")
	if err != nil || len(n.SrcNet) != 16 || strings.Contains(n.SrcNet, "2001") {
		t.Fatalf("source = %+v, %v", n, err)
	}
	same := from("2001:db8:1:2:ffff::9") // the same /64
	if err := s.StopNet(context.Background(), n.SrcNet, now.AddDate(0, 0, 90)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PostAs(same, src(same, 2), "bea"); err != ErrSource {
		t.Fatalf("a stopped network: %v", err)
	}
	other := from("198.51.100.7")
	if _, err := s.PostAs(other, src(other, 3), "bea"); err != nil {
		t.Fatalf("another network: %v", err)
	}
	if err := s.StopSources(context.Background(), "bea"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PostAs(other, src(other, 4), "bea"); err != ErrSource {
		t.Fatalf("a stopped account: %v", err)
	}
	if _, err := s.PostAs(other, mine(s.RequiredFor(other, "8ccgmw"), now, "still talking", "#geo8ccgmw"), "bea"); err != nil {
		t.Fatalf("a stopped account still posts lines: %v", err)
	}
}

// A reaction to a link keeps the line that carries that link alive (81g).
func TestKeepAliveLink(t *testing.T) {
	store := NewMemoryStore()
	s := NewService(store)
	ctx, now := context.Background(), time.Now().UTC()
	re := "0123456789" // the link's id
	line, err := s.Post(ctx, mine(BaseBits, now, "📰 Kermis\nhttps://krant.example/kermis", "#geo8ccgmw #re"+re))
	if err != nil {
		t.Fatal(err)
	}
	r, err := s.Post(ctx, mine(s.requiredForRe(ctx, re)+6, now, "👍", "#re"+re))
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := store.Get(ctx, line.ID); !got.ExpiresAt.Equal(r.ExpiresAt) {
		t.Fatalf("the link line lives until %v, the reaction until %v", got.ExpiresAt, r.ExpiresAt)
	}
}

// Sources people react to stay (81h): the most reacted-to in the last week
// live another week; one nobody reacted to fades as usual.
func TestRenewVoted(t *testing.T) {
	store := NewMemoryStore()
	s := NewService(store)
	ctx, now := context.Background(), time.Now().UTC()
	put := func(id string) {
		store.Put(ctx, &Note{ID: id, Raw: "v2;" + id, Text: "📰 Krant https://krant.example/" + id[:2], Cell: "8ccgmw", Tags: []string{"geo8ccgmw", "feed"}, Src: "joop", At: now, ExpiresAt: now.Add(2 * time.Hour)})
	}
	liked, plain := strings.Repeat("a", 40), strings.Repeat("b", 40)
	put(liked)
	put(plain)
	store.Put(ctx, &Note{ID: strings.Repeat("c", 40), Raw: "v2;c", Text: "👍", Cell: Everywhere, Re: liked[:10], Tags: []string{"re" + liked[:10]}, At: now, ExpiresAt: now.Add(time.Hour)})
	if n := s.RenewVoted(ctx, "8ccgmw", now); n != 1 {
		t.Fatalf("renewed %d, want 1", n)
	}
	if got, _ := store.Get(ctx, liked); got.ExpiresAt.Before(now.Add(6 * 24 * time.Hour)) {
		t.Fatalf("the liked source lives until %v", got.ExpiresAt)
	}
	if got, _ := store.Get(ctx, plain); got.ExpiresAt.After(now.Add(3 * time.Hour)) {
		t.Fatalf("a source nobody reacted to was kept: %v", got.ExpiresAt)
	}
}

// A source whose feed reads well stays SourceLife (98a: sources don't expire
// like messages); one with time enough left isn't written; a message isn't kept.
func TestKeepSource(t *testing.T) {
	store := NewMemoryStore()
	s := NewService(store)
	ctx, now := context.Background(), time.Now().UTC()
	src := &Note{ID: strings.Repeat("d", 40), Raw: "v2;d", Text: "📰 Krant https://krant.example/", Cell: "8ccgmw", Tags: []string{"geo8ccgmw", "feed"}, Src: "joop", At: now, ExpiresAt: now.Add(24 * time.Hour)}
	store.Put(ctx, src)
	if !s.KeepSource(ctx, src, now) {
		t.Fatal("a working source wasn't kept")
	}
	if got, _ := store.Get(ctx, src.ID); got.ExpiresAt.Before(now.Add(89 * 24 * time.Hour)) {
		t.Fatalf("kept until %v", got.ExpiresAt)
	}
	if s.KeepSource(ctx, src, now.Add(time.Hour)) {
		t.Error("written again with 90 days left")
	}
	msg := &Note{ID: strings.Repeat("e", 40), Raw: "v2;e", Text: "Hello", Cell: "8ccgmw", Tags: []string{"geo8ccgmw"}, At: now, ExpiresAt: now.Add(time.Hour)}
	store.Put(ctx, msg)
	if s.KeepSource(ctx, msg, now) {
		t.Error("a message was kept like a source")
	}
}

// Tickets #45/#47: a public line wakes away watchers of its rooms —
// subject, exact place, comment thread — plus the explicit
// #everywhere watch, which only opted-in devices register.
func TestOnRoom(t *testing.T) {
	s := NewService(NewMemoryStore())
	var woke []string
	calls, device := 0, ""
	s.OnRoom = func(_ context.Context, watches []string, dev string) { calls++; woke, device = watches, dev }
	raw := mine(BaseBits, time.Now().UTC(), "Saluton mondo!", "#everywhere #geo8ccgmw #esperanto")
	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/oln", strings.NewReader(raw))
	req.Header.Set("X-Kafumu-Device", strings.Repeat("ab", 32))
	s.HandlePost(w, req)
	if w.Code != 200 {
		t.Fatalf("post: %d %s", w.Code, w.Body)
	}
	if calls != 1 || device != strings.Repeat("ab", 32) {
		t.Fatalf("OnRoom called %d times, device %q: want once, with the poster's device", calls, device)
	}
	want := map[string]bool{RoomWatchID("#esperanto"): true, RoomWatchID("geo:8ccgmw"): true, RoomWatchID("everywhere"): true}
	if len(woke) != len(want) {
		t.Fatalf("woke = %v", woke)
	}
	for _, id := range woke {
		if !want[id] {
			t.Fatalf("unexpected watch %q", id)
		}
	}
	if RoomWatchID("#esperanto") == RoomWatchID("#coffee") {
		t.Fatal("room watch ids collide across rooms")
	}
}
