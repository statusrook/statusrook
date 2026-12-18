# @statusrook/collector

The development worker uses the collector database role. It revalidates the bundled catalog at startup, synchronizes it in one transaction, then records the catalog hash in the heartbeat. An empty approved catalog is valid. The worker supports Statuspage summaries, RSS, Atom, Google Cloud incidents and the Instatus public summary. Unsupported adapters fail closed before network access. No live providers are approved.

## Reproduce the acceptance checks

Run from the repository root with the pinned Node and pnpm versions, OpenSSL and Docker.

|Issue|Command|Evidence|
|---|---|---|
|#21| `pnpm --filter @statusrook/collector test` |Build twice from a reviewed synthetic definition and compare bytes. Reject YAML aliases, collisions, foreign fields, wrong paths and invalid cadence.|
|#22|Same command|Mixed DNS, reserved destinations, peer mismatch, real local TLS name checks, redirects, truncation, compressed and decoded limits.|
|#23| `bash tests/integration/run.sh` |Two concurrent PostgreSQL claimers, eight global leases, one per origin, shared quota groups, restart and enable jitter, rolling cap, expired generation and duplicate monitors.|
|#24|Both commands|Conditional requests, changed mapping, invalid validators, dated host block, schema drift, backoff and an in-flight disable.|
|#25| `bash tests/integration/run.sh` |Repeat import checks PostgreSQL row versions. Changing a component key retires the old row with a warning while both monitor selections retain their original IDs.|
|#26–29| `pnpm --filter @statusrook/collector test` |Synthetic Statuspage component, resolution, scheduled work and partial input cases, RSS and Atom identity and limits, Google Cloud scope changes and Instatus version drift.|
|#30| `bash tests/integration/run.sh` |Replay, late and simultaneous changes, historical scope preservation, reopening and rollback after event and validator writes.|

Run `bash tests/integration/development.sh` for watch reload, readiness and secret isolation. Tests use generated local certificates and synthetic payloads. They require no publisher credentials or live feeds.

## Operations

- A claim reserves a rolling permit even if the request fails. PostgreSQL time controls leases and retry schedules. A shared upstream budget can use one reviewed `quotaGroup` slug across hosts. Otherwise the HTTPS origin is the group. The lowest configured group cap wins.
- Disabled or retired inputs stop receiving work. Failed checks retain the last valid digest and its original validity horizon. An invalid 304 clears request validators. Three consecutive 401, 403 or 404 responses quarantine the source. After verifying permission and the corrected endpoint, a database operator can reset `denied` to zero and `quarantined` to false for that source in `ingest.poll`. Preserve its cooldowns and request history.
- Treat `retired-dimension` warnings as a request to review existing selections. A label change on the same upstream ID keeps the selection. A replacement ID requires explicit reselection. Only complete lists can retire dimensions.
