# ✦ Open Glimmer

**A living atlas of good news.** Open Glimmer gathers real, sourced good-news stories from independent newsrooms around the world and lights them up on an interactive 3D globe.

**Live app:** https://applays-dev.github.io/open-glimmer/
**Built for:** [poidh bounty #1627](https://poidh.xyz/base/bounty/1627) — “Build a social feed that only shows good things happening in the world”

![Open Glimmer — home page](docs/screenshot-desktop.png)

## What it does

- **A glowing dot-matrix globe** built from real land data. Every light is a country with good news in the feed. Drag to spin, hover for a count, tap a light to filter the feed. “Glimmer me” / “Take me somewhere good” spins the globe to a random located story and opens it.
- **The Good Feed** — a fast, account-free feed of the latest good news. Search, filter by region or category (Kindness, Breakthroughs, Planet, Community, Creatures, Culture & Joy), sort by brightest or newest, and load more.
- **Brightest first** — a transparent ranking that mixes freshness, a photo, a place, good-signal words and *how highly a story ranks inside its own newsroom*. Every newsroom's best work can reach the top; no single busy feed can flood it.
- **My jar** — save stories to a local jar (browser `localStorage`). No account, no cookies, no trackers.
- **Shareable story links** — every story has a static page at `/s/<id>/` with its own Open Graph and Twitter meta tags (the publisher's photo when available, a category card otherwise), JSON-LD, and buttons to copy the link or open it in the app. Old share links keep working from an archive after a story leaves the live feed.
- **Receipts, not black boxes** — the “How Open Glimmer keeps the feed clean” section lists every newsroom, whether its feed answered at the last refresh, and how many headlines the quality gate removed.
- **An RSS feed of its own** at [`feed.xml`](feed.xml), plus `sitemap.xml`, `robots.txt` and a friendly `404.html`.
- **Ways to contribute** — issue templates for suggesting a story or a newsroom.

| Globe | Feed | Mobile |
| --- | --- | --- |
| ![Globe](docs/screenshot-globe.png) | ![Feed](docs/screenshot-feed.png) | ![Mobile](docs/screenshot-mobile.png) |

More screens: [mobile feed view](docs/screenshot-mobile-feed.png).

## How content is sourced and refreshed

**Sources.** Ten independent newsrooms with free, public RSS/Atom feeds. The allow-list lives in [`scripts/sources.json`](scripts/sources.json):

| Newsroom | Feed | Mode |
| --- | --- | --- |
| Good News Network | goodnewsnetwork.org/feed | positive desk |
| Good Good Good | goodgoodgood.co/articles/rss.xml | positive desk |
| Reasons to be Cheerful | reasonstobecheerful.world/feed | positive desk |
| Squirrel News | squirrel-news.net/feed | positive desk |
| The Better India | thebetterindia.com/rss | positive desk |
| Good News for the UK | goodnewsforthe.uk/feed | positive desk |
| Sunny Skyz | sunnyskyz.com/rss_tebow.php | positive desk |
| Positive News | positive.news/feed (via the free rss2json relay, because the site blocks direct feed readers) | positive desk |
| The Optimist Daily | optimistdaily.com/feed | broader desk: headline must pass the good-signal gate |
| Nice News | nicenews.com/feed | broader desk: headline must pass the good-signal gate |

No API keys, no paid plans, no accounts.

**Refresh loop.** A GitHub Actions workflow ([`.github/workflows/refresh.yml`](.github/workflows/refresh.yml)) runs **every 30 minutes** (and on demand, and right after any change to the pipeline or site):

1. **Fetch** every feed (`urllib` with retries, plus a `curl --http1.1` fallback).
2. **Clean** each item: strip HTML, decode entities, drop bylines and boilerplate from the excerpt.
3. **Gate** each headline before it can enter the feed:
   - *No doom or outrage* — danger-first and shock framing is removed.
   - *No engagement bait* — “you won't believe”, “this one trick”, “wait until you see” and similar.
   - *No filler* — appeals, campaigns, press releases, horoscopes, recipes, gift guides, roundups, listicles, SEO questions, “here's how”, weekly roundups.
   - *Broader desks need a clear good signal* in the headline itself (saved, rescued, discovered, restored, solar, cure, …).
   - Stories kept from the previous run pass the same gate again, so a tighter rule also cleans old entries.
4. **Dedupe** stories by URL and by title similarity, and cap each newsroom at 26 live stories so no single feed dominates.
5. **Find photos** where the feed has none, by reading the article's `og:image` (cached in `scripts/image-cache.json`).
6. **Locate** stories with a 245-country gazetteer (countries, cities, regions, demonyms, plus publisher region defaults for The Better India and Good News for the UK) to place lights on the globe. Stories with no clear place are left unlocated rather than guessed.
7. **Score** (brightest first) and write `data/stories.json`, older stories to `data/archive.json`, a static share page for every live and archived story under `s/<id>/`, `feed.xml`, `sitemap.xml`, `robots.txt` and `.nojekyll`.
8. **Commit** the rebuilt files. The static site is served by GitHub Pages straight from `main`, so the public app updates within minutes of each run.

Nothing is written by AI: headlines, excerpts, images and links come straight from the publisher's feed or share tags. Open Glimmer never rewrites a story or invents a link.

## Run it locally

```bash
git clone https://github.com/APplays-dev/open-glimmer.git
cd open-glimmer
python3 scripts/build_feed.py          # rebuild data/ from the live feeds (needs only Python 3.10+)
python3 -m http.server 3000            # then open http://localhost:3000
```

The site is plain HTML, CSS and vanilla JavaScript — no framework, no build step, no dependencies at runtime.

### Add or change a newsroom

Edit `scripts/sources.json`:

```json
{
  "id": "example",
  "name": "Example Good News",
  "homepage": "https://example.org/",
  "feed": "https://example.org/feed/",
  "tier": "positive",
  "about": "One line shown in the sources panel.",
  "defaultLocation": "GB"
}
```

`tier` is `"positive"` for desks that publish only good news, or `"filtered"` for broader desks whose headlines must pass the good-signal gate. `defaultLocation` (ISO country code) is optional. Then run `python3 scripts/build_feed.py` and check `data/stories.json`.

### Regenerate the Open Graph images

`assets/og.png` and the six `assets/og-<category>.png` fallbacks (1200×630) are generated from the real globe data, with the poidh bounty credit on every card:

```bash
npm i @resvg/resvg-js
node tools/make_og.mjs
```

## Project layout

```
index.html                  single-page app shell
assets/app.js               all client logic: feed, filters, jar, globe, dialog, share
assets/styles.css           design system + responsive layout
assets/land-dots.json       2,063 land dots for the globe (Natural Earth, downsampled)
assets/og*.png              1200×630 social cards (main + one per category)
assets/favicon.svg          the Open Glimmer star
data/stories.json           live feed + metadata (generated)
data/archive.json           stories that left the live feed, for old share links (generated)
s/<id>/index.html           static share pages with their own OG tags (generated)
feed.xml, sitemap.xml       RSS feed and sitemap (generated)
scripts/build_feed.py       fetch → clean → gate → dedupe → locate → score → write
scripts/sources.json        the newsroom allow-list and build settings
scripts/gazetteer.json      245 countries, ~1,775 place aliases
scripts/templates/story.html  template for static share pages
scripts/image-cache.json    cached og:image lookups (generated)
.github/workflows/refresh.yml  the 30-minute rebuild-and-commit job
.github/ISSUE_TEMPLATE/     story and newsroom suggestion forms
tools/make_og.mjs           OG card generator (dev tool)
404.html                    friendly not-found page
```

## How the brightness score works

`score = base + 2.2 + 3.4 × depth`

- `base` — positive desk bonus (2.0, or 1.0 for broader desks) + recency (up to 3.0, easing to 0 after about 11 days) + photo (0.8) + a known place (0.4) + good-signal words (up to 1.5) + a readable headline length (up to 1.0).
- `depth` — `(1 − rankInOwnNewsroom / 6)^1.25`. A newsroom's top story gets the full 3.4; its seventh story and below get none.

This keeps the top of the feed a mix of newsrooms and places instead of whichever outlet publishes the most.

## Honest limits

- The quality gate is a set of transparent heuristics, not a human editor. It can still let a borderline feature through or drop a good story with an oddly worded headline. Suggestions and pull requests are welcome.
- Location lights mean “reported from there”, matched from the headline, publisher region or excerpt. Stories without a clear place stay unlocated.
- Images are hot-linked from the publishers (with `no-referrer`); if a publisher blocks hot-linking, the card falls back to a category poster.
- Positive News is fetched through the free rss2json relay, which has a small daily quota. If it runs out, the last stories from that desk stay in the feed until the next successful refresh; the other nine feeds are fetched directly.
- In this sandbox, `positive.news` pages return HTTP 403 to datacenter IPs and some Better India images return 403 to non-browser clients. Both work in normal browsers; Better India cards use the category poster fallback.

## Contributing

- **Suggest a story or a newsroom:** use the issue templates (the buttons on the site open them directly).
- **Fix or improve:** open a pull request. Changes to `scripts/`, `assets/` or `index.html` trigger an automatic rebuild on merge.

## Credits & licence

- Code: [MIT](LICENSE).
- Story headlines, excerpts and images belong to the newsrooms that published them, and every card links back to the original.
- Typefaces: [Fraunces](https://fonts.google.com/specimen/Fraunces) and [Inter](https://fonts.google.com/specimen/Inter) (SIL Open Font License) via Google Fonts.
- Land dots derived from [Natural Earth](https://www.naturalearthdata.com/) public-domain data.
- Built for [poidh bounty #1627](https://poidh.xyz/base/bounty/1627) by kenny.
