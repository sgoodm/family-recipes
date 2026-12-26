# Family recipe book

A private recipe book for the whole family.

- **People browse on the website.** Everyone on the family list signs in with a code emailed to them, then searches, filters, reads and prints recipes (each prints on one page whenever it can). On each recipe they can give their own star rating (a recipe nobody has rated shows as *Untested*) and leave notes, signed and dated. There is no form for recipes themselves.
- **Claude adds and changes recipes.** Each person connects the **Family recipes** connector to their own Claude once. Their Claude can then search and read the book, save a new recipe from a photo, link or pasted text, and fix or annotate existing ones. It acts as that person, so each recipe shows who added or changed it, when, why ("Mike says 150 g, not 135") and exactly what changed, and every change keeps the previous version.
- **Menus gather recipes for an occasion.** Christmas dinner, or a week of meals while someone visits, laid out by day and meal. They sit apart from the books, and Claude builds them.
- **One family list controls everything.** Admins add and remove people on the site's **Family list** page. Taking someone off closes the site to them and signs out their Claude at once.

## How it fits together

One Cloudflare Worker serves it all:

| Path | What it is | Who reaches it |
|---|---|---|
| `/` (files in `site/`) | The website | Family members, after the emailed-code sign-in |
| `/api/*` | The website's data (read recipes and menus, rate, leave notes; admins manage the family list) | Family members |
| `/mcp` | The Family recipes connector, the one way Claude reads and writes | Claude, with a token tied to one family member |
| `/authorize` | The one-time "Connect your Claude?" page | Family members, after sign-in |
| `/oauth/*`, `/.well-known/*` | The connector's sign-in handshake (OAuth 2.1, PKCE) | Claude |
| `/s/<link>` | One recipe a family member chose to share outside the family (the recipe and its own notes; not who added it, ratings or family comments) | Anyone with that link, until someone in the family turns it off |

Pieces and cost:

| Piece | Role | Cost |
|---|---|---|
| Cloudflare Workers + static assets | Website, API and connector | Free plan |
| Cloudflare D1 | Recipes, edit history, ratings, notes, menus, family list | Free plan |
| Cloudflare KV | Connector sign-in records (stored as hashes) | Free plan |
| Cloudflare Access (Zero Trust) | Emailed one-time codes that prove who someone is | Free up to 50 people |
| Custom domain (optional) | A nicer address than `family-recipes.<you>.workers.dev` | About $10 a year |

### The connector's tools

| Tool | What Claude uses it for |
|---|---|
| `list_books_and_categories` | See the books and categories, and which book this person adds to |
| `search_recipes` | Find recipes by words, book, category, time, or without gluten or dairy |
| `get_recipe` | Read a full recipe card (also as JSON, for copying into a household planner) |
| `add_recipe` | Save a new recipe. Refuses near-duplicates unless Claude confirms with the person |
| `update_recipe` | Change only the fields that change, with a reason. Records who, when and what changed; the old version is kept |
| `add_note` | Leave a signed, dated note on a recipe |
| `rate_recipe` | Set this person's 1 to 5 star rating |
| `list_menus`, `get_menu` | See the family's menus |
| `save_menu`, `delete_menu` | Build or change a menu from family recipes (plain lines like "store-bought rolls" are fine too), or remove one |

New tables are created automatically on the next request after a deploy; existing recipes and people are never touched. `data/menus.json` is sample data used only by the offline preview.

The connector also gives Claude instructions on formatting: keep amounts and steps as the source gives them, put anything unclear in `gaps` and handwritten remarks in `notes`.

## One-time setup

Marked **(you)** where only the account owner can do it.

Nothing needs to run on your own computer. On its first request the Worker creates its tables and, only if the recipe table is empty, loads the 506 starting recipes from `data/recipes.json`. It never reloads them over later edits.

