# Notification architecture

The [app evaluator](../../apps/app/src/notifications/evaluate.mjs) processes up to 100 events in sequence every five seconds. Each transaction records zero-match receipts too. The [dispatcher](../../apps/app/src/notifications/dispatch.mjs) accepts transport implementations by channel kind. With KEYRING_FILE mounted, the app registers [SMTP and signed webhook transports](../../apps/app/src/notifications/transports.mjs). Without it, new destination configuration is unavailable and dispatch remains inactive. DELIVERY_PAUSED pauses dispatch while evaluation continues. Operators manage rules, preview matches and inspect history under Notifications. Only recently authenticated administrators can change destination credentials.

**Guarantee** — one durable intent per event and destination for normal matching, at-least-once external attempts with bounded retries. A remote receiver can accept a request just before the sender crashes. Only a cooperating receiver can suppress every duplicate.

## Processing

1. Collector commits observations and facts. App sweeper derives source freshness and global heartbeat transitions from DB time. Use an app-owned transition ledger with unique (subject, episode, transition) and a restricted event writer, allowing null source for instance health. No network actions from collector-provided URLs.
2. In event order lock unevaluated rows, determine monitor membership at observation time, match enabled rule versions and current eligibility, create a receipt even for no matches, and group by channel. Unique dedup key is event_key plus channel ID. Store matched rule IDs. Seeded history is silent. If previously alerted, send closure for a matching recovery rule even when recovered severity is below the threshold. Use previous impact for de-escalations. Suppress text-only edits unless updates selected.
3. Commit receipt and delivery together. Dispatch due IDs into pg-boss with retries disabled there, singleton key delivery ID and bounded retention. Sweep pending and expired leases every 5 seconds to cover lost enqueue. Worker atomically changes a due row to leased with generation, 45-second expiry and started attempt record. Ignore duplicate jobs. Enforce FIFO per channel and incident, bounded global concurrency 4 and one per channel. Supersede obsolete unsent updates on recovery with an explicit summary.
4. Verify channel version, enabled rules, pause flag and monitor again. Suppress changed credentials or disabled destinations pending explicit admin review. Decrypt only in app, build from trusted structured fields, escape all vendor text and send with a 10-second hard deadline. Cap responses at 16 KiB and discard contents. Commit safe outcome only if generation still matches. Mark an interrupted attempt ambiguous on reclaim.
5. Retry network errors, 408, 429, 5xx and transient SMTP 4xx. Delays 30 seconds, 2 minutes, 10 minutes, 30 minutes and 2 hours plus up to 20% jitter. Respect longer Retry-After and share per-destination cooldowns. Six attempts total, stop after 24 hours. Permanent 4xx, unsafe DNS, certificate failure and SMTP 5xx go to dead with actionable redacted codes. Acknowledge 2xx only per channel protocol.
6. History displays event, label, times, count, receipt outcome and reason. “Accepted” means endpoint accepted. Manual replay of terminal items creates a new linked intent with unique replay ID, approval check and audit. Block double-click replay via idempotency. Tests never count as outages. Coalesce storms to one summary per channel per minute past 20 messages/minute. Preserve suppression counts and recovery. Show dead letters and age locally even if every notification path is broken.

## Transport contract

