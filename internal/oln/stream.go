package oln

import (
	"context"
	"math"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/LaPingvino/kafumu/internal/geo"
)

// The constant conversation (chat banner): one stream that always has
// something in it. Where the home feed widens ring by ring until it has
// enough to show, the banner starts from everything this node carries and
// narrows as local life grows: the scope is the smallest ring band that
// already holds a conversation's worth of lines. A quiet village sees the
// world (labelled by distance, so it never pretends to be local); a busy
// city sees only itself. Nobody has to seed an empty room, and nobody in a
// full room is shouted over by the rest of the planet.
//
// Scopes are Chebyshev ring bands around the reader's cell (one ring is
// one 0.05° cell, ≈5.5 km): local ≤1, near ≤3, region ≤8, far ≤30,
// everywhere beyond that (including placeless #subj lines, cell 000000).

// StreamTarget is how many lines make a scope feel like a conversation.
// Below it the banner looks further out; at or above it, it narrows.
const StreamTarget = 12

// StreamMax bounds one banner response (the newest lines of the scope).
const StreamMax = 50

// streamScan bounds how many live notes the scope choice looks at. The
// banner is a feel for the room, not an archive: the newest few hundred
// lines decide how local "here" currently is.
const streamScan = 500

type streamScope struct {
	Name string
	Ring int // widest ring still inside; -1 = everywhere
}

var streamScopes = []streamScope{
	{"local", 1},
	{"near", 3},
	{"region", 8},
	{"far", 30},
	{"everywhere", -1},
}

// StreamLine is one banner line: a note without its raw proof-of-work
// envelope, plus how far from the reader it was said.
type StreamLine struct {
	ID      string    `json:"id"`
	Text    string    `json:"text"`
	Cell    string    `json:"cell"`
	Author  string    `json:"author,omitempty"`
	Biz     string    `json:"biz,omitempty"`
	Tags    []string  `json:"tags,omitempty"`
	At      time.Time `json:"at"`
	Expires time.Time `json:"expires"`
	Via     string    `json:"via,omitempty"`
	Patron  bool      `json:"patron,omitempty"`
	// Ring is the Chebyshev distance in cells from the reader's cell;
	// -1 for placeless lines (and when the reader has no cell yet).
	Ring int `json:"ring"`
}

// Stream is the banner's answer: the chosen scope, how full each scope is
// (so the client can say "quiet here — showing the region" honestly, and
// show the narrowing as it happens), and the lines, oldest first, chat
// order, so new lines land at the bottom like a conversation.
type Stream struct {
	Subject string         `json:"subject,omitempty"`
	Scope   string         `json:"scope"`
	Ring    int            `json:"ring"`
	Target  int            `json:"target"`
	Counts  map[string]int `json:"counts"`
	Lines   []StreamLine   `json:"lines"`
}

// ringOf is the Chebyshev distance between two cells, in cells. Longitude
// wraps at the antimeridian; latitude does not wrap. Placeless or invalid
// cells are -1 (everywhere, nowhere in particular).
func ringOf(from, to string) int {
	if !geo.Valid(from) || !geo.Valid(to) || to == Everywhere {
		return -1
	}
	la1, lo1 := geo.Center(from)
	la2, lo2 := geo.Center(to)
	dy := int(math.Round(math.Abs(la1-la2) / geo.CellDeg))
	dlon := math.Abs(lo1 - lo2)
	if dlon > 180 {
		dlon = 360 - dlon
	}
	dx := int(math.Round(dlon / geo.CellDeg))
	return max(dx, dy)
}

func inScope(ring int, sc streamScope) bool {
	if sc.Ring < 0 {
		return true
	}
	return ring >= 0 && ring <= sc.Ring
}

// publicLine: what may appear in the constant conversation. Private pair
// lines never; source (#feed) lines are plumbing, not conversation —
// their news already backfills the home feed as cards.
func publicLine(n *Note, now time.Time) bool {
	return n.Pair == "" && !IsSource(n) && n.ExpiresAt.After(now) &&
		strings.HasPrefix(n.Raw, "v2;")
}

// StreamFor picks the narrowest scope around cell that holds at least
// StreamTarget live public lines, and returns its newest StreamMax lines
// in chat order. With no cell (a first visit, before any area is chosen)
// the scope is everywhere: the conversation is already going, joining it
// is what asks for a place. limit ≤0 means StreamMax.
func (s *Service) StreamFor(ctx context.Context, cell string, limit int) (*Stream, error) {
	return s.StreamSubject(ctx, cell, "", limit)
}

// StreamSubject is StreamFor narrowed to one subject channel (#esperanto):
// only lines carrying that tag count towards the scope, so a subject room
// narrows to local exactly when enough local people talk about it, and
// shows the worldwide subject conversation until then.
func (s *Service) StreamSubject(ctx context.Context, cell, subject string, limit int) (*Stream, error) {
	if limit <= 0 || limit > StreamMax {
		limit = StreamMax
	}
	now := s.Now()
	ns, err := s.Store.Recent(ctx, now, streamScan)
	if err != nil {
		return nil, err
	}
	hidden := s.hiddenSet(ctx)
	type placed struct {
		n    *Note
		ring int
	}
	var all []placed
	counts := map[string]int{}
	for _, sc := range streamScopes {
		counts[sc.Name] = 0
	}
	for _, n := range ns {
		if !publicLine(n, now) || hidden[n.ID] {
			continue
		}
		if subject != "" && !slices.Contains(n.Tags, subject) &&
			!slices.Contains(n.Subj, subject) && !slices.Contains(n.Asks, subject) {
			continue
		}
		p := placed{n, ringOf(cell, n.Cell)}
		all = append(all, p)
		for _, sc := range streamScopes {
			if inScope(p.ring, sc) {
				counts[sc.Name]++
			}
		}
	}
	chosen := streamScopes[len(streamScopes)-1]
	if geo.Valid(cell) {
		for _, sc := range streamScopes {
			if counts[sc.Name] >= StreamTarget {
				chosen = sc
				break
			}
		}
	}
	var in []placed
	for _, p := range all {
		if inScope(p.ring, chosen) {
			in = append(in, p)
		}
	}
	// Chat order: oldest first. Keep the newest `limit` of them.
	sort.Slice(in, func(i, j int) bool { return in[i].n.At.Before(in[j].n.At) })
	if len(in) > limit {
		in = in[len(in)-limit:]
	}
	out := &Stream{Subject: subject, Scope: chosen.Name, Ring: chosen.Ring, Target: StreamTarget,
		Counts: counts, Lines: []StreamLine{}}
	for _, p := range in {
		out.Lines = append(out.Lines, StreamLine{
			ID: p.n.ID, Text: p.n.Text, Cell: p.n.Cell, Author: p.n.Author,
			Biz: p.n.Biz, Tags: p.n.Tags, At: p.n.At, Expires: p.n.ExpiresAt,
			Via: p.n.Via, Patron: p.n.Patron, Ring: p.ring,
		})
	}
	return out, nil
}
