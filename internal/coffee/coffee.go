// Package coffee is Kafumu's side of CoffeeBucks (K$, VISION §4): a client
// for the LiquidityPub service "lp" (~/liquiditypub/gae), where every group is
// its own K$ node with its own dividend. Kafumu knows who is signed in; the lp
// service only knows pseudonymous member ids and checks Kafumu's admin token.
package coffee

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"cloud.google.com/go/datastore"
)

// Client talks to the lp service's admin API.
type Client struct {
	Base string // the lp service, e.g. https://lp-dot-lokumo.ew.r.appspot.com
	DB   *datastore.Client
	HTTP *http.Client

	// Members: who is in each group (97c); nil = not kept.
	Members Members

	// For tests: set both and DB is not needed.
	Token string
	Key   []byte

	mu sync.Mutex
}

// ErrOff: no lp service configured (local runs without it).
var ErrOff = errors.New("coffeebucks: not configured")

func (c *Client) secrets(ctx context.Context) (token string, key []byte, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.Token != "" && c.Key != nil {
		return c.Token, c.Key, nil
	}
	if c.DB == nil || c.Base == "" {
		return "", nil, ErrOff
	}
	// The admin token: made by the lp service, in its own namespace.
	tk := datastore.NameKey("LPConfig", "coffeebucks", nil)
	tk.Namespace = "lp"
	var cfg struct {
		AdminToken string `datastore:"admin_token,noindex"`
	}
	if err := c.DB.Get(ctx, tk, &cfg); err != nil {
		return "", nil, fmt.Errorf("coffeebucks: admin token: %w", err)
	}
	// Kafumu's own key for member ids and invites: made once, kept here.
	kk := datastore.NameKey("Config", "coffee", nil)
	var k struct {
		Key []byte `datastore:"key,noindex"`
	}
	_, err = c.DB.RunInTransaction(ctx, func(tx *datastore.Transaction) error {
		if err := tx.Get(kk, &k); err == nil && len(k.Key) == 32 {
			return nil
		} else if err != nil && err != datastore.ErrNoSuchEntity {
			return err
		}
		k.Key = make([]byte, 32)
		if _, err := rand.Read(k.Key); err != nil {
			return err
		}
		_, err := tx.Put(kk, &k)
		return err
	})
	if err != nil {
		return "", nil, err
	}
	c.Token, c.Key = cfg.AdminToken, k.Key
	return c.Token, c.Key, nil
}

func mac(key []byte, parts ...string) string {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(m.Sum(nil))
}

// MemberID is a Kafumu account's name in every group's ledger: "u" + 16 hex
// of a keyed hash of the user id — pseudonymous, and nothing stored maps it
// back (only this server can compute it, from the signed-in user).
func (c *Client) MemberID(ctx context.Context, userID string) (string, error) {
	_, key, err := c.secrets(ctx)
	if err != nil {
		return "", err
	}
	return "u" + mac(key, "member", userID)[:16], nil
}

// InviteToken: the proof in an invite link that member `by` of group gid
// invited (vouched); nothing is stored, the server recomputes it.
func (c *Client) InviteToken(ctx context.Context, gid, by string) (string, error) {
	_, key, err := c.secrets(ctx)
	if err != nil {
		return "", err
	}
	return mac(key, "invite", gid, by)[:20], nil
}

// ValidInvite checks an invite link's token.
func (c *Client) ValidInvite(ctx context.Context, gid, by, token string) bool {
	want, err := c.InviteToken(ctx, gid, by)
	return err == nil && hmac.Equal([]byte(want), []byte(token))
}

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

// NewGroupID makes a group id from its name: a readable slug and 4 random
// hex, e.g. "barreiro-coffee-3fa9".
func NewGroupID(name string) string {
	s := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(s) > 24 {
		s = strings.TrimRight(s[:24], "-")
	}
	if s == "" {
		s = "group"
	}
	b := make([]byte, 2)
	rand.Read(b)
	return s + "-" + hex.EncodeToString(b)
}

