# B01–B03 discovery review, 16 December 2026

All fifteen candidates remain on hold. This review used public documentation and synthetic inputs. No feed polling, customer lookups, stored incident text or publisher approvals were involved. The [register](candidates.csv) records proposed limits, with polling disabled pending approval. The links below identify material for publisher review. General service terms may have a different scope from a hosted status page.

|Batch and publisher|Machine interface or discovery evidence|Outstanding decision|
|---|---|---|
|B01 Microsoft Azure|[Public RSS](https://learn.microsoft.com/en-us/azure/service-health/azure-status-overview)|Broad events only. Confirm [Microsoft terms](https://azure.microsoft.com/en-us/support/legal/) for downstream alerts. Never infer resolution from absence.|
|B01 Zen Internet|[Broadband page](https://status.zen.co.uk/broadband/)|Obtain a documented public machine feed and scope independent of customer lines.|
|B01 Andrews & Arnold|[Status page](https://aastatus.net/)|Confirm a supported direct feed and network versus maintenance coverage.|
|B01 Sonic|[Outage guidance](https://help.sonic.com/hc/en-us/articles/40288499288855-Service-Outages)|Separate network outages from ancillary tools. No account or address lookups.|
|B01 AARNet|[Summary API](https://status.aarnet.edu.au/api)|Confirm public network coverage and publisher-specific terms with AARNet.|
|B02 Better Stack|[Public JSON](https://betterstack.com/docs/uptime/status-pages/subscribing-to-status-updates/subscribing-to-api/)|Component snapshots only. Confirm [redistribution scope](https://betterstack.com/terms) and third-party freshness.|
|B02 Scaleway|[Summary API](https://status.scaleway.com/api)|Check region identifiers and [service terms](https://www.scaleway.com/en/terms/).|
|B02 Render|[Summary API](https://status.render.com/api)|Confirm product boundaries and [service terms](https://render.com/terms).|
|B02 Vercel|[Summary API](https://www.vercel-status.com/api)|Confirm deployment versus edge scope and [terms](https://vercel.com/legal/terms).|
|B02 Netlify|[Summary API](https://www.netlifystatus.com/api)|Check build versus delivery scope and [website terms](https://www.netlify.com/legal/terms-of-use/).|
|B03 Akamai CDN|[Summary API](https://www.akamaistatus.com/api)|Restrict to CDN components and verify [publisher policies](https://www.akamai.com/legal).|
|B03 bunny.net|[Summary API](https://status.bunny.net/api)|Separate storage and CDN coverage and verify [terms](https://bunny.net/tos/).|
|B03 ngrok|[Summary API](https://status.ngrok.com/api)|Check regional tunnel coverage and [terms](https://ngrok.com/tos).|
|B03 Bitbucket|[Summary API](https://bitbucket.status.atlassian.com/api)|Confirm independence from Jira and scope of [Atlassian terms](https://www.atlassian.com/legal/atlassian-customer-agreement).|
|B03 PyPI|[Python infrastructure API](https://status.python.org/api)|Restrict to package index components. Establish which [PyPI terms](https://policies.python.org/pypi.org/Terms-of-Service/) cover this host.|

## Evidence still required

For each publisher record explicit decisions on unattended business use, quotas, retention, attribution, forwarding, excerpts, fixture reuse and redistribution. Record a human reviewer, permitted observation window and revision per the [acceptance policy](README.md). Unconfirmed rights grant no use. Replace rejected candidates from reserves only after checking suitability.

Run `node --test apps/collector/test/pilots.test.mjs` from the repository root. The offline suite checks all fifteen draft endpoints after the December 17 feed discovery against the schema, replay, invalid input, and adapter-specific transitions. Ten summary fixtures model a component outage and recovery. The RSS fixture verifies silence introduces no resolution and the resource fixture checks snapshot impact. The ISP fixtures exercise two RSS sources and one Atom lead. Confirm actual XML dialects and scope before adoption. No fixture proves the live provider has the proposed capabilities.
