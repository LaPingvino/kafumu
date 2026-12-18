package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/LaPingvino/kafumu/internal/account"
	"github.com/LaPingvino/kafumu/internal/coffee"
)

// Coffee is CoffeeBucks on Kafumu's side (VISION §4): start a group, invite,
// join. The money itself lives in the lp service; this knows who is signed in.
type Coffee struct {
	Home     *Home
	Accounts *account.Service
	C        *coffee.Client
	Asks     coffee.Asks  // link requests (96n)
	Votes    coffee.Votes // promotion confirmations for weak links
}

// MaxGroups bounds how many groups one account is in.
const MaxGroups = 5

// mayStart: like adding a source (81c), starting a group needs a named
// account with a passkey or a role — someone who can't be made by the dozen.
func mayStart(u *account.User) bool {
	return u != nil && u.Username != "" && (len(u.WebAuthnCredentials()) > 0 || u.Role != "")
}

// StartGroup handles POST /coffee/group (name): a new group, its own K$ node
// with its own dividend, the starter its first member.
func (c *Coffee) StartGroup(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	if !mayStart(u) {
		http.Error(w, "a named account with a passkey starts a group", http.StatusForbidden)
		return
	}
	if len(u.Groups) >= MaxGroups {
		http.Error(w, "in too many groups", http.StatusBadRequest)
		return
	}
	name := strings.TrimSpace(r.FormValue("name"))
	if name == "" || len([]rune(name)) > 60 {
		http.Error(w, "a name, up to 60 characters", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	gid := coffee.NewGroupID(name)
	me, err := c.C.MemberID(ctx, u.ID)
	if err == nil {
		err = c.C.CreateGroup(ctx, gid, name)
	}
	if err == nil {
		err = c.C.AddMember(ctx, gid, me)
	}
	if err == nil {
		err = c.Accounts.Update(ctx, u, func(x *account.User) { x.Groups = append(x.Groups, gid) })
	}
	if err == nil && c.C.Members != nil {
		c.C.Members.Add(ctx, gid, u.ID)
	}
	if err != nil {
		log.Printf("coffee: start group: %v", err)
		http.Error(w, "could not start the group", http.StatusInternalServerError)
		return
	}
	http.Redirect(w, r, "/coffee?g="+gid, http.StatusSeeOther)
}

// Invite handles GET /coffee/invite?g=: a member's invite link for a group
// (the link carries who vouched; nothing is stored).
func (c *Coffee) Invite(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid := r.FormValue("g")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	ctx := r.Context()
	me, err := c.C.MemberID(ctx, u.ID)
	var t string
	if err == nil {
		t, err = c.C.InviteToken(ctx, gid, me)
	}
	if err != nil {
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
		return
	}
	q := url.Values{"g": {gid}, "by": {me}, "t": {t}}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]string{"link": c.Home.Cfg.Origin + "/coffee/join?" + q.Encode()})
}

// Join handles POST /coffee/join (g, by, t): a named account joins a group
// through a member's invite.
func (c *Coffee) Join(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	if u == nil || u.Username == "" {
		http.Redirect(w, r, "/account?next="+url.QueryEscape("/coffee/join?"+r.Form.Encode()), http.StatusSeeOther)
		return
	}
	ctx := r.Context()
	gid, by := r.FormValue("g"), r.FormValue("by")
	if !c.C.ValidInvite(ctx, gid, by, r.FormValue("t")) {
		http.Error(w, "this invite isn't valid", http.StatusForbidden)
		return
	}
	if slices.Contains(u.Groups, gid) {
		http.Redirect(w, r, "/coffee?g="+gid, http.StatusSeeOther)
		return
	}
	if len(u.Groups) >= MaxGroups {
		http.Error(w, "in too many groups", http.StatusBadRequest)
		return
	}
	me, err := c.C.MemberID(ctx, u.ID)
	if err == nil && me == by {
		http.Error(w, "that's your own invite", http.StatusBadRequest)
		return
	}
	if err == nil {
		err = c.C.AddMember(ctx, gid, me)
	}
	if err == nil {
		err = c.Accounts.Update(ctx, u, func(x *account.User) { x.Groups = append(x.Groups, gid) })
	}
	if err == nil && c.C.Members != nil {
		c.C.Members.Add(ctx, gid, u.ID)
	}
	if err != nil {
		log.Printf("coffee: join %s: %v", gid, err)
		http.Error(w, "could not join", http.StatusInternalServerError)
		return
	}
	http.Redirect(w, r, "/coffee?g="+gid, http.StatusSeeOther)
}

type coffeeGroup struct {
	MemberNames   []string      // the group's members, for its members only (97c)
	Currency, Sym string        // the group's own currency name and symbol (96k)
	Links         []coffee.Link // groups this one is linked with
	Contacts      []contactView // every node contact, internal and external
	Proposals     []proposalView
	Adjusts       []adjustView // held reserve withdrawals from peers
	Gid, Name     string
	Balance, UD   string // K$, two decimals
	Days          string // the balance in days of dividend
	Members       int64
	Unavailable   bool
}

// contactView is one node contact as the group card shows it: who, the
// reserves on both sides (formatted), and its state.
type contactView struct {
	coffee.Contact
	Label        string // the group's name for an internal peer, the base otherwise
	Ours, Theirs string
	// Weak-link display: net inflow against its cap, and how many
	// members have confirmed the promotion so far.
	NetInflowS, NetCapS string
	Votes               int
}

// proposalView is a held contact proposal as the group card shows it.
type proposalView struct {
	coffee.Proposal
	Amount string
}

// adjustView is a held reserve withdrawal as the group card shows it:
// the amount is the size of the withdrawal (positive), in the peer's
// currency — shown with the group's symbol, like the proposal amounts.
type adjustView struct {
	coffee.HeldAdjust
	Amount string
}

type coffeePage struct {
	page
	Groups   []coffeeGroup
	MayStart bool
	Focus    string
	// Msg: how the last payment went (paid, funds, not_member, self, amount,
	// error), with To and Amount for "paid".
	Msg, To, Amount string
	// Pairs: two of your groups not linked yet (you can link them).
	Pairs [][2]coffeeGroup
	// Asks: requests to link addressed to you (96n).
	Asks []askView
}

type askView struct {
	ID, From, FromGroup, ToGroup, Amount, Sym string
}

