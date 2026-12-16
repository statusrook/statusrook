"""Build review-only inputs from the registered pilot leads. No network or shipped files."""
import csv
import json
import re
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
    capabilities = {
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
                "coverage": "events" if adapter in ("atom", "gcp") else "snapshot",
                "capabilities": capabilities[adapter], "intervalSeconds": interval,
                "minimumSeconds": interval, "requestsPerHour": cap, "staleAfterSeconds": interval * 3,
            }],
            "review": {
                "termsUrl": terms[slug], "reviewedOn": "2026-12-15", "textPolicy": "facts-only",
                "evidence": "Offline draft only. " + row["Terms and polling review"],
            },
        },
    }


if __name__ == "__main__":
    with register.open(newline="", encoding="utf-8") as source:
        print(json.dumps([candidate(row) for row in csv.DictReader(source) if row["Target"] == "Pilot"]))
