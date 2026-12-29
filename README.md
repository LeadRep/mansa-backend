lets create step1LeadGen, this is the flow;
1. create an empty array to save leads to evaluate, another array to save evaluated leads, pageToFetch, TotalPage

2. fetch TempLeads whose owner_id is the userId and save them to leads to evaluate array, if there are no temp leads proceed to next step3, if there are leads proceed to step4 

3. fetch the user customerPref and set leadsGenerationStatus to ongoing, get the aiQueryParams from customerPref if there is no aiQueryParams generate it using aiPeopleSearchQuery function and save to customerPref, if there is aiQueryParams check if currentPage is less than totalPages, if yes then set pageToFetch to currentPage +1. but if currentPage is greater than or equal to then remove the very of these items you find on this list from the aiQueryParams object; include_similar_titles, person_seniorities, contact_email_status, organization_locations, organization_num_employees_ranges, revenue_range[min], revenue_range[max],  

3. call apolloPeopleSearch using the aiQueryParams
4. 
3. Check if there leads in TempLeads table for the user, if yes then check if they are up to totalLeads and if they already exist in Leads table for the user(if you get up to totalLeads skip step 4 else continue to step4), if the user don't have leads on step4 proceed to step 4
4.  take the totalLeads required and check if they exist in Leads for the particular user, if they do delete them from TempLeads table and and continue finding till you get totalLeads required if after going through you don't get the total number you need call the next page on appollo, if there is no next page proceed to step 5
5. 

## Ops Runbook: Apollo ACI Lead Refresh (runId-based)

Use this runbook to execute one refresh cycle with a fixed `runId` so every stage (enqueue, fetch, apply) is traceable.

### Prerequisites
- Backend env is configured (especially `APOLLO_API_KEY`).
- Build artifacts exist in `dist/`.
- DB migrations are up to date.

### Copy-paste commands

```bash
cd /Users/eblohoue/IdeaProjects/leadRep/mansa-backend

# 1) Build + migrate
npm run build
npm run migrate

# 2) Choose a runId (example format)
RUN_ID="11111111-2222-3333-4444-555555555555"

# 3) Enqueue jobs (stale selection mode)
npm run apollo:refresh:enqueue -- --runId="$RUN_ID" --requestedBy="ops" --staleDays=30 --limit=500

# 4) Fetch snapshots from Apollo (repeat until nothing left to process)
npm run apollo:refresh:fetch -- --runId="$RUN_ID" --limit=200 --batchSize=10 --maxAttempts=3

# 5) Dry-run apply to preview updates
npm run apollo:refresh:apply:dry -- --runId="$RUN_ID" --limit=500

# 6) Apply updates to aci_leads
npm run apollo:refresh:apply -- --runId="$RUN_ID" --limit=500
```

### Explicit external_id mode (optional)

```bash
cd /Users/eblohoue/IdeaProjects/leadRep/mansa-backend
RUN_ID="11111111-2222-3333-4444-555555555555"
npm run apollo:refresh:enqueue -- --runId="$RUN_ID" --requestedBy="ops" --externalIds="5e708e8ec62c610001efeb5e"
```

### Enqueue every ACI lead

Use this when you want to backfill the entire `aci_leads` table. It pages through all rows with a non-null `external_id`, so it works for large tables without building a giant CSV argument.

```bash
cd /Users/eblohoue/IdeaProjects/leadRep/mansa-backend
RUN_ID="11111111-2222-3333-4444-555555555555"
npm run apollo:refresh:enqueue -- --runId="$RUN_ID" --requestedBy="ops" --all=true --limit=5000
```

### Notes
- `fetch` is idempotent for the same `(runId, external_id)` and uses retry rules for transient Apollo failures.
- `apply` uses payload hash short-circuiting: unchanged payloads skip field-level updates.
- Run `fetch` again for the same `runId` if some jobs were marked retryable and are waiting on `next_retry_at`.

## FullEnrich lead visibility

Leads without FullEnrich jobs retain their existing contacts and are excluded
from **Enrich all**. Leads with FullEnrich jobs remain masked until revealed.

The FullEnrich default rollout migration enables it for existing organizations
and changes the database default for new organizations. Lead generation uses
FullEnrich only; disabling the module does not fall back to Apollo. Rolling back
the migration restores the old default but does not disable existing
organizations. Deploy the migration before the application, and configure
`FULLENRICH_API_KEY` and `FULLENRICH_WEBHOOK_URL` before enabling generation.
Apply the company-identity and contact-search job migrations as well. The
webhook must receive the original request body and a valid FullEnrich signature.