func (c *Client) do(ctx context.Context, method, path string, in, out any) error {
	token, _, err := c.secrets(ctx)
	if err != nil {
		return err
	}
	var body bytes.Buffer
	if in != nil {
		json.NewEncoder(&body).Encode(in)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Base+path, &body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		var e struct{ Error string }
		json.NewDecoder(res.Body).Decode(&e)
		if e.Error == "" {
			e.Error = res.Status
		}
		return errors.New(e.Error)
	}
	if out != nil {
		return json.NewDecoder(res.Body).Decode(out)
	}
	return nil
}

// CreateGroup starts a group (its own K$ node and dividend).
func (c *Client) CreateGroup(ctx context.Context, gid, name string) error {
	return c.do(ctx, "POST", "/lp/admin/group", map[string]string{"gid": gid, "name": name}, nil)
}

// AddMember adds a member to a group (the dividend reaches them from now on).
func (c *Client) AddMember(ctx context.Context, gid, member string) error {
	return c.do(ctx, "POST", "/lp/admin/member", map[string]string{"gid": gid, "member": member}, nil)
}

// PeriodsPerDay: the lp service pays the dividend hourly (96r); the wallet
// shows a day's worth.
const PeriodsPerDay = 24

// Wallet is a member's view of one group.
type Wallet struct {
	Member      string `json:"member"`
	Active      bool   `json:"active"`
	Balance     int64  `json:"balance"`    // micro-units
	CurrentUD   int64  `json:"current_ud"` // today's dividend, micro-units
	Members     int64  `json:"members"`
	MoneySupply int64  `json:"money_supply"`
}

// Balance reads a member's wallet in a group.
func (c *Client) Balance(ctx context.Context, gid, member string) (Wallet, error) {
	var w Wallet
	err := c.do(ctx, "GET", "/lp/admin/balance?gid="+gid+"&member="+member, nil, &w)
	return w, err
}

// Pay moves micro-units between two members of a group.
func (c *Client) Pay(ctx context.Context, gid, from, to string, amount int64) error {
	return c.do(ctx, "POST", "/lp/admin/pay", map[string]any{"gid": gid, "from": from, "to": to, "amount": amount}, nil)
}

var names = struct {
	sync.Mutex
	m map[string]nameEntry
}{m: map[string]nameEntry{}}

type nameEntry struct {
	info Info
	at   time.Time
}

// Info is how a group presents itself (its identity document): its name,
// its currency's name and symbol — renamed by its members as they like.
type Info struct {
	Name, Currency, Symbol string
}

// GroupInfo reads a group's name, currency and symbol from its public
// identity document (cached ten minutes per instance); empty if the group
// doesn't exist. Symbol defaults to K$.
func (c *Client) GroupInfo(ctx context.Context, gid string) Info {
	names.Lock()
	e, ok := names.m[gid]
	names.Unlock()
	if ok && time.Since(e.at) < 10*time.Minute {
		return e.info
	}
	var info Info
	if c.Base != "" {
		if req, err := http.NewRequestWithContext(ctx, "GET", c.Base+"/lp/g/"+gid+"/.well-known/liquiditypub", nil); err == nil {
			hc := c.HTTP
			if hc == nil {
				hc = &http.Client{Timeout: 10 * time.Second}
			}
			if res, err := hc.Do(req); err == nil {
				var doc struct {
					Node     struct{ Name string } `json:"node"`
					Currency struct{ Name, Symbol string }
				}
				if res.StatusCode == http.StatusOK {
					json.NewDecoder(res.Body).Decode(&doc)
				}
				res.Body.Close()
				info = Info{doc.Node.Name, doc.Currency.Name, doc.Currency.Symbol}
			}
		}
	}
	if info.Symbol == "" {
		info.Symbol = "K$"
	}
	names.Lock()
	if len(names.m) > 1000 {
		names.m = map[string]nameEntry{}
	}
	names.m[gid] = nameEntry{info, time.Now()}
	names.Unlock()
	return info
}

