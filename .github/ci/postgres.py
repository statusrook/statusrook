"""Scan the pinned database on both platforms. Never blanket-ignore Go version findings."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

import yaml

GO_IMAGE = "golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa"
GO_CHECK = "golang.org/x/vuln/cmd/govulncheck@v1.11.0"


def stream(text):
    decoder = json.JSONDecoder()
    result = []
    while text.strip():
        value, end = decoder.raw_decode(text.lstrip())
        result.append(value)
        text = text.lstrip()[end:]
    return result


def classify(report, go):
    config = next((r["config"] for r in go if "config" in r), {})
    if config.get("scan_level") != "symbol" or config.get("scan_mode") != "binary":
        raise ValueError("A successful binary symbol scan is required")
    advisories = {r["osv"]["id"]: r["osv"] for r in go if "osv" in r}
    absent, present = set(), set()
    for row in go:
        if "finding" not in row:
            continue
        finding = row["finding"]
        aliases = advisories[finding["osv"]].get("aliases", [])
        target = present if any(f.get("function") for f in finding["trace"]) else absent
        target.update(aliases)
    parsed_packages = any(frame.get("package") for row in go if "finding" in row
                          for frame in row["finding"]["trace"])
    assessed = set()
    for result in report.get("Results", []):
        for vuln in result.get("Vulnerabilities", []):
            identity = vuln["VulnerabilityID"]
            if (result.get("Type") != "gobinary" or result.get("Target") != "usr/local/bin/gosu"
                    or vuln.get("PkgName") != "stdlib" or identity not in absent or identity in present):
                raise ValueError("Unresolved database vulnerability: " + identity)
            assessed.add(identity)
    if assessed and not parsed_packages:
        raise ValueError("Module-only fallback cannot establish absent symbols")
    return sorted(assessed)


def run(*args):
    return subprocess.check_output(args, text=True)


def platforms(index):
    children = {}
    for item in index.get("manifests", []):
        platform = item.get("platform", {})
        arch = platform.get("architecture")
        if platform.get("os") != "linux" or arch not in ("amd64", "arm64"):
            continue
        digest = item.get("digest", "")
        if arch in children or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError("Invalid or duplicate database platform")
        children[arch] = digest
    if set(children) != {"amd64", "arm64"}:
        raise ValueError("Database index must contain AMD64 and ARM64")
    return children


def database_image(value):
    if not re.fullmatch(r"(?:postgres:17-alpine|statusrook/postgres:candidate-[0-9]+-[0-9]+)@sha256:[0-9a-f]{64}", value):
        raise ValueError("Expected a pinned upstream or qualified StatusRook PostgreSQL index")
    return value


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--compose", default="docker-compose.yml")
    parser.add_argument("--image", help="Pinned database candidate to qualify before updating Compose")
    args = parser.parse_args()
    image = database_image(args.image or yaml.safe_load(Path(args.compose).read_text())["services"]["postgres"]["image"])
    children = platforms(json.loads(run("docker", "buildx", "imagetools", "inspect", image, "--raw")))
    for arch in ("amd64", "arm64"):
        platform_image = image.split("@", 1)[0] + "@" + children[arch]
        with tempfile.TemporaryDirectory(prefix="statusrook-pg-scan-") as directory:
            path = Path(directory)
            run("docker", "pull", "--platform", "linux/" + arch, platform_image)
            subprocess.run(["trivy", "image", "--platform", "linux/" + arch, "--scanners", "vuln",
                            "--severity", "HIGH,CRITICAL", "--no-progress", "--format", "json",
                            "--output", str(path / "trivy.json"), platform_image], check=True)
            container = run("docker", "create", "--platform", "linux/" + arch, platform_image, "true").strip()
            if not re.fullmatch(r"[a-f0-9]{64}", container):
                raise ValueError("Unexpected inspection container ID")
            try:
                run("docker", "cp", container + ":/usr/local/bin/gosu", str(path / "gosu"))
            finally:
                run("docker", "rm", container)
            go = stream(run("docker", "run", "--rm", "--read-only", "--tmpfs", "/tmp", "-v", "/go",
                            "-e", "GOCACHE=/go/cache", "-e", "GOPATH=/go", "-e", "GOTOOLCHAIN=local",
                            "-v", directory + ":/work:ro", GO_IMAGE, "sh", "-ec",
                            "go install " + GO_CHECK + "; /go/bin/govulncheck -mode=binary -json /work/gosu"))
            report = json.loads((path / "trivy.json").read_text())
            if report.get("Metadata", {}).get("OS", {}).get("Family") != "alpine":
                raise ValueError("Database OS inventory was not detected")
            assessed = classify(report, go)
            print(json.dumps({"image": image, "platformImage": platform_image, "arch": arch, "gosuSha256": hashlib.sha256((path / "gosu").read_bytes()).hexdigest(),
                              "goScanner": GO_CHECK, "goConfig": next(r["config"] for r in go if "config" in r),
                              "unresolvedHighCritical": 0, "absentVulnerableSymbols": assessed}), flush=True)


if __name__ == "__main__":
    main()
