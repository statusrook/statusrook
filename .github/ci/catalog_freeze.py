"""Reproduce the catalog inventory; beta acceptance never grants stable approval."""
import csv
import hashlib
import io
import json
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit

import public_export

TARGET = "docs/providers/catalog-freeze.json"
REGISTER = "docs/providers/candidates.csv"
REVIEW_FIELDS = ("Terms and polling review", "Feed URL", "Minimum cadence",
                 "Text retention rights", "Fixture review")
UNRESOLVED = ("hold:", "pending", "unconfirmed", "proposed ", "disabled", "blocked:",
              "synthetic only", "synthetic transitions only")


def encoded(data):
    return (json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode()


def build(sha=None):
    def read(path):
        if sha:
            entry = public_export.git("ls-tree", sha, "--", path)
            if not entry.startswith(b"100644 blob "):
                raise ValueError("Expected a tracked regular catalog file: " + path)
            return public_export.git("show", sha + ":" + path)
        if Path(path).is_symlink():
            raise ValueError("Catalog symlink: " + path)
        return Path(path).read_bytes()

    paths = public_export.git("ls-tree", "-r", "--name-only", sha, "--", "providers").decode().splitlines() if sha else [
        p.as_posix() for p in Path("providers").rglob("*.json")]
    paths = sorted(p for p in paths if p.startswith("providers/") and p.count("/") == 2 and p.endswith(".json"))
    rows = list(csv.DictReader(io.StringIO(read(REGISTER).decode())))
    if len({r["ID"] for r in rows}) != len(rows):
        raise ValueError("Duplicate register ID")
    register = {r["ID"]: r for r in rows}
    approvals = json.loads(read("providers/approved.json"))
    providers, endpoints, groups = [], set(), {}
    for path in paths:
        body = read(path)
        item = json.loads(body)
        row = register[item["id"]]
        if item["id"] not in approvals or row["Accepted"] not in ("yes", "beta"):
            raise ValueError("Missing catalog approval: " + item["id"])
        unresolved = [f for f in REVIEW_FIELDS if not row[f].strip() or row[f].strip().lower().startswith(UNRESOLVED)]
        if row["Accepted"] != "yes":
            unresolved.insert(0, "Stable approval")
        quota = set()
        for source in item["sources"]:
            endpoint = source["endpoint"]
            if endpoint in endpoints:
                raise ValueError("Duplicate polling endpoint: " + endpoint)
            endpoints.add(endpoint)
            url = urlsplit(endpoint)
            group = source.get("quotaGroup") or f"{url.scheme}://{url.netloc}"
            quota.add(group)
            groups.setdefault(group, set()).add(item["id"])
        providers.append(dict(id=item["id"], category=item["category"], path=path,
                              sha256=hashlib.sha256(body).hexdigest(), definitionDigest=approvals[item["id"]],
                              acceptance=row["Accepted"], adapters=sorted({s["adapter"] for s in item["sources"]}),
                              quotaGroups=sorted(quota), unresolved=unresolved))
    if len(providers) != len(approvals) or len({p["id"] for p in providers}) != len(providers):
        raise ValueError("Catalog and approval manifest differ")
    categories = dict(sorted(Counter(p["category"] for p in providers).items()))
    approved = sum(not p["unresolved"] for p in providers)
    shared = {k: sorted(v) for k, v in sorted(groups.items()) if len(v) > 1}
    return dict(schemaVersion=1, providerCount=len(providers), stableApprovedCount=approved,
                stableReady=approved == len(providers) and approved >= 100 and
                {"isp", "payments", "cloud", "saas"} <= categories.keys() and not shared,
                categories=categories, adapterFamilies=dict(sorted(Counter(a for p in providers for a in p["adapters"]).items())),
                quotaGroupCount=len(groups), sharedQuotaGroups=shared,
                inputsSha256={p: hashlib.sha256(read(p)).hexdigest() for p in
                              (REGISTER, "providers/approved.json", "providers/schema.json")}, providers=providers)


def check(sha=None):
    data = build(sha)
    actual = public_export.git("show", sha + ":" + TARGET) if sha else Path(TARGET).read_bytes()
    if actual != encoded(data):
        raise ValueError("Catalog freeze differs; review changes and run catalog_freeze.py --write")
    return data


def require_stable(sha, providers):
    data = check(sha)
    if {p["id"] for p in providers} != {p["id"] for p in data["providers"]}:
        raise ValueError("Signed catalog differs from frozen catalog")
    if not data["stableReady"]:
        raise ValueError(f"Stable catalog is not approved: {data['stableApprovedCount']}/{data['providerCount']} resolved provider reviews")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--write", action="store_true")
    group.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.write:
        data = build()
        Path(TARGET).write_bytes(encoded(data))
    else:
        data = check()
    print(f"Frozen {data['providerCount']} providers, {data['quotaGroupCount']} quota groups; stable reviews {data['stableApprovedCount']}/{data['providerCount']}")
