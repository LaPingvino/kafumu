// Package oln is Kafumu's node in Joop's Open Location Network
// (github.com/LaPingvino/eolnpoc): ephemeral public messages with no
// account, paid for with proof of work. The raw message is byte-compatible
// with eolnpoc —
//
//	<nonce>;<YYYYMMDDhhmmss>;<base64url(message)>;<keywords>
//
// — and is valid when its SHA-1 has enough leading zero bits. The time is
// UTC and must be within ±10 minutes of ours, so work can't be stockpiled;
// lifetime doubles with every bit above what the cell requires (VISION.md,
// "Local messages").
package oln

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"golang.org/x/crypto/argon2"
	"math"
	"math/bits"
	"net"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/LaPingvino/kafumu/internal/geo"
)

const (
	BaseBits = 4 // 16 Argon2id attempts ≈ 1 s on a phone: cheap once, expensive in bulk
	MaxBits  = 14
	BaseTTL  = time.Hour
	MaxTTL   = 7 * 24 * time.Hour // as in eolnpoc
	Window   = 10 * time.Minute
	MaxText  = 500
	MaxRaw   = 4000 // a chat line is ciphertext inside base64: room for 500 characters
	// MaxPairText bounds a private message's text, which is ciphertext in
	// base64: 500 characters of any script (up to 4 bytes each) plus JSON,
	// IV and tag come to about 2.8 KB. MaxText is for readable text.
	MaxPairText = 3000
	PerBundle   = 50
	busyPer     = 30 // messages per hour per doubling of difficulty
	burstPer    = 5  // messages per 10 minutes per doubling: bursts get dear fast
)

var (
	ErrFormat = errors.New("oln: not an OLN v2 message (v2;nonce;YYYYMMDDhhmmss;base64;keywords)")
	ErrClock  = errors.New("oln: time outside the ±10 minute window")
	ErrPlace  = errors.New("oln: needs exactly one #geo cell in the keywords")
	ErrWork   = errors.New("oln: not enough proof of work")
	ErrRepeat = errors.New("oln: this message is already here")
	// ErrSource: a source (#feed) needs a named account with a passkey, a
	// place and a link; ErrSourceCap: that account has MaxSources live.
	ErrSource    = errors.New("oln: a source needs a named account with a passkey, an area and a link")
	ErrSourceCap = errors.New("oln: too many live sources for this account")
)

// Note is one stored message.
type Note struct {
	ID        string    `datastore:"-" json:"id"`
	Raw       string    `datastore:"raw,noindex" json:"raw"`
	Text      string    `datastore:"text,noindex" json:"text"`
	Cell      string    `datastore:"cell" json:"cell"`
	Tags      []string  `datastore:"tags,noindex" json:"tags,omitempty"`
	Bits      int       `datastore:"bits,noindex" json:"bits"`
	At        time.Time `datastore:"at,noindex" json:"at"`
	ExpiresAt time.Time `datastore:"expires_at" json:"expires"`
	// Recv is when this node received it. The area's price counts arrivals,
	// not the claimed time: a sender can shift that by up to ten minutes
	// either way (and pre-mine for a future moment), not when it arrives.
	Recv time.Time `datastore:"recv,noindex" json:"-"`
	// Asks: a question's subjects (its tags minus #geo, #lang…, #re…, #ask),
	// indexed so people with those interests can find it from further away.
	Asks []string `datastore:"asks" json:"-"`
	// Re: what a reply or reaction answers (its #re tag without "re"),
	// indexed so the author can find replies from anywhere (77b).
	Re string `datastore:"re" json:"-"`
	// Subj: a line without a place, about these subjects (indexed): shown
	// to people who look at one of them, wherever they are (78a).
	Subj []string `datastore:"subj" json:"-"`
	// Pair: a private message's pair tag (indexed); empty for public ones.
	Pair string `datastore:"pair" json:"-"`
	// Author: the username that posted it, vouched for by this node (the
	// poster chose to show it); empty for anonymous messages.
	Author string `datastore:"author,noindex" json:"author,omitempty"`
	// By: the manager who posted as a business (Author stays empty then, so
	// the personal name stays out of it; kept for moderation only).
	By string `datastore:"by,noindex" json:"-"`
	// Biz: posted as a business account (by By, its manager); BizLive:
	// the business was in its trial or paid up then (coloured badge, else grey).
	Biz string `datastore:"biz,noindex" json:"biz,omitempty"`
	// Via: the node it was pulled from (a linked peer), "" when posted here.
	Via string `datastore:"via,noindex" json:"via,omitempty"`
	// Patron: posted under the name of a patron of Kafumu (gold wings),
	// as of posting.
	Patron  bool `datastore:"patron,noindex" json:"patron,omitempty"`
	BizLive bool `datastore:"biz_live,noindex" json:"biz_live,omitempty"`
	// Src: a source line (#feed, 81c): the account that added it (indexed,
	// for its cap and for reports); empty on every other line.
	Src string `datastore:"src" json:"-"`
	// SrcNet: a keyed hash of the adder's IPv4 address or IPv6 /64 (never the
	// address), so a report can stop that network from adding sources (81c2).
	SrcNet string `datastore:"src_net,noindex" json:"-"`
	// Public: a line the constant conversation may show (no pair, no
	// #feed source, v2 work); CreatedAt: its claimed time, indexed. The
	// banner asks for public lines newest first (Store.Recent); set by
	// MarkIndexed in every store's Put. Lines stored before these existed
	// lack them and stay out of the banner until they expire (≤7 days).
	Public    bool      `datastore:"public" json:"-"`
	CreatedAt time.Time `datastore:"created_at" json:"-"`
}

// MarkIndexed sets the fields stores index for the banner query.
func (n *Note) MarkIndexed() {
	n.Public = n.Pair == "" && !IsSource(n) && strings.HasPrefix(n.Raw, "v2;")
	n.CreatedAt = n.At
}

