"""Registry operations for GitHub-hosted runners. Never execute a release input."""
import public_export
import catalog_freeze
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen
from pathlib import Path

REPO = "statusrook/statusrook"
API = f"repos/{REPO}"
DIR = Path("evidence")
SERVICES = ("app", "collector")
ARCHES = ("amd64", "arm64")
ISSUER = "https://token.actions.githubusercontent.com"
IDENTITY = f"https://github.com/{REPO}/.github/workflows/ci.yml@refs/heads/main"
TRUST = ["--certificate-identity", IDENTITY, "--certificate-oidc-issuer", ISSUER]
STABLE_TRUST = ["--certificate-identity", IDENTITY.replace("/ci.yml@", "/stable.yml@"),
                "--certificate-oidc-issuer", ISSUER]
GIT_SHA = r"[a-f0-9]{40}"
DIGEST = r"sha256:[a-f0-9]{64}"


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def run(*args):
    subprocess.run(args, check=True)


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def api(path):
    return json.loads(output("gh", "api", f"{API}/{path}"))


def write(name, obj):
    (DIR / name).write_bytes(public_export.canonical(obj))


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def version(value):
    require(re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", value), "Expected X.Y.Z")
    return tuple(map(int, value.split(".")))


def image(service):
    return f"statusrook/{service}"


def inspect(ref):
    return output("docker", "buildx", "imagetools", "inspect", ref,
                  "--format", "{{.Manifest.Digest}}")


def platforms(ref, client=("docker",)):
    manifest = json.loads(output(*client, "buildx", "imagetools", "inspect", ref, "--raw"))
    children = {}
    for desc in manifest["manifests"]:
        platform = desc.get("platform", {})
        if platform.get("os") == "linux":
            arch = platform["architecture"]
            require(arch not in children and re.fullmatch(DIGEST, desc["digest"]), "Bad child digest")
            children[arch] = desc["digest"]
    require(set(children) == set(ARCHES), "Expected exactly linux/amd64 and linux/arm64")
    return children


def scan(service, index, export=True):
    require(service in SERVICES and re.fullmatch(DIGEST, index), "Invalid build output")
    DIR.mkdir(exist_ok=True)
    children = platforms(f"{image(service)}@{index}")
    for arch, child in children.items():
        target = f"{image(service)}@{child}"
        common = ["trivy", "image", "--no-progress", "--platform", f"linux/{arch}"]
        run(*common, "--severity", "HIGH,CRITICAL", "--exit-code", "1", target)
        if export:
            run(*common, "--format", "spdx-json", "--output", DIR / f"{service}-{arch}.spdx.json", target)
    if export:
        write(service + ".platforms.json", children)
        (DIR / (service + ".digest")).write_text(index + "\n")
    return children


def sign(filename):
    run("cosign", "sign-blob", "--yes", "--bundle", DIR / (filename + ".sigstore.json"), DIR / filename)


def sign_release_file(filename):
    sign(filename)
    run("cosign", "verify-blob", "--bundle", DIR / (filename + ".sigstore.json"),
        *STABLE_TRUST, DIR / filename)


def verify_image(target, wait_for_upload=False):
    command = ("cosign", "verify", *TRUST, target)
    if not wait_for_upload:
        run(*command)
        return
    # Docker Hub can acknowledge an upload before referrer discovery sees it.
    # Retry only the exact absence result, never an invalid signature/identity.
    for delay in (0, 5, 10, 20):
        if delay:
            time.sleep(delay)
        result = subprocess.run(command, capture_output=True, text=True)
        print(result.stdout, end="")
        print(result.stderr, end="", file=sys.stderr)
        if result.returncode == 0:
            return
        missing = result.stderr.strip().splitlines() == [
            "Error: no signatures found", "error during command execution: no signatures found"]
        if result.returncode != 10 or not missing:
            result.check_returncode()
    result.check_returncode()


def existing(ref):
    proc = subprocess.run(["docker", "buildx", "imagetools", "inspect", ref, "--format",
                           "{{.Manifest.Digest}}"], text=True, capture_output=True)
    if proc.returncode:
        if re.search("not found|manifest unknown|no such manifest", proc.stderr, re.I):
            return None
        raise RuntimeError(proc.stderr)
    result = proc.stdout.strip()
    require(re.fullmatch(DIGEST, result), "Cannot identify existing tag")
    return result


def retag(service, index, tag):
    target = f"{image(service)}:{tag}"
    run("docker", "buildx", "imagetools", "create", "--tag", target, f"{image(service)}@{index}")
    require(inspect(target) == index, "Digest changed on promotion")


def check_immutable(images, immutable):
    missing = []
    for service in SERVICES:
        old = existing(f"{image(service)}:{immutable}")
        require(old in (None, images[service]), f"Conflicting tag {immutable}")
        if old is None:
            missing.append(service)
    return missing


def promote_pair(images, immutable, moving):
    for service in check_immutable(images, immutable):
        retag(service, images[service], immutable)
    previous = {s: existing(f"{image(s)}:{moving}") for s in SERVICES}
    try:
        for service in SERVICES:
            if previous[service] != images[service]:
                retag(service, images[service], moving)
        # Validate an anonymous client sees both tags.
        with tempfile.TemporaryDirectory() as config:
            # Desktop installs Buildx under the user's Docker config. Preserve
            # only that executable; never inherit auths or credential helpers.
            plugin = Path(os.environ.get("DOCKER_CONFIG", Path.home() / ".docker")) / "cli-plugins/docker-buildx"
            if plugin.is_file():
                (Path(config) / "cli-plugins").mkdir()
                (Path(config) / "cli-plugins/docker-buildx").symlink_to(plugin.resolve())
            for service in SERVICES:
                for tag in (immutable, moving):
                    ref = f"{image(service)}:{tag}"
                    require(output("docker", "--config", config, "buildx", "imagetools", "inspect",
                                   ref, "--format", "{{.Manifest.Digest}}") == images[service],
                            f"Anonymous digest mismatch on {ref}")
                    if moving in ("stg", "beta", "latest"):
                        client = ("docker", "--config", config)
                        children = platforms(ref, client)
                        for arch in ARCHES:
                            run(*client, "pull", "--platform", f"linux/{arch}", ref)
                            print(f"Anonymous pull {ref} linux/{arch} {children[arch]}")
                        require(output(*client, "buildx", "imagetools", "inspect", ref,
                                       "--format", "{{.Manifest.Digest}}") == images[service],
                                f"Tag changed during pull: {ref}")
    except Exception:
        print(f"Prior {moving} digests: {previous}", file=sys.stderr)
        for service, prior in previous.items():
            if prior and existing(f"{image(service)}:{moving}") == images[service]:
                retag(service, prior, moving)
        raise


def beta_evidence(service, target):
    # Resolve attestations through the signed, immutable index, never a moving tag.
    provenance = json.loads(output("docker", "buildx", "imagetools", "inspect", target,
                                   "--format", "{{json .Provenance}}"))
    for arch in ARCHES:
        record = provenance.get(f"linux/{arch}", {}).get("SLSA") or {}
        require(record.get("buildDefinition") and record.get("runDetails"),
                f"Missing build provenance for {service} {arch}")
        sbom = json.loads((DIR / f"{service}-{arch}.spdx.json").read_text())
        require(sbom.get("SPDXID") == "SPDXRef-DOCUMENT" and sbom.get("packages"),
                f"Missing SPDX package evidence for {service} {arch}")
    write(service + ".provenance.json", provenance)


def check_candidate_signature(channel):
    trust = TRUST if channel == "beta" else [
        "--certificate-identity", IDENTITY.replace("refs/heads/main", "refs/heads/stg"),
        "--certificate-oidc-issuer", ISSUER]
    candidate = DIR / "candidate.json"
    verify = ("cosign", "verify-blob", "--bundle", DIR / "candidate.json.sigstore.json", *trust)
    run(*verify, candidate)
    with tempfile.TemporaryDirectory() as tmp:
        altered = Path(tmp) / "candidate.json"
        data = json.loads(candidate.read_bytes())
        data["attempt"] += 1
        altered.write_bytes(public_export.canonical(data))
        try:
            run(*verify, altered)
        except subprocess.CalledProcessError:
            # Recheck the original so a broken verifier cannot satisfy the negative test.
            run(*verify, candidate)
        else:
            raise ValueError("Signature accepted substituted candidate")


def push_channel():
    channels = {"refs/heads/stg": "stg", "refs/heads/main": "beta"}
    ref = os.environ["GITHUB_REF"]
    require(os.environ["GITHUB_EVENT_NAME"] == "push" and os.environ["GITHUB_REPOSITORY"] == REPO
            and ref in channels, "Expected upstream stg or main push")
    return channels[ref]


def publish():
    channel = push_channel()
    ref = os.environ["GITHUB_REF"].removeprefix("refs/heads/")
    sha = os.environ["GITHUB_SHA"]
    data = public_export.build(sha)
    inputs = {s + suffix for s in SERVICES for suffix in
              (".platforms.json", ".digest", "-amd64.spdx.json", "-arm64.spdx.json")}
    require(not DIR.is_symlink() and {p.name for p in DIR.iterdir()} == inputs and
            all(p.is_file() and not p.is_symlink() for p in DIR.iterdir()), "Unexpected build evidence")
    images = {}
    for s in SERVICES:
        index = (DIR / (s + ".digest")).read_text().strip()
        require(re.fullmatch(DIGEST, index), "Malformed digest")
        target = f"{image(s)}@{index}"
        require(platforms(target) == json.loads((DIR / (s + ".platforms.json")).read_text()), "Platform mismatch")
        run("cosign", "sign", "--yes", target)
        if channel == "beta":
            verify_image(target, wait_for_upload=True)
            beta_evidence(s, target)
        images[s] = index
    write("catalog.json", data)
    for name in ["docker-compose.yml", "docker-compose-external.yml", ".env.example", "init-roles.sql", "init-secrets.mjs", "NOTICE"]:
        target = "env.example" if name == ".env.example" else name
        require(public_export.git("ls-tree", sha, "--", name).startswith((b"100644 blob ", b"100755 blob ")),
                "Unsafe deployment asset")
        (DIR / target).write_bytes(public_export.git("show", sha + ":" + name))
    env = (DIR / "env.example").read_text()
    for service, index in images.items():
        key = service.upper() + "_IMAGE"
        env, count = re.subn(f"^{key}=.*$", f"{key}={image(service)}@{index}", env, flags=re.M)
        require(count == 1, "Expected exactly one image setting")
    (DIR / "env.example").write_text(env)
    write("candidate.json", {
        "revision": sha, "channel": channel, "run": int(os.environ["GITHUB_RUN_ID"]),
        "attempt": int(os.environ["GITHUB_RUN_ATTEMPT"]), "repository": REPO,
        "images": images, "files": {p.name: digest(p) for p in DIR.iterdir()},
    })
    sign("candidate.json")
    check_candidate_signature(channel)
    require(api(f"commits/{ref}")["sha"] == sha, "Branch advanced during build")
    promote_pair(images, channel + "-" + sha, channel)


def validate_evidence(sha, run_id, attempt):
    require(not DIR.is_symlink() and all(p.is_file() and not p.is_symlink() for p in DIR.iterdir()),
            "Expected regular evidence files")
    run("cosign", "verify-blob", "--bundle", DIR / "candidate.json.sigstore.json",
        *TRUST, DIR / "candidate.json")
    record = json.loads((DIR / "candidate.json").read_text())
    require((record["repository"], record["revision"], record["channel"], record["run"], record["attempt"])
            == (REPO, sha, "beta", run_id, attempt), "Untrusted beta record")
    require(set(record["images"]) == set(SERVICES), "Two image indexes required")
    expected = {"catalog.json", "env.example", "docker-compose.yml", "docker-compose-external.yml", "init-roles.sql", "init-secrets.mjs", "NOTICE"}
    for s in SERVICES:
        expected.update([s+".platforms.json", s+".provenance.json", s+".digest", *(f"{s}-{a}.spdx.json" for a in ARCHES)])
    require(set(record["files"]) == expected, "Incomplete evidence")
    require({p.name for p in DIR.iterdir()} == expected | {"candidate.json", "candidate.json.sigstore.json"},
            "Unexpected artifact content")
    for name in expected:
        require(not (DIR / name).is_symlink() and digest(DIR / name) == record["files"][name], "Artifact changed")
    for s, index in record["images"].items():
        require(re.fullmatch(DIGEST, index) and (DIR / (s+".digest")).read_text().strip() == index,
                "Index mismatch")
        require(inspect(f"{image(s)}:beta-{sha}") == index, "Substituted beta tag")
        verify_image(f"{image(s)}@{index}")
    data = json.loads((DIR / "catalog.json").read_bytes())
    public_export.verify(data, sha)
    require(public_export.canonical(data) == (DIR / "catalog.json").read_bytes(), "Noncanonical export")
    return record


def check_public_release(tag, sha):
    # An authenticated GitHub client can see private repositories and drafts.
    # Inspect public metadata directly and never follow asset URLs from the response.
    version(tag.removeprefix("v"))
    require(tag.startswith("v") and re.fullmatch(GIT_SHA, sha), "Invalid release identity")
    def public(path):
        with urlopen(f"https://api.github.com/{API}/{path}", timeout=30) as response:
            return json.load(response)

    require(public(f"git/ref/tags/{tag}")["object"]["sha"] == sha, "Check published Git tag")
    published = public(f"releases/tags/{tag}")
    require(published["tag_name"] == tag and not published["draft"] and not published["prerelease"]
            and (published["body"] or "").strip(), "Missing public release notes")
    expected = {p.name: "sha256:" + digest(p) for p in DIR.iterdir()}
    required = {"source.tar.gz", "release.json", "release.json.sigstore.json", "website.json",
                "website.json.sigstore.json", "candidate.json", "candidate.json.sigstore.json"}
    for service in SERVICES:
        required.update(f"{service}-{arch}.spdx.json" for arch in ARCHES)
    require(required <= expected.keys(), "Missing release evidence")
    assets = published["assets"]
    require(len(assets) == len(expected) and
            {a["name"]: a.get("digest") for a in assets if a["state"] == "uploaded"} == expected,
            "Published asset checksum mismatch")


def stable(promote):
    sha, ver = os.environ["BETA_SHA"], os.environ["VERSION"]
    require(re.fullmatch(GIT_SHA, sha), "Expected full beta SHA")
    target = version(ver)
    require(os.environ["GITHUB_EVENT_NAME"] == "workflow_dispatch" and
            os.environ["GITHUB_REF"] == "refs/heads/main" and os.environ["GITHUB_REPOSITORY"] == REPO,
            "Stable requires manual dispatch on upstream main")
    run("git", "merge-base", "--is-ancestor", sha, "HEAD")
    tag = "v" + ver
    for previous in output("git", "tag", "--list", "v*").splitlines():
        if previous == tag:
            require(output("git", "rev-list", "-n1", tag) == sha, "Tag already points elsewhere")
        elif re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", previous):
            require(version(previous[1:]) < target, "A newer version exists")
    runs = api(f"actions/workflows/ci.yml/runs?event=push&branch=main&head_sha={sha}&status=success")
    source = next((r for r in runs["workflow_runs"] if r["head_sha"] == sha and
                   r["head_repository"]["full_name"] == REPO and r["path"] == ".github/workflows/ci.yml"), None)
    require(source is not None, "No matching beta push")
    rid, attempt = source["id"], source["run_attempt"]
    jobs = api(f"actions/runs/{rid}/attempts/{attempt}/jobs?per_page=100")["jobs"]
    passed = {j["name"] for j in jobs if j["conclusion"] == "success"}
    require({"Application checks", "Build and scan app", "Build and scan collector",
             "Test exact pair on amd64", "Test exact pair on arm64", "Sign and publish channel"}
            <= passed, "The beta did not pass every release gate")
    require(source["conclusion"] == "success" and source["head_branch"] == "main"
            and source["event"] == "push", "Expected a successful main push")
    if not promote:
        run("gh", "run", "download", str(rid), "--repo", REPO, "-n", f"beta-{sha}-{attempt}", "-D", DIR)
    record = validate_evidence(sha, rid, attempt)
    images = record["images"]
    data = json.loads((DIR / "catalog.json").read_text())
    require(data["sha"] == sha and len(data["providers"]) >= 100, "Stable catalog must contain 100+ providers")
    catalog_freeze.require_stable(sha, data["providers"])
    if not promote:
        for service, index in images.items():
            require(scan(service, index, False) == json.loads((DIR / (service+".platforms.json")).read_text()),
                    "Platform set changed")
        return

    require(api("commits/main")["sha"] == os.environ["GITHUB_SHA"], "Re-dispatch from latest main")
    check_immutable(images, tag)
    write("website.json", {**data, "version": tag})
    require((DIR / "website.json").stat().st_size <= 8*1024*1024, "Export exceeds import size limit")
    sign_release_file("website.json")
    env = (DIR / "env.example").read_text()
    for service, index in images.items():
        key = service.upper() + "_IMAGE"
        env, n = re.subn(f"^{key}=.*$", f"{key}={image(service)}@{index}", env, flags=re.M)
        require(n == 1, "Expected exactly one image setting")
    (DIR / "release.env.example").write_text(env)
    run("git", "archive", "--format=tar.gz", "--prefix=statusrook-"+ver+"/",
        "-o", DIR/"source.tar.gz", sha)
    write("release.json", {"version": tag, "sha": sha, "images": images,
                           "sha256": {f.name: digest(f) for f in DIR.iterdir()}})
    sign_release_file("release.json")
    manifest = json.loads((DIR / "release.json").read_bytes())
    require(all(digest(DIR / name) == value for name, value in manifest["sha256"].items()),
            "Release asset changed after signing")
    # A draft is safe to resume only for this exact candidate.
    drafts = [x for x in api("releases?per_page=100") if x["tag_name"] == tag]
    if drafts:
        require(len(drafts) == 1 and drafts[0]["draft"] and drafts[0]["target_commitish"] == sha,
                "Version is already published or belongs to another candidate")
        expected = {p.name for p in DIR.iterdir()}
        for asset in drafts[0]["assets"]:
            require(asset["name"] in expected, "Unexpected draft asset")
            if asset["name"] == "candidate.json":
                require(asset.get("digest") == "sha256:" + digest(DIR / "candidate.json"),
                        "Draft belongs to a different beta attempt")
    else:
        run("gh", "release", "create", tag, "--draft", "--generate-notes", "--target", sha,
            "--title", f"StatusRook {tag}")
    run("gh", "release", "upload", tag, *sorted(DIR.iterdir()), "--clobber")
    promote_pair(images, tag, "latest")
    run("gh", "release", "edit", tag, "--draft=false", "--latest")
    check_public_release(tag, sha)


def tests():
    require(version("10.0.2") > version("2.0.0"), "Ordering failed")
    for bad in ("1.0", "01.0.0", "v1.0.0", "1.0.0-beta", "1.0.0\n", "../"):
        try:
            version(bad)
        except ValueError:
            continue
        raise RuntimeError("Invalid version accepted")


if __name__ == "__main__":
    command = sys.argv[1]
    if command == "scan":
        scan(*sys.argv[2:])
    elif command == "publish":
        publish()
    elif command in {"verify", "promote"}:
        stable(command == "promote")
    elif command == "check-public":
        check_public_release(*sys.argv[2:])
    elif command == "test":
        tests()
    else:
        sys.exit("Unknown command")
