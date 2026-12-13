// Kafumu: what is near me right now that I would want to know about?
// See VISION.md for the design; CLAUDE.md for working rules.
package main

import (
	"embed"
	"log"
	"net/http"

	"google.golang.org/appengine/v2"

	"github.com/LaPingvino/kafumu/internal/cache"
)

//go:embed templates/*.html
var templateFS embed.FS

func main() {
	a := buildApp()
	root := cache.Middleware(a.home.CanonicalHost(a.accounts.Middleware(a.routes())))
	if cache.OnAppEngine() {
		// Bundled services (memcache) need appengine.Main to serve.
		http.Handle("/", root)
		appengine.Main()
		return
	}
	log.Printf("%s listening on :%s", a.cfg.Brand, a.cfg.Port)
	log.Fatal(http.ListenAndServe(":"+a.cfg.Port, root))
}