// Proof of work, v2 (memory-hard, so a GPU gains little over a phone):
// the leading zero bits of Argon2id(line, salt "OLN-v2-proofwork",
// 1 pass, 4 MiB, 1 lane, 32 bytes). Only lines starting "v2;" count.
var workSalt = []byte("OLN-v2-proofwork")

const (
	workMemKiB = 4096
	workPasses = 1
)

// workSlots bounds concurrent Argon2id checks (4 MiB each) on a small instance.
var workSlots = make(chan struct{}, 4)

// Bits counts the leading zero bits of the line's v2 proof of work (0 for
// anything that isn't a v2 line).
func Bits(raw string) int {
	if !strings.HasPrefix(raw, "v2;") {
		return 0
	}
	workSlots <- struct{}{}
	h := argon2.IDKey([]byte(raw), workSalt, workPasses, workMemKiB, 1, 32)
	<-workSlots
	n := 0
	for _, b := range h {
		if b == 0 {
			n += 8
			continue
		}
		return n + bits.LeadingZeros8(b)
	}
	return n
}

// ID is the hex SHA-1 of the raw message.
func ID(raw string) string {
	h := sha1.Sum([]byte(raw))
	return hex.EncodeToString(h[:])
}

// Parse checks the format and returns the note (without TTL) or an error.
func Parse(raw string, now time.Time) (*Note, error) { return parse(raw, now, false) }

// parse is Parse; relay (a line pulled from another node) drops the
// lower bound of the clock window, since relayed lines are older by
// nature, but keeps the upper one: a line dated ahead is still refused.
func parse(raw string, now time.Time, relay bool) (*Note, error) {
	if len(raw) > MaxRaw {
		return nil, ErrFormat
	}
	if !strings.HasPrefix(raw, "v2;") {
		return nil, ErrFormat
	}
	parts := strings.SplitN(strings.TrimPrefix(raw, "v2;"), ";", 4)
	if len(parts) != 4 || parts[0] == "" {
		return nil, ErrFormat
	}
	at, err := time.Parse("20060102150405", parts[1])
	if err != nil {
		return nil, ErrFormat
	}
	if d := now.Sub(at); d < -Window || (!relay && d > Window) || d > MaxTTL {
		return nil, ErrClock
	}
	msg, err := base64.URLEncoding.DecodeString(parts[2])
	if err != nil {
		if msg, err = base64.RawURLEncoding.DecodeString(parts[2]); err != nil {
			return nil, ErrFormat
		}
	}
	text := strings.TrimSpace(string(msg))
	if text == "" || !utf8.ValidString(text) || len(text) > MaxPairText {
		return nil, ErrFormat
	}
	var cells, tags []string
	seen := map[string]bool{}
	for _, f := range strings.Fields(strings.ToLower(parts[3])) {
		if !strings.HasPrefix(f, "#") || len(f) > 42 || seen[f] {
			continue
		}
		seen[f] = true
		t := f[1:]
		if cell, ok := geoCellTag(t); ok {
			cells = append(cells, cell)
		}
		if len(tags) < 12 {
			tags = append(tags, t)
		}
	}
	// A private message (chat between two contacts) has no place: its only
	// keyword is the pair's tag, #p:<32 hex> (legacy #p<32 hex>), and its
	// text is ciphertext. Pair stores the derived id ("p"+hex) either way,
	// so the pair API and device derivations don't change.
	if len(cells) == 0 && len(tags) == 1 {
		if pair, ok := pairIDTag(tags[0]); ok {
			return &Note{ID: ID(raw), Raw: raw, Text: text, Tags: tags, Pair: pair, Bits: Bits(raw), At: at}, nil
		}
	}
	if utf8.RuneCountInString(text) > MaxText {
		return nil, ErrFormat // readable text: the long limit is for ciphertext only
	}
	// A reaction needs no place (Joop): "#re:<id>" says what it's about, and
	// it's found from that thing wherever it is (77b). The API files such
	// lines under the cell Everywhere, which no area's list includes.
	// A line without a place about a subject ("#esperanto") is filed there
	// too, found by its subjects (78a).
	var subj []string
	for _, t := range tags {
		if isSubject(t) {
			subj = append(subj, t)
		}
	}
	if len(cells) == 0 && (slices.ContainsFunc(tags, reTag.MatchString) || len(subj) > 0) {
		cells = []string{Everywhere}
	}
	if len(cells) != 1 {
		return nil, ErrPlace
	}
	n := &Note{ID: ID(raw), Raw: raw, Text: text, Cell: cells[0], Tags: tags, Bits: Bits(raw), At: at}
	if n.Cell == Everywhere && !slices.ContainsFunc(tags, reTag.MatchString) {
		n.Subj = subj
	}
	for _, t := range tags {
		if id, ok := reIDTag(t); ok {
			n.Re = id
			break
		}
	}
	if slices.Contains(tags, "ask") {
		for _, t := range tags {
			if isSubject(t) {
				n.Asks = append(n.Asks, t)
			}
		}
	}
	return n, nil
}

// TTL is the lifetime work buys: BaseTTL at the required bits, doubling per
// extra bit, capped at MaxTTL.
func TTL(bitsDone, required int) time.Duration {
	extra := bitsDone - required
	if extra < 0 {
		return 0
	}
	if extra > 20 {
		return MaxTTL
	}
	return min(BaseTTL<<extra, MaxTTL)
}

// Required is the difficulty for a cell given its messages in the last hour
// and the last ten minutes: whichever is busier sets the price, so a burst
// (a bot batching messages) doubles the work every few messages.
func Required(lastHour, last10 int) int {
	hour := math.Log2(1 + float64(lastHour)/busyPer)
	burst := math.Log2(1 + float64(last10)/burstPer)
	return min(BaseBits+int(math.Floor(math.Max(hour, burst))), MaxBits)
}

