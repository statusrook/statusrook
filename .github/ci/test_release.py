"""Exercise negative release paths without Docker Hub or OIDC credentials."""
import json
import subprocess
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

import release


class ReleasePolicy(unittest.TestCase):
    def test_signature_upload_discovery_is_bounded(self):
        missing = subprocess.CompletedProcess([], 10, "", "Error: no signatures found\nerror during command execution: no signatures found\n")
        good = subprocess.CompletedProcess([], 0, "verified\n", "")
        with patch.object(release.subprocess, "run", side_effect=[missing, missing, good]) as verify, \
                patch.object(release.time, "sleep") as sleep:
            release.verify_image("signed-index", wait_for_upload=True)
            self.assertEqual(verify.call_count, 3)
            self.assertEqual([c.args[0] for c in sleep.call_args_list], [5, 10])
            self.assertTrue(all(release.IDENTITY in c.args[0] for c in verify.call_args_list))
        with patch.object(release.subprocess, "run", return_value=missing) as verify, \
                patch.object(release.time, "sleep") as sleep:
            with self.assertRaises(subprocess.CalledProcessError):
                release.verify_image("unsigned-index", wait_for_upload=True)
            self.assertEqual(verify.call_count, 4)
            self.assertEqual([c.args[0] for c in sleep.call_args_list], [5, 10, 20])


    def test_invalid_signatures_and_read_only_checks_never_retry(self):
        for stderr in ("Error: certificate identity mismatch", "Error: invalid signature", "Error: no signatures found\nother error"):
            with patch.object(release.subprocess, "run", return_value=subprocess.CompletedProcess([], 10, "", stderr)) as verify, \
                    patch.object(release.time, "sleep") as sleep:
                with self.assertRaises(subprocess.CalledProcessError):
                    release.verify_image("index", wait_for_upload=True)
                self.assertEqual(verify.call_count, 1)
                sleep.assert_not_called()
        with patch.object(release, "run") as verify, patch.object(release.time, "sleep") as sleep:
            release.verify_image("index")
            verify.assert_called_once_with("cosign", "verify", *release.TRUST, "index")
            sleep.assert_not_called()


    def test_versions(self):
        release.tests()

    def test_missing_platform(self):
        child = {"platform": {"os": "linux", "architecture": "amd64"}, "digest": "sha256:" + "a"*64}
        with patch.object(release, "output", return_value=json.dumps({"manifests": [child]})):
            with self.assertRaisesRegex(ValueError, "linux/arm64"):
                release.platforms("example")

    def test_duplicate_platform(self):
        child = {"platform": {"os": "linux", "architecture": "amd64"}, "digest": "sha256:" + "a"*64}
        with patch.object(release, "output", return_value=json.dumps({"manifests": [child, child]})):
            with self.assertRaisesRegex(ValueError, "Bad child"):
                release.platforms("example")

    def test_immutable_conflict_writes_nothing(self):
        with patch.object(release, "existing", return_value="different"), patch.object(release, "retag") as tag:
            with self.assertRaisesRegex(ValueError, "Conflicting tag"):
                release.promote_pair({"app": "new", "collector": "new"}, "v1.0.0", "latest")
            tag.assert_not_called()

    def test_restore_after_partial_publish(self):
        tags = {"statusrook/app:latest": "old-app", "statusrook/collector:latest": "old-collector"}

        def write(service, index, tag):
            if service == "collector" and tag == "latest":
                raise RuntimeError("registry failure")
            tags[f"statusrook/{service}:{tag}"] = index

        with patch.object(release, "existing", side_effect=tags.get), patch.object(release, "retag", side_effect=write):
            with self.assertRaisesRegex(RuntimeError, "registry failure"):
                release.promote_pair({"app": "new-app", "collector": "new-collector"}, "v1.0.0", "latest")
        self.assertEqual(tags["statusrook/app:latest"], "old-app")
        self.assertEqual(tags["statusrook/collector:latest"], "old-collector")
        self.assertEqual(tags["statusrook/app:v1.0.0"], "new-app")

    def test_staging_and_beta_pull_every_tag_and_platform_anonymously(self):
        for channel in ("stg", "beta"):
            with self.subTest(channel=channel):
                self.check_channel(channel)

    def check_channel(self, channel):
        with patch.object(release, "existing", return_value=None), patch.object(release, "retag"), \
                patch.object(release, "output", return_value="index"), \
                patch.object(release, "platforms", return_value={"amd64":"a", "arm64":"b"}), \
                patch.object(release, "run") as run:
            release.promote_pair(dict.fromkeys(release.SERVICES, "index"), channel + "-sha", channel)
        self.assertEqual(run.call_count, 8)
        for call in run.call_args_list:
            self.assertEqual(call.args[:2], ("docker", "--config"))
            self.assertTrue(call.args[2])
        self.assertEqual({call.args[3:] for call in run.call_args_list},
                         {("pull", "--platform", f"linux/{arch}", f"statusrook/{service}:{tag}")
                          for arch in release.ARCHES for service in release.SERVICES
                          for tag in (channel, channel + "-sha")})

    def test_beta_requires_per_platform_provenance_and_sboms(self):
        record = {"SLSA": {"buildDefinition": {"buildType": "test"}, "runDetails": {"builder": "fixture"}}}
        data = {"linux/amd64": record}
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "DIR", Path(tmp)), \
                patch.object(release, "output", side_effect=lambda *args: json.dumps(data)):
            for arch in release.ARCHES:
                (release.DIR / f"app-{arch}.spdx.json").write_text(json.dumps({
                    "SPDXID": "SPDXRef-DOCUMENT", "packages": [{"name": "fixture"}]}))
            with self.assertRaisesRegex(ValueError, "provenance"):
                release.beta_evidence("app", "example")
            data["linux/arm64"] = record
            release.beta_evidence("app", "example")
            self.assertEqual(json.loads((release.DIR / "app.provenance.json").read_text()), data)
            (release.DIR / "app-arm64.spdx.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "SPDX"):
                release.beta_evidence("app", "example")

    def test_retag_must_preserve_digest(self):
        with patch.object(release, "run"), patch.object(release, "inspect", return_value="changed"):
            with self.assertRaisesRegex(ValueError, "Digest changed"):
                release.retag("app", "expected", "latest")


if __name__ == "__main__":
    unittest.main()
