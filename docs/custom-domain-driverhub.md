# Official domain — gotaxationhub.com

The public GoTaxation Hub website (store buttons, Privacy, Terms, Support)
and the signed-in app at `/haulage/` are the same Express app on Render
service **`haulage-finance`**. They are **not** a second site, and they
are **not** Go Taxation Suite.

Official URLs:

| Page | Official URL |
|------|----------------|
| Marketing / store links | `https://gotaxationhub.com/` |
| Open the app | `https://gotaxationhub.com/haulage/` |
| Privacy | `https://gotaxationhub.com/privacy` |
| Terms | `https://gotaxationhub.com/terms` |
| Support | `https://gotaxationhub.com/support` |
| Patch notes | `https://gotaxationhub.com/patch-notes` |
| Stripe webhook | `https://gotaxationhub.com/api/haulage/billing/webhook` |

Use **HTTPS**. Render issues a certificate after DNS verifies. Setup
steps live in [`custom-domain-taxationhub.md`](custom-domain-taxationhub.md).

Do **not** attach this domain to Go Taxation Suite (`go-taxation-suite`).
Accounts stay on the GoTaxation Hub disk `haulage-data`. Suite stays on
`https://gotaxationsuite.com/` — see [`custom-domain.md`](custom-domain.md).

Contact address: `support@gotaxationhub.com`.

## Patch notes

`https://gotaxationhub.com/patch-notes` is not served. The public
GoTaxation Hub changelog is `/patch-notes` on localhost and other
non-Suite hosts. Future GoTaxation Hub changes: bump `HAULAGE_PR_NUMBER`
in `lib/version.js`, then append one entry in `lib/patch-notes.js` for
that same PR number.

## Legacy hostname

Host routing still accepts the previous Hub hostname so already-installed
apps keep opening `/haulage/`. That check is silent: public pages,
canonicals, and support copy use `gotaxationhub.com` and
`support@gotaxationhub.com` only. Keep the store bundle id
`com.gotaxation.godriverhub`; Play and the App Store require the existing
package / bundle id.

## Environment

On **`haulage-finance`**:

| Variable | Value |
|----------|--------|
| `APP_BASE_URL` | `https://gotaxationhub.com` |
| `DRIVERHUB_PUBLIC_URL` | `https://gotaxationhub.com` (set on the Suite service so `/haulage` leaves that host) |

Stripe webhook: `https://gotaxationhub.com/api/haulage/billing/webhook`
(**POST only**). Use the GoTaxation Hub Price ids (`STRIPE_PRICE_ID` /
`STRIPE_PRICE_ID_YEARLY`), not the Suite ids.
