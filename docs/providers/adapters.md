# Provider adapter specification

The collector uses the definitions described here at runtime.

One definition per immutable lowercase slug in `providers/<category>/<id>.json`. One trusted implementation per adapter family. CI and collector startup both validate. JSON is preferred for bundled definitions. YAML remains supported for compatibility. Contributors choose data, never code. [Candidate register](candidates.csv) tracks research separately from the shipped catalog.

## Definition contract

Illustrative data only. The hostname is reserved for examples. No live feed is authorized by this example.

```yaml
schemaVersion: 1
id: example-cloud
name: Example Cloud
category: cloud
homepage: https://status.example.org/
aliases: [Example]
sources:
  - key: public
    adapter: statuspage
    endpoint: https://status.example.org/api/v2/summary.json
    coverage: snapshot
    capabilities: [components, incidents, maintenance]
    intervalSeconds: 300
    minimumSeconds: 300
    staleAfterSeconds: 900
    requestsPerHour: 12
review:
  termsUrl: https://example.org/terms
  reviewedOn: "2026-12-14"
  evidence: "Example only"
  textPolicy: facts-only
```

- Root properties above required except aliases. ID matches `^[a-z][a-z0-9-]{1,62}$` and filename. Check case-folded uniqueness across stock, retired, successor and custom namespaces. Category is an approved directory slug. Name and aliases 1–100 characters, at most 20 aliases. One to eight distinct source keys per definition. No duplicate canonical endpoint across independent providers unless explicitly sharing one fetch. Prefer one composite provider over branded duplicates.
- Source fields above required. Coverage snapshot or events. Capabilities subset of components, regions, incidents, maintenance, impact. Optional adapter-specific mapping, timezone for documented naive timestamps, allowed link hosts and provider-specific quiet periods. Require an upstream reference for each restriction. Integer seconds 60–86400, interval ≥ minimum, stale ≥ 2 × interval, cap 1–3600 requests/hour. Review date, source terms, scope, evidence and content policy required. CI requires separate human approval. YAML cannot grant itself permission.
- Parse YAML 1.2 core, one document ≤32 KiB and depth ≤12. Reject duplicate keys, anchors, aliases, merges, tags, non-string keys, prototype keys, invalid UTF-8 and unexpected fields. Use trusted JSON Schema 2020-12 with strict Ajv, no coercion/default mutation, no remote references. Check semantic relationships and URLs after schema. Compile once. No expressions, JSONPath scripts, user regex, template evaluation, cookies, executable plugins or arbitrary headers.
- Custom definitions disabled by default. Local filesystem administrator mounts a read-only directory and supplies an independent exact public host allowlist. Require `local-` prefix, same caps, immutable paths, no secrets and no overrides of bundled IDs. Quarantine bad local entries individually. Reject a bad bundled catalog as a build error. UI may show diagnostics only.

## Adapter interface

Given a validated source, current UTC time, cache validators and cancellation signal, the common transport returns validated status code, validators and a bounded byte stream. Pure parser receives that data and returns coverage, source timestamp if reliable, affected scopes, impact observations, incident updates, maintenance windows, next cursor if supported and typed warnings. Transport owns all requests including pagination. Hard cap three pages per cycle within host and source budgets. Do not commit partial snapshots. No parser may open a socket or access the database.

