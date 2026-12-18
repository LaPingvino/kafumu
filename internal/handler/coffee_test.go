package handler

import (
	"context"
	"encoding/json"
	"html/template"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/LaPingvino/kafumu/internal/account"
	"github.com/LaPingvino/kafumu/internal/coffee"
	"github.com/LaPingvino/kafumu/internal/config"
)

// fakeLP stands in for the lp service's admin API: it records groups and
// members and checks the token.
type fakeLP struct {
	mu      sync.Mutex
	groups  map[string][]string
	created []string
	paid    []map[string]any
	links   [][2]string
	sent    []map[string]any
	left    []map[string]any
	lastOne bool
	renamed []map[string]any
	// Node bureaucracy (98): static contacts/proposals, recorded actions.
	nodeActs []map[string]any
	// calls: the ordered lp paths a flow hit (one-off order checks).
	calls []string
}

func (f *fakeLP) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/lp/g/") { // public: a group's identity document
		w.Write([]byte(`{"node":{"name":"Barreiro Coffee!"},"currency":{"name":"Bica","symbol":"B$"}}`))
		return
	}
	if r.Header.Get("Authorization") != "Bearer tok" {
		http.Error(w, `{"error":"unauthorized"}`, 401)
		return
	}
	var raw map[string]any
	json.NewDecoder(r.Body).Decode(&raw)
	in := map[string]string{}
	for k, v := range raw {
		if s, ok := v.(string); ok {
			in[k] = s
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch r.URL.Path {
	case "/lp/admin/contacts":
		internal := map[string]any{"peer_base": "https://kafumu.test/lp/g/arnhem-x1", "gid": "arnhem-x1", "name": "Arnhem", "internal": true, "active": true, "my_reserve_of_peer": 100000000, "peer_reserve_of_me": 99000000}
		if len(f.created) >= 2 {
			// A second group exists: the internal contact is with it, so
			// flows that look a peer up by group find it.
			internal["gid"] = f.created[1]
			internal["peer_base"] = "https://kafumu.test/lp/g/" + f.created[1]
		}
		json.NewEncoder(w).Encode([]map[string]any{
			{"peer_base": "https://elsewhere.example", "active": true, "my_reserve_of_peer": 8000000, "peer_reserve_of_me": 5000000,
				"weak": true, "net_inflow": 833333, "weak_net_cap": 1250000, "weak_pay_cap": 500000, "distinct_foreign_payers": 2},
			internal,
		})
		return
	case "/lp/admin/proposals":
		json.NewEncoder(w).Encode([]map[string]any{
			{"kind": "contact", "contact_id": "c9", "from_base": "https://faraway.example", "proposer_seed": 300000000, "note": "may we?", "received": "2026-12-18T00:00:00Z"},
			{"kind": "adjust", "adjust_id": "a7", "from_base": "https://elsewhere.example", "delta": -2000000, "memo": "closing", "received": "2026-12-18T01:00:00Z"},
		})
		return
	case "/lp/admin/proposals/approve", "/lp/admin/proposals/refuse", "/lp/admin/unlink", "/lp/admin/unlink-return", "/lp/admin/contact/open",
		"/lp/admin/link-weak", "/lp/admin/promote", "/lp/admin/adjust":
		raw["path"] = r.URL.Path
		f.nodeActs = append(f.nodeActs, raw)
		f.calls = append(f.calls, r.URL.Path)
		if r.URL.Path == "/lp/admin/contact/open" {
			w.Write([]byte(`{"contact_id":"c-new"}`))
			return
		}
	case "/lp/admin/transfer-peer":
		raw["path"] = r.URL.Path
		f.nodeActs = append(f.nodeActs, raw)
		f.calls = append(f.calls, r.URL.Path)
		w.Write([]byte(`{"id":"t9"}`))
		return
	case "/lp/admin/export":
		w.Write([]byte(`{"snapshot":"of the node"}`))
		return
	case "/lp/admin/group":
		f.groups[in["gid"]] = nil
		f.created = append(f.created, in["gid"])
	case "/lp/admin/rename":
		f.renamed = append(f.renamed, raw)
	case "/lp/admin/leave", "/lp/admin/move":
		raw["path"] = r.URL.Path
		f.left = append(f.left, raw)
	case "/lp/admin/link":
		f.links = append(f.links, [2]string{in["a"], in["b"]})
	case "/lp/admin/links":
		var out []map[string]string
		for _, l := range f.links {
			for i := 0; i < 2; i++ {
				if l[i] == r.FormValue("gid") {
					out = append(out, map[string]string{"gid": l[1-i], "name": "Other"})
				}
			}
		}
		json.NewEncoder(w).Encode(out)
		return
	case "/lp/admin/quote":
		w.Write([]byte(`{"amount":2000000,"dst":1960784,"r_src":8000000,"r_dst":8000000}`)) // 2 into a pot of 8: 20% worse
		return
	case "/lp/admin/transfer":
		if r.Method == "GET" { // a flow polling for settlement
			w.Write([]byte(`{"state":"SETTLED"}`))
			return
		}
		f.sent = append(f.sent, raw)
		f.calls = append(f.calls, r.URL.Path)
		w.Write([]byte(`{"id":"t1"}`))
		return
	case "/lp/admin/pay":
		if raw["amount"].(float64) > 10_000_000 {
			http.Error(w, `{"error":"insufficient balance"}`, 400)
			return
		}
		f.paid = append(f.paid, raw)
	case "/lp/admin/balance":
		if f.lastOne {
			w.Write([]byte(`{"member":"x","active":true,"balance":12345678,"current_ud":1000000,"members":1}`))
		} else {
			w.Write([]byte(`{"member":"x","active":true,"balance":12345678,"current_ud":1000000,"members":2}`))
		}
		return
	case "/lp/admin/member":
		for _, m := range f.groups[in["gid"]] {
			if m == in["member"] {
				http.Error(w, `{"error":"member exists"}`, 400)
				return
			}
		}
		f.groups[in["gid"]] = append(f.groups[in["gid"]], in["member"])
	}
	w.Write([]byte("{}"))
}

func TestCoffeeStartInviteJoin(t *testing.T) {
	lp := &fakeLP{groups: map[string][]string{}}
	srv := httptest.NewServer(lp)
	defer srv.Close()
	svc := account.NewService(account.NewMemoryStore())
	tmpl := template.Must(template.New("").Funcs(Funcs).ParseGlob("../../templates/*.html"))
	c := &Coffee{Home: &Home{Cfg: &config.Config{Brand: "Kafumu", Origin: "https://kafumu.test"}, Tmpl: tmpl}, Accounts: svc,
		C: &coffee.Client{Base: srv.URL, Token: "tok", Key: []byte("0123456789abcdef0123456789abcdef"), Members: &coffee.MemoryMembers{}}}
	ctx := context.Background()
	user := func(name, role string) *account.User {
		u, _, err := svc.Create(ctx, "en")
		if err != nil {
			t.Fatal(err)
		}
		if name != "" {
			if err := svc.SetUsername(ctx, u, name); err != nil {
				t.Fatal(err)
			}
		}
		svc.Update(ctx, u, func(x *account.User) { x.Role = role })
		return u
	}
	as := func(u *account.User, method, path string, form url.Values, h http.HandlerFunc) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if u != nil {
			r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, u))
		}
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}
	ana, bea, anon := user("ana", "host"), user("bea", ""), user("", "")
	// Starting a group: a named account with a passkey or a role.
	if w := as(bea, "POST", "/coffee/group", url.Values{"name": {"Bea's"}}, c.StartGroup); w.Code != 403 {
		t.Fatalf("bea (no passkey, no role) started a group: %d", w.Code)
	}
	w := as(ana, "POST", "/coffee/group", url.Values{"name": {"Barreiro Coffee!"}}, c.StartGroup)
	if w.Code != 303 || len(lp.created) != 1 || !strings.HasPrefix(lp.created[0], "barreiro-coffee-") {
		t.Fatalf("start: %d %v", w.Code, lp.created)
	}
	gid := lp.created[0]
	if len(ana.Groups) != 1 || ana.Groups[0] != gid || len(lp.groups[gid]) != 1 || !strings.HasPrefix(lp.groups[gid][0], "u") || strings.Contains(lp.groups[gid][0], "ana") {
		t.Fatalf("ana's membership: %v / %v", ana.Groups, lp.groups[gid])
	}
	// An invite: only for members; it carries who vouched.
	if w := as(bea, "GET", "/coffee/invite?g="+gid, nil, c.Invite); w.Code != 403 {
		t.Fatal("a non-member got an invite link")
	}
	w = as(ana, "GET", "/coffee/invite?g="+gid, nil, c.Invite)
	var inv struct{ Link string }
	json.NewDecoder(w.Body).Decode(&inv)
	u, _ := url.Parse(inv.Link)
	q := u.Query()
	if u.Path != "/coffee/join" || q.Get("g") != gid || q.Get("by") != lp.groups[gid][0] {
		t.Fatalf("invite link %q", inv.Link)
	}
	// Joining: a forged token fails; signed out goes to sign in first; the real one works.
	bad := url.Values{"g": {gid}, "by": {q.Get("by")}, "t": {"0000000000"}}
	if w := as(bea, "POST", "/coffee/join", bad, c.Join); w.Code != 403 {
		t.Fatal("a forged invite worked")
	}
	if w := as(anon, "POST", "/coffee/join", q, c.Join); w.Code != 303 || !strings.HasPrefix(w.Header().Get("Location"), "/account?next=") {
		t.Fatalf("nameless: %d %s", w.Code, w.Header().Get("Location"))
	}
	if w := as(ana, "POST", "/coffee/join", q, c.Join); w.Code != 303 || len(lp.groups[gid]) != 1 {
		t.Fatal("ana joined her own group twice")
	}
	if w := as(bea, "POST", "/coffee/join", q, c.Join); w.Code != 303 || len(bea.Groups) != 1 || len(lp.groups[gid]) != 2 {
		t.Fatalf("bea's join: %d %v %v", w.Code, bea.Groups, lp.groups[gid])
	}
	// Members (97c): both names on the card, for members.
	if w := as(bea, "GET", "/coffee", nil, c.Show); !strings.Contains(w.Body.String(), `data-name="ana">@ana</span>, <span class="coffee-member" data-name="bea">@bea</span>`) {
		t.Fatalf("members line: %s", w.Body.String())
	}
	// The pages: bea's wallet (balance, dividend, days); the join page for a
	// valid invite names the group, a forged one says it isn't valid.
	if w := as(bea, "GET", "/coffee", nil, c.Show); w.Code != 200 || !strings.Contains(w.Body.String(), "12.34 B$") || !strings.Contains(w.Body.String(), "Bica") || !strings.Contains(w.Body.String(), "Barreiro Coffee!") || !strings.Contains(w.Body.String(), "≈ 0.5 days") {
		t.Fatalf("wallet page: %d %s", w.Code, w.Body.String())
	}
	if w := as(anon, "GET", "/coffee/join?"+q.Encode(), nil, c.ShowJoin); !strings.Contains(w.Body.String(), "Join Barreiro Coffee!") || !strings.Contains(w.Body.String(), "/account?next=") {
		t.Fatalf("join page: %s", w.Body.String())
	}
	if w := as(anon, "GET", "/coffee/join?"+bad.Encode(), nil, c.ShowJoin); !strings.Contains(w.Body.String(), "This invite link isn") {
		t.Fatalf("forged join page: %s", w.Body.String())
	}
	// Every message a group card can show renders (a template slip once made
	// "paid" fail: the card's symbol was read from the message string).
	for _, m := range []string{"paid", "sent", "linked", "renamed", "asked", "accepted", "not_member", "funds", "error", "self", "bad_amount", "busy", "rename_bad"} {
		w := as(bea, "GET", "/coffee?"+url.Values{"g": {gid}, "m": {m}, "to": {"ana"}, "a": {"1.00"}}.Encode(), nil, c.Show)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "coffee-msg") {
			t.Fatalf("message %q: %d", m, w.Code)
		}
	}
	// Paying @name in the group: the ledger gets two member ids, never names.
	pay := func(u *account.User, to, amount string) string {
		w := as(u, "POST", "/coffee/pay", url.Values{"g": {gid}, "to": {to}, "amount": {amount}}, c.Pay)
		loc, _ := url.Parse(w.Header().Get("Location"))
		return loc.Query().Get("m")
	}
	if m := pay(ana, "@Bea", "2,50"); m != "paid" || len(lp.paid) != 1 || lp.paid[0]["amount"].(float64) != 2_500_000 || lp.paid[0]["to"] == "bea" {
		t.Fatalf("pay @bea: %s %v", m, lp.paid)
	}
	for _, c := range []struct{ to, amount, want string }{{"nobody", "1", "not_member"}, {"ana", "1", "self"}, {"bea", "two", "bad_amount"}, {"bea", "50", "funds"}} {
		if m := pay(ana, c.to, c.amount); m != c.want {
			t.Errorf("pay %s %s: %s, want %s", c.to, c.amount, m, c.want)
		}
	}
	if w := as(anon, "POST", "/coffee/pay", url.Values{"g": {gid}, "to": {"bea"}, "amount": {"1"}}, c.Pay); w.Code != 403 {
		t.Fatal("a non-member paid from the group")
	}
	// Across groups: ana (in both) links them; bea pays @dan in the other
	// group: the confirm page shows the quote, then the transfer goes out.
	w = as(ana, "POST", "/coffee/group", url.Values{"name": {"Arnhem"}}, c.StartGroup)
	gid2 := lp.created[1]
	dan := user("dan", "")
	w = as(ana, "GET", "/coffee/invite?g="+gid2, nil, c.Invite)
	json.NewDecoder(w.Body).Decode(&inv)
	u2, _ := url.Parse(inv.Link)
	as(dan, "POST", "/coffee/join", u2.Query(), c.Join)
	if w := as(bea, "POST", "/coffee/link", url.Values{"a": {gid}, "b": {gid2}}, c.Link); w.Code != 403 {
		t.Fatal("bea linked a group she isn't in")
	}
	if w := as(ana, "POST", "/coffee/link", url.Values{"a": {gid}, "b": {gid2}}, c.Link); w.Code != 303 || len(lp.links) != 1 {
		t.Fatalf("ana's link: %d %v", w.Code, lp.links)
	}
	w = as(bea, "POST", "/coffee/pay", url.Values{"g": {gid}, "to": {"dan"}, "amount": {"2"}}, c.Pay)
	loc, _ := url.Parse(w.Header().Get("Location"))
	if loc.Path != "/coffee/confirm" || loc.Query().Get("tg") != gid2 {
		t.Fatalf("paying across should confirm first: %s", w.Header().Get("Location"))
	}
	w = as(bea, "GET", loc.String(), nil, c.Confirm)
	if !strings.Contains(w.Body.String(), "20% less than the pot") {
		t.Fatalf("no notice for a big payment: %s", w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "2.00 B$") || !strings.Contains(w.Body.String(), "1.96 B$") || !strings.Contains(w.Body.String(), "@dan receives") {
		t.Fatalf("confirm page: %s", w.Body.String())
	}
	w = as(bea, "POST", "/coffee/across", loc.Query(), c.Across)
	if m, _ := url.Parse(w.Header().Get("Location")); m.Query().Get("m") != "sent" || len(lp.sent) != 1 || lp.sent[0]["to_gid"] != gid2 {
		t.Fatalf("across: %s %v", w.Header().Get("Location"), lp.sent)
	}
	if w := as(dan, "POST", "/coffee/across", loc.Query(), c.Across); w.Code != 400 {
		t.Fatal("someone outside the payer's group sent the payment")
	}
	// Renaming: any member; strangers can't.
	if w := as(dan, "POST", "/coffee/rename", url.Values{"g": {gid}, "symbol": {"X$"}}, c.Rename); w.Code != 403 {
		t.Fatal("a non-member renamed the group")
	}
	if w := as(bea, "POST", "/coffee/rename", url.Values{"g": {gid}, "symbol": {"X$"}}, c.Rename); w.Code != 303 || len(lp.renamed) != 1 || lp.renamed[0]["symbol"] != "X$" {
		t.Fatalf("rename: %d %v", w.Code, lp.renamed)
	}
	// Leaving: the page; the box must be ticked; give needs a member; share
	// and move call the service and take the group off the account.
	if w := as(bea, "GET", "/coffee/leave?g="+gid, nil, c.ShowLeave); !strings.Contains(w.Body.String(), "Leave Barreiro Coffee!") {
		t.Fatalf("leave page: %s", w.Body.String())
	}
	leave := func(u *account.User, form url.Values) string {
		w := as(u, "POST", "/coffee/leave", form, c.Leave)
		loc, _ := url.Parse(w.Header().Get("Location"))
		return loc.Path + "?" + loc.Query().Get("m")
	}
	if m := leave(bea, url.Values{"g": {gid}, "mode": {"share"}}); m != "/coffee/leave?sure" {
		t.Fatalf("no tick: %s", m)
	}
	lp.lastOne = true // the fake now says one active member: give and share are refused
	if m := leave(bea, url.Values{"g": {gid}, "mode": {"share"}, "sure": {"1"}}); m != "/coffee/leave?last" {
		t.Fatalf("the last member shared out: %s", m)
	}
	if w := as(bea, "GET", "/coffee/leave?g="+gid, nil, c.ShowLeave); !strings.Contains(w.Body.String(), "You're the last member") || strings.Contains(w.Body.String(), `value="share"`) {
		t.Fatal("the last member's leave page offers sharing out")
	}
	lp.lastOne = false
	if m := leave(bea, url.Values{"g": {gid}, "mode": {"give"}, "to": {"dan"}, "sure": {"1"}}); m != "/coffee/leave?give_bad" {
		t.Fatalf("give to a non-member: %s", m)
	}
	if m := leave(bea, url.Values{"g": {gid}, "mode": {"share"}, "sure": {"1"}}); m != "/coffee?left" || slices.Contains(bea.Groups, gid) || lp.left[len(lp.left)-1]["mode"] != "redistribute" {
		t.Fatalf("share: %s %v %v", m, bea.Groups, lp.left)
	}
	if w := as(ana, "GET", "/coffee", nil, c.Show); strings.Contains(w.Body.String(), "@bea") {
		t.Fatal("bea still listed as a member after leaving")
	}
	if m := leave(ana, url.Values{"g": {gid2}, "mode": {"move"}, "tg": {gid}, "sure": {"1"}}); m != "/coffee?left" || slices.Contains(ana.Groups, gid2) {
		t.Fatalf("move: %s %v", m, ana.Groups)
	}
	if mv := lp.left[len(lp.left)-1]; mv["path"] != "/lp/admin/move" || mv["to_gid"] != gid || mv["member"] != mv["to"] {
		t.Fatalf("move call: %v", mv)
	}
	// Deleting an account destroys its balances in every group (96h4).
	before := len(lp.left)
	acc := &Accounts{Home: c.Home, Svc: svc, Coffee: c.C}
	as(dan, "POST", "/account/delete", url.Values{"confirm": {"yes"}}, acc.Delete)
	if len(lp.left) != before+len(dan.Groups) || lp.left[len(lp.left)-1]["mode"] != "destroy" {
		t.Fatalf("delete: %v", lp.left[before:])
	}
	// Linking from a payment (96n): eli is in a group not linked to ana's;
	// paying @eli offers a link request; eli accepts: link + payment.
	c.Asks = &coffee.MemoryAsks{}
	eli := user("eli", "host")
	w = as(eli, "POST", "/coffee/group", url.Values{"name": {"Setúbal"}}, c.StartGroup)
	gid3 := lp.created[len(lp.created)-1]
	w = as(ana, "POST", "/coffee/pay", url.Values{"g": {gid}, "to": {"eli"}, "amount": {"1"}}, c.Pay)
	lpURL, _ := url.Parse(w.Header().Get("Location"))
	if lpURL.Path != "/coffee/linkpay" || lpURL.Query().Get("tg") != gid3 {
		t.Fatalf("paying across unlinked groups: %s", w.Header().Get("Location"))
	}
	if w := as(ana, "GET", lpURL.String(), nil, c.LinkPay); !strings.Contains(w.Body.String(), "What linking two groups means") || !strings.Contains(w.Body.String(), "Ask @eli to link and accept") {
		t.Fatalf("link-and-pay page: %s", w.Body.String())
	}
	w = as(ana, "POST", "/coffee/linkask", lpURL.Query(), c.LinkAsk)
	eli, _ = svc.ByID(ctx, eli.ID) // the handler updated the stored account
	if len(eli.CoffeeAsks) != 1 {
		t.Fatalf("eli got no request: %d %v", w.Code, eli.CoffeeAsks)
	}
	askID := eli.CoffeeAsks[0]
	if w := as(eli, "GET", "/coffee", nil, c.Show); !strings.Contains(w.Body.String(), "@ana (") || !strings.Contains(w.Body.String(), "Link and accept") {
		t.Fatalf("eli's requests: %s", w.Body.String())
	}
	if w := as(ana, "POST", "/coffee/linkaccept", url.Values{"id": {askID}}, c.LinkAccept); !strings.Contains(w.Header().Get("Location"), "ask_gone") {
		t.Fatal("the payer accepted their own request")
	}
	links0, sent0 := len(lp.links), len(lp.sent)
	w = as(eli, "POST", "/coffee/linkaccept", url.Values{"id": {askID}}, c.LinkAccept)
	if !strings.Contains(w.Header().Get("Location"), "m=accepted") || len(lp.links) != links0+1 || len(lp.sent) != sent0+1 || lp.sent[len(lp.sent)-1]["to_gid"] != gid3 {
		t.Fatalf("accept: %s links %d sent %d", w.Header().Get("Location"), len(lp.links)-links0, len(lp.sent)-sent0)
	}
	if len(eli.CoffeeAsks) != 0 {
		t.Fatal("the request stayed")
	}
	if w := as(eli, "POST", "/coffee/linkaccept", url.Values{"id": {askID}}, c.LinkAccept); !strings.Contains(w.Header().Get("Location"), "ask_gone") {
		t.Fatal("a request was accepted twice")
	}
	// Payment requests (96l): the card offers one; the request page fills in
	// the pay form; your own request says share it; no group says ask.
	if w := as(ana, "GET", "/coffee", nil, c.Show); !strings.Contains(w.Body.String(), "Ask for a payment") {
		t.Fatal("no request form on the card")
	}
	rq := url.Values{"g": {gid}, "to": {"ana"}, "a": {"3,5"}, "for": {"two bicas"}}
	if w := as(eli, "GET", "/coffee/request?"+rq.Encode(), nil, c.ShowRequest); !strings.Contains(w.Body.String(), "@ana asks you for 3.50") || !strings.Contains(w.Body.String(), "two bicas") || !strings.Contains(w.Body.String(), "Pay from") {
		t.Fatalf("request page for a member of another group: %s", w.Body.String())
	}
	if w := as(ana, "GET", "/coffee/request?"+rq.Encode(), nil, c.ShowRequest); !strings.Contains(w.Body.String(), "your own request") {
		t.Fatal("own request")
	}
	if w := as(nil, "GET", "/coffee/request?"+rq.Encode(), nil, c.ShowRequest); !strings.Contains(w.Body.String(), "ask @ana for an invite") {
		t.Fatalf("signed out: %s", w.Body.String())
	}
	if w := as(eli, "GET", "/coffee/request?g="+gid+"&to=ana&a=zero", nil, c.ShowRequest); !strings.Contains(w.Body.String(), "isn't possible") {
		t.Fatal("a broken request rendered as payable")
	}
	// Member ids: stable per account, different between accounts.
	a1, _ := c.C.MemberID(ctx, ana.ID)
	a2, _ := c.C.MemberID(ctx, ana.ID)
	b1, _ := c.C.MemberID(ctx, bea.ID)
	if a1 != a2 || a1 == b1 || len(a1) != 17 {
		t.Fatalf("member ids %s %s %s", a1, a2, b1)
	}
}