Lead generation, including after invitation acceptance, searches FullEnrich
automatically, but new contact enrichment
starts only after the user confirms the request. Customers are not shown credits
in that dialog, and `sendResponse` removes the provider name outside `/v1/admin`. On the Leads page, users
request the email, mobile or both for one, several or all leads. Each result is
shown as soon as FullEnrich reports it, and a value already found or being
searched is not requested again. Set `FULLENRICH_DISABLE_PHONE_ENRICHMENT=true`
to offer email only. Admin > Enrichment jobs shows each job with the delay to the
first and last FullEnrich notification; run the
`20261225000000_add_webhook_timing_to_enrichment_jobs` migration before deploying.
Company People requests work email only. FullEnrich does not
establish whether a mobile number is used for work. Admin search can optionally enrich emails and
mobile numbers after confirmation; exported mobiles are labeled unverified for
work use. Standard search pricing is up to 0.25 credit per returned person or
company; standard enrichment pricing is up to 1 credit per work email and 10 per
mobile. Custom plans may differ.

Apply the FullEnrich search-state migration before deploying pagination changes.
Refreshes continue from the saved cursor for the same ICP and buyer persona.
Changing either starts a new search cycle, where older leads can appear again.
Existing profiles start at the first page when this migration is deployed;
FullEnrich cursors from earlier searches were not stored.

Typed company searches use FullEnrich; browsing without a search uses saved
companies. Location and revenue matching can differ from Apollo, and revenue
filters use overlapping FullEnrich brackets. Company People searches use
FullEnrich profiles rather than previously cached Apollo contacts. FullEnrich
company IDs are stored separately and may produce a second saved company for
an existing Apollo record; no automatic cross-provider merge is performed.

Contact-search jobs are user-owned and recoverable in the same browser tab.
Ambiguous start failures must be checked in the FullEnrich dashboard before
retrying; the UI blocks another request until the user acknowledges that check.

The admin utility `/generate-leads/:page/:endPage` and Apollo ACI refresh and
ETF export scripts still depend on Apollo; they have not been migrated.

## FullEnrich search filters

FullEnrich-enabled users can optionally select company types in ICP and
functions and subfunctions in Buyer Persona under Lead Settings. Existing
profiles remain unrestricted until selections are made. Values within a filter
are alternatives; different filters are combined. Users can select multiple
whole functions or select subfunctions within one function. A partial selection
searches by subfunction; whole selections search by function. Previously saved
function and subfunction filters retain their original combined behavior until
the user changes them. These affect people searches, not the fields requested
during contact enrichment.

FullEnrich-enabled users can request AI filter suggestions from their current
profile in Lead Settings. Suggestions remain a draft until applied and saved;
uncertain fields are left unrestricted. Signup's profile generation is unchanged.