// GroupName is GroupInfo's name.
func (c *Client) GroupName(ctx context.Context, gid string) string { return c.GroupInfo(ctx, gid).Name }

// Rename renames a group, its currency or its symbol (empty = keep).
func (c *Client) Rename(ctx context.Context, gid, name, currency, symbol string) error {
	err := c.do(ctx, "POST", "/lp/admin/rename", map[string]string{"gid": gid, "name": name, "currency": currency, "symbol": symbol}, nil)
	if err == nil {
		names.Lock()
		delete(names.m, gid)
		names.Unlock()
	}
	return err
}

// Money formats micro-units as "12.34" (two decimals, floored).
func Money(micro int64) string {
	sign := ""
	if micro < 0 {
		sign, micro = "-", -micro
	}
	return fmt.Sprintf("%s%d.%02d", sign, micro/1_000_000, micro%1_000_000/10_000)
}

// ParseMoney reads "12", "12.5" or "12,50" K$ as micro-units (up to six
// decimals); false for anything else, zero or negative.
func ParseMoney(s string) (int64, bool) {
	s = strings.TrimSpace(strings.ReplaceAll(s, ",", "."))
	whole, frac, _ := strings.Cut(s, ".")
	if whole == "" && frac == "" || len(frac) > 6 || len(whole) > 12 {
		return 0, false
	}
	var w, f int64
	for _, r := range whole {
		if r < '0' || r > '9' {
			return 0, false
		}
		w = w*10 + int64(r-'0')
	}
	for i := 0; i < 6; i++ {
		f *= 10
		if i < len(frac) {
			r := frac[i]
			if r < '0' || r > '9' {
				return 0, false
			}
			f += int64(r - '0')
		}
	}
	m := w*1_000_000 + f
	return m, m > 0
}

// Link is a group linked with another (an active pool between them).
type Link struct {
	Gid  string `json:"gid"`
	Name string `json:"name"`
}

// Links lists the groups gid is linked with.
func (c *Client) Links(ctx context.Context, gid string) ([]Link, error) {
	var out []Link
	err := c.do(ctx, "GET", "/lp/admin/links?gid="+gid, nil, &out)
	return out, err
}

// LinkGroups opens a pool between two groups (each seeds it with a hundred
// dividends of its own K$: UD parity, VISION §4).
func (c *Client) LinkGroups(ctx context.Context, a, b string) error {
	return c.do(ctx, "POST", "/lp/admin/link", map[string]string{"a": a, "b": b}, nil)
}

// Contact is one of a group's node contacts (its pool with another node):
// a linked group on Kafumu (Internal, with Gid and Name) or an external
// node (PeerBase only). Reserves are micro-units: Ours held here, in this
// group's currency; Theirs held by the other node, in theirs.
type Contact struct {
	PeerBase string `json:"peer_base"`
	Gid      string `json:"gid"`
	Name     string `json:"name"`
	Internal bool   `json:"internal"`
	Active   bool   `json:"active"`
	Closed   bool   `json:"closed"`
	// Closing: a consent unlink with reserve return is in progress — the
	// reserves are draining back and the contact closes when both land.
	Closing  bool  `json:"closing_with_return"`
	Busy     bool  `json:"busy"`
	Diverged bool  `json:"diverged"`
	Ours     int64 `json:"my_reserve_of_peer"`
	Theirs   int64 `json:"peer_reserve_of_me"`
	// Weak-link state (lp node policy): the caps bind while Weak; the
	// card shows NetInflow against WeakNetCap and the distinct foreign
	// payers a promotion vote can look at.
	Weak                  bool  `json:"weak"`
	Promoted              bool  `json:"promoted"`
	NetInflow             int64 `json:"net_inflow"`
	WeakNetCap            int64 `json:"weak_net_cap"`
	WeakPayCap            int64 `json:"weak_pay_cap"`
	DistinctForeignPayers int   `json:"distinct_foreign_payers"`
}