// Node bureaucracy (98): the group card shows its node's contacts and held
// proposals; members can unlink (after a confirmation that states the
// reserve semantics), propose an external contact, decide proposals, and
// download the node state. Non-members can do none of it.
func TestCoffeeNodeBureaucracy(t *testing.T) {
	lp := &fakeLP{groups: map[string][]string{}}
	srv := httptest.NewServer(lp)
	defer srv.Close()
	svc := account.NewService(account.NewMemoryStore())
	tmpl := template.Must(template.New("").Funcs(Funcs).ParseGlob("../../templates/*.html"))
	c := &Coffee{Home: &Home{Cfg: &config.Config{Brand: "Kafumu", Origin: "https://kafumu.test"}, Tmpl: tmpl}, Accounts: svc,
		C: &coffee.Client{Base: srv.URL, Token: "tok", Key: []byte("0123456789abcdef0123456789abcdef"), Members: &coffee.MemoryMembers{}}}
	ctx := context.Background()
	mkuser := func(name, role string) *account.User {
		u, _, err := svc.Create(ctx, "en")
		if err != nil {
			t.Fatal(err)
		}
		if err := svc.SetUsername(ctx, u, name); err != nil {
			t.Fatal(err)
		}
		svc.Update(ctx, u, func(x *account.User) { x.Role = role })
		return u
	}
	as := func(u *account.User, method, path string, form url.Values, h http.HandlerFunc) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if u != nil {
			r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, u))
		}
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}
	msgOf := func(w *httptest.ResponseRecorder) string {
		loc, _ := url.Parse(w.Header().Get("Location"))
		return loc.Query().Get("m")
	}
	ana, bea := mkuser("ana", "host"), mkuser("bea", "")
	as(ana, "POST", "/coffee/group", url.Values{"name": {"Barreiro Coffee!"}}, c.StartGroup)
	gid := lp.created[0]

	// The card: contacts (external + internal), the held proposal, the
	// export link and the external-link form all render.
	w := as(ana, "GET", "/coffee", nil, c.Show)
	body := w.Body.String()
	for _, want := range []string{"elsewhere.example", "faraway.example", "may we?", "/coffee/export?g=" + gid, "/coffee/extlink", "/coffee/unlink?g=" + gid} {
		if !strings.Contains(body, want) {
			t.Fatalf("group card misses %q", want)
		}
	}
	for _, m := range []string{"unlinked", "extlink_sent", "extlink_error", "proposal_done", "node_error"} {
		w := as(ana, "GET", "/coffee?"+url.Values{"g": {gid}, "m": {m}}.Encode(), nil, c.Show)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "coffee-msg") {
			t.Fatalf("message %q: %d", m, w.Code)
		}
	}
	// External link: members only, https only, the seed parses as money.
	if w := as(bea, "POST", "/coffee/extlink", url.Values{"g": {gid}, "base": {"https://elsewhere.example"}, "seed": {"2"}}, c.ExtLink); w.Code != 403 {
		t.Fatal("a non-member proposed an external contact")
	}
	if m := msgOf(as(ana, "POST", "/coffee/extlink", url.Values{"g": {gid}, "base": {"http://insecure.example"}, "seed": {"2"}}, c.ExtLink)); m != "extlink_error" {
		t.Fatalf("http base: %s", m)
	}
	if m := msgOf(as(ana, "POST", "/coffee/extlink", url.Values{"g": {gid}, "base": {"https://elsewhere.example"}, "seed": {"2,50"}}, c.ExtLink)); m != "extlink_sent" {
		t.Fatalf("extlink: %s", m)
	}
	last := lp.nodeActs[len(lp.nodeActs)-1]
	if last["path"] != "/lp/admin/contact/open" || last["peer_base"] != "https://elsewhere.example" || last["seed"].(float64) != 2_500_000 {
		t.Fatalf("open call: %v", last)
	}
	// Proposals: approve reaches the service; a made-up action doesn't.
	if m := msgOf(as(ana, "POST", "/coffee/proposals", url.Values{"g": {gid}, "id": {"c9"}, "act": {"approve"}}, c.ProposalAct)); m != "proposal_done" {
		t.Fatalf("approve: %s", m)
	}
	if last = lp.nodeActs[len(lp.nodeActs)-1]; last["path"] != "/lp/admin/proposals/approve" || last["contact_id"] != "c9" {
		t.Fatalf("approve call: %v", last)
	}
	if w := as(ana, "POST", "/coffee/proposals", url.Values{"g": {gid}, "id": {"c9"}, "act": {"shrug"}}, c.ProposalAct); w.Code != 400 {
		t.Fatal("a made-up proposal action went through")
	}
	if w := as(bea, "POST", "/coffee/proposals", url.Values{"g": {gid}, "id": {"c9"}, "act": {"refuse"}}, c.ProposalAct); w.Code != 403 {
		t.Fatal("a non-member decided a proposal")
	}
	// Unlink: the confirmation states the reserves as they stand and what
	// happens to them; the POST closes the contact.
	w = as(ana, "GET", "/coffee/unlink?g="+gid+"&peer=https://elsewhere.example", nil, c.ShowUnlink)
	body = w.Body.String()
	if !strings.Contains(body, "reserves stay exactly where they are") || !strings.Contains(body, "8.00") || !strings.Contains(body, "5.00") {
		t.Fatalf("unlink confirmation: %s", body)
	}
	if w := as(bea, "GET", "/coffee/unlink?g="+gid+"&peer=https://elsewhere.example", nil, c.ShowUnlink); strings.Contains(w.Body.String(), "reserves stay exactly") {
		t.Fatal("a non-member saw the unlink confirmation")
	}
	if m := msgOf(as(ana, "POST", "/coffee/unlink", url.Values{"g": {gid}, "peer": {"https://elsewhere.example"}}, c.Unlink)); m != "unlinked" {
		t.Fatalf("unlink: %s", m)
	}
	if last = lp.nodeActs[len(lp.nodeActs)-1]; last["path"] != "/lp/admin/unlink" || last["peer_base"] != "https://elsewhere.example" {
		t.Fatalf("unlink call: %v", last)
	}
	// Held adjusts: the card shows the peer's held withdrawal; approving
	// reaches the service with the adjust id; non-members can't decide.
	w = as(ana, "GET", "/coffee", nil, c.Show)
	body = w.Body.String()
	for _, want := range []string{"elsewhere.example", "Reserve withdrawals waiting", "/coffee/adjusts", `value="a7"`} {
		if !strings.Contains(body, want) {
			t.Fatalf("group card misses held adjust %q", want)
		}
	}
	if m := msgOf(as(ana, "POST", "/coffee/adjusts", url.Values{"g": {gid}, "id": {"a7"}, "act": {"approve"}}, c.AdjustAct)); m != "proposal_done" {
		t.Fatalf("adjust approve: %s", m)
	}
	if last = lp.nodeActs[len(lp.nodeActs)-1]; last["path"] != "/lp/admin/proposals/approve" || last["adjust_id"] != "a7" {
		t.Fatalf("adjust approve call: %v", last)
	}
	if w := as(bea, "POST", "/coffee/adjusts", url.Values{"g": {gid}, "id": {"a7"}, "act": {"refuse"}}, c.AdjustAct); w.Code != 403 {
		t.Fatal("a non-member decided a held adjust")
	}
	// Unlink with reserve return: the confirmation shows BOTH recovery
	// amounts and the approval/escape-hatch story; the POST starts it.
	for _, m := range []string{"unlinked_return"} {
		w := as(ana, "GET", "/coffee?"+url.Values{"g": {gid}, "m": {m}}.Encode(), nil, c.Show)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "coffee-msg") {
			t.Fatalf("message %q: %d", m, w.Code)
		}
	}
	w = as(ana, "GET", "/coffee/unlinkreturn?g="+gid+"&peer=https://elsewhere.example", nil, c.ShowUnlinkReturn)
	body = w.Body.String()
	if !strings.Contains(body, "Your group gets back") || !strings.Contains(body, "8.00") || !strings.Contains(body, "Their side gets back") || !strings.Contains(body, "5.00") || !strings.Contains(body, "plain unlink stays available") {
		t.Fatalf("unlink-return confirmation: %s", body)
	}
	if w := as(bea, "GET", "/coffee/unlinkreturn?g="+gid+"&peer=https://elsewhere.example", nil, c.ShowUnlinkReturn); strings.Contains(w.Body.String(), "Your group gets back") {
		t.Fatal("a non-member saw the unlink-return confirmation")
	}
	if m := msgOf(as(ana, "POST", "/coffee/unlinkreturn", url.Values{"g": {gid}, "peer": {"https://elsewhere.example"}}, c.UnlinkReturn)); m != "unlinked_return" {
		t.Fatalf("unlink-return: %s", m)
	}
	if last = lp.nodeActs[len(lp.nodeActs)-1]; last["path"] != "/lp/admin/unlink-return" || last["peer_base"] != "https://elsewhere.example" {
		t.Fatalf("unlink-return call: %v", last)
	}
	if w := as(bea, "POST", "/coffee/unlinkreturn", url.Values{"g": {gid}, "peer": {"https://elsewhere.example"}}, c.UnlinkReturn); w.Code != 403 {
		t.Fatal("a non-member started an unlink with reserve return")
	}
	// Export: a member downloads the node state; a stranger doesn't.
	w = as(ana, "GET", "/coffee/export?g="+gid, nil, c.Export)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "snapshot") || !strings.Contains(w.Header().Get("Content-Disposition"), "lpnode-"+gid+".json") {
		t.Fatalf("export: %d %q", w.Code, w.Header().Get("Content-Disposition"))
	}
	if w := as(bea, "GET", "/coffee/export?g="+gid, nil, c.Export); w.Code != 403 {
		t.Fatal("a non-member exported the node state")
	}
}