|Destination|Implementation and acceptance|
|---|---|
|SMTP|TLS with hostname verification, implicit 465 or required STARTTLS 587. Deployment-approved relay exceptions by exact host/port. Text and escaped HTML, fixed From, validated recipient list, no CR/LF in headers. One envelope per recipient with stable Message-ID and per-recipient results. On retry skip already accepted and permanently refused recipient slots. Surface partial failure in history.|
|[Slack](https://api.slack.com/messaging/webhooks)|Incoming webhook secret URL, plain fallback text and bounded blocks. Disable unfurls, suppress mentions, require documented success response. Flag revoked hook.|
|[Discord](https://docs.discord.com/developers/resources/webhook)|Execute webhook with wait=true, bounded embed and empty allowed_mentions.parse. Check confirmation. Obey bucket cooldowns.|
|[Microsoft Teams](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook)|Use a Teams Workflow webhook with supported Adaptive Card envelope and compatible trigger auth. Document URL secrecy, owner continuity, co-owner and tenant restrictions. Test real workflow with consent. Avoid [retired connector dependency](https://devblogs.microsoft.com/microsoft365dev/retirement-of-office-365-connectors-within-microsoft-teams/).|
|Generic HTTPS|POST application/json to one fixed URL. Require a random ≥32-byte signing secret, no redirects. Accept any 2xx. Provide receiver verification example in docs and test clock skew.|

Generic body v1 contains schemaVersion, eventId, deliveryId, type, providerId, observedAt, incidentId, phase, impact, freshness, scoped component/region IDs, maintenance window and sanitized sourceUrl. Optional fields are null. Use stable bytes across retries. Headers `X-StatusRook-Id`, `X-StatusRook-Timestamp` (Unix seconds) and `X-StatusRook-Signature: v1=<hex>`. Compute HMAC-SHA256 over timestamp, period, delivery ID, period and exact UTF-8 body bytes. Receivers compare in constant time, reject skew over five minutes and retain accepted delivery IDs at least 24 hours. Re-sign on retry. Rotate with temporary dual verification at receiver.

Rule example — select the GitHub monitor, partial or worse, opened/escalated/resolved, email and webhook. A major opening creates two intents. A second matching email rule adds provenance only. An expired feed adds no impact intent. Explicit resolution sends two recoveries. Health notifications use a separate rule. Include this sequence in release tests.

## Queue feasibility

The [PostgreSQL probes](../../tests/feasibility/README.md) use pg-boss 12.42.1 with distinct owner and runtime logins. The owner applies migrations and creates the queue. Runtime starts with migration, recurring scheduling, reindexing, partitioned statistics persistence and instance registration disabled. The probe runs one explicit supervision pass for expiry and retention. Repeat that pass from the application supervisor when implementing the queue. Reindexing and schema maintenance belong to the owner.

The fixture grants DML on the queue and its common job partition, access to the required clock helper and narrow maintenance grants. PostgreSQL requires an update privilege to lock instance rows, so the fixture grants it on the ID column and uses it for the maintenance lock. Schema version is read-only apart from the monitor backoff field. The runtime has no database or schema creation rights, ownership, access to queue-creation functions or auth schema visibility. An event trigger in the test database rejects runtime DDL. The collector cannot access the queue or delivery intent schema.

The durable intent is the delivery authority. After an interruption, the queue job expires with zero queue-managed retries. The sweeper finds the expired intent lease and re-enqueues its ID. The replacement worker increments the generation and records ambiguity. A late acknowledgement from the old generation is ignored. This does not prevent a duplicate at an external receiver. The loaded fixture has one synthetic destination and does not exercise transport or per-channel ordering.

If a pg-boss upgrade needs owner privileges during ordinary delivery, keep the migration role separate and use direct table leases instead. Select due records with `FOR UPDATE SKIP LOCKED`, update their expiry and generation in the same transaction, and settle results with a generation guard. Keep the same intent deduplication and retry schedule. Re-run interruption and duplicate-attempt tests before switching.

## Validating a webhook

Pass the unmodified bytes to the verifier before JSON parsing. The timestamp is Unix time in seconds. The key is the UTF-8 signing secret configured on the destination. Reject timestamps outside a five-minute window and reject mismatched delivery IDs.

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

function verify(headers, raw, secret) {
  const id = headers['x-statusrook-id']
  const time = headers['x-statusrook-timestamp']
  const signature = headers['x-statusrook-signature']
  if (!/^\d{10}$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > 300) return false
  if (!/^v1=[0-9a-f]{64}$/.test(signature) || typeof id !== 'string') return false
  const expected = createHmac('sha256', secret).update(time + '.' + id + '.').update(raw).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex'))) return false
  return JSON.parse(raw.toString('utf8')).deliveryId === id
}
```

Handle invalid JSON as a rejected delivery. Store each verified ID and the downstream action in one transaction. Keep the IDs for at least 24 hours and acknowledge repeats without repeating the action. Automatic retries retain the same body and ID and compute a fresh signature. Manual replays intentionally use a new ID.

### Chat destinations

Administrators choose Slack, Discord or Teams Workflow and enter the full secret URL in the connection editor. Store this value only in the encrypted configuration. Rotate it at the provider and replace the connection if exposed. Do not put webhook URLs in tickets, logs or screenshots. The sender pins validated public addresses, refuses redirects and discards response content after checking confirmation. Test in a dedicated authorized channel before attaching rules.

* Slack accepts an incoming webhook on hooks.slack.com. The receiver must return HTTP 200 with `ok`. A 404 or 410 is terminal. Replace a revoked hook before replaying. A 429 pauses that destination according to Retry-After.
* Discord accepts discord.com webhook URLs without query parameters. The sender adds `wait=true` and checks the returned message ID. Configure one destination per webhook so rules share its cooldown. An exhausted bucket delays further sends even after successful delivery.
* Teams requires a signed Power Platform URL for the **When a Teams webhook request is received** trigger with **Anyone** selected. Use only where tenant policy permits this setting. Tenant and named-user triggers require an identity token this sender cannot provide. Keep those restrictions in place when required. The flow must post the received Adaptive Card to the chosen Teams channel. HTTP acceptance confirms trigger receipt only. Verify the run history and actual card separately.

Assign a second owner with channel access before activation. If the original owner leaves, have the co-owner reconnect the Teams action using an authorized account, confirm the channel, enable the flow, update the encrypted URL if regenerated and verify delivery with a test. If no owner remains, ask the Power Platform administrator to reassign the flow and repair its connections. Record a sanitized run ID and receipt time for the authorized test.
