package sqlstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/LaPingvino/kafumu/internal/oln"
)

// Notes is oln.Store on SQLite.
type Notes struct{ DB *sql.DB }

var _ oln.Store = (*Notes)(nil)

// noteRow is everything of a note, including what its JSON form leaves out.
type noteRow struct {
	oln.Note
	Asks []string  `json:"asks,omitempty"`
	Pair string    `json:"pair,omitempty"`
	Re   string    `json:"re,omitempty"`
	Subj []string  `json:"subj,omitempty"`
	Recv time.Time `json:"recv,omitempty"`
	Src  string    `json:"src,omitempty"`
	// Public: the banner may show it (oln.Note.MarkIndexed); rows
	// written before it existed lack it and stay out of the banner.
	Public bool `json:"public,omitempty"`
}

func (s *Notes) Put(ctx context.Context, n *oln.Note) error {
	n.MarkIndexed()
	b, err := json.Marshal(noteRow{Note: *n, Asks: n.Asks, Pair: n.Pair, Re: n.Re, Subj: n.Subj, Recv: n.Recv, Src: n.Src, Public: n.Public})
	if err != nil {
		return err
	}
	asks := ""
	if len(n.Asks) > 0 {
		asks = "," + strings.Join(n.Asks, ",") + ","
	}
	_, err = s.DB.ExecContext(ctx, `INSERT OR REPLACE INTO notes (id, cell, pair, asks, expires_at, data) VALUES (?, ?, ?, ?, ?, ?)`,
		n.ID, n.Cell, n.Pair, asks, n.ExpiresAt.Unix(), string(b))
	return err
}

func scanNotes(rows *sql.Rows) ([]*oln.Note, error) {
	defer rows.Close()
	var out []*oln.Note
	for rows.Next() {
		var data string
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var r noteRow
		if err := json.Unmarshal([]byte(data), &r); err != nil {
			return nil, err
		}
		n := r.Note
		n.Asks, n.Pair, n.Re, n.Subj, n.Recv, n.Src = r.Asks, r.Pair, r.Re, r.Subj, r.Recv, r.Src
		n.Public, n.CreatedAt = r.Public, n.At
		out = append(out, &n)
	}
	return out, rows.Err()
}

func (s *Notes) Get(ctx context.Context, id string) (*oln.Note, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT data FROM notes WHERE id = ?`, id)
	if err != nil {
		return nil, err
	}
	ns, err := scanNotes(rows)
	if err != nil {
		return nil, err
	}
	if len(ns) == 0 {
		return nil, errors.New("sqlstore: note not found")
	}
	return ns[0], nil
}

func (s *Notes) InCells(ctx context.Context, cells []string, now time.Time) ([]*oln.Note, error) {
	if len(cells) == 0 {
		return nil, nil
	}
	q := `SELECT data FROM notes WHERE expires_at > ? AND cell IN (?` + strings.Repeat(",?", len(cells)-1) + `)`
	args := []any{now.Unix()}
	for _, c := range cells {
		args = append(args, c)
	}
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	return scanNotes(rows)
}

func (s *Notes) AskedAbout(ctx context.Context, tag string, now time.Time) ([]*oln.Note, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT data FROM notes WHERE expires_at > ? AND asks LIKE ? LIMIT 50`, now.Unix(), "%,"+tag+",%")
	if err != nil {
		return nil, err
	}
	return scanNotes(rows)
}

func (s *Notes) ByPair(ctx context.Context, tag string, now time.Time) ([]*oln.Note, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT data FROM notes WHERE pair = ? AND expires_at > ? LIMIT 200`, tag, now.Unix())
	if err != nil {
		return nil, err
	}
	return scanNotes(rows)
}

func (s *Notes) Hidden(ctx context.Context) (map[string]bool, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id FROM hidden_notes LIMIT 5000`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	h := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		h[id] = true
	}
	return h, rows.Err()
}

func (s *Notes) Hide(ctx context.Context, id string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT OR REPLACE INTO hidden_notes (id, at) VALUES (?, ?)`, id, time.Now().Unix())
	return err
}

// PurgeNotes deletes expired notes (the self-hosted purge).
func (s *Notes) PurgeNotes(ctx context.Context, now time.Time) (int64, error) {
	r, err := s.DB.ExecContext(ctx, `DELETE FROM notes WHERE expires_at <= ?`, now.Unix())
	if err != nil {
		return 0, err
	}
	return r.RowsAffected()
}

// RepliesTo reads the re out of each row's JSON: no column, no migration
// (a self-hosted node's notes table is small).
func (s *Notes) RepliesTo(ctx context.Context, res []string, now time.Time) ([]*oln.Note, error) {
	if len(res) == 0 {
		return nil, nil
	}
	args := []any{now.Unix()}
	for _, re := range res {
		args = append(args, re)
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT data FROM notes WHERE expires_at > ? AND json_extract(data, '$.re') IN (?`+strings.Repeat(", ?", len(res)-1)+`) LIMIT 300`, args...)
	if err != nil {
		return nil, err
	}
	return scanNotes(rows)
}

// About reads the subjects out of each row's JSON (no column, no migration).
func (s *Notes) About(ctx context.Context, subj []string, now time.Time) ([]*oln.Note, error) {
	if len(subj) == 0 {
		return nil, nil
	}
	args := []any{now.Unix()}
	for _, t := range subj {
		args = append(args, t)
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT data FROM notes WHERE expires_at > ? AND cell = '000000' AND EXISTS
		(SELECT 1 FROM json_each(data, '$.subj') WHERE value IN (?`+strings.Repeat(", ?", len(subj)-1)+`)) LIMIT 300`, args...)
	if err != nil {
		return nil, err
	}
	return scanNotes(rows)
}

// SourcesBy reads the src out of each row's JSON (no column, no migration).
func (s *Notes) SourcesBy(ctx context.Context, src string, now time.Time) ([]*oln.Note, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT data FROM notes WHERE expires_at > ? AND json_extract(data, '$.src') = ? LIMIT 200`, now.Unix(), src)
	if err != nil {
		return nil, err
	}
	return scanNotes(rows)
}

// ByPrefix: the ids are hex, so a prefix is a range.
func (s *Notes) ByPrefix(ctx context.Context, prefix string) ([]*oln.Note, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT data FROM notes WHERE id >= ? AND id < ? LIMIT 3`, prefix, prefix+"g")
	if err != nil {
		return nil, err
	}
	return scanNotes(rows)
}

// Recent: live public notes, newest first (expires_at is indexed; the
// JSON payload carries the public mark and the claimed time the sort
// wants: a self-hosted node's table is small).
func (s *Notes) Recent(ctx context.Context, now time.Time, limit int) ([]*oln.Note, error) {
	rows, err := s.DB.QueryContext(ctx,
		`SELECT data FROM notes WHERE expires_at > ? AND json_extract(data, '$.public') = 1
		 ORDER BY json_extract(data, '$.at') DESC LIMIT ?`,
		now.Unix(), limit)
	if err != nil {
		return nil, err
	}
	return scanNotes(rows)
}
