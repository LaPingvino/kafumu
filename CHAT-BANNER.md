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
Bluesky, questions, coffee — stays where it is, as backfill under the
conversation. The rework is about what the site is *around*, not about
deleting what works: banner first, feed below.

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
