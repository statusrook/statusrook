"""Exercise negative release paths without Docker Hub or OIDC credentials."""
import json
import unittest
from unittest.mock import patch

import release


class ReleasePolicy(unittest.TestCase):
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

    def test_staging_pulls_every_tag_and_platform_anonymously(self):
        with patch.object(release, "existing", return_value=None), patch.object(release, "retag"), \
                patch.object(release, "output", return_value="index"), \
                patch.object(release, "platforms", return_value={"amd64":"a", "arm64":"b"}), \
                patch.object(release, "run") as run:
            release.promote_pair(dict.fromkeys(release.SERVICES, "index"), "stg-sha", "stg")
        self.assertEqual(run.call_count, 8)
        for call in run.call_args_list:
            self.assertEqual(call.args[:2], ("docker", "--config"))
            self.assertTrue(call.args[2])
        self.assertEqual({call.args[3:] for call in run.call_args_list},
                         {("pull", "--platform", f"linux/{arch}", f"statusrook/{service}:{tag}")
                          for arch in release.ARCHES for service in release.SERVICES
                          for tag in ("stg", "stg-sha")})

    def test_retag_must_preserve_digest(self):
        with patch.object(release, "run"), patch.object(release, "inspect", return_value="changed"):
            with self.assertRaisesRegex(ValueError, "Digest changed"):
                release.retag("app", "expected", "latest")


if __name__ == "__main__":
    unittest.main()