|Key|Input and mapping|Special acceptance case|
|---|---|---|
|statuspage|[Public summary](https://www.githubstatus.com/api) with component IDs, incidents and scheduled maintenance. Use documented history endpoints only if needed.|Map partial_outage to partial, major_outage to major and under_maintenance to a maintenance flag. Missing resolved incident stays open until confirmed.|
|rss, atom|GUID or Atom id, canonical link, published and updated times, sanitized plain text. Reject DTDs and entities. Use documented state fields only.|Repeated GUID with revised content, reordered feed, timezone offsets, no resolution from disappearance.|
|json|Allowlisted RFC 6901 pointer paths relative to each item, scalar type checks and literal value maps. No dynamic URLs.|Unknown enum yields unknown plus warning. Missing required collection invalidates snapshot.|
|instatus|Pin one [public format](https://instatus.com/help/api/public-data) per source. Model summary and [v3](https://developer.instatus.com/public-api) separately.|Collapsed “issues” indicators do not imply major outage. Verify version-specific fixtures.|
|better-stack|Use documented [public index.json](https://betterstack.com/docs/uptime/status-pages/subscribing-to-status-updates/subscribing-to-api/) or opted-in RSS.|Do not use account administration API. Missing dimensions remain unspecified.|
|aws|Read only explicitly permitted [public health feeds](https://docs.aws.amazon.com/health/latest/ug/aws-health-dashboard-status.html). Treat as event evidence. No AWS account.|RSS format may change and coverage may be incomplete. Detect drift. Hold release of this definition pending terms review.|
|azure|Use [Azure Status RSS](https://learn.microsoft.com/en-us/azure/service-health/azure-status-overview), broad impact only.|No inference about subscriptions, tenants or unreported regions.|
|gcp|Validate [incident JSON schema](https://status.cloud.google.com/incidents.schema.json), IDs, updates, affected products/locations and end fields.|Keep historic region scope when a later revision narrows impact.|
|custom-api|Maintainer-reviewed TypeScript for a unique documented public protocol when json cannot express the mapping. YAML selects a registered fixed parser.|No contributor-supplied code loaded from YAML. Include error and replay fixtures.|
|html|Last resort with explicit permission and documented absence of structured feeds. Fixed approved selectors and inert DOM only.|No browser, JS, external loads, login, challenge handling or fallback “healthy” on missing selector. Disable on drift.|

## Fetch and freshness

Use the shared [outbound policy](../security/README.md). Identify the collector with project name, version and public project URL, never an installation ID. Schedule enabled sources only. Effective base B is max of configured floor, upstream minimum, fastest requested supported interval and ceil(3600 / hourly limit). If no operator interval is specified use the provider default. Reserve a slot before every request, including failures and pagination. Use a persistent quota-group row for serialized accounting. Enforce a rolling hourly cap in addition to spacing, sharing by upstream quota group. Initial delay uniform 0–15 seconds after explicit enable, 0–B on restart for newly scheduled work. Preserve existing cooldowns on restart. Successful next attempt after B plus random 0–10% of B. One concurrent request per origin and eight total. Persist request times for the rolling window.

Use ETag and Last-Modified only for a committed good representation of the same URL and mapping hash. A valid 304 refreshes evidence only with that baseline. On invalid 304 retry unconditionally at next allowed slot. No redirects. Success requires valid status, body, expected schema and coverage. Truncated, stale-dated snapshots, challenge pages or impossible timestamps are failures. Cap inflated size at 2 MiB, item count 2,000 and total time 20 seconds. Exceptions require reviewed code and tests. [HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110)

On timeouts, 5xx and parse failures wait at least max(B, min(6 hours, B × 2^min(failures,10))) plus jitter. Respect longer Retry-After including HTTP-date, honor host-wide 429 and published quiet periods. For 401/403/404 quarantine after three failures, alert health and require operator recheck or release fix. Never override restrictions for manual refresh.

|Evidence|Display|Notification|
|---|---|---|
|First check pending|Pending, no impact asserted|None|
|No valid baseline after failed check or disabled source|Unavailable with reason, preserve any prior report|Health only|
|Validated within horizon H = max(staleAfterSeconds, 3 × B)|Fresh with separate impact, scope and maintenance flags|Confirmed transitions only|
|Last valid age ≥ H|Stale with last reported state and age|One health transition, never implicit impact or recovery|
|Valid data returns|Fresh, gaps remain unknown|Health restored and any newly confirmed material transition|

Fresh feed and unknown service status may coexist. Compute freshness on read even when the collector is dead. App evaluates heartbeat and source expiry every 15 seconds and creates unique health facts using a constrained insert function with execute permission restricted to the app. Suppress per-source floods during global collector failure. Scope a stale warning to each required input. Display partial coverage if any required source is missing. Do not infer all-clear from incomplete inputs.

## State reducer

1. Normalize to UTC, strip markup, control characters and tracking parameters, validate links against approved hosts, limit titles to 200 and text to 4,000 characters when permitted. Facts-only uses generated factual labels and original links. Preserve observed time separately.
2. Prefer external ID within a declared namespace. Otherwise use stable canonical incident URL or hash of provider, kind, immutable origin time and upstream scope key. Never key solely by title. If identity is ambiguous keep separate and flag for review. Do not merge across providers. Use the same canonical key for known alternate representations.
3. Revision identity is upstream update ID or source timestamp with canonical normalized content hash. Without either use a persisted increasing revision based on a change from the latest digest so A→B→A survives. Ignore exact replays. Append late updates to history without overwriting newer facts. Equal-time conflicting states require a deterministic source ranking or quarantine. An explicit newer reopen creates a new transition.
4. Impact order major > partial > degraded > operational. Unknown is a separate evidence flag. Latest explicit matching effect wins per source and scope. Take worst fresh applicable effect across sources with an incompleteness marker. Planned maintenance never masks real impact. Global applies to all, specific intersects selected dimensions, unspecified shows a warning and follows the monitor opt-in. Never manufacture a component/region cross product.
5. Upstream-confirmed updates close incidents. A comprehensive valid operational snapshot may close its own component impact interval without resolving a named open incident. Separate maintenance phase from clock-derived expected window. Open gaps at validity expiry and resume on next evidence. Material change keys combine entity, transition and revision. Commit deduplication, segments and events atomically. Seed the first snapshot without a historical alert flood and show any currently active issue immediately.

Testing requires synthetic good, unchanged, malformed, outage, recovery and scope fixtures for each applicable capability, plus family-level adversarial tests. See [catalog review](README.md) for acceptance evidence and legal review.

## Initial collector implementation

The [offline checks](../../apps/collector/README.md) cover the following formats. These fixtures establish parser behavior only. Separate publisher review and source qualification are required before polling.

- The Statuspage v2 summary needs the complete component, incident and scheduled maintenance arrays. Missing referenced components invalidate the summary. Component impact and maintenance flags are separate. [Observation segments](../architecture/database.md#monitor-evidence-and-health) preserve maintenance independently from impact and expiry gaps.
- RSS requires a GUID and dated publication with a time zone. Atom requires the Atom namespace, entry ID and updated time. The worker hashes identity and content changes. Generic feed items provide no reliable resolution signal. Removing an item leaves its history and state intact.
- The [Google Cloud incident format](https://status.cloud.google.com/incidents.schema.json) uses product and location identifiers. Location history stays on individual revisions. Only an explicit end closes an event. Current scopes keep products and regions separate.
- The [Instatus public summary](https://instatus.com/help/api/public-data) uses the unversioned summary shape with active incident and maintenance lists. Versioned envelopes require a separate parser. A coarse issue flag leaves severity unknown.

The collector namespaces incident keys by source and kind within a provider. It seeds the first valid response without sending historical transitions. Exact replay inserts no duplicate revision. A timestamp-only refresh emits no event. A late correction stays in history. A different payload at the same timestamp raises a conflict warning and preserves the accepted state. A newer explicit reopening creates a new opening event. The same PostgreSQL transaction commits the current scope links, revision, event, validators and hourly counters.

## Component snapshots

The `json` adapter requires a mapping like this source fragment. The [schema](../../providers/schema.json) lists every accepted collection and item pointer. Only components and impact may be advertised. Collection paths start at the document root. Each scalar path starts at one item.

```yaml
adapter: json
coverage: snapshot
capabilities: [components, impact]
mapping:
  collection: /data/components
  id: /id
  label: /name
  status: /attributes/status
  states: {ok: operational, outage: major, work: maintenance}
```

The parser requires a nonempty array of up to 2,000 unique components with string IDs, labels and states. Unknown literals produce unknown impact and a warning. Maintenance is a separate flag. Invalid rows reject the complete response. Mapping changes invalidate the existing validator baseline.

The `better-stack` adapter uses the [public JSON subscription](https://betterstack.com/docs/uptime/status-pages/subscribing-to-status-updates/subscribing-to-api/) at the reviewed origin's `/index.json`. No mapping or account token is accepted. Resource references must match included resource IDs. Only current component status is mapped. Missing regions, incident history and maintenance schedules remain unavailable. Third-party resources marked stale have unknown impact. HTTP Age reduces remaining freshness, and responses at or beyond the horizon are rejected. A 304 requires a matching stored baseline and sent validator. The catalog discloses caching and scope limitations. Adapter support does not approve a publisher.

## Public event adapters

The `aws`, `azure` and `custom-api` adapters require `coverage: events` and `capabilities: [incidents]`. They do not provide a complete inventory or evidence of an all-clear. All examples are synthetic. No live sources ship with these adapters.

- [AWS Health](https://docs.aws.amazon.com/health/latest/ug/aws-health-dashboard-status.html) warns that RSS format and coverage can change. Keep the definition withheld until a reviewer records permission for the specific feed, cadence, retention and forwarding. No account access is used.
- [Azure Status](https://learn.microsoft.com/en-us/azure/service-health/azure-status-overview) publishes broad events. Neither subscriptions nor tenants can be inferred. Regions mentioned in prose do not establish structured scope.
- Both RSS profiles require an RSS channel and direct items with a title, GUID and zoned publication date. The GUID supplies a stable hashed key. Text changes supply a revision digest. A later update under that key can change an incident. Neither disappearance nor words such as “resolved” close it. Scope and severity remain unknown. Review drift or missing closure evidence with the publisher.

### Fixed custom protocol

The sole registered `custom-api` protocol uses GitHub's [public repository issues endpoint](https://docs.github.com/en/rest/issues/issues#list-repository-issues). Review only small public trackers whose maintainers use the following convention. The endpoint must be `https://api.github.com/repos/OWNER/REPO/issues` without a query. The adapter requests all states for the literal label `incident`, ordered by creation ascending. It skips pull requests, keys issues by number and accepts closure only with an explicit `resolved` label and valid close time. A closed item lacking confirmation invalidates the cycle. Labels are a project convention and require publisher review. No titles, bodies, users, tokens or links are imported.

Each [page](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api) uses one separately reserved poll and consumes one shared host quota slot. The adapter generates page numbers locally and ignores response URLs. A short page terminates the cycle. Three full 30-row pages fail closed, so the maximum is 89 matching rows including pull requests. Choose a different protocol for larger histories. Mutable lists can omit entries during pagination. Repeated or decreasing issue numbers invalidate the cycle, and omissions never close an incident.

Only normalized pending records survive between leases in memory. A restart, missed generation, expired continuation, changed mapping or invalid page starts a new cycle. Until completion the previous evidence keeps its original expiry. A successful final transaction commits the combined records. Replaying the same cycle creates no duplicate events.

## Exceptional HTML and local files

An HTML source is a last resort. Record why no structured feed exists in the review evidence. Set `adapter: html`, `coverage: snapshot`, `capabilities: [impact]` and `htmlPermission` with the source-specific permission reference. The normal reviewed digest must cover that reference. A runtime operator must also list the approved provider ID in the collector's comma-separated `STATUSROOK_HTML_IDS`. By default the collector excludes any provider containing an HTML source. No HTML source is approved here.

The inert parse5 parser accepts UTF-8 HTML up to 128 KiB. Its only selector is `output#service-status` with one plain text child containing Operational, Degraded or Outage. It never loads scripts, images or linked documents. Duplicate or missing selectors, markup inside the result, unrecognized text or exceeded limits quarantine the source as unavailable. Pause monitoring and review source changes and permission before re-enabling. No fallback to a healthy result is permitted.

### Local catalog

Local loading requires a separate deployment allowlist. The following private Compose override mounts the directory read-only.

```yaml
services:
  collector:
    volumes:
      - ./private-providers:/etc/statusrook/providers:ro
    environment:
      STATUSROOK_LOCAL_HOSTS: status.example.org,example.org
```

Replace the example hosts with exact permitted public DNS names for all feed, homepage and terms URLs. Put definitions in `<category>/local-<slug>.yaml` under the private directory, with matching IDs. Use the normal definition schema and independent terms review. Keep private files outside the source checkout and build context. Use public URLs without credentials or query strings. Restart the collector to reload. Local definitions never enter the published catalog.

The collector rejects writable directories and files, links, files over 32 KiB, unapproved hosts, duplicate endpoints, reserved names and custom quota groups. Use a dedicated tree with at most 16 category entries and 64 files total. Exceeding either directory budget discards the local set. Individual invalid definitions are skipped and reported without logging file contents. Local adapters are limited to statuspage, rss, atom, json, instatus, gcp, better-stack and the fixed custom-api protocol. Cloud RSS exceptions and HTML require stock review. The shared transport still checks DNS and egress on every fetch.

### XML event feed validation

RSS items must be direct children of the channel. Atom entries must be direct children of the Atom feed. Reject a misplaced item or entry even when other events are valid. Otherwise a change in document structure could be mistaken for a successful empty observation. Namespaced Atom links remain valid metadata. A changed title updates the event fingerprint without revealing the text or implying resolution.


RSS pubDate values may be in the future under the [RSS specification](https://www.rssboard.org/rss-specification#ltpubdategtSubelementOfLtitemgt). The RSS adapter defers those items until their publication time and reports the deferred count. It still validates identity, XML and timestamps and counts deferred entries against input limits. Deferred items cannot open or resolve incidents early. Conditional validators are cleared while deferred items exist so a 304 cannot prevent their later publication. Atom and cloud formats retain their existing future-timestamp rejection.
