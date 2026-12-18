# Initial provider integration register

[candidates.csv](candidates.csv) ranks 120 distinct candidates across 11 categories. The first ten are the private pilot, the next 90 form the working stable target, and 20 are substitutes. Reviewed page leads on 14 December 2026. There are 101 pages with readable content, 11 with limited content and 8 unconfirmed. These are discovery observations from public web results. A returned page does not establish a usable API, current reachability, rights or uptime. **The maintainer has accepted 101 coded providers for hardware beta testing in #120. Their JSON files are included in the runtime catalog. Stable qualification remains separate.**

See the [December 17 polling plan](polling-plan.md) for current endpoint discovery, proposed methods, blocked sources and reproducible checks.

See [adding and testing a provider](adding-providers.md) for the JSON template, file validation command and live build checks.

See the [initial 100-provider verification](verified-providers.md) and its dated configurations. Fastly subsequently passed after future-dated feed items were correctly deferred. See the [101-provider frozen inventory and remaining stable reviews](release-catalog.md).

See [provider monitoring](ui.md) for browsing, monitoring switches, scope editing and status labels.

## First ten in priority order

The [dated pilot review](pilot-review.md) records the observed endpoints, use decisions, proposed rates, retention limits and substitute leads.

|Candidate and official evidence|What to prove|
|---|---|
|[GitHub](https://www.githubstatus.com/api)|Statuspage summary, component grouping, repeating incident updates and resolution|
|[Cloudflare](https://www.cloudflarestatus.com/api)|Compatible v2 API, large component set, scheduled work, identifiable client and no HTML polling|
|[DigitalOcean](https://status.digitalocean.com/api)|Regional selection, overlapping impacts and maintenance|
|[Jira](https://jira-software.status.atlassian.com/api)|Scope boundaries across products from the same vendor|
|[Twilio](https://status.twilio.com/api)|High component cardinality and shared infrastructure. Check whether SendGrid belongs here.|
|[Discord](https://discordstatus.com/api)|Communications outage and component-only change|
|[npm](https://status.npmjs.org/api)|Registry and website components, independent provider identity|
|[Stripe](https://support.stripe.com/questions/subscribing-to-stripe-status-updates?locale=en-GB)|Reconfirm documented Atom URL, feed identity and update lifecycle. Older subscription instructions require fresh validation.|
|[Google Cloud](https://status.cloud.google.com/incidents.schema.json)|Cloud JSON, historical updates, multi-region impact, event-only semantics|
|[Instatus](https://instatus.com/help/api/public-data)|Public summary version, coarse status indicators and unknown scope|

Batch P1 covers rows 1–5 and P2 rows 6–10. B01–B18 are five-row stable batches. B19–B22 are reserves. Prioritize at least one approved ISP and payment processor, cloud, SaaS and development services. Do not pad the count with brands pointing to the same underlying source. [SendGrid](https://status.sendgrid.com/) resolved to Twilio and [Braintree](https://status.braintreepayments.com/) to PayPal in screening. Reassess separability only with independent evidence.

## Terms and operations decision log

|Surface|Research finding and release action|
|---|---|
|Cloudflare|[Automated access instructions](https://www.cloudflarestatus.com/api) expressly direct polling to the API and ask for identifying contact details. Include the project contact URL. Separately confirm storage and reuse.|
|GitHub and hosted Statuspage pages|[GitHub API terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service) address excessive usage. Check applicability to the status host and each publisher's specific terms. Public API examples are evidence of format only. Do not infer a universal rate or license from the platform.|
|AWS|[AWS site license](https://aws.amazon.com/terms/) restricts reuse and extraction. [Health documentation](https://docs.aws.amazon.com/health/latest/ug/aws-health-dashboard-status.html) warns that RSS can change and omit information. Hold until feed-specific authorization and coverage are clear. Keep adapter tests synthetic.|
|Azure and Google|[Azure's RSS description](https://learn.microsoft.com/en-us/azure/service-health/azure-status-overview) supports subscription to broad events. [Google's public dashboard](https://status.cloud.google.com/) and schema support discovery. Verify applicable publisher terms and permissions separately. No customer account coverage.|
|Better Stack, Instatus and Stripe|[Better Stack JSON](https://betterstack.com/docs/uptime/status-pages/subscribing-to-status-updates/subscribing-to-api/), [Instatus public data](https://instatus.com/help/api/public-data) and Stripe's feed instructions describe access. Confirm each operator's retention, alert forwarding and attribution restrictions before use.|
|Remaining candidates|Discovery only. Do not substitute HTML crawling for uncertain automated access. Reject account-bound, address-only, paywalled or prohibited sources. Confirm ISP scope and do not collect customer addresses.|

## Acceptance record per provider

1. Record publisher, canonical status URL, exact public machine endpoint and version, alternative endpoints, redirects, ownership and contact. Require human verification of newly introduced domains.
2. Link relevant terms and feed documentation with review date and reviewer. Record automated access, any usage restrictions affecting downstream self-hosters including businesses, quotas, allowed storage duration, alert forwarding, attribution, excerpts, fixture and redistribution rights separately. Escalate ambiguity to publisher or counsel. Exclude unresolved entries from builds. Facts-only output is a minimization choice and does not grant rights.
3. Record minimum cadence and request budget including supplementary endpoints. Default proposal 300 seconds only when permitted. Confirm response size, caching, identifiers, scope, incident versus service coverage, language/timezone, stale thresholds and source limitations.
4. Add synthetic fixtures for each supported transition, invalid payload, replay and unknown states. Run sanctioned low-rate smoke checks independently from pull-request CI. Keep a dated observation log with no customer content. Require 24 hours of permitted checks or equivalent recorded evidence for slow feeds and a passing conformance suite.
5. Update register with reviewer, accepted revision and next review date. Include only approved metadata, not vendor incident text, logos or raw snapshots, in website export. Recheck changes and review quarterly. On rights changes suspend, document migration and release a removal. Offline installations need an operator update.
6. Replace rejected rows with reserve entries of comparable utility, keeping IDs stable. If fewer than 100 qualify, research additional candidates and move the release date. Support 101–250 by repeating the same five-provider issue template. Track new pipeline intake separately from supported count.

See the [B01–B03 discovery review](stable-review.md) for individual feed leads and outstanding decisions.

See the [B04–B07 qualification notes](b04-b07.md) for 20 additional API guides, policy links, scope questions and the offline observation checker.

The [B08–B11 review](b08-b11.md) covers snapshot and event feeds, one blocked interface and a separate reserve.