// Contacts lists every contact of a group, open and closed.
func (c *Client) Contacts(ctx context.Context, gid string) ([]Contact, error) {
	var out []Contact
	err := c.do(ctx, "GET", "/lp/admin/contacts?gid="+gid, nil, &out)
	return out, err
}

// Unlink closes a group's contact with a peer (internal or external). The
// lp node refuses while a payment is in flight; closing settles nothing —
// each side keeps the reserve it holds.
func (c *Client) Unlink(ctx context.Context, gid, peerBase string) error {
	return c.do(ctx, "POST", "/lp/admin/unlink", map[string]string{"gid": gid, "peer_base": peerBase}, nil)
}

// UnlinkReturn starts the consent unlink: both reserves are returned to
// their own sides and then the contact closes — one operation, never
// unlink-then-settle. With a group on Kafumu it completes in the call;
// with an external node it completes when their side agrees to the
// return (the contact shows as closing until then).
func (c *Client) UnlinkReturn(ctx context.Context, gid, peerBase string) error {
	return c.do(ctx, "POST", "/lp/admin/unlink-return", map[string]string{"gid": gid, "peer_base": peerBase}, nil)
}

// LinkWeakGroups opens a WEAK pool between two groups on Kafumu: both
// sides at the same seed (seed <= 0 = the node's weak seed), so the
// node's caps bind both ways until each group promotes its side. A
// one-off payment passes its own sized seed through here.
func (c *Client) LinkWeakGroups(ctx context.Context, a, b string, seed int64) error {
	return c.do(ctx, "POST", "/lp/admin/link-weak", map[string]any{"gid": a, "peer_gid": b, "seed": seed}, nil)
}

// LinkWeakExternal proposes a weak contact from a group to any node's
// base (seed <= 0 = the node's weak seed; a one-off payment passes its
// sized seed). The peer's own seed is the peer's policy.
func (c *Client) LinkWeakExternal(ctx context.Context, gid, peerBase string, seed int64) error {
	return c.do(ctx, "POST", "/lp/admin/link-weak", map[string]any{"gid": gid, "peer_base": peerBase, "seed": seed}, nil)
}

// PromoteContact lifts a contact's weak caps on this group's side, for
// good (the group's vote, taken in Kafumu, lands here). Moves no money.
func (c *Client) PromoteContact(ctx context.Context, gid, peerBase string) error {
	return c.do(ctx, "POST", "/lp/admin/promote", map[string]string{"gid": gid, "peer_base": peerBase}, nil)
}

// TopUp proposes growing our reserve on a contact by amount — the
// separate, explicit companion of a promotion. The peer's answer
// follows its own adjust policy.
func (c *Client) TopUp(ctx context.Context, gid, peerBase string, amount int64) error {
	return c.do(ctx, "POST", "/lp/admin/adjust", map[string]any{"gid": gid, "peer_base": peerBase, "delta": amount, "memo": "promotion top-up"}, nil)
}

// TransferToPeer pays a member of an EXTERNAL node across the group's
// contact with it; to is the member's full address at their node
// (name@their-host). Returns the transfer id.
func (c *Client) TransferToPeer(ctx context.Context, gid, peerBase, from, to string, amount int64) (string, error) {
	var out struct {
		ID string `json:"id"`
	}
	err := c.do(ctx, "POST", "/lp/admin/transfer-peer", map[string]any{"gid": gid, "peer_base": peerBase, "from": from, "to": to, "amount": amount}, &out)
	return out.ID, err
}

