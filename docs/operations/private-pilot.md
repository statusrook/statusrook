# Seven-day private pilot

Run `node tests/integration/pilot.mjs` from a checkout matching the installed release. This checks the digest-approved catalog offline. On 2026-12-16 it contained zero providers. Keep the pilot on hold until the [two pilot batches](../providers/pilot-review.md) have ten approved definitions and the [restore drill](../installation/README.md#backups-and-recovery) passes.

## Collect the baseline

1. Restrict the installation to invited users over a private network with TLS. Keep a private record of the release digests, deployment, test dates and findings. Check outbound logs before enabling monitors or integrations. Count unintended requests. Use only consenting test destinations.
2. Time five first-time volunteers on separate clean instances after prerequisites are ready. Measure seconds through administrator claim, base URL, timezone, optional SMTP, first monitor and live result. Include interrupted setup and resume. Separately time each person's correct distinction between stale evidence and a current outage. Record a failed task as null. Use synthetic examples for failure scenarios.
3. On the private deployment enable one monitor per approved provider. Leave the same ten monitors running for seven full UTC days, starting by midnight UTC. Each day check source failures, evidence gaps, planned work, stream reconnect and polling fallback. Compare every apparent recovery to upstream evidence. Exercise missing entries, stale feeds and replays with offline fixtures. Record false recoveries and critical findings, fix and retest before sign-off.
4. Measure committed change to UI, first delivery attempt and dashboard latency separately from vendor delay. Retain sample counts, p95 values and conditions privately alongside the [targets](../requirements.md). Use synthetic load for the 250-source benchmark. Do not increase vendor polling.
5. After the seventh day, run the following in the matching checkout connected to the private Compose project. Use the correct project and environment file if the install is elsewhere. Keep all output outside the repository.

```sh
umask 077
pilot=$(mktemp -d)
docker compose exec -T postgres psql -XAt -v ON_ERROR_STOP=1 -U statusrook_app -d statusrook \
  < tests/integration/pilot.sql > "$pilot/evidence.json"
```

Create `review.json` in that directory. Copy the evidence window's end timestamp and replace the blank entries with measured values. Use five timings per array and nonnegative integer counts. Set each flag only after checking it.

```json
{
  "end": "",
  "setupSeconds": [],
  "comprehensionSeconds": [],
  "falseRecoveries": null,
  "openCritical": null,
  "unintendedCalls": null,
  "privateDeployment": false,
  "recoveriesReviewed": false,
  "restoreVerified": false
}
```

Run `node tests/integration/pilot.mjs "$pilot/evidence.json" "$pilot/review.json" > "$pilot/baseline.json"`. Exit zero requires ten distinct approved providers with continuous monitor periods and valid evidence each day, four of five tasks within 600 seconds for setup and 30 seconds for comprehension, all flags true and all safety counts zero. Daily evidence can contain gaps. Review those gaps, deployment history, fixes and human observations independently. Preserve the aggregate baseline for beta comparison. Publish only reviewed, anonymous counts and timings.
