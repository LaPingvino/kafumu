package oln

import (
	"context"
	"testing"
	"time"
)

// recentCases are the lines a banner store must sort out: only live public
// lines come back, newest first — no private pair line, no #feed source,
// nothing expired.
func recentCases(now time.Time) []*Note {
	live := now.Add(time.Hour)
	return []*Note{
		{ID: "old", Raw: "v2;x", Cell: "8ccgmw", At: now.Add(-30 * time.Minute), ExpiresAt: live},
		{ID: "new", Raw: "v2;x", Cell: "8ccgmw", At: now.Add(-1 * time.Minute), ExpiresAt: live},
		{ID: "pair", Raw: "v2;x", Pair: "p0123456789abcdef0123456789abcdef", At: now, ExpiresAt: now.Add(PairTTL)},
		{ID: "feed", Raw: "v2;x", Cell: "8ccgmw", Tags: []string{"feed"}, At: now, ExpiresAt: live},
		{ID: "gone", Raw: "v2;x", Cell: "8ccgmw", At: now.Add(-2 * time.Hour), ExpiresAt: now.Add(-time.Minute)},
	}
}

func TestRecentPublicNewestFirst(t *testing.T) {
	ctx, now := context.Background(), time.Now().UTC()
	st := NewMemoryStore()
	for _, n := range recentCases(now) {
		if err := st.Put(ctx, n); err != nil {
			t.Fatal(err)
		}
	}
	got, err := st.Recent(ctx, now, 10)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, n := range got {
		ids = append(ids, n.ID)
	}
	if len(ids) != 2 || ids[0] != "new" || ids[1] != "old" {
		t.Errorf("recent = %v, want [new old]", ids)
	}
}
