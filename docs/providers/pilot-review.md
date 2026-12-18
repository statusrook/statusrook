# Pilot source review

Reviewed on December 15, 2026. All ten exact endpoints returned HTTP 200 to a single identification-bearing HEAD request with the expected media type and no redirect. This establishes reachability and response headers. Body conformance and recurring access are separate review steps.

The cadence figures are proposed **minimum spacing and maximum requests per hour per host**, including retries and any related requests from the same installation. They are project limits. No numeric rate allowance for these exact feeds was verified in the linked sources. Where a publisher approves use, apply stricter published limits, conditional requests when supported and Retry-After. Operators must honour publisher limits across their own fleet.

Every source is held from the shipped catalog. Retain no response body, statement, logo, or vendor-authored title or description from this review. Before enabling a source, verify whether facts may be stored locally for 30 days and sent as generated facts with an official incident link. That is a proposed upper bound for pilot records. No publisher grants are inferred from it.

|Candidate and exact endpoint|Use terms and decision|Proposed spacing and cap|Retention and reuse decision|Substitute lead|
|---|---|---|---|---|
|GitHub · [v2 summary](https://www.githubstatus.com/api/v2/summary.json)|[GitHub Status API](https://www.githubstatus.com/api) publishes a machine endpoint. [GitHub API terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#h-api-terms) address excessive usage. Hold for status-host applicability to distributed pollers.|300 s, 12/h|Facts-only local history and external alerts need confirmation.|[GitLab.com](https://status.gitlab.com/)|
|Cloudflare · [v2 summary](https://www.cloudflarestatus.com/api/v2/summary.json)|[Status API](https://www.cloudflarestatus.com/api) expressly directs polling to the API with an identifiable contact, and [website terms](https://www.cloudflare.com/policies/terms/) prohibit bypassing limits. Eligible for bounded API validation with identification. Hold bundled use pending retention and alert-forwarding review.|300 s, 12/h|Probe headers only. Confirm retained component transitions and generated alerts before adoption.|[Fastly](https://www.fastlystatus.com/)|
|DigitalOcean · [v2 summary](https://status.digitalocean.com/api/v2/summary.json)|[Status API](https://status.digitalocean.com/api) documents machine access. [DigitalOcean AUP](https://www.digitalocean.com/legal/acceptable-use-policy) addresses excessive use of shared systems. Hold for status-specific authorization and cadence.|300 s, 12/h|Confirm scoped regional facts and delivery rights.|[Render](https://status.render.com/)|
|Jira Software · [v2 summary](https://jira-software.status.atlassian.com/api/v2/summary.json)|[Jira Status API](https://jira-software.status.atlassian.com/api) and [Statuspage public API guidance](https://support.atlassian.com/statuspage/docs/what-are-the-different-apis-under-statuspage/) describe the format. Hold for Jira publisher use terms and exact product scope. Management API limits do not establish a public status-feed quota.|300 s, 12/h|Confirm locally retained Jira facts and alerts. Keep other Atlassian products outside this source.|[Google Workspace](https://www.google.com/appsstatus/dashboard/)|
|Twilio · [v2 summary](https://status.twilio.com/api/v2/summary.json)|[Twilio Status API](https://status.twilio.com/api) documents the endpoint. [Twilio terms](https://www.twilio.com/en-us/legal/tos) describe customer use. Hold for feed-specific automated use and distributed reader scope.|300 s, 12/h|Confirm component facts and alerts. Treat SendGrid as shared until an independent source is verified.|[Postmark](https://status.postmarkapp.com/)|
|Discord · [v2 summary](https://discordstatus.com/api/v2/summary.json)|[Discord Status API](https://discordstatus.com/api) documents the endpoint. [Discord terms](https://discord.com/terms) restrict scraping without consent. Hold until permitted API polling and the distinction from scraping are confirmed for this use.|300 s, 12/h|Confirm component transitions and generated alerts. Exclude user content.|[Slack](https://slack-status.com/)|
|npm · [v2 summary](https://status.npmjs.org/api/v2/summary.json)|[npm Status API](https://status.npmjs.org/api) documents a feed separate from package registry access. [npm terms and licenses](https://docs.npmjs.com/policies/terms/) describe service terms. Hold for status-host scope and cadence.|300 s, 12/h|Confirm registry and website status facts. Package metadata is outside this source.|[Vercel](https://www.vercel-status.com/)|
|Stripe · [Atom history](https://www.stripestatus.com/history.atom)|[Stripe support](https://support.stripe.com/questions/subscribing-to-stripe-status-updates) explicitly publishes this Atom URL for feed readers. [Stripe's services agreement](https://stripe.com/legal/ssa) is a separate customer agreement. Hold distribution pending scope, retention and alert reuse. Treat this feed as event evidence.|900 s, 4/h|Confirm incident IDs, times and generated alert text. Disappearance cannot resolve an incident.|[Plaid](https://status.plaid.com/)|
|Google Cloud · [incident JSON](https://status.cloud.google.com/incidents.json)|[Public dashboard](https://status.cloud.google.com/) links JSON History and its [schema](https://status.cloud.google.com/incidents.schema.json). [Google Cloud terms](https://cloud.google.com/terms) describe customer services. Hold for public-feed use terms and forecast data volume. This source is distinct from project-specific Personalized Service Health.|900 s, 4/h|Confirm local history and alert reuse for event time and product or region. Treat absence as missing evidence.|[Azure Status](https://azure.status.microsoft/en-us/status)|
|Instatus · [public summary](https://instat.us/summary.json)|[Instatus public-data guide](https://instatus.com/help/api/public-data) documents the exact example. Hold for permission to poll and forward summaries of Instatus's own service. Its docs describe a format for other customers' pages as well.|300 s, 12/h|Confirm local coarse state and alerts. A generic issue indicator cannot establish major impact.|[Better Stack](https://status.betterstack.com/)|

Substitutes are leads and require independent review. Verify permission, volume, retention, attribution, forwarding and source independence before use. Open-provider definitions require synthetic conformance, the documented low-rate check period and a human acceptance record. See the [candidate register](candidates.csv) and [review policy](README.md).

## Reproduce the header check

Run once from the repository root. It reads the ten pilot endpoint URLs from the candidate register and prints only status, media type and redirect. Never run scheduled polling against held entries.

```sh
python3 - <<'PY'
import csv
import subprocess

with open("docs/providers/candidates.csv", newline="") as register:
    for row in csv.DictReader(register):
        if row["Target"] != "Pilot":
            continue
        print(row["ID"], flush=True)
        subprocess.run([
            "curl", "--silent", "--show-error", "--head", "--max-time", "15",
            "--user-agent", "StatusRook catalog review (+https://github.com/statusrook/statusrook)",
            "--output", "/dev/null", "--write-out", "%{http_code} %{content_type} %{redirect_url}\n",
            row["Feed URL"],
        ], check=True)
PY
```

## Offline validation for #33 and #34

Run `python3 tests/providers/pilots.py` to inspect the ten review drafts derived from the register. Run `pnpm --filter @statusrook/collector test` to validate the draft schema, endpoint uniqueness, parser behavior and agreement between the register and shipped catalog. The two five-entry batches exercise seven Statuspage summaries, Stripe Atom, Google Cloud JSON and Instatus. Synthetic checks exercise replay, malformed input, available scope IDs and explicit resolution or feed disappearance. These commands make no publisher requests.

Both batches remain on hold with zero accepted sources. Each needs a named reviewer, confirmed terms for automated use, storage and alert forwarding, an approved request budget, and a dated log of 24 hours of permitted observations or equivalent recorded evidence for slow feeds. Follow the [acceptance record](README.md#acceptance-record-per-provider) before changing the register or shipping definitions. The draft rates are proposals only.

## Parser checks on December 17, 2026

The first manual pass at 10:24 UTC yielded nine valid responses. GitHub, Cloudflare, DigitalOcean, Jira Software, Twilio, Discord and npm passed the production Statuspage parser. Stripe passed Atom and Google Cloud passed the incident JSON parser. [Instatus](https://instat.us/summary.json) returned a compact operational page without the two arrays shown in the [public example](https://instatus.com/help/api/public-data). The initial parser rejected it. The revised parser accepts the page-only UP shape as a global signal. It does not close missing incidents. Partial arrays, unknown versions and incomplete failure states still fail validation. The Instatus recheck at 10:29:46 UTC passed, 305 seconds after the initial request. All ten sources now have a valid single-response check.

Run `node tests/providers/check-pilot.mjs` offline to verify and list the ten pinned provider and endpoint pairs. For authorized manual validation, append `--once github` to check a single provider or `--once all` for the entire pilot. The command refuses live requests in CI and never schedules or retries. Respect the per-host minimum interval between invocations and any longer Retry-After. Use a separate log per provider when validating observation windows.

Only the provider ID, endpoint hash, UTC time and validation result go to standard output. The checker uses the collector's request limits and parsers. A successful response establishes compatibility for that payload alone. It cannot establish incident lifecycle coverage, availability over time, permissions or release readiness.
