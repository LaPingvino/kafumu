package main

import (
	"context"
	"database/sql"
	"log"
	"os"
	"sync"

	"cloud.google.com/go/datastore"

	"github.com/LaPingvino/kafumu/internal/account"
	"github.com/LaPingvino/kafumu/internal/box"
	"github.com/LaPingvino/kafumu/internal/config"
	"github.com/LaPingvino/kafumu/internal/meetup"
	"github.com/LaPingvino/kafumu/internal/oln"
	"github.com/LaPingvino/kafumu/internal/slot"
	"github.com/LaPingvino/kafumu/internal/sqlstore"
)

// stores uses Datastore on App Engine (or with the emulator) and memory for
// plain local runs, so `go run .` needs no credentials.
func stores(cfg *config.Config, sq *sql.DB) (account.Store, box.Store, meetup.Store, slot.Store, *datastore.Client) {
	if sq != nil {
		// Self-hosting: stores move to SQLite one by one (LOOP-STATE 64b).
		return &sqlstore.Accounts{DB: sq}, &sqlstore.Boxes{DB: sq}, &sqlstore.Meetups{DB: sq}, &sqlstore.Slots{DB: sq}, nil
	}
	if os.Getenv("GAE_ENV") == "" && os.Getenv("DATASTORE_EMULATOR_HOST") == "" {
		log.Printf("stores: in memory (set DATASTORE_EMULATOR_HOST to use the emulator)")
		return account.NewMemoryStore(), box.NewMemoryStore(), meetup.NewMemoryStore(), slot.NewMemoryStore(), nil
	}
	db, err := datastore.NewClient(context.Background(), cfg.ProjectID)
	if err != nil {
		log.Fatalf("datastore: %v", err)
	}
	return &account.DatastoreStore{DB: db}, &box.DatastoreStore{DB: db}, &meetup.DatastoreStore{DB: db}, &slot.DatastoreStore{DB: db}, db
}

func olnStore(db *datastore.Client, sq *sql.DB) oln.Store {
	if sq != nil {
		return &sqlstore.Notes{DB: sq}
	}
	if db == nil {
		return oln.NewMemoryStore()
	}
	return &oln.DatastoreStore{DB: db}
}

// sqliteDB opens KAFUMU_SQLITE (self-hosting) once; nil when unset. Stores
// move to it one by one (LOOP-STATE 64b); the rest stay in memory there.
var sqliteDB = sync.OnceValue(func() *sql.DB {
	path := os.Getenv("KAFUMU_SQLITE")
	if path == "" {
		return nil
	}
	db, err := sqlstore.Open(path)
	if err != nil {
		log.Fatalf("sqlite: %v", err)
	}
	log.Printf("stores: SQLite at %s (local messages, meetups, accounts, mailboxes, slots, sync; more to come)", path)
	return db
})
