"""Build review-only inputs from the registered provider leads. No network or shipped files."""
import csv
import json
import re
import sys
from pathlib import Path

register = Path(__file__).resolve().parents[2] / "docs/providers/candidates.csv"
terms = {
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
                "coverage": "events" if adapter in ("atom", "gcp", "azure") else "snapshot",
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


if __name__ == "__main__":
    with register.open(newline="", encoding="utf-8") as source:
        rows = csv.DictReader(source)
        if sys.argv[1:] == ["--b04-b07"]:
            print(json.dumps([candidate(row) for row in rows if row["Batch"] in ("B04", "B05", "B06", "B07")]))
        elif sys.argv[1:] == ["--b01-b03"]:
            print(json.dumps([candidate(row) if row["Feed URL"] != "pending" else
                              {"batch": row["Batch"], "blocked": row["ID"], "accepted": row["Accepted"] == "yes"}
                              for row in rows if row["Batch"] in ("B01", "B02", "B03")]))
        elif not sys.argv[1:]:
            print(json.dumps([candidate(row) for row in rows if row["Target"] == "Pilot"]))
        else:
            raise SystemExit("Expected --b01-b03 or --b04-b07")
