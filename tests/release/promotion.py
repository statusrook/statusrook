"""Exercise real OCI tag promotion in an isolated loopback registry. No public writes."""
import hashlib
import json
import subprocess
import sys
import time
import uuid
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / ".github/ci"))
import release

REGISTRY = "registry:3@sha256:5899cc96578f6bebce9d7cf8a910ced5f15b42ca5914544d2552ba8e89cfb92a"
INDEX = "application/vnd.oci.image.index.v1+json"
MANIFEST = "application/vnd.oci.image.manifest.v1+json"
CONFIG = "application/vnd.oci.image.config.v1+json"


def sha(body):
    return "sha256:" + hashlib.sha256(body).hexdigest()


def main(registry_only=False):
    name = "statusrook-promotion-" + uuid.uuid4().hex[:12]
    cid = release.output("docker", "run", "--detach", "--name", name,
                         "--publish", "127.0.0.1::5000", "--user", "65532:65532", "--read-only",
                         "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
                         "--memory", "128m", "--cpus", "1", "--tmpfs",
                         "/var/lib/registry:uid=65532,gid=65532,mode=0700,size=67108864",
                         "--env", "REGISTRY_HTTP_SECRET=disposable-fixture-only", REGISTRY)
    refs = []
    try:
        port = release.output("docker", "port", cid, "5000/tcp").split(":")[-1]
        host = "127.0.0.1:" + port
        base = "http://" + host

        def request(path, body=None, kind=None, method=None):
            headers = {"Content-Type": kind} if kind else {}
            with urlopen(Request(base + path, data=body, headers=headers, method=method), timeout=15) as r:
                return r.read(), r.headers

        for attempt in range(60):
            try:
                request("/v2/")
                break
            except (URLError, ConnectionError):
                if attempt == 59:
                    raise
                time.sleep(.2)

        repos = {s: host + "/" + name + "/" + s for s in release.SERVICES}

        def fixture(service, marker):
            repo = repos[service].split("/", 1)[1]
            manifests = []
            for arch in release.ARCHES:
                config = release.public_export.canonical(dict(architecture=arch, os="linux",
                    rootfs=dict(type="layers", diff_ids=[]), config=dict(Labels={"rehearsal": name, "service": service, "marker": marker})))
                _, headers = request(f"/v2/{repo}/blobs/uploads/", b"", method="POST")
                location = urlsplit(headers["Location"])
                path = location.path + "?" + location.query + "&digest=" + sha(config)
                request(path, config, "application/octet-stream", "PUT")
                manifest = release.public_export.canonical(dict(schemaVersion=2, mediaType=MANIFEST,
                    config=dict(mediaType=CONFIG, digest=sha(config), size=len(config)), layers=[]))
                request(f"/v2/{repo}/manifests/{sha(manifest)}", manifest, MANIFEST, "PUT")
                manifests.append(dict(mediaType=MANIFEST, digest=sha(manifest), size=len(manifest),
                                      platform=dict(os="linux", architecture=arch)))
            index = release.public_export.canonical(dict(schemaVersion=2, mediaType=INDEX, manifests=manifests))
            request(f"/v2/{repo}/manifests/{marker}", index, INDEX, "PUT")
            return sha(index)

        old = {s: fixture(s, "old") for s in release.SERVICES}
        images = {s: fixture(s, "beta-fixture") for s in release.SERVICES}
        real_run = release.run
        pulls = []
        def run(*args):
            if args[0] == "docker" and args[3:4] == ("pull",):
                if registry_only:
                    return
                pulls.append(args)
            real_run(*args)
        with patch.object(release, "image", side_effect=repos.__getitem__), patch.object(release, "run", side_effect=run):
            original = release.retag
            for service in release.SERVICES:
                original(service, old[service], "latest")

            # Preflight both immutable tags before writing either moving tag.
            original("collector", old["collector"], "v0.0.1")
            try:
                release.promote_pair(images, "v0.0.1", "latest")
            except ValueError as error:
                assert "Conflicting tag" in str(error)
            else:
                raise AssertionError("Conflicting version accepted")
            assert release.existing(repos["app"] + ":v0.0.1") is None
            assert all(release.inspect(repos[s] + ":latest") == old[s] for s in release.SERVICES)

            def interrupted(service, index, tag):
                if service == "collector" and tag == "v0.0.0":
                    raise InterruptedError("intentional interruption after first version tag")
                original(service, index, tag)

            with patch.object(release, "retag", side_effect=interrupted):
                try:
                    release.promote_pair(images, "v0.0.0", "latest")
                except InterruptedError:
                    pass
                else:
                    raise AssertionError("Interruption did not run")
            assert release.inspect(repos["app"] + ":v0.0.0") == images["app"]
            assert release.existing(repos["collector"] + ":v0.0.0") is None

            writes = []
            def record(service, index, tag):
                writes.append((service, tag))
                original(service, index, tag)
            with patch.object(release, "retag", side_effect=record):
                release.promote_pair(images, "v0.0.0", "latest")
                assert writes == [("collector", "v0.0.0"), ("app", "latest"), ("collector", "latest")]
                writes.clear()
                release.promote_pair(images, "v0.0.0", "latest")
                assert not writes
            for service in release.SERVICES:
                for tag in ("v0.0.0", "latest"):
                    ref = repos[service] + ":" + tag
                    refs.append(ref)
                    assert release.inspect(ref) == images[service]
                    assert set(release.platforms(ref)) == set(release.ARCHES)
            print(json.dumps(dict(result="registry-only-passed" if registry_only else "passed", registry="isolated-loopback", images=images,
                  version="v0.0.0", architectures=list(release.ARCHES), anonymousPulls=len(pulls),
                  registryOnly=registry_only,
                  conflictingDigestRejected=True, interruptedAfterFirstTag=True,
                  resumedWithoutRebuild=True, repeatedRunWroteNothing=True)))
    finally:
        for ref in refs:
            subprocess.run(["docker", "image", "rm", ref], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["docker", "rm", "--force", "--volumes", cid], check=True, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--registry-only", action="store_true", help="Skip daemon pulls when Docker Desktop cannot route its own loopback registry; Linux workflow runs the full check")
    main(parser.parse_args().registry_only)
