# The constant conversation — chat banner design + prototype

*Branch `muse-kafumu-chat-banner`, 2026-12-15. Prototype, not deployed.*

## The bootstrap problem

Kafumu's home feed already widens ring by ring until it has ~15 things to
show, and backfills with meetups, people, news sources and Bluesky posts.
But a first visit to a quiet area still *feels* like an empty room: cards,
not conversation, and nothing that invites you to speak first. Empty rooms
don't bootstrap.

The banner inverts the widening: **start from everything, narrow as local
life grows.** It is always on, on every page, and it always shows a going
conversation. Where you are quiet, you see the world — labelled with
distance, never pretending to be local. Where you are busy, you see only
your area. The narrowing is the reward for local growth, and it happens
by itself.

## How it works

`GET /api/oln/stream?cell=<6-char>&subject=<tag>` returns the narrowest
scope that already holds a conversation's worth of live public OLN lines
(`StreamTarget = 12`):

| scope | rings | ≈ radius |
|---|---|---|
| local | ≤1 | 11 km |
| near | ≤3 | 22 km |
| region | ≤8 | 50 km |
| far | ≤30 | 170 km |
| everywhere | — | the whole node, incl. placeless subject lines |

Lines come oldest-first (chat order, newest at the bottom), capped at 50,
slim (no raw proof-of-work envelope), each with its ring distance. The
response also carries per-scope counts, so the client can say honestly
"the region — quiet nearby · 2 here" and announce `*** the conversation
narrowed to local` when growth crosses a threshold. No cell yet (first
visit): everywhere — the conversation is already going; choosing an area
is how you join it locally.

Private pair lines never appear. Source (`#feed`) lines don't either:
they are plumbing, and their news already backfills the home feed as
cards. Everything else the site loads today — meetups, people, news,
Bluesky, questions, coffee — stays where it is, as the overview.
Chat and overview are never on screen together (Joop, 2026-12-15):
the top bar carries the rolling line, clicking it (or 💬) opens the
chat as its own full-screen view — on every page, filling naturally
down to the mobile bottom tab bar, input riding above the keyboard —
and clicking it again / ✕ / ▁ returns to the overview.

## IRC feelings, Kafumu clothes

The interface borrows IRC's manners, which are exactly the manners of a
place that is always already talking:

- a **topic line**: `#geo9f469g — your area · 14 here`
- a **log**: `14:03 <@joop> …`, `14:05 <anon·9f46> … · ~23 km`,
  monospace, system lines as `*** you joined #esperanto`
- **channels are tags**: your area is `#geo…`, a subject is `#esperanto`
- **joining narrows by hand**: `/join #esperanto` (subject room — it too
  narrows to local when enough local people talk about it, and shows the
  worldwide subject conversation until then), `/join <code>` or
  `/join #geo<code>` (a place), `/part` (back to your area). Anything
  else typed is said out loud, paid in proof of work as always.
- clicking a line regroups into the existing chat dock as that line's
  reply thread — one capped set of chat boxes, not a new polling box
  hanging off every banner line.

The restyle is deliberately *not* a new look: same sunny cream/teal/
coral/amber variables, same card radius and pill input, same stylesheet,
no framework. Only the log is monospace. If the banner ever needs to look
different from the rest of Kafumu, that is a smell, not a feature.

## Peer linking, regrouping, and not overloading anyone

A banner on every page could become a load multiplier. It is built not to:

- **One slim request per poll** (45 s ± jitter, paused while the tab is
  hidden, re-render only on change), `Cache-Control: public, max-age=60`
  like the other OLN lists, so shared caches absorb most of it. The
  server scan is capped at the newest 500 live notes; no new index.
- **Peer pulls stay job-driven, never per request** (as before), and now
  **regroup before pulling**: each peer export already covers a cell and
  its neighbours, so pulling every recently-viewed cell from every peer
  re-fetched the same lines many times. `regroupCells` collapses recent
  cells to one representative per 4-char region (≈110 km) before
  `PullPeers` asks — same coverage, a fraction of the requests. Linked
  nodes fill each other's quiet areas (that is what makes "everywhere"
  worth showing on a small node) without becoming a way to overload
  each other.
- **Chat boxes regroup** into the dock (above) instead of multiplying.
- Posting still costs proof of work, priced by area busyness as today;
  a busier banner raises its own price of speaking. Spam economics are
  unchanged.

Watch-out, honestly: `Store.Recent` on Datastore is a capped
single-property scan (`expires_at > now`, limit 500). At today's volume
that is nothing; if live volume outgrows the cap, the scope choice sees
only the newest 500 — still correct-feeling, but that query is then the
one to give a real index or a minute-cached snapshot.

## Foundation stability vs. an attractive app

The tension: OLN/kafumu's foundation (cells, tags, pairs, proof of work,
TTL, three data tiers — VISION.md) must stay boring and stable, or
nothing built on it, including other nodes, can trust it. But a stable
foundation can become an excuse for a dull app: "the protocol doesn't
have rooms" must not mean "the site may not feel like a room".