// Priority ranks notes as eolnpoc does, minus hops: work plus remaining life.
func Priority(n *Note, now time.Time) float64 {
	life := n.ExpiresAt.Sub(n.At)
	left := 0.0
	if life > 0 {
		left = math.Max(0, float64(n.ExpiresAt.Sub(now))/float64(life))
	}
	p := float64(n.Bits)*50 + left*100
	if n.Author != "" || n.Biz != "" {
		p += 150 // standing behind it with your name counts for about three bits
	}
	return p
}

// Store persists notes.
type Store interface {
	Get(ctx context.Context, id string) (*Note, error)
	Put(ctx context.Context, n *Note) error
	InCells(ctx context.Context, cells []string, now time.Time) ([]*Note, error)
	Hidden(ctx context.Context) (map[string]bool, error)
	Hide(ctx context.Context, id string) error
	// AskedAbout returns live questions with subject tag (any distance).
	AskedAbout(ctx context.Context, tag string, now time.Time) ([]*Note, error)
	// About returns live lines without a place about any of subj (at most
	// 30: one query).
	About(ctx context.Context, subj []string, now time.Time) ([]*Note, error)
	// RepliesTo returns live public replies and reactions to any of res
	// (#re ids, at most 30: one query).
	RepliesTo(ctx context.Context, res []string, now time.Time) ([]*Note, error)
	// ByPair returns live private messages under a pair tag.
	ByPair(ctx context.Context, tag string, now time.Time) ([]*Note, error)
	// ByPrefix returns the lines (live or not, while stored) whose id starts
	// with prefix: what a #re tag points at (86d). At most a few.
	ByPrefix(ctx context.Context, prefix string) ([]*Note, error)
	// SourcesBy returns the live source lines (#feed) an account added.
	SourcesBy(ctx context.Context, src string, now time.Time) ([]*Note, error)
	// Recent returns up to limit live public notes (Note.Public), newest
	// first by their claimed time: the banner stream scans these.
	Recent(ctx context.Context, now time.Time, limit int) ([]*Note, error)
}

// MaxSources: live sources per account. Loose on purpose (Joop: a degree of
// spam is fine; the value a line carries sorts it, not this gate).
const MaxSources = 20

var srcURL = regexp.MustCompile(`https?://[^\s<>"]+`)

// IsSource: a line that adds a news or calendar source to its area.
func IsSource(n *Note) bool { return slices.Contains(n.Tags, "feed") }

// Protocol tags carry a colon separator (ticket #49): #geo:<cell>,
// #lang:<code>, #nick:<name>, #re:<id>, #wd:<hex>, #rka:/#rkb:<hex>,
// #p:<hex>. The colon is what makes a tag plumbing; without it a tag is
// a subject, so #nickname and #languid are rooms, not a nick and a
// language (the old unseparated shapes ate them, #48's leftover).
// Legacy unseparated machine tags (geo/re/wd/rk/p — hex/cell shapes no
// human subject collides with) still read during the transition, so
// in-flight lines (≤7d) and peer nodes keep place, thread, private
// mailbox and withdrawal. Legacy nick/lang reserve nothing any more.
var reTag = regexp.MustCompile(`^re:?[0-9a-f]{10}$`)

// langTag: a language tag, #lang: + the 3-letter code (#lang:eng).
var langTag = regexp.MustCompile(`^lang:[a-z]{3}$`)

// rkTag: a reply-key tag, #rka:/#rkb: + 33 hex (pair.js replyKey).
var rkTag = regexp.MustCompile(`^rk[ab]:?[0-9a-f]{33}$`)

// geoCellTag: the cell a #geo tag names, canonical or legacy.
func geoCellTag(t string) (string, bool) {
	if cell, ok := strings.CutPrefix(t, "geo:"); ok && geo.Valid(cell) {
		return cell, true
	}
	if strings.HasPrefix(t, "geo") && geo.Valid(t[3:]) {
		return t[3:], true
	}
	return "", false
}

// reIDTag: the reply id a #re tag names, canonical or legacy.
func reIDTag(t string) (string, bool) {
	if !reTag.MatchString(t) {
		return "", false
	}
	return strings.TrimPrefix(strings.TrimPrefix(t, "re:"), "re"), true
}

// pairIDTag: the derived pair id ("p"+32 hex) a #p tag names, canonical
// or legacy. The id itself never changes; only the keyword gained ":".
func pairIDTag(t string) (string, bool) {
	if hexpart, ok := strings.CutPrefix(t, "p:"); ok && pairTag.MatchString("p"+hexpart) {
		return "p" + hexpart, true
	}
	if pairTag.MatchString(t) {
		return t, true
	}
	return "", false
}

// isSubject: a tag (not #everywhere, the main chat tag) that says what a
// line is about, not where, in what language, what it answers or how to
// reach its author. Colon tags are protocol; bare exact words #ask and
// #everywhere stay reserved by design.
func isSubject(t string) bool {
	if t == "ask" || t == "everywhere" || langTag.MatchString(t) ||
		reTag.MatchString(t) || rkTag.MatchString(t) || wdTag.MatchString(t) {
		return false
	}
	if _, ok := geoCellTag(t); ok {
		return false
	}
	if _, ok := pairIDTag(t); ok {
		return false
	}
	if name, ok := strings.CutPrefix(t, "nick:"); ok && validNick(name) {
		return false
	}
	return true
}

// IsSubject is isSubject for callers outside the package (event-tag
// spotting must not skip #languages either).
func IsSubject(t string) bool { return isSubject(t) }

// wdTag: a line's withdrawal commitment (88b): "wd:" + the first 16 hex of
// SHA-256(secret), the secret kept on the device that sent it. Showing the
// secret takes the line down; nobody else has it.
var wdTag = regexp.MustCompile(`^wd:?[0-9a-f]{16}$`)