The supported values are a snapshot of FullEnrich's
[accepted filter values](https://docs.fullenrich.com/api/v2/general/enums).
Update `src/utils/fullenrichFilterValues.ts` and
`src/utils/fullenrichIndustries.ts` when the provider's lists change.

## Moments (job moves)

Moments finds people matching a user's ICP and buyer persona who changed job in
the last 90 days, and lists them on the Moments page with old and new role,
start date and source. It reads the profile only and never changes leads,
search state or refresh allowances.

Each move has an AI-drafted message to edit, approve or skip. **Approving sends
nothing**: it saves the text and adds the person to the pipeline, and the user
sends the message from their own mailbox. The five newest moves are drafted
after each weekly scan, and others when opened. Drafts describe what the user
sells only if they filled in "What do you offer?" on the Moments page.

Users can list firms to **watch** (up to 100) and firms **never to show** (up to
200), by web domain. Watched firms are searched first, using the buyer persona
but not the ICP, and appear first. Hidden firms are excluded from the search, so
they cost no credits, and their moves leave the review list and the email.

Users choose how recent a move must be (30, 60 or 90 days) and whether to see new
firms, new roles or both. The period limits the search; the type only filters
what is shown, because FullEnrich cannot search by it.

Users with new moves get an email on Mondays at 08:00 Berlin time. They can turn
it off on the Moments page. It needs `APP_DOMAIN` for the link.

It is **off by default per organization**. An admin turns it on under Admin >
Users > user details. While off, the menu item is hidden, the API returns 403
and no scans run. Run the `20261224120000_create_moments`,
`20261224180000_add_moment_actions`,
`20261224200000_add_offer_to_moment_settings`,
`20261224210000_create_moment_firms`,
`20261224220000_add_trigger_to_moment_settings` and
`20261224230000_add_details_to_moment_runs` migrations before deploying this code.

Scans run on Mondays at 05:00 Berlin time, for up to 50 new people per user.
Only users seen in the last 14 days and not blocked are scanned, most recently
active first. The manual command below skips this activity check.
`MOMENTS_MONTHLY_CREDIT_CAP` limits FullEnrich credits per organization per
calendar month (UTC). The default is 25; 0 stops all scans.

Admin > Moments jobs lists every scan with its result and credits, and can start
one for a customer. Like the command below, it uses real credits within the cap
and skips the activity check:

```bash
npm run moments:scan -- --userId=<uuid> --maxPeople=50
```

FullEnrich updates its database monthly, so recent moves can appear late.

### Fund news

The Fund news tab lists fund launches, fund closes, mandates and senior
appointments from the websites of watched firms, for 60 days. Every item keeps
the page's own headline, a date and a link; an item whose headline or date is not
on the page is dropped. Items are not summarised, so amounts are the firm's own.

Pages are read on Mondays at 03:00 Berlin time, and soon after a firm is added
(the first 20 of a list). A firm is read at most once in six days, whoever
watches it, and the AI runs only if its page changed. This uses no FullEnrich
credits. The reader follows `robots.txt`, refuses private network addresses and
does not work around sites that block robots; those show "News not available".
`FUND_NEWS_USER_AGENT` optionally sets the name it gives to websites, such as a
bot name and contact page.

"Find who to contact" searches that firm for up to three people matching the
buyer persona (0.75 credits at most, within `MOMENTS_MONTHLY_CREDIT_CAP`) and puts
them in the review list. It runs only when clicked, and once per item and user.

Admin > News jobs lists every check with its page, result, duration and error, and
can check a watched firm again without waiting for Monday. Searches from "Find who
to contact" are listed under Moments jobs, because they use credits.

Run the `20261226100000_create_firm_news` and
`20261226110000_create_firm_news_runs` migrations before deploying this code.

## Known gaps

The AI `get_lead_by_id` and `list_leads` tools in
[agentTools.ts](src/utils/services/ai/agentTools.ts) return raw contact values
without checking reveal grants. Apply the same reveal policy to AI reads.

## Emailed sign-in links

Onboarding emails link to `/user-sequence#<token>`. Tokens are single-use,
expire after 48 hours, are stored only as hashes, and do not work for admin
accounts. Run the `LoginLinkTokens` migration and deploy the backend and
frontend together. Links in emails sent before this change no longer sign
users in; they lead to the normal sign-in page.

## Plans and Stripe

The plan belongs to the organization. `POST /v1/stripe/webhook` keeps it in line
with Stripe. Add that address as a webhook endpoint in Stripe, put its signing
secret in `STRIPE_WEBHOOK_SECRET`, and send these events:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `customer.subscription.updated`
- `customer.subscription.deleted`

Buying another plan cancels the previous subscription once the new one is paid.
Unused time is credited to the next invoice.

A late payment keeps the plan while Stripe retries. When the subscription is
cancelled or stays unpaid, the plan becomes `free`. A plan set in the admin page
is not linked to Stripe, so an admin also has to end it. The nightly refresh
checks Stripe too, in case an event was missed.

The first version with the webhook needs one migration before it starts and one
after, because older versions can't load users without the removed columns:

```bash
npm run build && npm run migrate -- --to 20261229100000_link_organizations_to_stripe.js
# restart the backend, then:
npm run migrate
```

## Investment firm directory

`InvestmentFirms` lists investment companies worldwide, separately from
`Companies`. It is built from public registers: ESMA (EU/EEA), AMF, FINMA,
Companies House, SEC and US states, CVM (Brazil), FSA (Japan), ASIC (Australia),
Wikidata and `exports/scr/organizationsFile.csv`. It stores firms, not people,
and uses no FullEnrich credits.

`InvestmentFirmSources` holds what each register says, `InvestmentFirms` the
combined result. Do not edit `InvestmentFirms` by hand: the next update would
overwrite it. A firm that leaves all its registers becomes `inactive` and is
never deleted. `regulated` is false when the firm is only known from an activity
code or Wikidata.

```bash
npm run build && npm run migrate
npm run firms:sync -- --all                 # first import
npm run firms:sync -- --status              # last update of each register
npm run firms:sync -- --source=ch_finma     # one register
npm run firms:sync -- --source=au_asic --file=afs_lic.tsv
npm run firms:sync -- --custom=sg_mas --file=firms.csv --regulated
```

A `--custom` file is a complete list: firms missing from the next file with the
same name are marked as ended. Its columns are `name` and `country`, and
optionally `id`, `city`, `address`, `website`, `lei` and `types` (`a|b`, see
`FIRM_TYPES`). Use it for registers without open data, such as India, Singapore,
Hong Kong and Canada.

The API starts an update every Sunday at 02:00 (Berlin) in a separate,
low-priority process limited to 512 MB. Large files are read on the first Sunday
of the month only. Set `FIRM_DIRECTORY_SYNC=off` to turn it off and run
`npm run firms:sync -- --due` from another machine instead. If a register is
down, changes format or loses more than 30% of its firms, nothing is written for
it and the error shows in `--status`. Check it, then add `--force` if the drop
is real.

The app lists these firms on its "Investment firms" page (beta), through
`GET /v1/investment-firms?search=&type=&country=&page=`. The page is off by
default. An admin turns it on for an organization, and so for all its users, on
the user's admin page (`Organizations.investment_firm`).

The directory tests that need a database run with `FIRM_DIRECTORY_DB_TESTS=1`
on a local database whose name ends in `_test`.
The member and invitation tests do the same with `ORGANIZATION_DB_TESTS=1`.