This prototype is the test case, and it needed **no foundation change**:

- "Channel" is a client-side reading of tags that already exist
  (`#geo…`, `#subject`). No room primitive, no membership, no presence.
- "Scope" is a server-side *view* over lines that already exist, chosen
  per request, stored nowhere. Another node can compute it differently.
- `/join` is a filter, not a subscription; nothing is registered anywhere.
- The one new store method, `Recent`, is a read the foundation already
  implied (the node may list what it publicly carries — `/oln.json`
  already does, per cell).

Rule of thumb for what comes next: **the foundation decides what can be
said and what it costs; the app decides how alive it feels.** Attractive
app ideas (banner, narrowing, IRC manners, topic lines) should be
expressible as views, rankings and client state over the stable
primitives. When an idea truly needs a new primitive — presence, say, or
durable rooms — that is a foundation conversation, taken slowly, with
the other nodes in mind. Everything else: build it, make it lovely, and
don't let protocol purity veto it.

## Rollout sketch

1. Land behind the existing look; banner collapsible, state on device.
2. Watch: does a quiet area's first visitor speak sooner? Does scope
   narrowing ever confuse ("where did the far lines go")? The `***`
   announcements and counts exist to make that legible.
3. Then, if it earns it: home page reordered around the banner (feed as
   backfill below), subject channels linked from views/tags, peer
   `everywhere` quality as the reason to link more nodes.

## Actual IRC: the gap, and the smallest real bridge

*Added 2026-12-15 after visual QA. Not built.*

Honestly: the prototype has IRC *manners* in the web UI (`/join`, topic
line, `***` system lines) but no IRC interface. Nobody can point a real
IRC client at Kafumu, and the site gives no join-over-IRC instructions,
because there is nothing to join yet.

Smallest real bridge, in order:

1. **Read-only gateway first.** A tiny separate Go daemon (App Engine
   takes no raw TCP, so this cannot live in the web app): `NICK`/`USER`,
   `JOIN #geo9f469g` or `#esperanto`, `PART`, `PING`. It polls the
   existing `/api/oln/stream` per joined channel and relays new lines as
   `PRIVMSG` with the banner's nicks (`<anon·9f46>`, `<@name>`), scope as
   the channel `TOPIC`. No new server API, no foundation change; the
   gateway is just another reader of a public endpoint. Caveat to state
   in the MOTD: `NAMES`/presence would only list gateway users — OLN has
   no presence primitive, and faking a full room would be a lie.
2. **Posting is the hard part, because of proof of work.** IRC clients
   don't mine Argon2id. Options: (a) the gateway mines on the poster's
   behalf — simplest, but it turns the gateway into a spam cannon and
   breaks OLN's "speaking costs the speaker" economics unless tightly
   rate-limited per IP/nick; (b) posting only for identified users
   (account-linked token via `IDENTIFY`/SASL-ish), gateway mines, cost
   charged against that account's reputation/rate limit; (c) a client
   plugin/bot that mines locally — purest, reaches almost nobody.
   Recommendation: (b), with (a) never for anonymous.
3. **Even smaller alternative:** a relay bot in one channel on an
   existing network (e.g. Libera.Chat `#kafumu`) mirroring
   `#everywhere`/one subject. No server to run, real IRC feelings
   immediately; but moderation, nick collisions and that network's
   rules become Kafumu's problem, and per-area channels don't fit.

Until one of these exists, the web `/join` should not be sold as "join
us on IRC" — it is IRC-flavoured, which is a different, smaller claim.

## Chat-first rework (2026-12-15, Joop's visual QA)

The banner card clashed with the info strips. Now: rolling OLN ticker
fused into the header bar (same gradient, 💬 toggle, persisted; off +
not home = no polling), info strips (install/intro/moved) same header
colour seamless underneath, and home is the full-screen chat — topic,
🎲 Meet someone (Omegle manners: shuffle rooms, meet strangers, say
hi), log filling the viewport, input pinned — with area/feed/meetups/
people rebuilt below it as backfill ("↓ Around you").

## Sidechats = comments (2026-12-15)

One thread model: a side chat is any thread you stepped into — a subject
(`#esperanto`), a place (`geo:xxxxxx`), or a line's comments
(`re:<reid>`, the same reid the feed uses). Clicking a chat line threads
its comments out into the bottom bar (💬 title · count, fresh pulse) and
opens them on the same surface; posting there carries `#geo` + `#re` +
`#nick`, comments no longer float loose in main (the stream counts them
as 💬n on the parent), and `GET /api/oln/stream?thread=<reid>` serves a
comment thread in the same shape as a room. The old dock reply window
used a wrong, orphaned id (`id[:10]` instead of `ReID("note", id)`).

Theme switch recolours the whole page (`html[data-chat-theme]`), not just
the chat card — cream→white on one card read as "doesn't trigger", and in
dark mode the white card kept light text. Explicit theme wins over dark;
high contrast keeps its own palette.
