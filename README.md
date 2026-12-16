# StatusRook

StatusRook is a free, open-source, self-hosted project for monitoring the third-party services your team depends on. The goal is to put vendor incidents, regional status, maintenance and notifications in one place while making it clear when a feed has gone stale.

**Development status** — [public staging images and a Compose installation](docs/installation/README.md) are available for testing. The approved catalog is currently empty. The first target is a private pilot with ten reviewed providers. The first stable release targets 100–250.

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
