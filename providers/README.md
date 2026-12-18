# Provider definitions

Use one `<category>/<id>.yaml` file per reviewed provider. Follow the [adapter specification](../docs/providers/adapters.md) and [terms review](../docs/providers/README.md). There are no approved live integrations yet.

Run `pnpm --filter @statusrook/collector build` from the repository root. The compiler checks the local 2020-12 schema, paths, names, aliases, endpoints and cadence. It prints the SHA-256 digest of a valid definition awaiting review. After independent review of the exact hosts, paths, terms and quotas, record that digest under its ID in [approved.json](approved.json) and update the candidate register. Reviewers must inspect changes to both files. A digest detects a changed definition and cannot establish authorization on its own.

The collector writes its deterministic internal manifest to `apps/collector/dist/catalog.json`. Keep it separate from the public website export, which omits endpoints and review details. A source may declare an optional `quotaGroup` slug to share an upstream request budget. Local overrides and executable definitions are disabled.