// Show renders /coffee: your groups (balance, today's dividend), invites,
// starting a group.
func (c *Coffee) Show(w http.ResponseWriter, r *http.Request) {
	p := coffeePage{page: c.Home.newPage(r, "CoffeeBucks"), Focus: r.FormValue("g"), Msg: r.FormValue("m"), To: r.FormValue("to"), Amount: r.FormValue("a")}
	p.Tab = "account"
	u := p.User
	p.MayStart = mayStart(u)
	if u != nil {
		me, err := c.C.MemberID(r.Context(), u.ID)
		for _, gid := range u.Groups {
			info := c.C.GroupInfo(r.Context(), gid)
			g := coffeeGroup{Gid: gid, Name: info.Name, Currency: info.Currency, Sym: info.Symbol}
			if g.Name == "" {
				g.Name = gid
			}
			if err == nil {
				if wl, berr := c.C.Balance(r.Context(), gid, me); berr == nil {
					perDay := wl.CurrentUD * coffee.PeriodsPerDay // paid hourly, shown per day
					g.Balance, g.UD, g.Members = coffee.Money(wl.Balance), coffee.Money(perDay), wl.Members
					if perDay > 0 {
						g.Days = fmt.Sprintf("%.1f", float64(wl.Balance)/float64(perDay))
					}
				} else {
					g.Unavailable = true
				}
			} else {
				g.Unavailable = true
			}
			if !g.Unavailable {
				g.Links, _ = c.C.Links(r.Context(), gid)
				if cts, cerr := c.C.Contacts(r.Context(), gid); cerr == nil {
					for _, ct := range cts {
						v := contactView{Contact: ct, Ours: coffee.Money(ct.Ours), Theirs: coffee.Money(ct.Theirs), Label: ct.PeerBase}
						if ct.Internal && ct.Name != "" {
							v.Label = ct.Name
						}
						if ct.Weak {
							v.NetInflowS, v.NetCapS = coffee.Money(ct.NetInflow), coffee.Money(ct.WeakNetCap)
							if c.Votes != nil {
								v.Votes, _ = c.Votes.Count(r.Context(), gid, ct.PeerBase)
							}
						}
						g.Contacts = append(g.Contacts, v)
					}
				}
				if ps, perr := c.C.Proposals(r.Context(), gid); perr == nil {
					for _, pr := range ps {
						g.Proposals = append(g.Proposals, proposalView{Proposal: pr, Amount: coffee.Money(pr.Seed)})
					}
				}
				if ads, aerr := c.C.HeldAdjusts(r.Context(), gid); aerr == nil {
					for _, ad := range ads {
						g.Adjusts = append(g.Adjusts, adjustView{HeldAdjust: ad, Amount: coffee.Money(-ad.Delta)})
					}
				}
			}
			g.MemberNames = c.memberNames(r.Context(), gid, u)
			p.Groups = append(p.Groups, g)
		}
		for i, a := range p.Groups {
			for _, b := range p.Groups[i+1:] {
				linked := false
				for _, l := range a.Links {
					linked = linked || l.Gid == b.Gid
				}
				if !linked && !a.Unavailable && !b.Unavailable {
					p.Pairs = append(p.Pairs, [2]coffeeGroup{a, b})
				}
			}
		}
	}
	if u != nil {
		for _, a := range c.pendingAsks(r.Context(), u) {
			fi, ti := c.C.GroupInfo(r.Context(), a.FromGid), c.C.GroupInfo(r.Context(), a.ToGid)
			v := askView{ID: a.ID, FromGroup: fi.Name, ToGroup: ti.Name, Amount: coffee.Money(a.Amount), Sym: fi.Symbol}
			if payer, err := c.Accounts.ByID(r.Context(), a.FromUser); err == nil && payer != nil {
				v.From = payer.Username
			}
			p.Asks = append(p.Asks, v)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	c.Home.render(w, "coffee.html", p)
}

type joinPage struct {
	page
	Gid, By, T, Name string
	Valid, Member    bool
}

// ShowJoin renders /coffee/join?g=&by=&t=: which group, and Join.
func (c *Coffee) ShowJoin(w http.ResponseWriter, r *http.Request) {
	p := joinPage{page: c.Home.newPage(r, "CoffeeBucks"), Gid: r.FormValue("g"), By: r.FormValue("by"), T: r.FormValue("t")}
	p.Tab = "account"
	p.Valid = c.C.ValidInvite(r.Context(), p.Gid, p.By, p.T)
	if p.Valid {
		p.Name = c.C.GroupName(r.Context(), p.Gid)
		p.Valid = p.Name != ""
	}
	if u := p.User; u != nil {
		p.Member = slices.Contains(u.Groups, p.Gid)
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer") // the link carries an invite
	c.Home.render(w, "coffee_join.html", p)
}

// Pay handles POST /coffee/pay (g, to, amount): pay @name, a member of the
// same group, in K$. The ledger sees two pseudonymous member ids; who they
// are stays with Kafumu.
func (c *Coffee) Pay(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid := r.FormValue("g")
	back := func(msg string, extra ...string) {
		q := url.Values{"g": {gid}, "m": {msg}}
		for i := 0; i+1 < len(extra); i += 2 {
			q.Set(extra[i], extra[i+1])
		}
		http.Redirect(w, r, "/coffee?"+q.Encode()+"#g-"+gid, http.StatusSeeOther)
	}
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	ctx := r.Context()
	name := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(r.FormValue("to")), "@"))
	amount, ok := coffee.ParseMoney(r.FormValue("amount"))
	if !ok {
		back("bad_amount")
		return
	}
	id, err := c.Accounts.Store.LookupUsername(ctx, name)
	var to *account.User
	if err == nil && id != "" {
		to, err = c.Accounts.ByID(ctx, id)
	}
	if err != nil || to == nil {
		back("not_member", "to", name)
		return
	}
	if !slices.Contains(to.Groups, gid) {
		// In a group linked with this one? Then it's a payment across the
		// pool: show what arrives first (/coffee/confirm).
		if links, lerr := c.C.Links(ctx, gid); lerr == nil {
			for _, l := range links {
				if slices.Contains(to.Groups, l.Gid) {
					q := url.Values{"g": {gid}, "tg": {l.Gid}, "to": {name}, "a": {fmt.Sprint(amount)}}
					http.Redirect(w, r, "/coffee/confirm?"+q.Encode(), http.StatusSeeOther)
					return
				}
			}
		}
		if len(to.Groups) > 0 && to.ID != u.ID {
			// Not linked yet: ask them to link our groups and take the payment (96n).
			q := url.Values{"g": {gid}, "tg": {to.Groups[0]}, "to": {name}, "a": {fmt.Sprint(amount)}}
			http.Redirect(w, r, "/coffee/linkpay?"+q.Encode(), http.StatusSeeOther)
			return
		}
		back("not_member", "to", name)
		return
	}
	if to.ID == u.ID {
		back("self")
		return
	}
	from, err1 := c.C.MemberID(ctx, u.ID)
	them, err2 := c.C.MemberID(ctx, to.ID)
	if err1 != nil || err2 != nil {
		back("error")
		return
	}
	if err := c.C.Pay(ctx, gid, from, them, amount); err != nil {
		if strings.Contains(err.Error(), "insufficient") {
			back("funds")
		} else {
			log.Printf("coffee: pay in %s: %v", gid, err)
			back("error")
		}
		return
	}
	back("paid", "to", name, "a", coffee.Money(amount))
}

// Link handles POST /coffee/link (a, b): someone in both groups links them —
// how groups "link up" (VISION §4): a pool seeded with a hundred dividends a side.
func (c *Coffee) Link(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	a, b := r.FormValue("a"), r.FormValue("b")
	if u == nil || a == b || !slices.Contains(u.Groups, a) || !slices.Contains(u.Groups, b) {
		http.Error(w, "link groups you're in", http.StatusForbidden)
		return
	}
	m := "linked"
	var err error
	if r.FormValue("weak") == "1" {
		// A weak pair link: seeded small on both sides, capped until
		// each group promotes its side (the vote is on the card).
		err = c.C.LinkWeakGroups(r.Context(), a, b, 0)
	} else {
		err = c.C.LinkGroups(r.Context(), a, b)
	}
	if err != nil {
		log.Printf("coffee: link %s-%s: %v", a, b, err)
		m = "error"
	}
	http.Redirect(w, r, "/coffee?"+url.Values{"g": {a}, "m": {m}}.Encode()+"#g-"+a, http.StatusSeeOther)
}

type confirmPage struct {
	page
	FromSym, ToSym             string
	Gid, Tg, From, ToGroup, To string
	Amount                     int64
	Pay, Gets                  string
	Ok                         bool
	// Impact: how much less than the pot's current rate this payment gets,
	// in %, when it's 5 or more (96p); "" otherwise.
	Impact string
}

// across resolves a payment across groups from the form: the payer in g, @to
// in tg, the groups linked. ok false when any of that doesn't hold.
func (c *Coffee) across(r *http.Request) (u, to *account.User, gid, tg string, amount int64, ok bool) {
	u = UserFrom(r.Context())
	gid, tg = r.FormValue("g"), r.FormValue("tg")
	name := strings.ToLower(strings.TrimPrefix(r.FormValue("to"), "@"))
	fmt.Sscan(r.FormValue("a"), &amount)
	if u == nil || amount <= 0 || !slices.Contains(u.Groups, gid) {
		return
	}
	id, err := c.Accounts.Store.LookupUsername(r.Context(), name)
	if err != nil || id == "" {
		return
	}
	if to, err = c.Accounts.ByID(r.Context(), id); err != nil || to == nil || !slices.Contains(to.Groups, tg) || to.ID == u.ID {
		return
	}
	links, err := c.C.Links(r.Context(), gid)
	if err != nil {
		return
	}
	for _, l := range links {
		if l.Gid == tg {
			return u, to, gid, tg, amount, true
		}
	}
	return
}

// Confirm renders /coffee/confirm: what you pay, what arrives, at today's rate.
func (c *Coffee) Confirm(w http.ResponseWriter, r *http.Request) {
	p := confirmPage{page: c.Home.newPage(r, "CoffeeBucks")}
	p.Tab = "account"
	_, to, gid, tg, amount, ok := c.across(r)
	if ok {
		if dst, impact, err := c.C.Quote(r.Context(), gid, tg, amount); err == nil {
			if impact >= 0.05 {
				p.Impact = fmt.Sprintf("%.0f", impact*100)
			}
			p.Ok, p.Gid, p.Tg, p.To, p.Amount = true, gid, tg, to.Username, amount
			p.Pay, p.Gets = coffee.Money(amount), coffee.Money(dst)
			fi, ti := c.C.GroupInfo(r.Context(), gid), c.C.GroupInfo(r.Context(), tg)
			p.From, p.ToGroup, p.FromSym, p.ToSym = fi.Name, ti.Name, fi.Symbol, ti.Symbol
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	c.Home.render(w, "coffee_confirm.html", p)
}

// Across handles POST /coffee/across: the confirmed payment, through the pool.
func (c *Coffee) Across(w http.ResponseWriter, r *http.Request) {
	u, to, gid, tg, amount, ok := c.across(r)
	if !ok {
		http.Error(w, "not possible", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	from, err1 := c.C.MemberID(ctx, u.ID)
	them, err2 := c.C.MemberID(ctx, to.ID)
	m := "sent"
	if err1 != nil || err2 != nil {
		m = "error"
	} else if _, err := c.C.Transfer(ctx, gid, from, tg, them, amount); err != nil {
		log.Printf("coffee: across %s->%s: %v", gid, tg, err)
		m = "error"
		if strings.Contains(err.Error(), "balance") {
			m = "funds"
		} else if strings.Contains(err.Error(), "busy") {
			m = "busy"
		}
	}
	q := url.Values{"g": {gid}, "m": {m}, "to": {to.Username}, "a": {coffee.Money(amount)}}
	http.Redirect(w, r, "/coffee?"+q.Encode()+"#g-"+gid, http.StatusSeeOther)
}

type leavePage struct {
	page
	Gid, Name, Balance, Sym string
	MoveTo                  []coffee.Link // linked groups you're also in
	Err, To                 string
	// Last: you're the only active member (96j): give has nobody to go to and
	// sharing out would only sit in the fund, so it's move or destroy.
	Last bool
}

// ShowLeave renders /coffee/leave?g=: what happens to your balance.
func (c *Coffee) ShowLeave(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid := r.FormValue("g")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Redirect(w, r, "/coffee", http.StatusSeeOther)
		return
	}
	ctx := r.Context()
	info := c.C.GroupInfo(ctx, gid)
	p := leavePage{page: c.Home.newPage(r, "CoffeeBucks"), Gid: gid, Name: info.Name, Sym: info.Symbol, Err: r.FormValue("m"), To: r.FormValue("to")}
	p.Tab = "account"
	if p.Name == "" {
		p.Name = gid
	}
	if me, err := c.C.MemberID(ctx, u.ID); err == nil {
		if wl, err := c.C.Balance(ctx, gid, me); err == nil {
			p.Balance = coffee.Money(wl.Balance)
			p.Last = wl.Members <= 1
		}
	}
	if links, err := c.C.Links(ctx, gid); err == nil {
		for _, l := range links {
			if slices.Contains(u.Groups, l.Gid) {
				p.MoveTo = append(p.MoveTo, l)
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	c.Home.render(w, "coffee_leave.html", p)
}

// Leave handles POST /coffee/leave (g, mode: move|give|share|destroy, tg, to,
// sure): the balance goes as chosen, then you're out of the group.
func (c *Coffee) Leave(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid := r.FormValue("g")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	ctx := r.Context()
	again := func(m string, extra ...string) {
		q := url.Values{"g": {gid}, "m": {m}}
		for i := 0; i+1 < len(extra); i += 2 {
			q.Set(extra[i], extra[i+1])
		}
		http.Redirect(w, r, "/coffee/leave?"+q.Encode(), http.StatusSeeOther)
	}
	if r.FormValue("sure") == "" {
		again("sure")
		return
	}
	me, err := c.C.MemberID(ctx, u.ID)
	if err != nil {
		again("error")
		return
	}
	mode := r.FormValue("mode")
	if mode == "give" || mode == "share" {
		if wl, berr := c.C.Balance(ctx, gid, me); berr == nil && wl.Members <= 1 {
			again("last")
			return
		}
	}
	switch mode {
	case "move":
		tg := r.FormValue("tg")
		if !slices.Contains(u.Groups, tg) || tg == gid {
			again("error")
			return
		}
		err = c.C.Move(ctx, gid, me, tg, me) // the same member id in every group
	case "give":
		name := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(r.FormValue("to")), "@"))
		id, lerr := c.Accounts.Store.LookupUsername(ctx, name)
		var to *account.User
		if lerr == nil && id != "" {
			to, lerr = c.Accounts.ByID(ctx, id)
		}
		if lerr != nil || to == nil || to.ID == u.ID || !slices.Contains(to.Groups, gid) {
			again("give_bad", "to", name)
			return
		}
		them, merr := c.C.MemberID(ctx, to.ID)
		if merr != nil {
			again("error")
			return
		}
		err = c.C.Leave(ctx, gid, me, "give", them)
	case "share":
		err = c.C.Leave(ctx, gid, me, "redistribute", "")
	case "destroy":
		err = c.C.Leave(ctx, gid, me, "destroy", "")
	default:
		again("error")
		return
	}
	if err == nil {
		err = c.Accounts.Update(ctx, u, func(x *account.User) {
			x.Groups = slices.DeleteFunc(x.Groups, func(g string) bool { return g == gid })
		})
	}
	if err == nil && c.C.Members != nil {
		c.C.Members.Remove(ctx, gid, u.ID)
	}
	if err != nil {
		log.Printf("coffee: leave %s: %v", gid, err)
		again("error")
		return
	}
	http.Redirect(w, r, "/coffee?m=left", http.StatusSeeOther)
}

// Rename handles POST /coffee/rename (g, name, currency, symbol): any member
// renames the group, its currency or its symbol (Joop: that keeps groups small
// enough to trust each other, and the whimsy in it).
func (c *Coffee) Rename(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid := r.FormValue("g")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	m := "renamed"
	if err := c.C.Rename(r.Context(), gid, r.FormValue("name"), r.FormValue("currency"), r.FormValue("symbol")); err != nil {
		log.Printf("coffee: rename %s: %v", gid, err)
		m = "rename_bad"
	}
	http.Redirect(w, r, "/coffee?"+url.Values{"g": {gid}, "m": {m}}.Encode()+"#g-"+gid, http.StatusSeeOther)
}

// userByName finds an account by @name.
func (c *Coffee) userByName(ctx context.Context, name string) *account.User {
	name = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(name), "@"))
	id, err := c.Accounts.Store.LookupUsername(ctx, name)
	if err != nil || id == "" {
		return nil
	}
	u, err := c.Accounts.ByID(ctx, id)
	if err != nil {
		return nil
	}
	return u
}

// LinkAsk handles POST /coffee/linkask (g, tg, to, a): the payer asks @to to
// link the payer's group g with tg (the payee's) and take a payment of a.
func (c *Coffee) LinkAsk(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	ctx := r.Context()
	gid, tg := r.FormValue("g"), r.FormValue("tg")
	var amount int64
	fmt.Sscan(r.FormValue("a"), &amount)
	to := c.userByName(ctx, r.FormValue("to"))
	if u == nil || to == nil || to.ID == u.ID || gid == tg || amount <= 0 || !slices.Contains(u.Groups, gid) || !slices.Contains(to.Groups, tg) || c.Asks == nil {
		http.Error(w, "not possible", http.StatusBadRequest)
		return
	}
	a := &coffee.LinkAsk{FromGid: gid, ToGid: tg, FromUser: u.ID, ToUser: to.ID, Amount: amount, ExpiresAt: time.Now().Add(coffee.AskTTL)}
	if err := c.Asks.Put(ctx, a); err != nil {
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
		return
	}
	c.Accounts.Update(ctx, to, func(x *account.User) { x.CoffeeAsks = append(x.CoffeeAsks, a.ID) })
	q := url.Values{"g": {gid}, "m": {"asked"}, "to": {to.Username}, "a": {coffee.Money(amount)}}
	http.Redirect(w, r, "/coffee?"+q.Encode()+"#g-"+gid, http.StatusSeeOther)
}

// pendingAsks: the link requests addressed to u that are still there.
func (c *Coffee) pendingAsks(ctx context.Context, u *account.User) []*coffee.LinkAsk {
	if c.Asks == nil || u == nil {
		return nil
	}
	var out []*coffee.LinkAsk
	for _, id := range u.CoffeeAsks {
		if a, err := c.Asks.Get(ctx, id); err == nil && a.ToUser == u.ID {
			out = append(out, a)
		}
	}
	return out
}

func (c *Coffee) dropAsk(ctx context.Context, u *account.User, id string) {
	if c.Asks != nil {
		c.Asks.Delete(ctx, id)
	}
	c.Accounts.Update(ctx, u, func(x *account.User) {
		x.CoffeeAsks = slices.DeleteFunc(x.CoffeeAsks, func(s string) bool { return s == id })
	})
}

// LinkAccept handles POST /coffee/linkaccept (id): the payee agrees; the two
// groups link (each puts a hundred days of dividend into the pool) and the
// payment goes through it.
func (c *Coffee) LinkAccept(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	ctx := r.Context()
	if u == nil || c.Asks == nil {
		http.Error(w, "sign in", http.StatusForbidden)
		return
	}
	id := r.FormValue("id")
	a, err := c.Asks.Get(ctx, id)
	if err != nil || a.ToUser != u.ID {
		http.Redirect(w, r, "/coffee?m=ask_gone", http.StatusSeeOther)
		return
	}
	payer, perr := c.Accounts.ByID(ctx, a.FromUser)
	if perr != nil || payer == nil || !slices.Contains(payer.Groups, a.FromGid) || !slices.Contains(u.Groups, a.ToGid) {
		c.dropAsk(ctx, u, id)
		http.Redirect(w, r, "/coffee?m=ask_gone", http.StatusSeeOther)
		return
	}
	from, e1 := c.C.MemberID(ctx, payer.ID)
	me, e2 := c.C.MemberID(ctx, u.ID)
	if e1 != nil || e2 != nil {
		http.Redirect(w, r, "/coffee?m=error", http.StatusSeeOther)
		return
	}
	if err := c.C.LinkGroups(ctx, a.FromGid, a.ToGid); err != nil && !strings.Contains(err.Error(), "exist") && !strings.Contains(err.Error(), "already") {
		log.Printf("coffee: link on accept: %v", err)
		http.Redirect(w, r, "/coffee?m=error", http.StatusSeeOther)
		return
	}
	// The link opens in a moment; the payment waits for it (a few tries).
	var terr error
	for i := 0; i < 25; i++ {
		if _, terr = c.C.Transfer(ctx, a.FromGid, from, a.ToGid, me, a.Amount); terr == nil {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	c.dropAsk(ctx, u, id)
	m := "accepted"
	if terr != nil {
		log.Printf("coffee: pay on accept: %v", terr)
		m = "linked" // linked, but the payment didn't go: the payer can pay now
	}
	q := url.Values{"g": {a.ToGid}, "m": {m}, "a": {coffee.Money(a.Amount)}}
	http.Redirect(w, r, "/coffee?"+q.Encode()+"#g-"+a.ToGid, http.StatusSeeOther)
}

// LinkDecline handles POST /coffee/linkdecline (id).
func (c *Coffee) LinkDecline(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	if u == nil {
		http.Error(w, "sign in", http.StatusForbidden)
		return
	}
	id := r.FormValue("id")
	if a, err := c.Asks.Get(r.Context(), id); err == nil && a.ToUser == u.ID {
		c.dropAsk(r.Context(), u, id)
	}
	http.Redirect(w, r, "/coffee?m=declined", http.StatusSeeOther)
}

type linkPayPage struct {
	page
	Gid, Tg, To, A, Pay, Sym, From, ToGroup string
	Ok                                      bool
}

// LinkPay renders /coffee/linkpay?g=&tg=&to=&a=: your groups aren't linked;
// what linking means, in plain words; ask @to to link and accept.
func (c *Coffee) LinkPay(w http.ResponseWriter, r *http.Request) {
	p := linkPayPage{page: c.Home.newPage(r, "CoffeeBucks"), Gid: r.FormValue("g"), Tg: r.FormValue("tg"), A: r.FormValue("a")}
	p.Tab = "account"
	u := p.User
	var amount int64
	fmt.Sscan(p.A, &amount)
	if to := c.userByName(r.Context(), r.FormValue("to")); u != nil && to != nil && amount > 0 && slices.Contains(u.Groups, p.Gid) && slices.Contains(to.Groups, p.Tg) && p.Gid != p.Tg {
		fi, ti := c.C.GroupInfo(r.Context(), p.Gid), c.C.GroupInfo(r.Context(), p.Tg)
		p.Ok, p.To, p.Pay, p.Sym, p.From, p.ToGroup = true, to.Username, coffee.Money(amount), fi.Symbol, fi.Name, ti.Name
	}
	w.Header().Set("Cache-Control", "no-store")
	c.Home.render(w, "coffee_linkpay.html", p)
}

type requestPage struct {
	page
	Gid, To, Amount, Sym, Group, For string
	MicroOK                          bool
	Self, Member                     bool
	From                             []coffee.Link // your groups to pay from
}

// ShowRequest renders /coffee/request?g=&to=&a=&for=: a payment request
// (Tikkie-style, 96l): @to asks for a in group g, for a note that lives only
// in the link. The pay form is filled in; paying goes the usual way (inside the
// group, across a link, or asking to link).
func (c *Coffee) ShowRequest(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p := requestPage{page: c.Home.newPage(r, "CoffeeBucks"), Gid: r.FormValue("g")}
	p.Tab = "account"
	if m, ok := coffee.ParseMoney(r.FormValue("a")); ok {
		p.Amount, p.MicroOK = coffee.Money(m), true
	}
	p.For = strings.TrimSpace(r.FormValue("for"))
	if len([]rune(p.For)) > 80 {
		p.For = string([]rune(p.For)[:80])
	}
	if to := c.userByName(ctx, r.FormValue("to")); to != nil && slices.Contains(to.Groups, p.Gid) {
		info := c.C.GroupInfo(ctx, p.Gid)
		p.To, p.Group, p.Sym = to.Username, info.Name, info.Symbol
		if u := p.User; u != nil {
			p.Self = u.ID == to.ID
			p.Member = slices.Contains(u.Groups, p.Gid)
			for _, gid := range u.Groups {
				p.From = append(p.From, coffee.Link{Gid: gid, Name: c.C.GroupName(ctx, gid)})
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	c.Home.render(w, "coffee_request.html", p)
}

// ── node bureaucracy (98): unlink, external contacts, proposals, export ──
// The people who may do these are the people who manage links today: the
// group's own members. The money semantics live in the lp node; these
// handlers only check membership and carry the answer back.

type unlinkPage struct {
	page
	Gid, Group, Peer, PeerLabel, Ours, Theirs, Sym string
	Internal                                       bool
	Err                                            bool
}

// ShowUnlink renders /coffee/unlink?g=&peer=: what unlinking does, in
// plain words, with the reserves as they stand — the confirmation.
func (c *Coffee) ShowUnlink(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid, peer := r.FormValue("g"), r.FormValue("peer")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Redirect(w, r, "/coffee", http.StatusSeeOther)
		return
	}
	ctx := r.Context()
	info := c.C.GroupInfo(ctx, gid)
	p := unlinkPage{page: c.Home.newPage(r, "CoffeeBucks"), Gid: gid, Group: info.Name, Sym: info.Symbol, Err: r.FormValue("m") == "error"}
	p.Tab = "account"
	if p.Group == "" {
		p.Group = gid
	}
	cts, err := c.C.Contacts(ctx, gid)
	if err == nil {
		for _, ct := range cts {
			if ct.PeerBase == peer && !ct.Closed {
				p.Peer, p.PeerLabel, p.Ours, p.Theirs, p.Internal = ct.PeerBase, ct.PeerBase, coffee.Money(ct.Ours), coffee.Money(ct.Theirs), ct.Internal
				if ct.Internal && ct.Name != "" {
					p.PeerLabel = ct.Name + " (" + ct.PeerBase + ")"
				}
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	c.Home.render(w, "coffee_unlink.html", p)
}

// Unlink handles POST /coffee/unlink (g, peer): close the contact. The
// node refuses while a payment is in flight; the reserves stay where
// they are (the confirmation page said so).
func (c *Coffee) Unlink(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid, peer := r.FormValue("g"), r.FormValue("peer")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	if err := c.C.Unlink(r.Context(), gid, peer); err != nil {
		log.Printf("coffee: unlink %s <-> %s: %v", gid, peer, err)
		http.Redirect(w, r, "/coffee/unlink?"+url.Values{"g": {gid}, "peer": {peer}, "m": {"error"}}.Encode(), http.StatusSeeOther)
		return
	}
	http.Redirect(w, r, "/coffee?"+url.Values{"g": {gid}, "m": {"unlinked"}}.Encode()+"#g-"+gid, http.StatusSeeOther)
}

// ShowUnlinkReturn renders /coffee/unlinkreturn?g=&peer=: the consent
// unlink's confirmation — both reserves as the amounts each side gets
// back, and what has to happen on the other side for them to land.
func (c *Coffee) ShowUnlinkReturn(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid, peer := r.FormValue("g"), r.FormValue("peer")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Redirect(w, r, "/coffee", http.StatusSeeOther)
		return
	}
	ctx := r.Context()
	info := c.C.GroupInfo(ctx, gid)
	p := unlinkPage{page: c.Home.newPage(r, "CoffeeBucks"), Gid: gid, Group: info.Name, Sym: info.Symbol, Err: r.FormValue("m") == "error"}
	p.Tab = "account"
	if p.Group == "" {
		p.Group = gid
	}
	cts, err := c.C.Contacts(ctx, gid)
	if err == nil {
		for _, ct := range cts {
			if ct.PeerBase == peer && !ct.Closed {
				p.Peer, p.PeerLabel, p.Ours, p.Theirs, p.Internal = ct.PeerBase, ct.PeerBase, coffee.Money(ct.Ours), coffee.Money(ct.Theirs), ct.Internal
				if ct.Internal && ct.Name != "" {
					p.PeerLabel = ct.Name + " (" + ct.PeerBase + ")"
				}
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	c.Home.render(w, "coffee_unlinkreturn.html", p)
}

// UnlinkReturn handles POST /coffee/unlinkreturn (g, peer): start the
// consent unlink. With a Kafumu group it completes in the call; with an
// external node the contact shows as closing until their side agrees —
// the reserves come back as the closing completes, not before.
func (c *Coffee) UnlinkReturn(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid, peer := r.FormValue("g"), r.FormValue("peer")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	if err := c.C.UnlinkReturn(r.Context(), gid, peer); err != nil {
		log.Printf("coffee: unlink-return %s <-> %s: %v", gid, peer, err)
		http.Redirect(w, r, "/coffee/unlinkreturn?"+url.Values{"g": {gid}, "peer": {peer}, "m": {"error"}}.Encode(), http.StatusSeeOther)
		return
	}
	http.Redirect(w, r, "/coffee?"+url.Values{"g": {gid}, "m": {"unlinked_return"}}.Encode()+"#g-"+gid, http.StatusSeeOther)
}

// ExtLink handles POST /coffee/extlink (g, base, seed): a member proposes
// a contact from their group to an external LiquidityPub node, seeding
// the pool with seed of the group's currency.
func (c *Coffee) ExtLink(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid := r.FormValue("g")
	back := func(m string) {
		http.Redirect(w, r, "/coffee?"+url.Values{"g": {gid}, "m": {m}}.Encode()+"#g-"+gid, http.StatusSeeOther)
	}
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	base := strings.TrimSpace(r.FormValue("base"))
	parsed, perr := url.Parse(base)
	if perr != nil || parsed.Scheme != "https" || parsed.Host == "" {
		back("extlink_error")
		return
	}
	if r.FormValue("kind") == "weak" {
		// A weak link: the node's weak seed, caps until the group
		// promotes it. The seed input doesn't apply.
		if err := c.C.LinkWeakExternal(r.Context(), gid, base, 0); err != nil {
			log.Printf("coffee: weak extlink %s -> %s: %v", gid, base, err)
			back("extlink_error")
			return
		}
		back("extlink_sent")
		return
	}
	seed, ok := coffee.ParseMoney(r.FormValue("seed"))
	if !ok {
		back("extlink_error")
		return
	}
	if _, err := c.C.OpenContact(r.Context(), gid, base, seed); err != nil {
		log.Printf("coffee: extlink %s -> %s: %v", gid, base, err)
		back("extlink_error")
		return
	}
	back("extlink_sent")
}

// PromoteVote handles POST /coffee/promote (g, peer): a member confirms
// promoting a weak contact. When PromoteConfirmations distinct members
// have confirmed, the promotion executes on the node and the votes are
// cleared. Only members count, one confirmation per member.
func (c *Coffee) PromoteVote(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid, peer := r.FormValue("g"), r.FormValue("peer")
	back := func(m string) {
		http.Redirect(w, r, "/coffee?"+url.Values{"g": {gid}, "m": {m}}.Encode()+"#g-"+gid, http.StatusSeeOther)
	}
	if u == nil || !slices.Contains(u.Groups, gid) || c.Votes == nil {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	n, err := c.Votes.Confirm(r.Context(), gid, peer, u.ID)
	if err != nil {
		log.Printf("coffee: promote vote %s %s: %v", gid, peer, err)
		back("error")
		return
	}
	if n < coffee.PromoteConfirmations {
		back("promote_voted")
		return
	}
	if err := c.C.PromoteContact(r.Context(), gid, peer); err != nil {
		log.Printf("coffee: promote %s %s: %v", gid, peer, err)
		back("error")
		return
	}
	_ = c.Votes.Clear(r.Context(), gid, peer)
	back("promoted")
}

// TopUp handles POST /coffee/topup (g, peer, amount): propose growing
// our reserve on a contact — the explicit companion of a promotion,
// never automatic. The peer's answer follows its own adjust policy.
func (c *Coffee) TopUp(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid, peer := r.FormValue("g"), r.FormValue("peer")
	back := func(m string) {
		http.Redirect(w, r, "/coffee?"+url.Values{"g": {gid}, "m": {m}}.Encode()+"#g-"+gid, http.StatusSeeOther)
	}
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	amount, ok := coffee.ParseMoney(r.FormValue("amount"))
	if !ok || amount <= 0 {
		back("error")
		return
	}
	if err := c.C.TopUp(r.Context(), gid, peer, amount); err != nil {
		log.Printf("coffee: topup %s %s: %v", gid, peer, err)
		back("error")
		return
	}
	back("topup_done")
}

// oneOffSeed sizes a one-off payment's pool: both sides commit
// max(10 K$, 10x the payment) — enough that the toll stays near 9%,
// small enough that closing the link right after strands little.
func oneOffSeed(amount int64) int64 {
	if s := 10 * amount; s > 10_000_000 {
		return s
	}
	return 10_000_000
}

// oneOffQuote prices a one-off payment against its fresh symmetric
// pool: dst by the constant-product formula, the toll as a whole
// percentage. Display-grade (the node prices the real transfer
// exactly); for an external peer it is the estimate the peer's own
// seed makes approximate.
func oneOffQuote(seed, amount int64) (dst, tollPct int64) {
	dst = seed * amount / (seed + amount)
	if amount > 0 {
		tollPct = (amount - dst) * 100 / amount
	}
	return
}

type oneOffPage struct {
	page
	Gid, Tg, Base, To, ToAddr string
	Amount                    int64
	Pay, Gets, Seed, Residue  string
	TollPct                   int64
	Sym, From, ToGroup        string
	External                  bool
	Ok                        bool
}

// oneOff resolves a one-off payment from the form: the payer in g
// paying amount to `to` — a member of group tg (internal) or a member
// address at an external node base. It fills the page's display fields.
func (c *Coffee) oneOff(r *http.Request) (oneOffPage, *account.User, bool) {
	p := oneOffPage{page: c.Home.newPage(r, "CoffeeBucks"),
		Gid: r.FormValue("g"), Tg: r.FormValue("tg"), Base: strings.TrimSpace(r.FormValue("base")), To: r.FormValue("to")}
	p.Tab = "account"
	u := p.User
	amount, ok := coffee.ParseMoney(r.FormValue("a"))
	if u == nil || !ok || amount <= 0 || !slices.Contains(u.Groups, p.Gid) {
		return p, u, false
	}
	p.Amount = amount
	fi := c.C.GroupInfo(r.Context(), p.Gid)
	p.From, p.Sym, p.Pay = fi.Name, fi.Symbol, coffee.Money(amount)
	seed := oneOffSeed(amount)
	dst, toll := oneOffQuote(seed, amount)
	p.Seed, p.Gets, p.Residue, p.TollPct = coffee.Money(seed), coffee.Money(dst), coffee.Money(dst), toll
	if p.Base != "" {
		// External: the payee is a full address at their node
		// (name@their-host); the pool estimate assumes their side
		// seeds like ours.
		parsed, perr := url.Parse(p.Base)
		if perr != nil || parsed.Scheme != "https" || parsed.Host == "" || !strings.Contains(p.To, "@") {
			return p, u, false
		}
		p.External, p.ToAddr, p.ToGroup = true, p.To, p.Base
		p.Ok = true
		return p, u, true
	}
	to := c.userByName(r.Context(), p.To)
	if to == nil || p.Tg == "" || p.Tg == p.Gid || !slices.Contains(to.Groups, p.Tg) {
		return p, u, false
	}
	p.To, p.ToGroup = to.Username, c.C.GroupInfo(r.Context(), p.Tg).Name
	p.Ok = true
	return p, u, true
}

// ShowOneOff renders GET /coffee/oneoff: the confirm screen — the seed
// both sides commit, the quote, the toll, and the residue the payee's
// group keeps when the link closes right after.
func (c *Coffee) ShowOneOff(w http.ResponseWriter, r *http.Request) {
	p, _, _ := c.oneOff(r)
	w.Header().Set("Cache-Control", "no-store")
	c.Home.render(w, "coffee_oneoff.html", p)
}

// waitSettled polls a transfer until it settles (or a deadline passes).
func (c *Coffee) waitSettled(ctx context.Context, gid, id string) bool {
	for i := 0; i < 50; i++ {
		st, err := c.C.TransferState(ctx, gid, id)
		if err == nil {
			if st == "SETTLED" {
				return true
			}
			if st == "REJECTED" || st == "FAILED" {
				return false
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	return false
}

// OneOff handles POST /coffee/oneoff: open the one-off pool, pay, and
// the moment the payment settles start the unlink-with-return — the
// link exists for exactly one payment (the protocol doesn't enforce
// that; this flow does, by closing on settlement). A link the peer
// holds or refuses aborts the payment cleanly: nothing is booked.
func (c *Coffee) OneOff(w http.ResponseWriter, r *http.Request) {
	p, u, ok := c.oneOff(r)
	back := func(m string) {
		http.Redirect(w, r, "/coffee?"+url.Values{"g": {p.Gid}, "m": {m}}.Encode()+"#g-"+p.Gid, http.StatusSeeOther)
	}
	if !ok {
		http.Error(w, "bad one-off payment", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	me, err := c.C.MemberID(ctx, u.ID)
	if err != nil {
		back("error")
		return
	}
	seed := oneOffSeed(p.Amount)
	var id string
	if p.External {
		if err := c.C.LinkWeakExternal(ctx, p.Gid, p.Base, seed); err != nil {
			log.Printf("coffee: one-off link %s -> %s: %v", p.Gid, p.Base, err)
			back("oneoff_error")
			return
		}
		// Wait briefly for the peer to accept. A manual peer holds the
		// proposal: the payment aborts with nothing booked, and the
		// pending link shows on the card for the group to handle.
		active := false
		for i := 0; i < 15 && !active; i++ {
			if cts, cerr := c.C.Contacts(ctx, p.Gid); cerr == nil {
				for _, ct := range cts {
					if ct.PeerBase == p.Base {
						if ct.Closed {
							back("oneoff_refused")
							return
						}
						active = ct.Active
					}
				}
			}
			if !active {
				time.Sleep(200 * time.Millisecond)
			}
		}
		if !active {
			back("oneoff_held")
			return
		}
		id, err = c.C.TransferToPeer(ctx, p.Gid, p.Base, me, p.ToAddr, p.Amount)
	} else {
		if err := c.C.LinkWeakGroups(ctx, p.Gid, p.Tg, seed); err != nil {
			log.Printf("coffee: one-off link %s-%s: %v", p.Gid, p.Tg, err)
			back("oneoff_error")
			return
		}
		id, err = c.C.Transfer(ctx, p.Gid, me, p.Tg, p.To, p.Amount)
	}
	if err != nil {
		log.Printf("coffee: one-off pay %s: %v", p.Gid, err)
		back("oneoff_error")
		return
	}
	if !c.waitSettled(ctx, p.Gid, id) {
		back("oneoff_error")
		return
	}
	// Settled: close the link with reserve return, right now.
	peer := p.Base
	if !p.External {
		if cts, cerr := c.C.Contacts(ctx, p.Gid); cerr == nil {
			for _, ct := range cts {
				if ct.Internal && ct.Gid == p.Tg {
					peer = ct.PeerBase
				}
			}
		}
	}
	if peer == "" || c.C.UnlinkReturn(ctx, p.Gid, peer) != nil {
		// The payment went through; the contact stays visible on the
		// card, where the group can close it by hand.
		back("oneoff_closing")
		return
	}
	back("oneoff_sent")
}

// ProposalAct handles POST /coffee/proposals (g, id, act): a member
// approves or refuses a contact proposal an outside node sent the group.
func (c *Coffee) ProposalAct(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid, id, act := r.FormValue("g"), r.FormValue("id"), r.FormValue("act")
	back := func(m string) {
		http.Redirect(w, r, "/coffee?"+url.Values{"g": {gid}, "m": {m}}.Encode()+"#g-"+gid, http.StatusSeeOther)
	}
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	var err error
	switch act {
	case "approve":
		err = c.C.ApproveProposal(r.Context(), gid, id)
	case "refuse":
		err = c.C.RefuseProposal(r.Context(), gid, id)
	default:
		http.Error(w, "unknown action", http.StatusBadRequest)
		return
	}
	if err != nil {
		log.Printf("coffee: proposal %s %s in %s: %v", act, id, gid, err)
		back("node_error")
		return
	}
	back("proposal_done")
}

// AdjustAct handles POST /coffee/adjusts (g, id, act): a member approves
// or refuses a reserve withdrawal a peer node proposed and the group is
// holding. Approving mirrors it — the peer's reserve shrinks on both
// nodes' books; that is what makes a reserve return mutual.
func (c *Coffee) AdjustAct(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid, id, act := r.FormValue("g"), r.FormValue("id"), r.FormValue("act")
	back := func(m string) {
		http.Redirect(w, r, "/coffee?"+url.Values{"g": {gid}, "m": {m}}.Encode()+"#g-"+gid, http.StatusSeeOther)
	}
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	var err error
	switch act {
	case "approve":
		err = c.C.ApproveAdjust(r.Context(), gid, id)
	case "refuse":
		err = c.C.RefuseAdjust(r.Context(), gid, id)
	default:
		http.Error(w, "unknown action", http.StatusBadRequest)
		return
	}
	if err != nil {
		log.Printf("coffee: adjust %s %s in %s: %v", act, id, gid, err)
		back("node_error")
		return
	}
	back("proposal_done")
}

// Export handles GET /coffee/export?g=: download the group's node state —
// its exit insurance, restorable anywhere — for a member of the group.
func (c *Coffee) Export(w http.ResponseWriter, r *http.Request) {
	u := UserFrom(r.Context())
	gid := r.FormValue("g")
	if u == nil || !slices.Contains(u.Groups, gid) {
		http.Error(w, "not a member", http.StatusForbidden)
		return
	}
	data, err := c.C.Export(r.Context(), gid)
	if err != nil {
		log.Printf("coffee: export %s: %v", gid, err)
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Disposition", "attachment; filename=\"lpnode-"+gid+".json\"")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(data)
}

// memberNames: the @names of a group's members, for one of them (the page
// only lists your own groups); you are added if you're missing (members from
// before the list existed).
func (c *Coffee) memberNames(ctx context.Context, gid string, me *account.User) []string {
	if c.C.Members == nil {
		return nil
	}
	ids, err := c.C.Members.List(ctx, gid)
	if err != nil {
		return nil
	}
	if !slices.Contains(ids, me.ID) {
		c.C.Members.Add(ctx, gid, me.ID)
		ids = append(ids, me.ID)
	}
	var out []string
	for _, id := range ids {
		if u, err := c.Accounts.ByID(ctx, id); err == nil && u != nil && u.Username != "" && slices.Contains(u.Groups, gid) {
			out = append(out, u.Username)
		}
	}
	slices.Sort(out)
	return out
}