// TransferState reads a transfer's state on its group (SETTLED,
// REJECTED, ...), for flows that act on settlement — a one-off payment
// closes its link the moment its transfer settles.
func (c *Client) TransferState(ctx context.Context, gid, id string) (string, error) {
	var out struct {
		State string `json:"state"`
	}
	err := c.do(ctx, "GET", "/lp/admin/transfer?gid="+gid+"&id="+id, nil, &out)
	return out.State, err
}

// OpenContact proposes a contact from a group to any node's base, seeding
// the pool with seed micro-units of the group's currency.
func (c *Client) OpenContact(ctx context.Context, gid, peerBase string, seed int64) (string, error) {
	var out struct {
		ID string `json:"contact_id"`
	}
	err := c.do(ctx, "POST", "/lp/admin/contact/open", map[string]any{"gid": gid, "peer_base": peerBase, "seed": seed}, &out)
	return out.ID, err
}

// Proposal is a contact proposal from an outside node, held for the
// group's decision (the lp node runs a manual policy for groups).
type Proposal struct {
	ID   string `json:"contact_id"`
	From string `json:"from_base"`
	Seed int64  `json:"proposer_seed"`
	Note string `json:"note"`
	When string `json:"received"`
}

// HeldAdjust is a peer's reserve withdrawal held for the group's
// decision (the lp node runs a manual adjust policy for groups): the
// peer wants Delta (negative, in the PEER's currency) back out of the
// pool, and nothing moves until a member approves it here.
type HeldAdjust struct {
	ID        string `json:"adjust_id"`
	ContactID string `json:"contact_id"`
	From      string `json:"from_base"`
	Delta     int64  `json:"delta"`
	Memo      string `json:"memo"`
	When      string `json:"received"`
}

// proposalWire is one item of the lp proposals surface, which carries
// both kinds of held decision, told apart by Kind (an older lp sends no
// kind: those are all contact proposals).
type proposalWire struct {
	Kind      string `json:"kind"`
	ContactID string `json:"contact_id"`
	From      string `json:"from_base"`
	Seed      int64  `json:"proposer_seed"`
	Note      string `json:"note"`
	When      string `json:"received"`
	AdjustID  string `json:"adjust_id"`
	Delta     int64  `json:"delta"`
	Memo      string `json:"memo"`
}

func (c *Client) proposalsWire(ctx context.Context, gid string) ([]proposalWire, error) {
	var out []proposalWire
	err := c.do(ctx, "GET", "/lp/admin/proposals?gid="+gid, nil, &out)
	return out, err
}

// Proposals lists the contact proposals waiting for a group's decision.
func (c *Client) Proposals(ctx context.Context, gid string) ([]Proposal, error) {
	wires, err := c.proposalsWire(ctx, gid)
	if err != nil {
		return nil, err
	}
	out := []Proposal{}
	for _, w := range wires {
		if w.Kind != "adjust" {
			out = append(out, Proposal{ID: w.ContactID, From: w.From, Seed: w.Seed, Note: w.Note, When: w.When})
		}
	}
	return out, nil
}

// HeldAdjusts lists the reserve withdrawals waiting for a group's decision.
func (c *Client) HeldAdjusts(ctx context.Context, gid string) ([]HeldAdjust, error) {
	wires, err := c.proposalsWire(ctx, gid)
	if err != nil {
		return nil, err
	}
	out := []HeldAdjust{}
	for _, w := range wires {
		if w.Kind == "adjust" {
			out = append(out, HeldAdjust{ID: w.AdjustID, ContactID: w.ContactID, From: w.From, Delta: w.Delta, Memo: w.Memo, When: w.When})
		}
	}
	return out, nil
}

// ApproveProposal accepts a held proposal: the group seeds its side of the
// pool (its configured manual seed) and the contact opens.
func (c *Client) ApproveProposal(ctx context.Context, gid, id string) error {
	return c.do(ctx, "POST", "/lp/admin/proposals/approve", map[string]string{"gid": gid, "contact_id": id}, nil)
}

