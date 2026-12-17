# Candidate provider implementations

The 101 base configurations live in [providers](../providers), one JSON file per provider under its category. For example, [cloudflare.json](../providers/network/cloudflare.json) declares the Cloudflare endpoint, adapter, coverage and polling limits.

At collector startup the catalog loader validates these files against providers/schema.json and verifies their hashes against providers/approved.json. The collector synchronizes provider metadata into PostgreSQL. When a user enables monitoring for cloudflare, the scheduler selects the public source from that JSON definition. Only enabled monitors create polling work. The user's interval can increase spacing but cannot bypass source minimums or hourly budgets.

The maintainer accepted all 101 implementations for hardware beta testing in #120. They are included in the default runtime catalog and Docker builds. The register records this as beta acceptance, independently of stable qualification and outstanding source reviews. File hashes protect configuration integrity. The manifest command refreshes those hashes after intentional definition changes.

Edit the provider JSON file directly. Run node tests/providers/provider-manifest.mjs --write to refresh the reviewed hashes. Use --check to validate without writing files. Run node --test apps/collector/test/provider-catalog.test.mjs for schema, catalog and parser checks.

For a manual live check run node tests/providers/check-candidates.mjs --once followed by a provider ID or all. The command rejects CI execution and records only provider ID, endpoint hash, UTC time and outcome. It has no timers or retries. Observe the proposed host budgets between invocations. No credentials are required by these public endpoints.

## Adapter coverage

* 58 Statuspage summaries share one parser.
* 35 Atom or RSS sources share XML parsing, including the dedicated Redis RSS history variant.
* Azure, Google Cloud, Better Stack and Instatus each use their existing format adapter.
* Postmark, Heroku, Zendesk and Oracle Cloud use the new service API parsers.

Postmark provides a coarse global page signal. Heroku supplies Apps, Data and Tools snapshots. Zendesk supplies active incident evidence only. Oracle supplies coarse regional observations aggregated across services, with unknown states preserved as unknown. Oracle input is bounded to 10,000 nested services and 2 MiB, with at most 2,000 output regions. A future schema or body-size expansion fails validation.

Redis publishes over 3,000 entries without GUIDs. Its parser uses stable item links, keeps the latest revision per link and limits output to the latest 2,000 events. Hugging Face returns RSS at its feed.atom path. Better Stack can label its JSON as HTML, so its parser accepts that header only when full JSON resource validation succeeds.

## Live verification on December 17, 2026

All 101 endpoints were checked through the production request and parser code. After correcting the three format differences above, 100 had a valid response. The sanitized [results](live-checks.jsonl) include the initial pass and targeted diagnostics.

The initial Fastly check rejected an RSS item dated December 22 during the December 17 run. RSS permits future publication dates. The corrected parser defers such items until publication and fetches unconditionally while any are deferred. It does not invent a maintenance schedule or report future items as current incidents. The initial verification results are retained as historical evidence.

Single-response validation does not establish full incident lifecycle coverage or long-term availability.
