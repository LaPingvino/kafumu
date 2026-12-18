package coffee

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"sync"

	"cloud.google.com/go/datastore"
)

// Promotion votes for weak links: a weak contact is promoted when
// PromoteConfirmations distinct members of the group have confirmed
// (Joop's guard: a weak link biases against the new group's trust
// unless the group votes it in). The votes live here, with Kafumu —
// the lp node only records the outcome (PromoteContact) and counts
// the distinct foreign payers the voters can look at. A vote doesn't
// expire on its own; promoting (or the contact closing) makes it moot,
// and the handler clears it once the promotion goes through.

// PromoteConfirmations is how many distinct members must confirm a
// promotion before it executes.
const PromoteConfirmations = 3

// WeakPromotionPayers is the distinct-foreign-payer count a weak link
// shows as its evidence ("n of 5"): real community overlap, not one
// whale. Display only — the vote is the group's, whatever the count.
const WeakPromotionPayers = 5

// Votes stores promotion confirmations per (group, peer).
type Votes interface {
	// Confirm records uid's confirmation and returns the count of
	// distinct confirmers so far. Confirming twice counts once.
	Confirm(ctx context.Context, gid, peer, uid string) (int, error)
	Count(ctx context.Context, gid, peer string) (int, error)
	Clear(ctx context.Context, gid, peer string) error
}

func voteKey(gid, peer string) string {
	sum := sha256.Sum256([]byte(peer))
	return gid + "|" + hex.EncodeToString(sum[:])[:24]
}

type promotionVotes struct {
	Users []string `datastore:"users,noindex"`
}

// DatastoreVotes keeps votes as one PromotionVotes entity per
// (group, peer).
type DatastoreVotes struct{ DB *datastore.Client }

func votesDSKey(gid, peer string) *datastore.Key {
	return datastore.NameKey("PromotionVotes", voteKey(gid, peer), nil)
}

func (s *DatastoreVotes) Confirm(ctx context.Context, gid, peer, uid string) (int, error) {
	var n int
	_, err := s.DB.RunInTransaction(ctx, func(tx *datastore.Transaction) error {
		var v promotionVotes
		if err := tx.Get(votesDSKey(gid, peer), &v); err != nil && err != datastore.ErrNoSuchEntity {
			return err
		}
		if !slices.Contains(v.Users, uid) {
			v.Users = append(v.Users, uid)
		}
		n = len(v.Users)
		_, err := tx.Put(votesDSKey(gid, peer), &v)
		return err
	})
	return n, err
}

func (s *DatastoreVotes) Count(ctx context.Context, gid, peer string) (int, error) {
	var v promotionVotes
	if err := s.DB.Get(ctx, votesDSKey(gid, peer), &v); err != nil && err != datastore.ErrNoSuchEntity {
		return 0, err
	}
	return len(v.Users), nil
}

func (s *DatastoreVotes) Clear(ctx context.Context, gid, peer string) error {
	return s.DB.Delete(ctx, votesDSKey(gid, peer))
}

// MemoryVotes is Votes in memory (tests, local runs).
type MemoryVotes struct {
	mu sync.Mutex
	m  map[string][]string
}

func (s *MemoryVotes) Confirm(_ context.Context, gid, peer, uid string) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.m == nil {
		s.m = map[string][]string{}
	}
	k := voteKey(gid, peer)
	if !slices.Contains(s.m[k], uid) {
		s.m[k] = append(s.m[k], uid)
	}
	return len(s.m[k]), nil
}

func (s *MemoryVotes) Count(_ context.Context, gid, peer string) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.m[voteKey(gid, peer)]), nil
}

func (s *MemoryVotes) Clear(_ context.Context, gid, peer string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.m, voteKey(gid, peer))
	return nil
}
