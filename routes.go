package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/bluesky-social/indigo/atproto/auth/oauth"

	"github.com/LaPingvino/kafumu/internal/atp"
	"github.com/LaPingvino/kafumu/internal/handler"
	"github.com/LaPingvino/kafumu/internal/purge"
	"github.com/LaPingvino/kafumu/internal/report"
	"github.com/LaPingvino/kafumu/internal/short"
	"github.com/LaPingvino/kafumu/internal/sqlstore"
)

// routes registers every route on a fresh mux. Background loops that only
// run self-hosted (purge, peer pulling) start here too.
func (a *app) routes() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /", a.home.ShowHome)
	mux.HandleFunc("GET /about", a.home.ShowAbout)
	mux.HandleFunc("GET /patrons", a.home.Info("patrons.html", "patrons.title"))
	// The venues page is gone until there's a model worth describing (Joop).
	mux.HandleFunc("GET /for-cafes", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/about", http.StatusMovedPermanently)
	})
	mux.HandleFunc("GET /privacy", a.home.Info("privacy.html", "privacy.title"))
	mux.HandleFunc("GET /oln", a.home.Info("oln.html", "olnpage.title"))
	mux.HandleFunc("GET /n/{id}", a.home.ShowNote)
	mux.HandleFunc("GET /built", a.home.Info("built.html", "built.title"))
	mux.HandleFunc("GET /bundle", a.home.Bundle)
	mux.HandleFunc("GET /places", a.home.Places)
	mux.HandleFunc("GET /tagposts", a.home.TagPosts)
	mux.HandleFunc("GET /card", a.home.ShowCard)
	mux.HandleFunc("GET /connect", a.home.ShowConnect)
	mux.HandleFunc("GET /badge", a.home.ShowBadge)
	mux.HandleFunc("GET /c", a.home.ShowAccept)
	mux.HandleFunc("GET /contacts", a.home.ShowContacts)
	mux.HandleFunc("GET /activity", a.home.ShowActivity)
	mux.HandleFunc("GET /chat", a.home.ShowChat)
	mux.HandleFunc("GET /room/{topic}", a.home.ShowRoom) // shareable theme chat (ticket #42)
	mux.HandleFunc("GET /screen", a.home.ShowScreen)
	mux.HandleFunc("GET /m", a.home.ShowMove)
	mux.HandleFunc("GET /import", a.home.ShowImport)
	mux.HandleFunc("GET /account/link.json", a.accounts.LinkJSON)
	if a.cfg.ATproto {
		var st oauth.ClientAuthStore = atp.NewMemoryStore()
		if a.db != nil {
			st = &atp.DatastoreStore{DB: a.db}
		}
		at := &handler.ATproto{Accounts: a.accounts, Svc: atp.New(a.cfg.Origin, a.cfg.Brand, st)}
		a.home.ATproto = at.Svc
		mux.HandleFunc("GET /oauth/client-metadata.json", at.Svc.Metadata)
		mux.HandleFunc("POST /oauth/login", at.Login)
		mux.HandleFunc("GET /oauth/callback", at.Callback)
		mux.HandleFunc("POST /oauth/disconnect", at.Disconnect)
		mux.HandleFunc("POST /post", at.Post)
	}
	if a.cfg.Passkeys {
		if pk := handler.NewPasskeys(a.accounts, a.cfg.Origin, a.sharedCache); pk != nil {
			mux.HandleFunc("POST /auth/passkey/register/begin", pk.RegisterBegin)
			mux.HandleFunc("POST /auth/passkey/register/finish", pk.RegisterFinish)
			mux.HandleFunc("POST /auth/passkey/login/begin", pk.LoginBegin)
			mux.HandleFunc("POST /auth/passkey/login/finish", pk.LoginFinish)
		}
	}
	mux.HandleFunc("GET /account", a.accounts.Show)
	mux.HandleFunc("GET /account/data.json", a.accounts.DataExport)
	mux.HandleFunc("GET /findable", a.accounts.ShowFindable)
	mux.HandleFunc("POST /account/start", a.accounts.Start)
	mux.HandleFunc("POST /account/name", a.accounts.SetName)
	mux.HandleFunc("POST /account/profile", a.accounts.SetProfile)
	mux.HandleFunc("POST /account/here", a.accounts.SetHere)
	mux.HandleFunc("GET /coffee", a.coffee.Show)
	mux.HandleFunc("GET /groups", a.coffee.Show) // groups first, currency a part of them (97f)
	mux.HandleFunc("GET /coffee/join", a.coffee.ShowJoin)
	mux.HandleFunc("POST /coffee/group", a.coffee.StartGroup)
	mux.HandleFunc("GET /coffee/invite", a.coffee.Invite)
	mux.HandleFunc("POST /coffee/join", a.coffee.Join)
	mux.HandleFunc("POST /coffee/pay", a.coffee.Pay)
	mux.HandleFunc("POST /coffee/link", a.coffee.Link)
	mux.HandleFunc("GET /coffee/confirm", a.coffee.Confirm)
	mux.HandleFunc("POST /coffee/across", a.coffee.Across)
	mux.HandleFunc("GET /coffee/leave", a.coffee.ShowLeave)
	mux.HandleFunc("POST /coffee/leave", a.coffee.Leave)
	mux.HandleFunc("POST /coffee/rename", a.coffee.Rename)
	mux.HandleFunc("GET /coffee/linkpay", a.coffee.LinkPay)
	mux.HandleFunc("GET /coffee/request", a.coffee.ShowRequest)
	mux.HandleFunc("POST /coffee/linkask", a.coffee.LinkAsk)
	mux.HandleFunc("POST /coffee/linkaccept", a.coffee.LinkAccept)
	mux.HandleFunc("POST /coffee/linkdecline", a.coffee.LinkDecline)
	mux.HandleFunc("GET /coffee/unlink", a.coffee.ShowUnlink)
	mux.HandleFunc("POST /coffee/unlink", a.coffee.Unlink)
	mux.HandleFunc("GET /coffee/unlinkreturn", a.coffee.ShowUnlinkReturn)
	mux.HandleFunc("POST /coffee/unlinkreturn", a.coffee.UnlinkReturn)
	mux.HandleFunc("POST /coffee/extlink", a.coffee.ExtLink)
	mux.HandleFunc("POST /coffee/promote", a.coffee.PromoteVote)
	mux.HandleFunc("POST /coffee/topup", a.coffee.TopUp)
	mux.HandleFunc("GET /coffee/oneoff", a.coffee.ShowOneOff)
	mux.HandleFunc("POST /coffee/oneoff", a.coffee.OneOff)
	mux.HandleFunc("POST /coffee/proposals", a.coffee.ProposalAct)
	mux.HandleFunc("POST /coffee/adjusts", a.coffee.AdjustAct)
	mux.HandleFunc("GET /coffee/export", a.coffee.Export)
	mux.HandleFunc("POST /account/inbox", a.accounts.SetInbox)
	mux.HandleFunc("GET /account/move", a.accounts.MoveRequest)
	mux.HandleFunc("POST /account/move", a.accounts.MoveRequest)
	mux.HandleFunc("DELETE /account/move", a.accounts.MoveRequest)
	a.biz = &handler.Businesses{Home: a.home, Accounts: a.accounts, Store: a.businesses}
	mux.HandleFunc("POST /account/as", a.biz.Use)
	mux.HandleFunc("GET /brand", a.home.BrandPage)
	mux.HandleFunc("POST /brand", a.home.BrandPage)
	mux.HandleFunc("POST /business/{id}/name", a.biz.Name)
	mux.HandleFunc("POST /business/{id}/sync", a.biz.Sync)
	mux.HandleFunc("GET /api/business/{id}/vault", a.biz.VaultAPI)
	mux.HandleFunc("PUT /api/business/{id}/vault", a.biz.VaultAPI)
	mux.HandleFunc("GET /api/business/{id}/key", a.biz.KeyAPI)
	mux.HandleFunc("GET /api/business/{id}/keyreq", a.biz.KeyReqAPI)
	mux.HandleFunc("POST /api/business/{id}/keyreq", a.biz.KeyReqAPI)
	mux.HandleFunc("POST /api/business/{id}/keygrant", a.biz.KeyReqAPI)
	a.accounts.BizProfile = a.biz.Profile
	mux.HandleFunc("GET /business", a.biz.Show)
	mux.HandleFunc("POST /business", a.biz.Create)
	mux.HandleFunc("POST /business/{id}/managers", a.biz.Managers)
	mux.HandleFunc("PUT /api/handle", a.accounts.SetHandle)
	mux.HandleFunc("GET /api/handle", a.accounts.HandleViews)
	mux.HandleFunc("DELETE /api/handle", a.accounts.DeleteHandle)
	mux.HandleFunc("GET /api/vault", a.accounts.VaultAPI)
	mux.HandleFunc("PUT /api/vault", a.accounts.VaultAPI)
	mux.HandleFunc("POST /account/signout", a.accounts.SignOut)
	mux.HandleFunc("POST /account/delete", a.accounts.Delete)
	mux.HandleFunc("GET /auth/link", a.accounts.Link)
	mux.HandleFunc("GET /meetups/new", a.meetups.New)
	mux.HandleFunc("POST /meetups", a.meetups.Create)
	mux.HandleFunc("POST /meetups/import", a.meetups.Import)
	mux.HandleFunc("GET /meetups/{id}", a.meetups.Show)
	mux.HandleFunc("POST /meetups/{id}/rsvp", a.meetups.RSVP)
	mux.HandleFunc("POST /meetups/{id}/delete", a.meetups.Delete)
	mux.HandleFunc("GET /meetups/{id}/ics", a.meetups.ICS)
	mux.HandleFunc("GET /api/meetups", a.meetups.ByIDs)
	mux.HandleFunc("GET /api/meetups/{id}/chat", a.meetups.Chat)
	mux.HandleFunc("GET /cal/{cell}", a.meetups.ICS)
	mux.HandleFunc("GET /rss/{cell}", a.meetups.RSS)
	mux.HandleFunc("GET /cron/feeds", a.meetups.SyncFeeds)
	mux.HandleFunc("GET /api/esperanto/online", a.meetups.Online) // = ?tag=esperanto
	mux.HandleFunc("GET /api/online", a.meetups.Online)
	a.runPurge = func(ctx context.Context) string {
		if a.sq != nil && a.db == nil {
			res, err := sqlstore.Purge(ctx, a.sq, time.Now())
			log.Printf("purge (sqlite): %s err=%v", res, err)
			return fmt.Sprintf("%s err=%v", res, err)
		}
		if a.db == nil {
			return "no Datastore"
		}
		res, err := purge.Run(ctx, a.db, time.Now())
		log.Printf("purge: %s err=%v", res, err)
		return fmt.Sprintf("%s err=%v", res, err)
	}
	if a.sq != nil && a.db == nil {
		// Self-hosted: no cron and no TTL policy, so purge here, at start
		// and every six hours.
		go func() {
			for {
				a.runPurge(context.Background())
				time.Sleep(6 * time.Hour)
			}
		}()
	}
	mux.HandleFunc("GET /cron/purge", func(w http.ResponseWriter, r *http.Request) {
		// App Engine cron sets this header and strips it from outside requests.
		if r.Header.Get("X-Appengine-Cron") != "true" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprintln(w, a.runPurge(r.Context()))
	})
	a.admin = &handler.Admin{Home: a.home, Accounts: a.accounts, Meetups: a.meetups, Notes: a.notes, DB: a.db, SQL: a.sq, Brands: a.home.Brands,
		Jobs: map[string]func(context.Context) string{"purge": a.runPurge, "feeds": a.meetups.RunFeeds}}
	a.admin.Jobs["oln-pull"] = a.admin.PullPeers
	// Linked nodes: pulled from cron where scheduled (on App Engine each
	// cron wake costs instance hours, so it isn't in cron.yaml by default),
	// and every ten minutes self-hosted.
	mux.HandleFunc("GET /cron/oln-pull", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Appengine-Cron") != "true" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprintln(w, a.admin.PullPeers(r.Context()))
	})
	if a.sq != nil && a.db == nil {
		go func() {
			for {
				time.Sleep(10 * time.Minute)
				if res := a.admin.PullPeers(context.Background()); res != "no linked nodes" {
					log.Printf("oln-pull: %s", res)
				}
			}
		}()
	}
	mux.HandleFunc("GET /admin/initial", a.admin.Initial)
	mux.HandleFunc("GET /admin", a.admin.Show)
	mux.HandleFunc("POST /admin/action", a.admin.Action)
	mux.HandleFunc("GET /api/slot/{id}", a.slotAPI.Get)
	mux.HandleFunc("PUT /api/slot/{id}", a.slotAPI.Put)
	mux.HandleFunc("POST /api/oln", a.notes.HandlePost)
	mux.HandleFunc("POST /api/oln/source/remove", a.notes.HandleRemoveSource)
	mux.HandleFunc("POST /api/oln/withdraw", a.notes.HandleWithdraw)
	mux.HandleFunc("POST /api/oln/source/pull", a.meetups.PullSource)
	mux.HandleFunc("GET /api/oln/required", a.notes.HandleRequired)
	mux.HandleFunc("GET /api/oln/pair/{tag}", a.notes.HandlePair)
	mux.HandleFunc("GET /api/oln/re", a.notes.HandleRe)
	mux.HandleFunc("GET /api/oln/stream", a.notes.HandleStream)
	mux.HandleFunc("GET /api/oln/general", a.notes.HandleGeneral)
	mux.HandleFunc("GET /api/asks", func(w http.ResponseWriter, r *http.Request) {
		if handler.IsBot(r) {
			http.Error(w, "not for robots", http.StatusForbidden)
			return
		}
		a.notes.HandleAsks(w, r)
	})
	mux.HandleFunc("GET /oln.json", a.notes.Export(a.cfg.Origin, a.cfg.Brand))
	a.reports = report.New(a.db)
	a.home.Reports = a.reports
	a.admin.Reports = a.reports
	a.admin.Businesses = a.businesses
	mux.HandleFunc("POST /api/report", a.reports.Handle)
	a.shorts = short.New(a.db)
	mux.HandleFunc("POST /api/short", a.shorts.Make)
	mux.HandleFunc("GET /j/{code}", a.shorts.Follow)
	mux.HandleFunc("GET /api/push/key", a.pusher.Key)
	mux.HandleFunc("POST /api/push/subscribe", a.pusher.Subscribe)
	mux.HandleFunc("POST /api/push/unsubscribe", a.pusher.Unsubscribe)
	mux.HandleFunc("GET /api/box/{id}", a.mailbox.Get)
	mux.HandleFunc("POST /api/box/{id}", a.mailbox.Post)
	mux.HandleFunc("POST /api/box/{id}/ack", a.mailbox.Ack)
	// Locally serve what app.yaml serves statically on GAE.
	mux.Handle("GET /static/", http.StripPrefix("/static/", http.FileServer(http.Dir("static"))))
	mux.HandleFunc("GET /sw.js", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "static/sw.js") })
	mux.HandleFunc("GET /robots.txt", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "static/robots.txt") })

	return mux
}