// RefuseProposal declines a held proposal.
func (c *Client) RefuseProposal(ctx context.Context, gid, id string) error {
	return c.do(ctx, "POST", "/lp/admin/proposals/refuse", map[string]string{"gid": gid, "contact_id": id}, nil)
}

// ApproveAdjust mirrors a held withdrawal: the peer's reserve shrinks by
// what they asked, on both nodes' books — that approval is what makes a
// reserve return mutual rather than unilateral.
func (c *Client) ApproveAdjust(ctx context.Context, gid, id string) error {
	return c.do(ctx, "POST", "/lp/admin/proposals/approve", map[string]string{"gid": gid, "adjust_id": id}, nil)
}

// RefuseAdjust declines a held withdrawal; the pool stays as it is.
func (c *Client) RefuseAdjust(ctx context.Context, gid, id string) error {
	return c.do(ctx, "POST", "/lp/admin/proposals/refuse", map[string]string{"gid": gid, "adjust_id": id}, nil)
}

// Export downloads a group's full node snapshot — its exit insurance: the
// ledger, keys and contacts, restorable anywhere.
func (c *Client) Export(ctx context.Context, gid string) ([]byte, error) {
	token, _, err := c.secrets(ctx)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, "GET", c.Base+"/lp/admin/export?gid="+gid, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("export: %s", res.Status)
	}
	return io.ReadAll(res.Body)
}

// Quote: what the payee in group to receives for amount from group from,
// now, and how much worse than the pot's current rate that is (impact, 0..1:
// amount/(payer-side reserve + amount) — the pot's cap, 96p).
func (c *Client) Quote(ctx context.Context, from, to string, amount int64) (dst int64, impact float64, err error) {
	var q struct {
		Dst  int64
		RSrc int64 `json:"r_src"`
	}
	err = c.do(ctx, "GET", fmt.Sprintf("/lp/admin/quote?from_gid=%s&to_gid=%s&amount=%d", from, to, amount), nil, &q)
	if q.RSrc+amount > 0 {
		impact = float64(amount) / float64(q.RSrc+amount)
	}
	return q.Dst, impact, err
}

// Transfer pays across two linked groups, priced by their pool.
func (c *Client) Transfer(ctx context.Context, fromGid, from, toGid, to string, amount int64) (string, error) {
	var out struct{ ID string }
	err := c.do(ctx, "POST", "/lp/admin/transfer", map[string]any{"from_gid": fromGid, "from": from, "to_gid": toGid, "to": to, "amount": amount}, &out)
	return out.ID, err
}

// Leave leaves a group: mode destroy | redistribute | give (to) | keep.
func (c *Client) Leave(ctx context.Context, gid, member, mode, to string) error {
	return c.do(ctx, "POST", "/lp/admin/leave", map[string]string{"gid": gid, "member": member, "mode": mode, "to": to}, nil)
}

// Move moves a member's whole balance to their account in a linked group,
// then leaves the first group.
func (c *Client) Move(ctx context.Context, fromGid, member, toGid, to string) error {
	return c.do(ctx, "POST", "/lp/admin/move", map[string]string{"from_gid": fromGid, "member": member, "to_gid": toGid, "to": to}, nil)
}

// DestroyAll is what happens to a deleted account's money (the default for
// unlinked accounts, VISION §4): in each of its groups the balance goes back
// to issuance and the member stops getting the dividend. Errors are logged
// per group; the account goes either way.
func (c *Client) DestroyAll(ctx context.Context, userID string, groups []string) {
	if len(groups) == 0 {
		return
	}
	me, err := c.MemberID(ctx, userID)
	if err != nil {
		log.Printf("coffee: destroy on delete: %v", err)
		return
	}
	for _, gid := range groups {
		if err := c.Leave(ctx, gid, me, "destroy", ""); err != nil {
			log.Printf("coffee: destroy on delete in %s: %v", gid, err)
		}
		if c.Members != nil {
			c.Members.Remove(ctx, gid, userID)
		}
	}
}
