"""Build review-only inputs from the registered provider leads. No network or shipped files."""
import csv
import json
import re
import sys
from pathlib import Path

register = Path(__file__).resolve().parents[2] / "docs/providers/candidates.csv"
terms = {
    "confluence": "https://www.atlassian.com/legal/atlassian-customer-agreement",
    "trello": "https://www.atlassian.com/legal/acceptable-use-policy",
    "asana": "https://asana.com/terms",
    "dropbox": "https://www.dropbox.com/terms",
    "airtable": "https://www.airtable.com/company/tos",
    "monday": "https://monday.com/l/legal/",
    "shopify": "https://www.shopify.com/legal/terms",
    "anthropic": "https://www.anthropic.com/legal/commercial-terms",
    "contentful": "https://www.contentful.com/legal/",
    "sanity": "https://www.sanity.io/legal/tos",
    "cloudinary": "https://cloudinary.com/tos",
    "linode": "https://www.akamai.com/legal",
    "vultr": "https://www.vultr.com/legal/tos/",
    "hetzner": "https://www.hetzner.com/legal/terms-and-conditions/",
    "ovhcloud": "https://www.ovhcloud.com/en/terms-and-conditions/",
    "fly-io": "https://fly.io/legal/terms-of-service/",
    "railway": "https://railway.com/legal/terms",
    "tailscale": "https://tailscale.com/terms",
    "gitlab": "https://about.gitlab.com/terms/",
    "docker": "https://www.docker.com/legal/",
    "hugging-face": "https://huggingface.co/terms-of-service",

    "crates-io": "https://crates.io/policies",
    "circleci": "https://circleci.com/terms-of-service/",
    "travis-ci": "https://docs.travis-ci.com/legal/terms-of-service/",
    "buildkite": "https://buildkite.com/about/legal/terms-of-service/",
    "codecov": "https://about.codecov.io/terms-of-service-v1/",
    "postman": "https://www.postman.com/legal/terms/",
    "launchdarkly": "https://launchdarkly.com/policies/terms-of-service/",
    "expo": "https://expo.dev/terms",
    "upstash": "https://upstash.com/trust/terms",
    "confluent": "https://www.confluent.io/contracts/",
    "snowflake": "https://www.snowflake.com/en/legal/",
    "cockroachdb": "https://www.cockroachlabs.com/cloud-terms-and-conditions/",
    "grafana-cloud": "https://grafana.com/legal/terms/",
    "sentry": "https://sentry.io/terms/",
    "honeycomb": "https://www.honeycomb.io/terms",
    "duo": "https://duo.com/legal/terms",
    "onepassword": "https://1password.com/legal/terms-of-service/",
    "workos": "https://workos.com/legal/terms-of-service",
    "jumpcloud": "https://jumpcloud.com/legal",
    "zoom": "https://www.zoom.com/en/trust/terms/",

    "github": "https://docs.github.com/en/site-policy/github-terms/github-terms-of-service",
    "cloudflare": "https://www.cloudflare.com/policies/terms/",
    "digitalocean": "https://www.digitalocean.com/legal/acceptable-use-policy",
    "atlassian-jira": "https://support.atlassian.com/statuspage/docs/what-are-the-different-apis-under-statuspage/",
    "twilio": "https://www.twilio.com/en-us/legal/tos",
    "discord": "https://discord.com/terms",
    "npm": "https://docs.npmjs.com/policies/terms/",
    "stripe": "https://stripe.com/legal/ssa",
    "google-cloud": "https://cloud.google.com/terms",
    "instatus": "https://instatus.com/help/api/public-data",
}


def candidate(row):
    slug = row["ID"]
    adapter = "atom" if slug == "stripe" else row["Adapter lead or next check"]
    cadence = re.fullmatch(r"(?:proposed )?(\d+) s; (\d+)/hour", row["Minimum cadence"])
    if not cadence:
        raise ValueError(f"Invalid cadence for {slug}")
    interval, cap = map(int, cadence.groups())
    review_url = terms.get(slug)
    if row["Target"] == "Stable" and not review_url:
        review_url = {
            "azure": "https://learn.microsoft.com/en-us/azure/service-health/azure-status-overview",
            "better-stack": "https://betterstack.com/docs/uptime/status-pages/subscribing-to-status-updates/subscribing-to-api/",
        }.get(slug, row["Discovery URL"] + "/api")
    capabilities = {
        "azure": ["incidents"],
        "better-stack": ["components", "impact"],
        "statuspage": ["components", "incidents", "maintenance", "impact"],
        "atom": ["incidents"],
        "rss": ["incidents"],
        "gcp": ["components", "regions", "incidents"],
        "instatus": ["incidents", "maintenance", "impact"],
    }
    return {
        "batch": row["Batch"],
        "accepted": row["Accepted"].lower() == "yes",
        "draft": {
            "schemaVersion": 1, "id": slug, "name": row["Provider"],
            "category": row["Category"], "homepage": row["Observed redirect"] or row["Discovery URL"],
            "sources": [{
                "key": "public", "adapter": adapter, "endpoint": row["Feed URL"],
                "coverage": "events" if adapter in ("atom", "rss", "gcp", "azure") else "snapshot",
                "capabilities": capabilities[adapter], "intervalSeconds": interval,
                "minimumSeconds": interval, "requestsPerHour": cap, "staleAfterSeconds": interval * 3,
            }],
            "review": {
                "termsUrl": review_url,
                "reviewedOn": "2026-12-15" if row["Target"] == "Pilot" else "2026-12-16", "textPolicy": "facts-only",
                "evidence": "Offline draft only. " + row["Terms and polling review"],
            },
        },
    }


review_batches = {
    "--b01-b03": ("B01", "B02", "B03"),
    "--b04-b07": ("B04", "B05", "B06", "B07"),
    "--b08-b11": ("B08", "B09", "B10", "B11"),
}


def review(row):
    if row["Feed URL"] == "pending":
        return {"batch": row["Batch"], "blocked": row["ID"], "accepted": row["Accepted"].lower() == "yes"}
    return candidate(row)


if __name__ == "__main__":
    with register.open(newline="", encoding="utf-8") as source:
        rows = csv.DictReader(source)
        if not sys.argv[1:]:
            selected = [row for row in rows if row["Target"] == "Pilot"]
        elif sys.argv[1:] == ["--b11-reserve"]:
            selected = [row for row in rows if row["ID"] == "hugging-face" and row["Target"] == "Reserve"]
        elif len(sys.argv) == 2 and sys.argv[1] in review_batches:
            selected = [row for row in rows if row["Batch"] in review_batches[sys.argv[1]]]
        else:
            raise SystemExit("Expected --b01-b03, --b04-b07, --b08-b11 or --b11-reserve")
        print(json.dumps([review(row) for row in selected]))
