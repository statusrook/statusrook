"""Build the public, data-only portion of a release from a pinned Git tree."""
import ipaddress
import json
import re
import subprocess
from urllib.parse import urlsplit

# Changes to this list require review of the entire document, including examples.
DOCUMENTS = (
    "docs/api/README.md",
    "docs/architecture/notifications.md",
    "docs/installation/README.md",
    "docs/security/identity.md",
)
FIELDS = {"id", "name", "category", "aliases", "homepage", "capabilities"}
PRIVATE = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:postgres(?:ql)?|https?)://[^/\s]+@|"
    r"\b(?:sr_[\w-]{43}|gh[pousr]_[\w-]{20,}|github_pat_[\w-]{20,})\b|"
    r"https://(?:hooks\.slack\.com/services/|discord\.com/api/(?:v\d+/)?webhooks/)|"
    r"[?&](?:sig|access_token|token|key)=|(?-i:/Users/)[^/\s]+/|/home/[^/\s]+/|STATUSROOK_CANARY_",
    re.I,
)


def check(ok):
    if not ok:
        raise ValueError("Unsafe or inconsistent public release data")


def canonical(data):
    return (json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()


def validate(data, sha):
    check(isinstance(data, dict) and set(data) == {"schemaVersion", "sha", "providers", "docs"})
    check(data["schemaVersion"] == 1 and data["sha"] == sha and re.fullmatch("[0-9a-f]{40}", sha))
    check(isinstance(data["docs"], dict) and set(data["docs"]) == set(DOCUMENTS))
    for body in data["docs"].values():
        check(isinstance(body, str) and body.strip() and "\x00" not in body and not PRIVATE.search(
            body.replace("postgresql://statusrook_app:PASSWORD@db.example.org:5432/", "")))
    check(isinstance(data["providers"], list))
    seen = set()
    for item in data["providers"]:
        check(isinstance(item, dict) and FIELDS - {"aliases"} <= set(item) <= FIELDS)
        key = item["id"]
        check(isinstance(key, str) and re.fullmatch(r"[a-z][a-z0-9-]{1,62}", key) and key not in seen)
        seen.add(key)
        check(isinstance(item.get("aliases", []), list) and isinstance(item["capabilities"], list))
        for label in [item["name"], item["category"], *item.get("aliases", []), *item["capabilities"]]:
            check(isinstance(label, str) and 0 < len(label) <= 120 and not re.search(r"[<>\x00-\x1f]", label))
        check(isinstance(item["homepage"], str))
        home = urlsplit(item["homepage"])
        check(home.scheme == "https" and home.hostname and home.netloc == home.hostname
              and re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", home.hostname)
              and not home.hostname.endswith((".internal", ".local", ".localhost"))
              and not home.query and not home.fragment and not re.search(r"[\\\s]", item["homepage"]))
        try:
            ipaddress.ip_address(home.hostname)
        except ValueError:
            pass
        else:
            raise ValueError("IP literal in public metadata")
        check(not PRIVATE.search(canonical(item).decode()))
    check(len(canonical(data)) <= 8 * 1024 * 1024)


def git(*args):
    return subprocess.check_output(["git", *args])


def documents(sha):
    check(re.fullmatch("[0-9a-f]{40}", sha))
    docs = {}
    for name in DOCUMENTS:
        entry = git("ls-tree", sha, "--", name)
        check(entry.startswith(b"100644 blob "))
        docs[name] = git("show", sha + ":" + name).decode()
    return docs


def build(sha):
    from contracts import catalog
    docs = documents(sha)
    # The schema validator reads files. Bind every input to this checkout, including
    # ignored or untracked definitions, before exporting its public projection.
    from pathlib import Path
    paths = ["providers/schema.json", "docs/providers/adapters.md", "docs/providers/candidates.csv"]
    paths.append("providers/approved.json")
    paths.extend(str(p) for p in Path("providers").rglob("*")
                 if p.suffix in (".json", ".yaml", ".yml") and p.name not in ("schema.json", "approved.json"))
    check(not git("diff", "--name-only", sha, "--", "providers"))
    for path in paths:
        check(git("ls-tree", sha, "--", path).startswith(b"100644 blob "))
        check(git("show", sha + ":" + path) == Path(path).read_bytes())
    data = {"schemaVersion": 1, "sha": sha, "providers": catalog(), "docs": docs}
    validate(data, sha)
    return data


def verify(data, sha):
    validate(data, sha)
    check(data["docs"] == documents(sha))


if __name__ == "__main__":
    import argparse
    import sys

    parser = argparse.ArgumentParser(description="Reproduce the public export from the checked-out revision")
    parser.add_argument("sha")
    parser.add_argument("--version", help="Include a stable tag, e.g. v1.2.3")
    args = parser.parse_args()
    check(git("rev-parse", "HEAD").decode().strip() == args.sha)
    result = build(args.sha)
    if args.version is not None:
        check(re.fullmatch(r"v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", args.version))
        result["version"] = args.version
    encoded = canonical(result)
    check(len(encoded) <= 8 * 1024 * 1024)
    sys.stdout.buffer.write(encoded)
