# Provider monitoring

Open Providers to browse the installed catalog. Search by name, alias or ID, choose a category, or filter by monitoring status. More filters contains region and capability filters. Results include all catalog pages.

Operators and administrators can use the monitoring switch on a provider card. First-time enable creates a monitor covering all components and regions, including incidents with unknown scope. The collector uses that provider's JSON configuration and applies its polling limits. The first result arrives on a scheduled poll.

Turning off pauses all enabled monitors for that provider. Turning on resumes the most recent configured monitor when one already exists. Component choices, region choices, unspecified-scope settings and requested intervals are preserved. Use Edit beside each monitor to manage its scope independently, or Add monitor for another selection. The editor loads the current catalog inventory, including components discovered by the first poll. Notification rules are configured in Notifications.

Each card shows the default interval, supported capabilities, an official status link and coverage notes. Monitoring on describes the configuration. Operational requires fresh, complete evidence for all enabled monitoring selections. Scoped monitors are labelled Monitored scope operational. Pending checks, unavailable polling, expired data, maintenance, service disruption and unknown availability have distinct labels.

Status refreshes every 15 seconds while the page is visible and monitoring is enabled. Refresh status also reads the latest collector snapshot. These reads do not trigger upstream polls. Displayed freshness expires automatically as its validity time passes. If the app connection fails, the last valid check time is retained and the status becomes unavailable. Read-only users can browse providers and check status.

Updates use version conditions and new monitor creation uses an idempotency key. A failed or conflicting write leaves an error and a reload action. A multi-monitor pause can partly succeed, so reload before continuing after an error.

The browser suite exercises the real catalog definitions with simulated API responses on mobile and desktop in Chromium, Firefox and WebKit. It covers pagination, creation, pause/resume, scope preservation, read-only access, retirement, errors, stale data and focus return.
