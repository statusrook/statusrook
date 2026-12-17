# Candidate provider implementations

The 101 definitions in [candidates](candidates) correspond to every identified endpoint in the [provider register](../docs/providers/candidates.csv). They use the production adapter registry and can be built with the normal catalog compiler. Definitions are JSON, a YAML subset.

These files are candidate implementations. Release approvals are recorded separately in providers/approved.json. The default release catalog excludes candidates until their review is recorded. Tests compile all 101 together using temporary in-memory approvals. To promote a provider, copy its definition to the matching category under providers and record the accepted definition digest through the existing approval process.

Generate definitions with python3 tests/providers/write-definitions.py. Use --check to detect register drift without writing files. Run node --test apps/collector/test/provider-catalog.test.mjs for schema, catalog and parser checks.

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

Fastly remains rejected by the common future-timestamp check. Its RSS contains an item dated December 22 while the check ran on December 17. The XML parses, but treating that timestamp as an already-reported event would be incorrect. Its implementation and synthetic tests are present. Feed-specific maintenance semantics require further mapping before live acceptance.

Single-response validation does not establish full incident lifecycle coverage or long-term availability.
