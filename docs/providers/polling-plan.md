# Provider polling plan, December 17, 2026

The [ranked register](candidates.csv) tracks every provider, exact feed lead, adapter, proposed spacing, hourly cap, scope question and decision. Rows 1–10 cover the pilot, 11–100 the rest of the target, and 101–120 potential replacements. Filter by ID or batch. All 120 remain outside the release catalog.

|Disposition|Count|Next step|
|---|---:|---|
|Draft with synthetic conformance tests|96|Check publisher terms, scope, identifier stability, coverage and allowed observation window|
|Machine URL with polling disabled|5|Four custom JSON mappings and one access review below|
|Manual discovery or restricted source|19|Follow the specific action in the register before selecting a URL|

The 96 drafts include 89 of the first 100 and seven reserves. Even if every draft qualifies, four more mappings are needed to reach 100. Prioritize the four custom JSON feeds for technical review, starting with Postmark in the primary list. Keep the remaining reserve slots available for sources that fail review.

## How to read each feed

Use identified HTTPS GETs without redirects. Limit both wire and decoded bodies to 2 MiB. Use conditional requests only after a valid baseline for the same mapping. Respect Retry-After, back off after failure and suspend denied sources. All proposed budgets include retries and are subject to stricter publisher limits. Treat data as stale after three proposed intervals. Do not infer recovery from a missing item or a quiet event feed.

|Draft adapters|Count|Evidence and proposed cadence|
|---|---:|---|
|Statuspage|58|Read v2 summary components, active incidents and scheduled work together. Preserve group boundaries. Every 300 seconds at most, 12/hour.|
|Atom and RSS|34|Read entry IDs or GUIDs and update times. Deduplicate changes. Do not infer current service health. Every 900 seconds at most, 4/hour.|
|Azure and Google Cloud|2|Use dedicated event parsers for Azure RSS and Google JSON. Preserve product and region scope where present. Every 900 seconds at most, 4/hour.|
|Better Stack and Instatus|2|Component snapshot and coarse page summary respectively. Follow the register for each host.|

The pilot has a [separate check record](pilot-review.md). Across the other candidates, 38 additional machine endpoints returned HTTP 200 to a single identified HEAD request on December 17. The register records media types. HEAD cannot establish payload compatibility. In particular, check the Atom dialect of [Andrews & Arnold](https://aastatus.net/atom.cgi) and separate [Zen faults](https://status.zen.co.uk/rss/broadband-faults-rss.ashx) from [maintenance](https://status.zen.co.uk/rss/broadband-maintenance-rss.ashx). Exclude comments from the [Sonic feed](https://sonicstatus.com/feed/).

## Unresolved mappings and access

* [Postmark](https://status.postmarkapp.com/api), [Oracle Cloud](https://ocistatus.oraclecloud.com/api/v2/components.json), [Heroku](https://status.heroku.com/api/v4/current-status) and [Zendesk](https://status.zendesk.com/api/incidents/active) returned JSON headers. Each needs a dedicated mapping with tests for scope, unknown values and explicit resolution. Do not parse a component list as a full status summary.
* [Fastly](https://www.fastlystatus.com/) returned 403 on the discovery page. Leave the RSS lead disabled pending confirmation.
* [Auth0](https://support.auth0.com/center/s/article/atom-rss-feed-for-status-page-which-tenant-domain-to-use-when-there-are-multiple-production-tenants-in-different-regions), [Okta](https://support.okta.com/help/s/article/monitor-okta-health-status-using-the-rss-feed), [Microsoft 365](https://learn.microsoft.com/en-us/graph/api/serviceannouncement-list-healthoverviews?view=graph-rest-1.0) and [Salesforce](https://api.status.salesforce.com/v1/docs/) need a scope or access decision. Never bundle tenant credentials or identify a customer as the global service.
* The remaining manual rows cover Railway, NuGet, UptimeRobot, Miro, Mailchimp, Intercom, Adyen, Square, ZeroTier, Aussie Broadband, PagerDuty, Algolia, AWS, Megaport and Checkout.com. Keep these disabled. For each, see the register for the specific missing interface, permission or scope. An HTML page is insufficient.

## Reproduce offline

Run from the repository root with dependencies installed.

```sh
python3 tests/providers/pilots.py --b12-b22
node --test apps/collector/test/pilots.test.mjs apps/collector/test/adapters.test.mjs
python3 tests/providers/test_observations.py
```

The draft generator includes a policy or documentation link for investigation. Applicability to distributed polling, retention and alert forwarding remains unconfirmed. Synthetic tests cover all draft mappings and reject disabled rows as observation evidence. Follow the [acceptance process](README.md) before enabling any scheduled traffic.
