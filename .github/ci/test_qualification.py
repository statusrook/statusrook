"""Offline checks only. No credentials, registry operations or GitHub writes."""
import copy
import hashlib
import json
from io import BytesIO
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import public_export as export
import release


class ExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sha = export.git("rev-parse", "HEAD").decode().strip()
        cls.data = export.build(cls.sha)

    def test_exact_revision_and_bytes(self):
        first = export.canonical(self.data)
        second = export.canonical(export.build(self.sha))
        self.assertEqual(first, second)
        export.verify(json.loads(first), self.sha)
        self.assertNotIn(b"candidates.csv", export.canonical(list(self.data["docs"])))
        print("Public catalog", self.sha, hashlib.sha256(first).hexdigest())

    def test_forbidden_paths_and_changed_docs(self):
        for name in ["docs/../outside.md", "/etc/passwd", "docs/private.md", "docs/a\\b.md"]:
            data = copy.deepcopy(self.data)
            data["docs"][name] = "withheld"
            with self.assertRaises(ValueError):
                export.validate(data, self.sha)
        data = copy.deepcopy(self.data)
        data["docs"][export.DOCUMENTS[0]] += "edited"
        with self.assertRaises(ValueError):
            export.verify(data, self.sha)
        with self.assertRaises(ValueError):
            export.validate(data, "0"*40)

    def test_canaries_never_enter_public_data(self):
        for marker in ["STATUSROOK_CANARY_" + "synthetic", "sr_" + "x"*43,
                       "https://example.org/path?sig=example", "https://user:example@example.org/",
                       "https://hooks.slack.com/" + "services/example"]:
            data = copy.deepcopy(self.data)
            data["docs"][export.DOCUMENTS[0]] += "\n" + marker
            with self.assertRaises(ValueError):
                export.validate(data, self.sha)

    def test_public_fields_only(self):
        provider = dict(id="demo", name="Demo", homepage="https://example.org",
                        category="cloud", capabilities=["components"])
        export.validate({**self.data, "providers": [provider]}, self.sha)
        for fields in [{"payload": {}}, {"review": {}}, {"sources": []}, {"aliases": ["sr_" + "x"*43]},
                       {"homepage": "https://127.0.0.1"}, {"homepage": "https://service.internal/"},
                       {"homepage": "https://example.org/?token=example"}]:
            with self.assertRaises(ValueError):
                export.validate({**self.data, "providers": [{**provider, **fields}]}, self.sha)


class LogTests(unittest.TestCase):
    def test_suppress_canary_and_remaining_output(self):
        cmd = [sys.executable, "tests/integration/check_log.py"]
        good = subprocess.run(cmd, input=b"clean\n", capture_output=True, check=True)
        self.assertIn(b"clean", good.stdout)
        bad = subprocess.run(cmd, input=b"clean\nSTATUSROOK_CANARY_fixture\nafter\n", capture_output=True)
        self.assertNotEqual(bad.returncode, 0)
        self.assertEqual(bad.stdout, b"clean\n")
        self.assertNotIn(b"fixture", bad.stderr)