1. **(you)** Cloudflare account and this GitHub repo (done).
2. **(you)** Storage → D1 → **Create database**, named `family-recipes`. Storage → KV → **Create namespace**, named `OAUTH_KV`. Put both ids in `wrangler.jsonc` (or send them to Claude to commit).
3. **(you)** Workers & Pages → **Create** → **Import a repository** → connect GitHub and pick `sgoodm/family-recipes`. Keep the project name `family-recipes` (it must match `name` in `wrangler.jsonc`). Leave the build command empty and the deploy command `npx wrangler deploy`. **Deploy**. Every later push to `main` redeploys.
4. Note the address it gets (`family-recipes.<you>.workers.dev`), or **(you)** attach a custom domain under the Worker's Settings → Domains & Routes.
5. Opening the site once creates the tables and loads the recipes (it will say to sign in until Access is set up; that's fine).

6. **(you)** Zero Trust → set up a team (free plan; Cloudflare may ask for a card even on the free plan). Then Integrations → Identity providers → **Add new identity provider** → **One-time PIN** (new teams don't get it automatically).
7. **(you)** Access → Applications → **Self-hosted** app for the site's address, path empty (the whole site). Policy: **Allow**, selector **Everyone** (the site's own family list decides who gets in; Access only proves the email). Copy the **Application Audience (AUD) tag**. Set its **Session Duration** to **1 month** (the default is 24 hours, which means relatives type a new code every day).
8. **(you)** A second **Self-hosted** app on the same address with three paths, `mcp`, `oauth` and `.well-known`, and a **Bypass**, **Everyone** policy. Claude must reach these without the emailed code; they are protected by the connector's own tokens. Add a fourth path, `s`, so share links open without signing in; each one only works while its link is on.
9. Fill in `SITE_URL`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ADMIN_EMAILS` in `wrangler.jsonc` and push; the site redeploys.
10. Sign in to the site, open **Family list**, and add everyone, with each person's household and the book their Claude should add to.
11. Each person opens **Add recipes with Claude** on the site and follows the steps there. In short: on a computer, open https://claude.ai/customize/connectors, press **Add custom connector**, name it Family recipes, paste `SITE_URL/mcp`, press **Add**, then **Connect** and sign in with the emailed code. The phone apps can use a connector but can't add one. On a Team or Enterprise Claude account only the owner can add custom connectors; the Free plan allows one.

From a terminal instead: `npm install`, `npx wrangler login`, `npx wrangler d1 create family-recipes`, `npx wrangler kv namespace create OAUTH_KV`, then `npx wrangler deploy`.

## Local testing

```
printf 'DEV_USER_EMAIL="you@example.com"\nADMIN_EMAILS="you@example.com"\nSITE_URL="http://localhost:8787"\n' > .dev.vars
npx wrangler dev        # creates and fills the local database on the first request
```
`DEV_USER_EMAIL` skips the emailed code only on `localhost`. Never set it in Cloudflare.

## Recipe format

```json
{"id":"split-pea-soup","name":"Split Pea Soup","book":"Mike's Recipes","category":"Soups and Stews",
 "serves":"8","total":480,"hands":30,
 "ingredients":[{"amount":"2 lbs","name":"Split peas","prep":"rinsed","group":"Soup"}],
 "method":["Step one.","Step two."],"notes":["Margin note: yes"],"gaps":[],
 "contains":["gluten","dairy"],"source":"Family recipe (typed)","added":"2026-11-04","addedBy":"Mike"}
```
`contains` lists only gluten and dairy. Each household keeps its own swaps and dislikes in its own Claude.

## Backups

Every morning at 08:00 UTC the Worker saves a full JSON copy of the database (recipes, past versions, notes, ratings, change history, menus, books and the family list) and keeps 35 days of copies in the `OAUTH_KV` namespace under `backup:` keys. Admins can download any copy, or a fresh one, under **Family list → Backups**. Cloudflare's D1 Time Travel also keeps 7 days of history on the free plan, but restoring from it needs the command line.

