"""Offline validation of the published API and the data-only provider catalog."""
import csv
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from openapi_spec_validator import validate


class DefinitionLoader(yaml.SafeLoader):
    def compose_node(self, parent, index):
        event = self.peek_event()
        if getattr(event, "anchor", None) or getattr(event, "tag", None):
            raise ValueError("YAML anchors, aliases and explicit tags are prohibited")
        return super().compose_node(parent, index)

    def construct_mapping(self, node, deep=False):
        keys = [self.construct_object(key) for key, _ in node.value]
        if any(type(k) is not str or k in ("__proto__", "prototype", "constructor", "<<")
               for k in keys) or len(keys) != len(set(keys)):
            raise ValueError("Unsafe or repeated mapping key")
        return super().construct_mapping(node, deep)


def parse(path, validator):
    if path.is_symlink() or path.stat().st_size > 32768:
        raise ValueError(f"Unsafe source {path}")
    if path.suffix == ".json":
        json.loads(path.read_text())
    item = yaml.load(path.read_text(), Loader=DefinitionLoader)
    validator.validate(item)
    expected = Path("providers", item["category"], item["id"] + path.suffix)
    if path.suffix not in (".json", ".yaml", ".yml") or path != expected:
        raise ValueError(f"Expected {expected}")
    keys = set()
    for source in item["sources"]:
        url = urlsplit(source["endpoint"])
        if (not url.hostname or url.username is not None or url.password is not None
                or url.fragment or url.port not in (None, 443)):
            raise ValueError(f"Invalid URL in {path}")
        interval = source["intervalSeconds"]
        if (source["key"] in keys or interval < source["minimumSeconds"]
                or interval * source["requestsPerHour"] < 3600
                or source["staleAfterSeconds"] < 2 * interval):
            raise ValueError(f"Invalid cadence or duplicate source in {path}")
        keys.add(source["key"])
    return {k: item[k] for k in ("id", "category", "name", "homepage", "aliases") if k in item} | {
        "capabilities": sorted({v for source in item["sources"] for v in source["capabilities"]})
    }


def approved_ids(rows):
    seen = set()
    approved = set()
    for row in rows:
        slug = row["ID"]
        if not slug or slug in seen:
            raise ValueError(f"Missing or duplicate provider ID: {slug}")
        seen.add(slug)
        decision = row["Accepted"].strip().lower()
        if decision not in ("yes", "no", "beta"):
            raise ValueError(f"Invalid approval for {slug}")
        if decision == "no":
            continue
        if decision == "beta":
            if not row["Feed URL"].startswith("https://"):
                raise ValueError(f"Missing beta endpoint for {slug}")
            approved.add(slug)
            continue
        for field in ("Terms and polling review", "Feed URL", "Minimum cadence",
                      "Text retention rights", "Fixture review"):
            value = row[field].strip().lower()
            if not value or value.startswith(("hold:", "pending", "unconfirmed", "proposed ",
                                              "disabled", "blocked:", "synthetic only", "synthetic transitions only")):
                raise ValueError(f"Unresolved {field} for {slug}")
        approved.add(slug)
    return approved


def catalog():
    schema = json.loads(Path("providers/schema.json").read_text())
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    example = Path("docs/providers/adapters.md").read_text().split("```yaml")[1].split("```")[0]
    validator.validate(yaml.load(example, Loader=DefinitionLoader))
    records = []
    with open("docs/providers/candidates.csv", newline="") as f:
        approved = approved_ids(csv.DictReader(f))
    paths = [p for p in Path("providers").rglob("*") if p.suffix in (".json", ".yaml", ".yml")
             and p.name not in ("schema.json", "approved.json")]
    for path in sorted(paths):
        item = parse(path, validator)
        if item["id"] not in approved:
            raise ValueError(f"Missing provider approval record for {path}")
        records.append(item)
    if len(records) != len({item["id"] for item in records}):
        raise ValueError("Repeated provider ID")
    missing = approved.difference(item["id"] for item in records)
    if missing:
        raise ValueError(f"Missing approved definitions: {sorted(missing)}")
    return records


if __name__ == "__main__":
    api = json.loads(Path("docs/api/openapi.json").read_text())
    validate(api)
    example = Path("docs/api/README.md").read_text().split("```json")[1].split("```")[0]
    Draft202012Validator(api["components"]["schemas"]["Overview"]).validate(json.loads(example))
    for path in Path("docs").rglob("*.md"):
        for link in re.findall(r"\]\(([^)]+)\)", path.read_text()):
            if not link.startswith(("https://", "http://", "#")) and not (path.parent / link.split("#")[0]).exists():
                raise ValueError(f"Missing link {link} in {path}")
    print(f"Validated {len(api['paths'])} API paths and {len(catalog())} provider definitions")