class PromotionTests(unittest.TestCase):
    def test_push_and_manual_release_are_disjoint(self):
        for event, ref, repo, expected in [
            ("push", "refs/heads/main", release.REPO, "beta"),
            ("push", "refs/heads/stg", release.REPO, "stg"),
            ("push", "refs/tags/v1.2.3", release.REPO, None),
            ("pull_request", "refs/heads/main", release.REPO, None),
            ("workflow_dispatch", "refs/heads/stg", release.REPO, None),
            ("push", "refs/heads/main", "fork/statusrook", None),
        ]:
            with self.subTest(event=event, ref=ref, repo=repo), patch.dict(
                os.environ, GITHUB_EVENT_NAME=event, GITHUB_REF=ref, GITHUB_REPOSITORY=repo,
                BETA_SHA="a"*40, VERSION="1.2.3"
            ), patch.object(release, "run") as run:
                if expected:
                    self.assertEqual(release.push_channel(), expected)
                else:
                    with self.assertRaises(ValueError):
                        release.publish()
                with self.assertRaisesRegex(ValueError, "manual dispatch"):
                    release.stable(True)
                run.assert_not_called()

        with patch.dict(os.environ, GITHUB_EVENT_NAME="workflow_dispatch",
                        GITHUB_REF="refs/heads/main", GITHUB_REPOSITORY=release.REPO):
            with self.assertRaisesRegex(ValueError, "push"):
                release.publish()

    def test_workflow_publication_boundaries(self):
        import yaml
        def workflow(name):
            return yaml.load(Path(f".github/workflows/{name}.yml").read_text(), Loader=yaml.BaseLoader)
        app = workflow("ci")
        stable = workflow("stable")
        self.assertEqual(set(stable["on"]), {"workflow_dispatch"})
        self.assertEqual(stable["env"]["BETA_SHA"], "${{ inputs.beta_sha || github.sha }}")
        self.assertEqual(stable["jobs"]["promote"]["needs"], "verify")
        self.assertEqual(stable["jobs"]["promote"]["environment"], "docker-stable")
        self.assertNotIn("docker/build-push-action", str(stable))
        self.assertEqual(stable["jobs"]["verify"]["if"], "!inputs.rehearsal")
        self.assertEqual(stable["jobs"]["rehearse"]["if"], "inputs.rehearsal")
        self.assertNotIn("environment", stable["jobs"]["rehearse"])
        self.assertEqual(stable["on"]["workflow_dispatch"]["inputs"]["rehearsal"]["default"], "false")
        self.assertEqual(app["on"]["push"]["branches"], ["stg", "main"])
        self.assertIn("github.event_name == 'push'", app["jobs"]["candidates"]["if"])
        self.assertEqual(app["jobs"]["publish"]["needs"], "acceptance")

    def test_public_metadata_and_checksums(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "DIR", Path(tmp)), \
                patch.object(release, "urlopen") as get:
            sha = "e"*40
            names = ["source.tar.gz", "release.json", "website.json", "candidate.json"]
            names += [name + ".sigstore.json" for name in names[1:]]
            names += [f"{s}-{a}.spdx.json" for s in release.SERVICES for a in release.ARCHES]
            assets = []
            for name in names:
                path = release.DIR / name
                path.write_text(name)
                assets.append(dict(name=name, digest="sha256:" + release.digest(path), state="uploaded"))
            metadata = dict(assets=assets, tag_name="v1.0.0", body="Notes", draft=False, prerelease=False)
            def request(url, timeout):
                data = {"object": {"sha": sha}} if "/git/ref/" in url else metadata
                return BytesIO(export.canonical(data))
            get.side_effect = request
            release.check_public_release("v1.0.0", sha)
            with self.assertRaisesRegex(ValueError, "Git tag"):
                release.check_public_release("v1.0.0", "f"*40)
            assets[-1]["digest"] = "sha256:" + "0"*64
            with self.assertRaisesRegex(ValueError, "checksum"):
                release.check_public_release("v1.0.0", sha)
            metadata["body"] = ""
            with self.assertRaisesRegex(ValueError, "notes"):
                release.check_public_release("v1.0.0", sha)

    def test_signature_substitution(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "DIR", Path(tmp)), \
                patch.object(release, "run") as run:
            release.write("candidate.json", {"attempt": 1})
            with self.assertRaisesRegex(ValueError, "substituted"):
                release.check_candidate_signature("beta")
            self.assertIn(release.IDENTITY, run.call_args.args)
            run.side_effect = [None, subprocess.CalledProcessError(1, "cosign"), None]
            release.check_candidate_signature("stg")
            self.assertIn(release.IDENTITY.replace("heads/main", "heads/stg"), run.call_args.args)
            run.side_effect = subprocess.CalledProcessError(1, "cosign")
            with self.assertRaises(subprocess.CalledProcessError):
                release.check_candidate_signature("beta")

    def test_stable_signing_and_draft_recovery(self):
        sha = "a"*40
        env = dict(GITHUB_EVENT_NAME="workflow_dispatch", BETA_SHA=sha, VERSION="1.2.3", GITHUB_REF="refs/heads/main",
                   GITHUB_REPOSITORY=release.REPO, GITHUB_SHA=sha)
        source = dict(head_sha=sha, head_repository={"full_name": release.REPO}, path=".github/workflows/ci.yml",
                      id=12, run_attempt=1, event="push", conclusion="success", head_branch="main")
        jobs = ["Application checks", "Build and scan app", "Build and scan collector",
                "Test exact pair on amd64", "Test exact pair on arm64", "Sign and publish channel"]
        images = dict.fromkeys(release.SERVICES, "sha256:" + sha + "b"*24)
        for conflict in (True, False):
            with tempfile.TemporaryDirectory() as tmp, patch.object(release, "DIR", Path(tmp)), \
                    patch.dict(os.environ, env), patch.object(release, "run") as run, \
                    patch.object(release, "output", return_value=""), patch.object(release, "api") as api, \
                    patch.object(release, "existing", return_value=None), patch.object(release, "promote_pair") as promote, \
                    patch.object(release, "check_public_release") as public, \
                    patch.object(release.catalog_freeze, "require_stable"), \
                    patch.object(release, "validate_evidence", return_value={"images": images}):
                release.write("catalog.json", {"sha": sha, "providers": list(range(100))})
                (release.DIR / "env.example").write_text("APP_IMAGE=x\nCOLLECTOR_IMAGE=y\n")
                release.write("candidate.json", {"revision": sha})
                checksum = release.digest(release.DIR / "candidate.json")
                draft = dict(tag_name="v1.2.3", target_commitish=sha, draft=True,
                             assets=[dict(name="candidate.json", digest="sha256:" + ("0"*64 if conflict else checksum))])
                api.side_effect = [{"workflow_runs": [source]}, {"jobs": [dict(name=j, conclusion="success") for j in jobs]},
                                   {"sha": sha}, [draft]]
                if conflict:
                    with self.assertRaisesRegex(ValueError, "different beta attempt"):
                        release.stable(True)
                    promote.assert_not_called()
                    self.assertFalse(any(c.args[0] == "gh" for c in run.call_args_list))
                    continue
                release.stable(True)
                public.assert_called_once_with("v1.2.3", sha)
                promote.assert_called_once_with(images, "v1.2.3", "latest")
                checks = [c.args for c in run.call_args_list if c.args[:2] == ("cosign", "verify-blob")]
                self.assertEqual([c[-1].name for c in checks], ["website.json", "release.json"])
                for c in checks:
                    self.assertIn(f"https://github.com/{release.REPO}/.github/workflows/stable.yml@refs/heads/main", c)
                manifest = json.loads((release.DIR / "release.json").read_bytes())
                self.assertEqual(manifest["sha256"]["website.json"], release.digest(release.DIR / "website.json"))
                self.assertEqual([c.args[2] for c in run.call_args_list if c.args[0] == "gh"], ["upload", "edit"])

    def test_wrong_push_never_reaches_registry(self):
        env = dict(GITHUB_EVENT_NAME="workflow_dispatch", BETA_SHA="a"*40, VERSION="1.2.3", GITHUB_REF="refs/heads/main",
                   GITHUB_REPOSITORY=release.REPO)
        with patch.dict(os.environ, env), patch.object(release, "run") as run, \
                patch.object(release, "output", return_value=""), \
                patch.object(release, "api", return_value={"workflow_runs": [{"head_sha": "b"*40}]}):
            with self.assertRaisesRegex(ValueError, "No matching beta"):
                release.stable(True)
            self.assertEqual(run.call_count, 1)
            self.assertEqual(run.call_args.args[0], "git")

    def test_interruption_then_resume_without_rebuilding(self):
        tags = {}
        images = {s: "sha256:" + c*64 for s, c in zip(release.SERVICES, "ab")}
        def retag(service, index, tag):
            if service == "collector" and not any("collector" in key for key in tags) and fail:
                raise RuntimeError("interrupted")
            tags[f"statusrook/{service}:{tag}"] = index

        with patch.object(release, "existing", side_effect=tags.get), \
                patch.object(release, "retag", side_effect=retag) as write, \
                patch.object(release, "platforms", return_value={"amd64":"a", "arm64":"b"}), \
                patch.object(release, "output", side_effect=lambda *args: tags[args[-3]]), \
                patch.object(release, "run") as run:
            fail = True
            with self.assertRaisesRegex(RuntimeError, "interrupted"):
                release.promote_pair(images, "v1.2.3", "latest")
            self.assertEqual(tags, {"statusrook/app:v1.2.3": images["app"]})
            fail = False
            write.reset_mock()
            release.promote_pair(images, "v1.2.3", "latest")
            self.assertEqual(write.call_count, 3)
            for service in images:
                for tag in ("v1.2.3", "latest"):
                    self.assertEqual(tags[f"statusrook/{service}:{tag}"], images[service])
            self.assertEqual(run.call_count, 8)
            self.assertTrue(all(call.args[3] == "pull" for call in run.call_args_list))
            write.reset_mock()
            release.promote_pair(images, "v1.2.3", "latest")
            write.assert_not_called()

    def test_substituted_tag_and_symlink_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "DIR", Path(tmp)), \
                patch.object(release, "run"), patch.object(release, "inspect", return_value="other"):
            sha = "a"*40
            index = "sha256:" + "a"*64
            names = ["catalog.json", "env.example", "docker-compose.yml", "docker-compose-external.yml",
                     "init-roles.sql", "init-secrets.mjs", "NOTICE"]
            for service in release.SERVICES:
                names.extend([service+suffix for suffix in (".platforms.json", ".provenance.json", ".digest",
                                                            "-arm64.spdx.json", "-amd64.spdx.json")])
            for name in names:
                (release.DIR / name).write_text(index)
            release.write("candidate.json", dict(repository=release.REPO, revision=sha, channel="beta",
                run=1, attempt=1, images=dict.fromkeys(release.SERVICES, index),
                files={name: release.digest(release.DIR / name) for name in names}))
            (release.DIR / "candidate.json.sigstore.json").touch()
            with self.assertRaisesRegex(ValueError, "Substituted beta tag"):
                release.validate_evidence(sha, 1, 1)
            (release.DIR / "NOTICE").write_text("changed")
            with self.assertRaisesRegex(ValueError, "Artifact changed"):
                release.validate_evidence(sha, 1, 1)
            (release.DIR / "link").symlink_to("NOTICE")
            with self.assertRaisesRegex(ValueError, "regular evidence"):
                release.validate_evidence(sha, 1, 1)


if __name__ == "__main__":
    unittest.main()