// Withdraw takes down line id if secret matches its #wd tag.
func (s *Service) Withdraw(ctx context.Context, id, secret string) error {
	n, err := s.Store.Get(ctx, id)
	if err != nil {
		return err
	}
	h := sha256.Sum256([]byte(secret))
	commit := hex.EncodeToString(h[:])[:16]
	if len(secret) < 16 || !(slices.Contains(n.Tags, "wd:"+commit) || slices.Contains(n.Tags, "wd"+commit)) {
		return ErrNotYours
	}
	if err := s.Hide(ctx, id); err != nil {
		return err
	}
	s.mu.Lock()
	delete(s.cells, n.Cell)
	if k := repeatKey(n); k != "" { // taken back: saying it again here is fine (Joop: a taken-back coffee couldn't be resent)
		delete(s.repeats[k], n.Cell)
	}
	s.mu.Unlock()
	return nil
}

// ErrNotYours: a withdrawal without the line's secret.
var ErrNotYours = errors.New("oln: not the sender of this line")

// Fresh is how long lists and lookups (an area's lines, replies by id,
// questions and general lines by subject) are kept per instance, and how
// long browsers may keep them. A minute; the test servers set a shorter one
// (KAFUMU_FRESH) so they don't wait it out.
var Fresh = time.Minute

// MaxAge is Fresh as a Cache-Control header value.
func MaxAge() string { return fmt.Sprintf("public, max-age=%d", int(Fresh.Seconds())) }

// Everywhere is the cell lines without a #geo are filed under (all zero, as
// a padded plustag: no place in particular). Not a valid area cell, so no
// bundle ever asks for it.
const Everywhere = "000000"

var pairTag = regexp.MustCompile(`^p[0-9a-f]{32}$`)

// RoomWatchID is the push-watch id for a public room ("#esperanto",
// "geo:8ccgmw", "re:<id>"): hashed, so the push store holds ids, not
// a readable list of rooms a device follows. pair.js computes the
// same id from the channel it joined.
func RoomWatchID(room string) string {
	h := sha256.Sum256([]byte("kafumu room v1|" + room))
	return "r" + hex.EncodeToString(h[:])[:32]
}

