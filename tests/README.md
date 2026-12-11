# Test folders

One folder per area of the B2B agent portal. Each folder is a Playwright "project",
so `npm run test:<area>` runs it (see `playwright.config.ts` and `package.json`).

| Folder | What it covers | Saves? | Run |
|---|---|---|---|
| `setup/` | Signs the QA agent in once and saves `playwright/.auth/b2b.json` | no | runs automatically before the others |
| `login/` | Login page and sign-in checks | no | `npm run test:login` |
| `pages/` | Every module opens with its content; reports, users, time zone | read-only | `npm run test:pages` |
| `search/` | One search per product; hotel prices, child age bands and contract priority vs the ERP contract; the agent markup -> Sell price; promotions (early booking, min nights, combinable, stay-pay) vs the ERP promotions | read-only, except `markup.spec.ts`: sets the agent's markup for the run and always puts it back | `npm run test:search` |
| `forms/` | Form validation, every save blocked | read-only | `npm run test:forms` |
| `booking/` | Search -> book on credit -> booking and money -> amend / cancel, penalties checked against the ERP; amendments that move money (G8); credit limit edges (G7, lowers the agent's ERP credit limit for the run and puts it back); last room and double click (G10, 2-3 suite bookings cancelled free); price change between checkout and payment (G11, switches promotion 43 off for a minute and back on, no booking) | **real bookings** | `npm run test:booking` |
| `_helpers/` | Shared code, not tests: `fixtures.ts`, `helpers.ts` (search, checkout, cancel), `erp-api.ts` (ERP cross-checks) | - | - |

All read-only areas at once: `npm run test:readonly`

## Moved on 10 Dec 2026

File names did not change, only folders. Older Jira tickets and probe comments still give the old path:
`tests/auth.setup.ts` is now `tests/setup/auth.setup.ts`, and `tests/fixtures.ts`, `tests/helpers.ts`, `tests/erp-api.ts` are now in `tests/_helpers/`.
