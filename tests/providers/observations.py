"""Validate a sanitized, previously authorized B04–B11 observation log offline."""
import argparse
import csv
import hashlib
import json
from datetime import datetime, timedelta, timezone

from pilots import candidate, register, review_batches


def verify(row, records, now):
    if row["Feed URL"] == "pending" or row["Minimum cadence"] == "disabled":
        raise ValueError("No verified feed")
    source = candidate(row)["draft"]["sources"][0]
    endpoint = hashlib.sha256(source["endpoint"].encode()).hexdigest()
    window = []
    first = previous = None
    snapshots = unchanged = 0
    for number, entry in enumerate(records, 1):
        if not isinstance(entry, dict) or set(entry) != {"provider", "endpointSha256", "utc", "result"}:
            raise ValueError(f"Unexpected fields on line {number}")
        if entry["provider"] != row["ID"] or entry["endpointSha256"] != endpoint:
            raise ValueError(f"Source mismatch on line {number}")
        when = datetime.strptime(entry["utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        if when > now:
            raise ValueError("Future observation")
        if previous:
            elapsed = (when - previous).total_seconds()
            if elapsed < source["minimumSeconds"]:
                raise ValueError("Observations too close together")
            if elapsed >= source["staleAfterSeconds"]:
                raise ValueError("Gap in fresh coverage")
        window = [t for t in window if t > when - timedelta(hours=1)]
        window.append(when)
        if len(window) > source["requestsPerHour"]:
            raise ValueError("Hourly budget exceeded")
        if entry["result"] == "valid":
            snapshots += 1
        elif entry["result"] == "unchanged" and snapshots:
            unchanged += 1
        else:
            raise ValueError("Expected validated snapshot or conditional hit with a baseline")
        first = first or when
        previous = when
    if not first or previous - first < timedelta(hours=24):
        raise ValueError("Less than 24 hours of observations")
    return {"provider": row["ID"], "valid": snapshots, "unchanged": unchanged,
            "hours": (previous - first).total_seconds() / 3600}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("provider")
    parser.add_argument("log", type=argparse.FileType("r", encoding="utf-8"))
    args = parser.parse_args()
    with register.open(newline="", encoding="utf-8") as handle:
        row = next((r for r in csv.DictReader(handle) if r["ID"] == args.provider
                    and (r["Batch"] in review_batches["--b04-b07"] + review_batches["--b08-b11"]
                         or r["ID"] == "hugging-face")), None)
    if not row:
        parser.error("Unknown provider for these batches")
    try:
        print(json.dumps(verify(row, (json.loads(line) for line in args.log), datetime.now(timezone.utc))))
    except (ValueError, TypeError):
        parser.error("Invalid observation log, source, cadence or coverage")
