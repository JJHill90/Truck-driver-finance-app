# GoTaxation Hub — gotaxationhub.com

Public pages and the signed-in app for **GoTaxation Hub** and **The Driver's
Tax App**. Same Express process as GoTaxation Hub (`haulage-finance`). Not a
new Render service, and not Go Taxation Suite.

`https://gotaxationhub.com/` stays available during the transition. Suite
(`go-taxation-suite`, `gotaxationsuite.com`) is unchanged. Do not attach
this domain to Suite, and do not attach `godriverhub.com` or
`gotaxationsuite.com` here as a swap.

## Why this host, not a second site

Host routing keeps the Support form on the same origin (`POST
/api/haulage/support/contact` → `support@gotaxationhub.com`) with no new
CORS entry, no second disk, and no second bill. The branch only runs when
`Host` / `X-Forwarded-Host` is `gotaxationhub.com` or `www.gotaxationhub.com`.
Every other host, including `godriverhub.com`, localhost, and the onrender
URL, keeps today’s pages.

A separate static site would duplicate the HTML and post the contact form
cross-origin. A third web service would copy the whole Node app.

## Pages

| Page | URL |
|------|-----|
| Overview | `https://gotaxationhub.com/` |
| Support | `https://gotaxationhub.com/support` |
| Privacy | `https://gotaxationhub.com/privacy` |
| Terms | `https://gotaxationhub.com/terms` |
| Signed-in app | `https://gotaxationhub.com/haulage/` |
| Sitemap | `https://gotaxationhub.com/sitemap.xml` |
| Robots | `https://gotaxationhub.com/robots.txt` |

Preview paths on any host (not linked from GoTaxation Hub): `/welcome-taxationhub`,
`/welcome-support-taxationhub`, `/privacy-taxationhub`, `/terms-taxationhub`.

Screenshots are current GoTaxation Hub captures, served from
`public/welcome-taxhub-shots/` at `/welcome/taxhub-shots/`
(dashboard, expenses, income, EOFY).

## Open the app

Visible copy names **GoTaxation Hub** and **The Driver's Tax App**. The
buttons are labelled **Open GoTaxation Hub** and open the signed-in app
at `/haulage/` on this host.

Sign-in is the GoTaxation Hub login at `/haulage/`. After a session exists,
the shell opens Taxation Hub when
`localStorage.driverhub-selected-app` is `taxationhub` (legacy
`financehub` still migrates). A new sign-in otherwise lands on the app
picker.

CTAs use:

`https://gotaxationhub.com/haulage/`

That is the apex app URL. Visitors who are signed out still see the login
screen first; after sign-in or register the shell opens Taxation Hub
instead of the picker.

`/haulage/` on `gotaxationhub.com` serves the SPA, static assets, in-app
privacy/terms/support, and `/api/haulage` on this host. It does not 302
to `godriverhub.com`. `https://gotaxationhub.com/haulage/` stays available
so existing installed apps and Render keep working.

## Redirects (no apex ↔ www loop)

Same rule as [`custom-domain-driverhub.md`](custom-domain-driverhub.md):

| Who | Direction |
|-----|-----------|
| Render edge, **only if the apex was the domain you added** | `www` → apex, one 301 |
| This app (`lib/taxationhub-public-origin.js`) if a `www` request still reaches Node | `www` → apex, one 301 |

The app never redirects the apex to `www`. Adding `www.gotaxationhub.com`
as the custom domain makes Render 301 the apex to www, and this app 301s
www back to the apex. That is a loop. Add the apex only.

`www.gotaxationhub.com/anything` 301s once to
`https://gotaxationhub.com/anything` (path and query kept), including
`/haulage/`. It does not jump to `godriverhub.com`.

POST is not redirected (a 301 would drop the body).

## Render steps

Do this on **`haulage-finance`** only. Do not create a service. Do not
change `go-taxation-suite`.

1. Render Dashboard → **haulage-finance** → **Settings → Custom Domains**.
2. **Add Custom Domain** and type `gotaxationhub.com` only. Do not type `www`.
3. Render adds `www.gotaxationhub.com` itself and 301s it to the apex.
   If you add `www` as its own domain, remove it and add the apex, or the
   edge will 301 apex → www and loop with this app.
4. Copy the DNS records the dashboard shows. They should match the table
   below. If they differ, use the dashboard and do not invent records.
5. Do **not** set `APP_BASE_URL` to this domain. Leave it
   `https://gotaxationhub.com` (GoTaxation Hub recovery, Stripe, and webhooks).
6. No new environment variables. Store buttons stay “Coming soon” until
   `DRIVERHUB_PLAY_STORE_URL` / `DRIVERHUB_APP_STORE_URL` are set. Those
   are the GoTaxation Hub listings (the app that contains Taxation Hub). There
   is no separate Taxation Hub package.
7. Click **Verify** after public DNS matches. Health check stays
   `/haulage/` on the service.

## DNS (cPanel)

`gotaxationhub.com` now points at the cPanel host that runs this Express
app behind Apache with HTTPS. `godriverhub.com` stays on Render during
the transition.

Edit the zone the **nameservers** actually serve (Ace Host / cPanel Zone
Editor). Records added only at the registrar do nothing while those NS
stay in place.

| Host | Type | Value |
|------|------|--------|
| `@` / `gotaxationhub.com` | `A` | `162.247.78.68` |
| `www` | `CNAME` or `A` | same cPanel host as the apex |

Do not attach this name to `go-taxation-suite`. Do not add an apex → www
rule in cPanel.

Remove, and do not add:

- URL redirects, parked-domain forwarding, or an apex → www rule in cPanel.
- This name on `go-taxation-suite`.

**CAA:** do not add CAA unless the zone already has it. If it does, also
add `issue "letsencrypt.org"` and `issue "pki.goog"`.

**Mail:** leave any existing MX / SPF alone. The contact address on this
site is `support@gotaxationhub.com`. You do not need MX on
`gotaxationhub.com` for the website unless that mailbox is hosted there.

TTL 1–5 minutes while testing. Verify when:

```bash
dig +short A gotaxationhub.com
dig +short AAAA gotaxationhub.com
dig +short CNAME www.gotaxationhub.com
```

`A` is the cPanel host, and `www` resolves to the same Express app.

After the certificate is issued:

```bash
curl -sI --max-redirs 0 https://gotaxationhub.com/
curl -sI --max-redirs 0 https://www.gotaxationhub.com/
curl -sI --max-redirs 0 https://gotaxationhub.com/privacy
curl -sI --max-redirs 0 https://gotaxationhub.com/haulage/
```

Expect apex `/`, `/privacy`, and `/haulage/` **200**.
Expect `www` a single **301** to `https://gotaxationhub.com/…` (not back
to www). `/haulage/` on the apex must not redirect to `godriverhub.com`.

Until HTTPS is valid, keep using `https://gotaxationhub.com/haulage/` for
existing installs.

## Missing images

Used (real files already in the repo):

- `public/welcome-taxhub-shots/02-dashboard.png`
- `public/welcome-taxhub-shots/03-expenses.png`
- `public/welcome-taxhub-shots/04-income.png`
- `public/welcome-taxhub-shots/05-report.png`
- `public/icon-512.png` (amber outline truck on deep navy)
- `public/og-gotaxationhub.png` (Open Graph / Twitter banner)

Not used on this host:

- `public/welcome-hub-shots/01-login.png` — login capture used on
  `godriverhub.com`. Requesting `01-login.png` under `/welcome/taxhub-shots/`
  is 404.
- `mobile-suite/store/screenshots/` — Go Taxation Suite, a different product.