// RoomWatches lists the room watch ids a public line wakes: every
// subject it carries, its exact place cell, its comment thread, and
// "everywhere" — that last only reaches devices that explicitly
// opted into the firehose (ticket #47); nobody registers it by
// default, so it does not buzz unless asked.
func RoomWatches(n *Note) []string {
	if n == nil || n.Pair != "" {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	add := func(room string) {
		id := RoomWatchID(room)
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for _, t := range n.Tags {
		if isSubject(t) {
			add("#" + t)
		}
	}
	if n.Cell != "" && n.Cell != Everywhere {
		add("geo:" + n.Cell)
	}
	if n.Re != "" {
		add("re:" + n.Re)
	}
	add("everywhere")
	return out
}

// PairTTL: a private message waits a week for the other side, at base work
// (a phone shouldn't mine for half a minute per chat line).
const PairTTL = 7 * 24 * time.Hour

// ForPair returns the live private messages under a pair tag, oldest first.
func (s *Service) ForPair(ctx context.Context, tag string) ([]*Note, error) {
	pair, ok := pairIDTag(tag)
	if !ok {
		return nil, ErrFormat
	}
	tag = pair
	ns, err := s.Store.ByPair(ctx, tag, s.Now())
	if err != nil {
		return nil, err
	}
	sort.Slice(ns, func(i, j int) bool { return ns[i].At.Before(ns[j].At) })
	return ns, nil
}

// ReID is a thing's reply id (its "#re:" tag without "re:"), as the device
// makes it for anything that isn't a line: the first 10 hex of
// SHA-1("kind:id"), e.g. ReID("meetup", id).
func ReID(kind, id string) string {
	h := sha1.Sum([]byte(kind + ":" + id))
	return hex.EncodeToString(h[:])[:10]
}

// RepliesHeld returns every stored, unhidden reply to re, expired ones too,
// oldest first: for a thing that holds its thread (a meetup until it ends —
// Joop: "the event keeps a hold on GC"). Lines still expire everywhere else.
func (s *Service) RepliesHeld(ctx context.Context, re string) ([]*Note, error) {
	ns, err := s.Store.RepliesTo(ctx, []string{re}, time.Time{})
	if err != nil {
		return nil, err
	}
	hidden := s.hiddenSet(ctx)
	out := ns[:0]
	for _, n := range ns {
		if !hidden[n.ID] {
			out = append(out, n)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out, nil
}

// MaxReIDs bounds one /api/oln/re request.
const MaxReIDs = 20

// Replies returns the live, unhidden replies and reactions to any of ids
// (#re ids), oldest first, each id's list cached a minute per instance.
func (s *Service) Replies(ctx context.Context, ids []string) ([]*Note, error) {
	now := s.Now()
	if len(ids) > MaxReIDs {
		ids = ids[:MaxReIDs]
	}
	// The ids not cached (or stale) are read together: one query.
	var stale []string
	s.mu.Lock()
	for _, id := range ids {
		if e, ok := s.res[id]; !ok || now.Sub(e.at) > Fresh {
			stale = append(stale, id)
		}
	}
	s.mu.Unlock()
	if len(stale) > 0 {
		ns, err := s.Store.RepliesTo(ctx, stale, now)
		if err != nil {
			return nil, err
		}
		by := map[string][]*Note{}
		for _, n := range ns {
			by[n.Re] = append(by[n.Re], n)
		}
		s.mu.Lock()
		if s.res == nil || len(s.res) > 5000 {
			s.res = map[string]cellEntry{}
		}
		for _, id := range stale {
			s.res[id] = cellEntry{ns: by[id], at: now}
		}
		s.mu.Unlock()
	}
	seen, hidden := map[string]bool{}, s.hiddenSet(ctx)
	var out []*Note
	s.mu.Lock()
	for _, id := range ids {
		for _, n := range s.res[id].ns {
			if !seen[n.ID] && n.ExpiresAt.After(now) && !hidden[n.ID] {
				seen[n.ID] = true
				out = append(out, n)
			}
		}
	}
	s.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out, nil
}

// MaxAskTags bounds one /api/asks request.
const MaxAskTags = 8

// Asks returns live, unhidden questions about any of tags, newest first,
// each tag's list cached a minute per instance.
func (s *Service) Asks(ctx context.Context, tags []string) ([]*Note, error) {
	now := s.Now()
	seen, hidden := map[string]bool{}, s.hiddenSet(ctx)
	var out []*Note
	for i, t := range tags {
		if i == MaxAskTags {
			break
		}
		s.mu.Lock()
		e, ok := s.asks[t]
		s.mu.Unlock()
		if !ok || now.Sub(e.at) > Fresh {
			ns, err := s.Store.AskedAbout(ctx, t, now)
			if err != nil {
				return nil, err
			}
			e = cellEntry{ns: ns, at: now}
			s.mu.Lock()
			if s.asks == nil || len(s.asks) > 5000 {
				s.asks = map[string]cellEntry{}
			}
			s.asks[t] = e
			s.mu.Unlock()
		}
		for _, n := range e.ns {
			if !seen[n.ID] && n.ExpiresAt.After(now) && !hidden[n.ID] {
				seen[n.ID] = true
				out = append(out, n)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At.After(out[j].At) })
	return out, nil
}

// Service accepts notes and serves them per cell through a short cache.
type Service struct {
	// OnPair, if set, runs after a private message lands (chat line or
	// answer), with its pair tag, to wake whoever watches it (77f).
	OnPair func(ctx context.Context, tag string)
	// OnRoom, if set, runs once after a public chat line lands, with
	// every room watch id it belongs to (ticket #45: subject rooms, its
	// exact place cell, the comment thread it answers, and everywhere,
	// which only opted-in devices watch) and the posting device's id
	// (X-Kafumu-Device, may be empty). Devices that opted into away
	// notifications watch those hashed ids, so a line in #esperanto
	// wakes them while they are in another app: once per device, never
	// the device that said it.
	OnRoom func(ctx context.Context, watches []string, device string)
	Store  Store
	Now    func() time.Time

	mu     sync.Mutex
	cells  map[string]cellEntry
	hidden map[string]bool
	hidAt  time.Time
	asks   map[string]cellEntry
	res    map[string]cellEntry // replies per #re id (77b)
	subj   map[string]cellEntry // lines without a place per subject (78a)
	// repeats: recently posted texts (normalised) and the cells they went
	// to, for this node's repeat policy (see repeatPrice).
	repeats map[string]map[string]seenText

	// AuthorFor, if set, names the poster of a request who asked to post
	// under their name (signed in, named); "" otherwise.
	AuthorFor func(r *http.Request) string
	// BizFor: the business a named post is made as (its name, and whether
	// it's live); "" when posting as yourself.
	BizFor func(r *http.Request) (string, bool)
	// PatronFor: whether the request's user is a patron (wings on named posts).
	PatronFor func(r *http.Request) bool
	// SourceOK: whether the request's user may add sources (named, with a
	// passkey, not stopped from it); nil refuses every source.
	SourceOK func(r *http.Request) bool
}

type cellEntry struct {
	ns []*Note
	at time.Time
}

func NewService(s Store) *Service {
	return &Service{Store: s, Now: time.Now, cells: map[string]cellEntry{}}
}

// RequiredFor is the difficulty in cell right now.
func (s *Service) RequiredFor(ctx context.Context, cell string) int {
	ns, err := s.InCells(ctx, []string{cell})
	if err != nil {
		return BaseBits
	}
	now := s.Now()
	hour, ten := 0, 0
	for _, x := range ns {
		arrived := x.Recv
		if arrived.IsZero() {
			arrived = x.At // stored before Recv existed
		}
		if arrived.After(now.Add(-time.Hour)) {
			hour++
		}
		if arrived.After(now.Add(-10 * time.Minute)) {
			ten++
		}
	}
	return Required(hour, ten)
}

// requiredForSubject: the difficulty of a line without a place about subj,
// counting recent ones about it (same formula as an area).
func (s *Service) requiredForSubject(ctx context.Context, subj string) int {
	ns, err := s.Store.About(ctx, []string{subj}, s.Now())
	if err != nil {
		return BaseBits
	}
	return requiredFrom(ns, s.Now())
}

// requiredFrom applies the area formula to recent arrivals in ns.
func requiredFrom(ns []*Note, now time.Time) int {
	hour, ten := 0, 0
	for _, x := range ns {
		if x.Recv.After(now.Add(-time.Hour)) {
			hour++
		}
		if x.Recv.After(now.Add(-10 * time.Minute)) {
			ten++
		}
	}
	return Required(hour, ten)
}

// General returns live lines without a place about any of tags, newest
// first; each tag's list is cached a minute per instance, the stale ones
// read with one query.
func (s *Service) General(ctx context.Context, tags []string) ([]*Note, error) {
	now := s.Now()
	if len(tags) > MaxAskTags {
		tags = tags[:MaxAskTags]
	}
	var stale []string
	s.mu.Lock()
	for _, t := range tags {
		if e, ok := s.subj[t]; !ok || now.Sub(e.at) > Fresh {
			stale = append(stale, t)
		}
	}
	s.mu.Unlock()
	if len(stale) > 0 {
		ns, err := s.Store.About(ctx, stale, now)
		if err != nil {
			return nil, err
		}
		by := map[string][]*Note{}
		for _, n := range ns {
			for _, t := range n.Subj {
				by[t] = append(by[t], n)
			}
		}
		s.mu.Lock()
		if s.subj == nil || len(s.subj) > 5000 {
			s.subj = map[string]cellEntry{}
		}
		for _, t := range stale {
			s.subj[t] = cellEntry{ns: by[t], at: now}
		}
		s.mu.Unlock()
	}
	seen, hidden := map[string]bool{}, s.hiddenSet(ctx)
	var out []*Note
	s.mu.Lock()
	for _, t := range tags {
		for _, n := range s.subj[t].ns {
			if !seen[n.ID] && n.ExpiresAt.After(now) && !hidden[n.ID] {
				seen[n.ID] = true
				out = append(out, n)
			}
		}
	}
	s.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].At.After(out[j].At) })
	return out, nil
}

// requiredForRe is the difficulty of answering re right now: the same
// formula as an area, counting recent replies to that one thing.
func (s *Service) requiredForRe(ctx context.Context, re string) int {
	ns, err := s.Store.RepliesTo(ctx, []string{re}, s.Now())
	if err != nil {
		return BaseBits
	}
	return requiredFrom(ns, s.Now())
}

// Post verifies and stores a raw message; an identical message is accepted
// again without being stored twice.
func (s *Service) Post(ctx context.Context, raw string) (*Note, error) { return s.PostAs(ctx, raw, "") }

// PostAs is Post with an author this node vouches for ("" = anonymous).
// Anonymous public messages live half as long (Joop).
func (s *Service) PostAs(ctx context.Context, raw, author string) (*Note, error) {
	now := s.Now().UTC()
	n, err := Parse(strings.TrimSpace(raw), now)
	if err != nil {
		return nil, err
	}
	n.Recv = now
	if old, err := s.Store.Get(ctx, n.ID); err == nil {
		return old, nil
	}
	if n.Pair != "" {
		if n.Bits < BaseBits {
			return nil, ErrWork
		}
		n.ExpiresAt = n.At.Add(PairTTL)
		return n, s.Store.Put(ctx, n)
	}
	extra, err := s.repeatPrice(ctx, n, now)
	if err != nil {
		return nil, err
	}
	req := s.RequiredFor(ctx, n.Cell) + extra
	if n.Cell == Everywhere && n.Re != "" {
		req = s.requiredForRe(ctx, n.Re) + extra // priced by the thing it answers, not by the whole world
	} else if n.Cell == Everywhere {
		req = s.requiredForSubject(ctx, n.Subj[0]) + extra // by its (first) subject
	}
	if n.Bits < req {
		return nil, &NeedError{Need: req}
	}
	if IsSource(n) {
		if author == "" || n.Cell == Everywhere || !srcURL.MatchString(n.Text) || s.SourceOK == nil || ctxReq(ctx) == nil || !s.SourceOK(ctxReq(ctx)) {
			return nil, ErrSource
		}
		net := s.netHash(ctx, ctxReq(ctx))
		if s.SourcesStopped(ctx, author, net, now) {
			return nil, ErrSource
		}
		n.SrcNet = net
		if mine, err := s.Store.SourcesBy(ctx, author, now); err != nil {
			return nil, err
		} else if len(mine) >= MaxSources {
			return nil, ErrSourceCap
		}
		n.Src = author
	}
	n.Author = author
	if author != "" && s.BizFor != nil && ctxReq(ctx) != nil {
		n.Biz, n.BizLive = s.BizFor(ctxReq(ctx))
		if n.Biz != "" {
			n.By, n.Author = author, "" // the business speaks, not the person (Joop)
		}
	}
	if n.Author != "" && s.PatronFor != nil && ctxReq(ctx) != nil {
		n.Patron = s.PatronFor(ctxReq(ctx))
	}
	life := TTL(n.Bits, req)
	if author == "" {
		life /= 2
	}
	// Life runs from the claimed time, but a time in the future buys none.
	n.ExpiresAt = minTime(n.At, now).Add(life)
	if err := s.Store.Put(ctx, n); err != nil {
		return nil, err
	}
	s.rememberRepeat(n, now)
	if n.Re != "" {
		s.keepAlive(ctx, n)
	}
	s.mu.Lock()
	delete(s.cells, n.Cell)
	for _, t := range n.Asks {
		delete(s.asks, t)
	}
	s.mu.Unlock()
	return n, nil
}

// InCells returns live, unhidden notes in cells, highest priority first,
// from a one-minute per-instance cache.
func (s *Service) InCells(ctx context.Context, cells []string) ([]*Note, error) {
	now := s.Now()
	var missing []string
	var out []*Note
	s.mu.Lock()
	for _, c := range cells {
		if e, ok := s.cells[c]; ok && now.Sub(e.at) < Fresh {
			out = append(out, e.ns...)
		} else {
			missing = append(missing, c)
		}
	}
	s.mu.Unlock()
	if len(missing) > 0 {
		got, err := s.Store.InCells(ctx, missing, now)
		if err != nil {
			return nil, err
		}
		by := map[string][]*Note{}
		for _, n := range got {
			by[n.Cell] = append(by[n.Cell], n)
		}
		s.mu.Lock()
		if len(s.cells) > 20000 {
			s.cells = map[string]cellEntry{}
		}
		for _, c := range missing {
			s.cells[c] = cellEntry{ns: by[c], at: now}
			out = append(out, by[c]...)
		}
		s.mu.Unlock()
	}
	hidden := s.hiddenSet(ctx)
	live := out[:0:0]
	for _, n := range out {
		if n.ExpiresAt.After(now) && !hidden[n.ID] && strings.HasPrefix(n.Raw, "v2;") { // v1 (SHA-1) leftovers carry no valid work
			live = append(live, n)
		}
	}
	sort.Slice(live, func(i, j int) bool { return Priority(live[i], now) > Priority(live[j], now) })
	return live, nil
}

// keepAlive: a line stays while something live refers to it (86d, Joop: a
// chain lives as long as its newest link). The line r answers gets r's
// expiry if that's later than its own; an expired one still stored comes
// back. Private lines are never touched.
func (s *Service) keepAlive(ctx context.Context, r *Note) {
	ns, err := s.Store.ByPrefix(ctx, r.Re)
	if err != nil {
		return
	}
	// A reaction to a link (79a) points at the link, not at a line: the line
	// that carries that link in an area (same #re, a link in its text) is
	// what it keeps alive (81g).
	if !srcURL.MatchString(r.Text) {
		if same, err := s.Store.RepliesTo(ctx, []string{r.Re}, s.Now()); err == nil {
			for _, t := range same {
				if srcURL.MatchString(t.Text) && t.Cell != Everywhere {
					ns = append(ns, t)
				}
			}
		}
	}
	for _, t := range ns {
		if t.Pair != "" || t.ID == r.ID || !t.ExpiresAt.Before(r.ExpiresAt) {
			continue
		}
		t.ExpiresAt = r.ExpiresAt
		if s.Store.Put(ctx, t) == nil {
			s.mu.Lock()
			delete(s.cells, t.Cell)
			s.mu.Unlock()
		}
	}
}

// Source stops (81c2) live in the hidden set, so they need no store of
// their own: "nosrc:<name>" stops an account, "net:<hash>:<YYYYMMDD>" a
// network until that day, "netkey:<hex>" is the key for those hashes.
func (s *Service) SourcesStopped(ctx context.Context, author, net string, now time.Time) bool {
	h := s.hiddenSet(ctx)
	if h["nosrc:"+author] {
		return true
	}
	if net == "" {
		return false
	}
	for k := range h {
		if rest, ok := strings.CutPrefix(k, "net:"+net+":"); ok && rest >= now.UTC().Format("20060102") {
			return true
		}
	}
	return false
}

// MaxVotedSources: per area, the sources with the most reactions in the
// last week that stay without being renewed (81h, Joop).
const MaxVotedSources = 10

// RenewVoted keeps the sources of cell that people react to: the
// MaxVotedSources with the most reactions in the last week live at least
// another week. Returns how many were renewed.
func (s *Service) RenewVoted(ctx context.Context, cell string, now time.Time) int {
	ns, err := s.InCells(ctx, []string{cell})
	if err != nil {
		return 0
	}
	var srcs []*Note
	var res []string
	for _, n := range ns {
		if IsSource(n) && len(res) < 30 {
			srcs = append(srcs, n)
			res = append(res, n.ID[:10])
		}
	}
	if len(srcs) == 0 {
		return 0
	}
	replies, err := s.Store.RepliesTo(ctx, res, now)
	if err != nil {
		return 0
	}
	votes := map[string]int{}
	for _, r := range replies {
		if now.Sub(r.At) < 7*24*time.Hour {
			votes[r.Re]++
		}
	}
	sort.SliceStable(srcs, func(i, j int) bool { return votes[srcs[i].ID[:10]] > votes[srcs[j].ID[:10]] })
	renewed := 0
	for i, n := range srcs {
		if i >= MaxVotedSources || votes[n.ID[:10]] == 0 {
			break
		}
		if until := now.Add(7 * 24 * time.Hour); n.ExpiresAt.Before(until) {
			c := *n
			c.ExpiresAt = until
			if s.Store.Put(ctx, &c) == nil {
				renewed++
			}
		}
	}
	if renewed > 0 {
		s.mu.Lock()
		delete(s.cells, cell)
		s.mu.Unlock()
	}
	return renewed
}

// SourceLife is how long a source stays after its feed was last read well
// (98a, Joop 2026-11-05: "local sources shouldn't expire like local
// messages"): a working source never lapses; one that can't be read for this
// long goes, as foundation rule 3 wants (every server entity expires).
const SourceLife = 90 * 24 * time.Hour

// KeepSource keeps a source whose feed was just read well: it lives
// SourceLife from now. Written only when less than 60 days are left, so a
// source costs at most a write a month. Reports whether it was renewed.
func (s *Service) KeepSource(ctx context.Context, n *Note, now time.Time) bool {
	if !IsSource(n) || n.ExpiresAt.After(now.Add(60*24*time.Hour)) {
		return false
	}
	c := *n
	c.ExpiresAt = now.Add(SourceLife)
	if s.Store.Put(ctx, &c) != nil {
		return false
	}
	*n = c
	s.mu.Lock()
	delete(s.cells, n.Cell)
	s.mu.Unlock()
	return true
}

// StopSources stops an account from adding sources (it can still post).
func (s *Service) StopSources(ctx context.Context, author string) error {
	return s.Hide(ctx, "nosrc:"+author)
}

// StopNet stops a network (by its hash) from adding sources until then.
func (s *Service) StopNet(ctx context.Context, net string, until time.Time) error {
	return s.Hide(ctx, "net:"+net+":"+until.UTC().Format("20060102"))
}

// netHash: HMAC of the request's IPv4 address or IPv6 /64 under this
// node's own key (made once, kept with the hidden set); "" without one.
func (s *Service) netHash(ctx context.Context, r *http.Request) string {
	if r == nil {
		return ""
	}
	ip := r.Header.Get("X-Appengine-User-Ip")
	if ip == "" {
		ip, _, _ = net.SplitHostPort(r.RemoteAddr)
	}
	addr := net.ParseIP(ip)
	if addr == nil {
		return ""
	}
	prefix := addr.String()
	if addr.To4() == nil {
		prefix = addr.Mask(net.CIDRMask(64, 128)).String()
	}
	key := ""
	for k := range s.hiddenSet(ctx) {
		if v, ok := strings.CutPrefix(k, "netkey:"); ok {
			key = v
			break
		}
	}
	if key == "" {
		b := make([]byte, 32)
		rand.Read(b)
		key = hex.EncodeToString(b)
		if s.Hide(ctx, "netkey:"+key) != nil {
			return ""
		}
	}
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte(prefix))
	return hex.EncodeToString(m.Sum(nil))[:16]
}

// IsHidden: a moderator took this line down.
func (s *Service) IsHidden(ctx context.Context, id string) bool { return s.hiddenSet(ctx)[id] }

func (s *Service) hiddenSet(ctx context.Context) map[string]bool {
	s.mu.Lock()
	if s.hidden != nil && time.Since(s.hidAt) < 5*time.Minute {
		h := s.hidden
		s.mu.Unlock()
		return h
	}
	s.mu.Unlock()
	h, err := s.Store.Hidden(ctx)
	if err != nil {
		h = map[string]bool{}
	}
	s.mu.Lock()
	s.hidden, s.hidAt = h, time.Now()
	s.mu.Unlock()
	return h
}

// Hide removes a note from every list (admin).
func (s *Service) Hide(ctx context.Context, id string) error {
	if err := s.Store.Hide(ctx, id); err != nil {
		return err
	}
	s.mu.Lock()
	s.hidden = nil
	s.mu.Unlock()
	return nil
}

// NeedError is ErrWork with the work the message needed.
type NeedError struct{ Need int }

func (e *NeedError) Error() string {
	return fmt.Sprintf("oln: not enough proof of work (need %d bits)", e.Need)
}
func (e *NeedError) Is(target error) bool { return target == ErrWork }

// Repeat policy (this node's, not the format's): the same text posted again
// within a day is dropped in the same cell, and costs RepeatBits more per
// other cell it already went to. Reactions and very short texts are exempt
// (many people say "👍").
const (
	RepeatBits   = 4
	repeatWindow = 24 * time.Hour
	repeatMinLen = 12
)

func repeatKey(n *Note) string {
	if n.Pair != "" || len([]rune(n.Text)) < repeatMinLen || slices.ContainsFunc(n.Tags, reTag.MatchString) {
		return ""
	}
	norm := strings.Join(strings.Fields(strings.ToLower(n.Text)), " ")
	h := sha1.Sum([]byte(norm))
	return hex.EncodeToString(h[:12])
}

// seenText: when a text was last said in a cell, and as which line.
type seenText struct {
	at time.Time
	id string
}

// repeatPrice returns the extra bits for n, or ErrRepeat when it's already
// in this cell — unless that line was taken back or hidden since (asked of
// the store, fresh: the take-back may have reached another instance).
func (s *Service) repeatPrice(ctx context.Context, n *Note, now time.Time) (int, error) {
	k := repeatKey(n)
	if k == "" {
		return 0, nil
	}
	s.mu.Lock()
	others, here := 0, ""
	for cell, st := range s.repeats[k] {
		if now.Sub(st.at) > repeatWindow {
			continue
		}
		if cell == n.Cell {
			here = st.id
			continue
		}
		others++
	}
	s.mu.Unlock()
	if here != "" {
		if h, err := s.Store.Hidden(ctx); err != nil || !h[here] {
			return 0, ErrRepeat
		}
	}
	return others * RepeatBits, nil
}

func (s *Service) rememberRepeat(n *Note, now time.Time) {
	k := repeatKey(n)
	if k == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.repeats == nil || len(s.repeats) > 20000 {
		s.repeats = map[string]map[string]seenText{}
	}
	if s.repeats[k] == nil {
		s.repeats[k] = map[string]seenText{}
	}
	s.repeats[k][n.Cell] = seenText{now, n.ID}
}

// ForgetAll drops this instance's caches (admin maintenance).
func (s *Service) ForgetAll() {
	s.mu.Lock()
	s.cells, s.asks, s.hidden = map[string]cellEntry{}, map[string]cellEntry{}, nil
	s.mu.Unlock()
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

type reqKey struct{}

// withReq / ctxReq carry the request to PostAs, for BizFor.
func withReq(r *http.Request) context.Context { return context.WithValue(r.Context(), reqKey{}, r) }
func ctxReq(ctx context.Context) *http.Request {
	r, _ := ctx.Value(reqKey{}).(*http.Request)
	return r
}

// ErrExpired: a relayed line whose life (by this node's rules) is over.
var ErrExpired = errors.New("oln: expired")

// Relay takes in a line pulled from a linked node (via). The work and the
// format are checked as for a post; the time only for not being ahead;
// the life is this node's own rule for anonymous lines of that work,
// counted from the line's time, so a relay never extends a life. Area
// prices and repeat rules don't apply: they price speaking here, and the
// line was spoken elsewhere.
func (s *Service) Relay(ctx context.Context, raw, via string) (*Note, bool, error) {
	now := s.Now().UTC()
	n, err := parse(strings.TrimSpace(raw), now, true)
	if err != nil {
		return nil, false, err
	}
	if old, err := s.Store.Get(ctx, n.ID); err == nil {
		return old, false, nil
	}
	if n.Bits < BaseBits {
		return nil, false, ErrWork
	}
	if n.Pair != "" {
		n.ExpiresAt = n.At.Add(PairTTL)
	} else {
		n.ExpiresAt = minTime(n.At, now).Add(TTL(n.Bits, BaseBits) / 2)
	}
	if !n.ExpiresAt.After(now) {
		return nil, false, ErrExpired
	}
	n.Recv, n.Via = now, via
	if err := s.Store.Put(ctx, n); err != nil {
		return nil, false, err
	}
	s.mu.Lock()
	delete(s.cells, n.Cell)
	for _, t := range n.Asks {
		delete(s.asks, t)
	}
	s.mu.Unlock()
	return n, true, nil
}

// RecentCells: the areas people looked at on this instance in the last
// hour (the list cache), for pulling from linked nodes.
func (s *Service) RecentCells(now time.Time) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for c, e := range s.cells {
		if c != "" && now.Sub(e.at) < time.Hour {
			out = append(out, c)
		}
	}
	return out
}
