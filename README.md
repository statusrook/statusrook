# StatusRook

StatusRook is a free, open-source, self-hosted project for monitoring the third-party services your team depends on. The goal is to put vendor incidents, regional status, maintenance and notifications in one place while making it clear when a feed has gone stale.

**Development status** — [public staging images and a Compose installation](docs/installation/README.md) are available for testing. The beta runtime includes 101 provider configurations for hardware testing. Each configuration is a JSON file under providers/<category> and polling begins when monitoring is enabled. The first stable release targets 100–250.

## Send your first test alert

1. Follow the [Compose installation guide](docs/installation/README.md) to pin both images, initialize secrets and claim the instance. Sign in as administrator and choose **Skip SMTP and choose a provider**.
2. Open **Notifications → Add destination**. Enter a label, select **Slack** and paste a webhook URL for a private test channel you control. Keep **Enabled** selected and save. Use a disposable integration approved for testing. Store the webhook URL like a password.
3. Choose **Send test** and confirm. Refresh delivery history and find **Synthetic test**. Check for `accepted` and verify the message arrived in the intended channel. A queued test alone does not establish delivery.

A synthetic test works with an empty provider catalog. To receive incident alerts, use **Providers → Add monitor**, then **Notifications → Add rule** to select the monitor, events and destination. Review the preview before saving.

See [troubleshooting, recovery and offline use](docs/operations/support.md) and the [release qualification record](docs/operations/qualification.md).

## Explore the project

[CI checks and release setup](.github/WORKFLOWS.md) · [Actions runs](https://github.com/statusrook/statusrook/actions)

[Browse development issues by epic](docs/issues.md)

- [Product requirements](docs/requirements.md) and [milestones](https://github.com/statusrook/statusrook/milestones)
- [Architecture](docs/architecture/README.md), [data model](docs/architecture/database.md) and [planned REST API](docs/api/README.md)
- [Provider candidates and review process](docs/providers/README.md)
- [Contributing](CONTRIBUTING.md) and [security reporting](SECURITY.md)

## Development layout

|Path|Responsibility|
|---|---|
|[apps/app](apps/app/README.md)|Dashboard, REST API, users and delivery workers|
|[apps/collector](apps/collector/README.md)|Catalog, polling, source validation and incident processing|
|[packages](packages/README.md)|Shared database contracts, types and policies|
|[providers](providers/README.md)|Reviewed provider definitions by category|
|[tests](tests/README.md)|Fixtures, integrations, browser tests, migrations and load tests|

The bundled runtime has two public images, `statusrook/app` and `statusrook/collector`, and PostgreSQL. A temporary job runs migrations. Operators retain their data. No project account, mandatory telemetry or subscription is required. See the [installation guide](docs/installation/README.md).

See the [workspace build guide](docs/architecture/workspace.md) for pinned tools and local builds of the app and collector.

## Licensing

|Material|License|
|---|---|
|Application, collector, packages, tests and tooling|[AGPL-3.0-only](LICENSES/AGPL-3.0-only.txt)|
|Original provider definitions and their schema|[Apache-2.0](LICENSES/Apache-2.0.txt)|
|Original documentation and guides|[CC BY 4.0](LICENSES/CC-BY-4.0.txt)|
|Original branding artwork under `branding/`|[CC BY 4.0](LICENSES/CC-BY-4.0.txt)|

See [NOTICE](NOTICE) for scope and attribution and [TRADEMARKS.md](TRADEMARKS.md) for use of the project name and marks. Third-party service names and upstream data are subject to their respective rights.
