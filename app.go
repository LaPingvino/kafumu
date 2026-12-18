package main

import (
	"context"
	"database/sql"
	"html/template"
	"net/http"
	"os"
	"time"

	"cloud.google.com/go/datastore"

	"github.com/LaPingvino/kafumu/internal/account"
	"github.com/LaPingvino/kafumu/internal/box"
	"github.com/LaPingvino/kafumu/internal/brand"
	"github.com/LaPingvino/kafumu/internal/bsky"
	"github.com/LaPingvino/kafumu/internal/business"
	"github.com/LaPingvino/kafumu/internal/cache"
	"github.com/LaPingvino/kafumu/internal/coffee"
	"github.com/LaPingvino/kafumu/internal/config"
	"github.com/LaPingvino/kafumu/internal/feeds"
	"github.com/LaPingvino/kafumu/internal/gazetteer"
	"github.com/LaPingvino/kafumu/internal/handle"
	"github.com/LaPingvino/kafumu/internal/handler"
	"github.com/LaPingvino/kafumu/internal/importer"
	"github.com/LaPingvino/kafumu/internal/kv"
	"github.com/LaPingvino/kafumu/internal/locale"
	"github.com/LaPingvino/kafumu/internal/meetup"
	"github.com/LaPingvino/kafumu/internal/oln"
	"github.com/LaPingvino/kafumu/internal/purge"
	"github.com/LaPingvino/kafumu/internal/push"
	"github.com/LaPingvino/kafumu/internal/report"
	"github.com/LaPingvino/kafumu/internal/short"
	"github.com/LaPingvino/kafumu/internal/slot"
	"github.com/LaPingvino/kafumu/internal/sqlstore"
	"github.com/LaPingvino/kafumu/internal/vault"
)

// app is the composition root: every handler and service, wired once in
// buildApp. Fields are set there (or in routes for biz/admin/reports/shorts,
// which need route-time collaborators) and read-only afterwards.
type app struct {
	cfg         *config.Config
	db          *datastore.Client // nil unless Datastore-backed
	sq          *sql.DB           // nil unless self-hosted SQLite
	sharedCache cache.Cache
	home        *handler.Home
	accounts    *handler.Accounts
	meetups     *handler.Meetups
	coffee      *handler.Coffee
	biz         *handler.Businesses
	admin       *handler.Admin
	notes       *oln.Service
	mailbox     *box.Handler
	slotAPI     *slot.Handler
	pusher      *push.Service
	reports     *report.Service
	shorts      *short.Service
	businesses  *business.Store
	runPurge    func(context.Context) string
}

func buildApp() *app {
	cfg := config.Load()
	tmpl := template.Must(template.New("").Funcs(handler.Funcs).ParseFS(templateFS, "templates/*.html"))

	home := &handler.Home{Cfg: cfg, Tmpl: tmpl, Bsky: bsky.NewClient(), Gaz: gazetteer.Load()}
	sq := sqliteDB()
	if sq != nil {
		kv.Default = &sqlstore.KV{DB: sq} // before the stores that load from it
	}
	users, boxes, meetupStore, slots, db := stores(cfg, sq)
	sharedCache := cache.New()
	home.Cache = sharedCache
	feeds.Locate = home.Gaz.LocateArea
	// KAFUMU_FRESH: how long lists and lookups are kept (tests: "2s").
	if d, err := time.ParseDuration(os.Getenv("KAFUMU_FRESH")); err == nil && d > 0 {
		oln.Fresh, meetup.Fresh = d, d
	}
	home.Meetups = meetup.NewService(meetupStore)
	notes := oln.NewService(olnStore(db, sq))
	notes.AuthorFor = func(r *http.Request) string {
		if u := handler.UserFrom(r.Context()); u != nil && u.Username != "" && r.Header.Get("X-Kafumu-As") == "1" {
			return u.Username
		}
		return ""
	}
	notes.BizFor = func(r *http.Request) (string, bool) {
		if b := home.ActingAs(r); b != nil {
			return b.Name, b.Live(time.Now())
		}
		return "", false
	}
	notes.PatronFor = func(r *http.Request) bool {
		u := handler.UserFrom(r.Context())
		return u != nil && u.Patron(time.Now())
	}
	// Sources (81c): named accounts with a passkey, or with any role (host,
	// moderator, admin: someone vouched for them).
	notes.SourceOK = func(r *http.Request) bool {
		u := handler.UserFrom(r.Context())
		return u != nil && u.Username != "" && (len(u.WebAuthnCredentials()) > 0 || u.Role != "")
	}
	home.Notes = notes
	businesses := business.New(db)
	home.Brands = brand.New(db)
	home.Biz = businesses
	meetups := &handler.Meetups{Home: home, Svc: home.Meetups, Importer: importer.New(), Businesses: businesses}
	accounts := &handler.Accounts{Home: home, Svc: account.NewService(users)}
	home.Accounts = accounts.Svc
	// CoffeeBucks (96e): groups, invites, joining; the money lives in the lp service.
	coffeeH := &handler.Coffee{Home: home, Accounts: accounts.Svc, C: &coffee.Client{Base: os.Getenv("KAFUMU_LP_BASE"), DB: db}}
	accounts.Coffee = coffeeH.C
	if db != nil {
		coffeeH.Asks = &coffee.DatastoreAsks{DB: db}
		coffeeH.Votes = &coffee.DatastoreVotes{DB: db}
		coffeeH.C.Members = &coffee.DatastoreMembers{DB: db}
	} else {
		coffeeH.Asks = &coffee.MemoryAsks{}
		coffeeH.Votes = &coffee.MemoryVotes{}
		coffeeH.C.Members = &coffee.MemoryMembers{}
	}
	purge.OnUserDeleted = coffeeH.C.DestroyAll
	mailbox := box.NewHandler(&box.CachedStore{Store: boxes, Cache: sharedCache})
	slotAPI := slot.NewHandler(&slot.CachedStore{Store: slots, Cache: sharedCache})
	var pushStore push.Store = push.NewMemoryStore()
	if db != nil {
		pushStore = &push.DatastoreStore{DB: db}
	}
	pusher := &push.Service{Store: pushStore, Contact: cfg.Origin, Text: func(l string) string { return locale.T(l, "push.signal") }}
	mailbox.OnAppend = pusher.Notify
	pusher.MsgText = func(l string) string { return locale.T(l, "push.message") }
	notes.OnPair = pusher.Notify     // chat lines and answers wake their reader too (77f)
	notes.OnRoom = pusher.NotifyMany // public room lines wake away watchers, once each (ticket #45)
	prices := box.NewPrices(db)
	mailbox.Price = prices.Price
	accounts.Prices = prices
	accounts.Cache = sharedCache
	accounts.Handles = handle.New(db)
	home.DB = db
	home.MakerLive = func(ctx context.Context, name string) bool {
		_, ok := accounts.Handles.Get(ctx, name, time.Now())
		return ok
	}
	home.FollowHandle = accounts.FollowHandle
	accounts.Vault = vault.NewMemoryStore()
	if db != nil {
		accounts.Vault = &vault.DatastoreStore{DB: db}
	} else if sq != nil {
		accounts.Vault = &sqlstore.Vaults{DB: sq}
	}

	return &app{cfg: cfg, db: db, sq: sq, sharedCache: sharedCache, home: home,
		accounts: accounts, meetups: meetups, coffee: coffeeH, notes: notes,
		mailbox: mailbox, slotAPI: slotAPI, pusher: pusher, businesses: businesses}
}
