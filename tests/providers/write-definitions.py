"""Generate the complete candidate catalog without changing release approvals."""
import csv
import json
import sys
from pathlib import Path
from pilots import register, candidate

root = register.parents[2] / "catalog/candidates"
if sys.argv[1:] not in ([], ["--check"]):
    raise SystemExit("Expected --check or no arguments")
expected = set()
for row in csv.DictReader(register.open()):
    if row["Feed URL"] == "pending":
        continue
    row = dict(row)
    if row["Minimum cadence"] == "disabled":
        row["Minimum cadence"] = "proposed 900 s; 4/hour"
    custom = row["Adapter lead or next check"]
    if custom in ("postmark", "oci", "heroku", "zendesk"):
        # Build the common metadata, then select the dedicated parser.
        row["Adapter lead or next check"] = "atom" if custom == "zendesk" else "instatus"
    item = candidate(row)["draft"]
    source = item["sources"][0]
    if item["id"] == "hugging-face":
        source["adapter"] = "rss"
    if item["id"] == "redis-cloud":
        source["adapter"] = "redis-rss"
    if custom in ("postmark", "oci", "heroku", "zendesk"):
        source["adapter"] = custom
        source["capabilities"] = ["incidents"] if custom == "zendesk" else (["impact"] if custom == "postmark" else ["components", "impact"])
    if custom in ("postmark", "oci", "heroku", "zendesk"):
        item["review"]["termsUrl"] = row["Discovery URL"]
    item["review"]["evidence"] = "Candidate implementation. " + row["Terms and polling review"]
    if not item["review"]["termsUrl"]:
        item["review"]["termsUrl"] = row["Discovery URL"]
    path = root / item["category"] / (item["id"] + ".yaml")
    expected.add(path)
    content = json.dumps(item, indent=2) + "\n"
    if sys.argv[1:]:
        if not path.exists() or path.read_text() != content:
            raise SystemExit(f"Stale candidate definition: {item['id']}")
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
if set(root.rglob("*.yaml")) != expected:
    raise SystemExit("Unexpected candidate definitions")
print(f"Validated {len(expected)} candidate definitions")
