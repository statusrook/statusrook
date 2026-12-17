"""Build review-only inputs from the registered pilot leads. No network or shipped files."""
import csv
import json
import re
import sys
from pathlib import Path

register = Path(__file__).resolve().parents[2] / "docs/providers/candidates.csv"
terms = {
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
    interval, cap = map(int, re.fullmatch(r"proposed (\d+) s; (\d+)/hour", row["Minimum cadence"]).groups())
    review_url = terms.get(slug)
    if row["Target"] == "Stable":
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
            "category": row["Category"], "homepage": row["Discovery URL"],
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
        if sys.argv[1:] == ["--b01-b03"]:
            print(json.dumps([candidate(row) if row["Feed URL"] != "pending" else
                              {"batch": row["Batch"], "blocked": row["ID"], "accepted": row["Accepted"] == "yes"}
                              for row in rows if row["Batch"] in ("B01", "B02", "B03")]))
        else:
            print(json.dumps([candidate(row) for row in rows if row["Target"] == "Pilot"]))