// Weak links + pay-without-a-link: the card shows the weak state (badge,
// net inflow against its cap, distinct payers, promotion votes); the
// promotion executes on the third distinct member's confirmation —
// duplicates and non-members don't count; the top-up is its own action;
// and a one-off payment reaches the lp in the order link-weak →
// transfer → unlink-return, after a confirm screen that shows the
// toll and the residue.
func TestCoffeeWeakAndOneOff(t *testing.T) {
	lp := &fakeLP{groups: map[string][]string{}}
	srv := httptest.NewServer(lp)
	defer srv.Close()
	svc := account.NewService(account.NewMemoryStore())
	tmpl := template.Must(template.New("").Funcs(Funcs).ParseGlob("../../templates/*.html"))
	c := &Coffee{Home: &Home{Cfg: &config.Config{Brand: "Kafumu", Origin: "https://kafumu.test"}, Tmpl: tmpl}, Accounts: svc,
		C:     &coffee.Client{Base: srv.URL, Token: "tok", Key: []byte("0123456789abcdef0123456789abcdef"), Members: &coffee.MemoryMembers{}},
		Votes: &coffee.MemoryVotes{}}
	ctx := context.Background()
	mkuser := func(name, role string) *account.User {
		u, _, err := svc.Create(ctx, "en")
		if err != nil {
			t.Fatal(err)
		}
		if err := svc.SetUsername(ctx, u, name); err != nil {
			t.Fatal(err)
		}
		svc.Update(ctx, u, func(x *account.User) { x.Role = role })
		return u
	}
	as := func(u *account.User, method, path string, form url.Values, h http.HandlerFunc) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if u != nil {
			r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, u))
		}
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}
	msgOf := func(w *httptest.ResponseRecorder) string {
		loc, _ := url.Parse(w.Header().Get("Location"))
		return loc.Query().Get("m")
	}
	join := func(owner, joiner *account.User, gid string) {
		w := as(owner, "GET", "/coffee/invite?g="+gid, nil, c.Invite)
		var inv struct{ Link string }
		json.NewDecoder(w.Body).Decode(&inv)
		u, _ := url.Parse(inv.Link)
		if w := as(joiner, "POST", "/coffee/join", u.Query(), c.Join); w.Code != 303 {
			t.Fatalf("join %s -> %s: %d", joiner.Username, gid, w.Code)
		}
	}
	ana, bea, cora, dora, eli := mkuser("ana", "host"), mkuser("bea", ""), mkuser("cora", ""), mkuser("dora", ""), mkuser("eli", "")
	as(ana, "POST", "/coffee/group", url.Values{"name": {"Barreiro Coffee!"}}, c.StartGroup)
	gid := lp.created[0]
	join(ana, bea, gid)
	join(ana, cora, gid)
	join(ana, dora, gid)

	// The weak contact renders: badge, net inflow against the cap,
	// distinct payers, and the promotion vote at 0 of 3.
	body := as(ana, "GET", "/coffee", nil, c.Show).Body.String()
	for _, want := range []string{"Weak link", "0.83", "1.25", "2 of 5 different payers so far", "0 of 3 members confirmed", "/coffee/promote"} {
		if !strings.Contains(body, want) {
			t.Fatalf("group card misses %q", want)
		}
	}
	peer := url.Values{"g": {gid}, "peer": {"https://elsewhere.example"}}
	// A non-member's confirmation doesn't even reach the votes.
	if w := as(eli, "POST", "/coffee/promote", peer, c.PromoteVote); w.Code != 403 {
		t.Fatalf("a non-member voted: %d", w.Code)
	}
	// ana confirms; confirming again doesn't double-count.
	if m := msgOf(as(ana, "POST", "/coffee/promote", peer, c.PromoteVote)); m != "promote_voted" {
		t.Fatalf("ana's vote: %s", m)
	}
	if m := msgOf(as(ana, "POST", "/coffee/promote", peer, c.PromoteVote)); m != "promote_voted" {
		t.Fatalf("ana's duplicate vote: %s", m)
	}
	if body := as(ana, "GET", "/coffee", nil, c.Show).Body.String(); !strings.Contains(body, "1 of 3 members confirmed") {
		t.Fatal("the card doesn't show 1 of 3 after one member (twice)")
	}
	if m := msgOf(as(cora, "POST", "/coffee/promote", peer, c.PromoteVote)); m != "promote_voted" {
		t.Fatalf("cora's vote: %s", m)
	}
	// The third distinct member executes the promotion.
	if m := msgOf(as(dora, "POST", "/coffee/promote", peer, c.PromoteVote)); m != "promoted" {
		t.Fatalf("dora's vote: %s", m)
	}
	if last := lp.nodeActs[len(lp.nodeActs)-1]; last["path"] != "/lp/admin/promote" || last["peer_base"] != "https://elsewhere.example" {
		t.Fatalf("promote call: %v", last)
	}
	// The top-up is separate and explicit.
	if m := msgOf(as(ana, "POST", "/coffee/topup", url.Values{"g": {gid}, "peer": {"https://elsewhere.example"}, "amount": {"5"}}, c.TopUp)); m != "topup_done" {
		t.Fatalf("topup: %s", m)
	}
	if last := lp.nodeActs[len(lp.nodeActs)-1]; last["path"] != "/lp/admin/adjust" || last["delta"].(float64) != 5_000_000 {
		t.Fatalf("topup call: %v", last)
	}
	// A weak external link: no seed of the user's choosing.
	if m := msgOf(as(ana, "POST", "/coffee/extlink", url.Values{"g": {gid}, "base": {"https://elsewhere.example"}, "kind": {"weak"}}, c.ExtLink)); m != "extlink_sent" {
		t.Fatalf("weak extlink: %s", m)
	}
	if last := lp.nodeActs[len(lp.nodeActs)-1]; last["path"] != "/lp/admin/link-weak" || last["seed"].(float64) != 0 {
		t.Fatalf("weak extlink call: %v", last)
	}
	// A weak pair link between two of ana's groups.
	as(ana, "POST", "/coffee/group", url.Values{"name": {"Arnhem"}}, c.StartGroup)
	gid2 := lp.created[1]
	if m := msgOf(as(ana, "POST", "/coffee/link", url.Values{"a": {gid}, "b": {gid2}, "weak": {"1"}}, c.Link)); m != "linked" {
		t.Fatalf("weak pair link: %s", m)
	}
	if last := lp.nodeActs[len(lp.nodeActs)-1]; last["path"] != "/lp/admin/link-weak" || last["peer_gid"] != gid2 {
		t.Fatalf("weak pair link call: %v", last)
	}
	// The one-off confirm screen: seed 20 K$ for a 2 K$ payment, the
	// toll as a percentage, and the residue the payee's group keeps.
	dan := mkuser("dan", "")
	join(ana, dan, gid2)
	w := as(ana, "GET", "/coffee/oneoff?"+url.Values{"g": {gid}, "tg": {gid2}, "to": {"dan"}, "a": {"2"}}.Encode(), nil, c.ShowOneOff)
	for _, want := range []string{"20.00", "1.81", "9%"} {
		if !strings.Contains(w.Body.String(), want) {
			t.Fatalf("one-off confirm misses %q:\n%s", want, w.Body.String())
		}
	}
	// The one-off itself: link-weak (seed sized to the payment), the
	// transfer, then the unlink-with-return on settlement — in order.
	before := len(lp.calls)
	if m := msgOf(as(ana, "POST", "/coffee/oneoff", url.Values{"g": {gid}, "tg": {gid2}, "to": {"dan"}, "a": {"2"}}, c.OneOff)); m != "oneoff_sent" {
		t.Fatalf("one-off: %s", m)
	}
	got := lp.calls[before:]
	want := []string{"/lp/admin/link-weak", "/lp/admin/transfer", "/lp/admin/unlink-return"}
	if len(got) != len(want) {
		t.Fatalf("one-off calls: %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("one-off calls: %v", got)
		}
	}
	var oneOffSeed float64 = -1
	for _, act := range lp.nodeActs {
		if act["path"] == "/lp/admin/link-weak" && act["peer_gid"] == gid2 {
			oneOffSeed = act["seed"].(float64) // the last one is the one-off's
		}
	}
	if oneOffSeed != 20_000_000 {
		t.Fatalf("one-off seed: %v", oneOffSeed)
	}
}
