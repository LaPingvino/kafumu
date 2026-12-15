package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// The app/routes split (1855cfd) sed-renamed meetups -> a.meetups inside
// the route strings too, silently 404ing every /meetups/* page while
// handler tests (own mux) stayed green. Pin the public paths.
func TestRoutePathsNotRenamed(t *testing.T) {
	src, err := os.ReadFile("routes.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`"GET /meetups/new"`, `"POST /meetups"`, `"GET /meetups/{id}"`,
		`"GET /api/meetups"`, `"GET /api/meetups/{id}/chat"`,
		`"GET /api/oln/stream"`,
		`"GET /room/{topic}"`,
	} {
		if !strings.Contains(string(src), want) {
			t.Errorf("routes.go missing %s", want)
		}
	}
	if m := regexp.MustCompile(`HandleFunc\("[A-Z]+ /a\.`).FindString(string(src)); m != "" {
		t.Errorf("route path corrupted by rename: %s", m)
	}
}
