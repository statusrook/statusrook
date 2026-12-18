"""Catalog freeze and stable eligibility must agree with the reviewed source."""
import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import catalog_freeze as freeze


class CatalogFreeze(unittest.TestCase):
    def test_reproduce_and_detect_drift(self):
        data = freeze.check()
        self.assertGreaterEqual(data["providerCount"], 100)
        self.assertEqual(data["providerCount"], data["quotaGroupCount"])
        self.assertFalse(data["sharedQuotaGroups"])
        self.assertTrue({"isp", "payments", "cloud", "saas"} <= data["categories"].keys())
        with tempfile.TemporaryDirectory() as tmp, patch.object(freeze, "TARGET", str(Path(tmp)/"freeze.json")):
            changed = copy.deepcopy(data)
            changed["providers"][0]["sha256"] = "0"*64
            Path(freeze.TARGET).write_bytes(freeze.encoded(changed))
            with self.assertRaisesRegex(ValueError, "freeze differs"):
                freeze.check()

    def test_beta_and_substituted_catalogs_cannot_promote(self):
        data = copy.deepcopy(freeze.check())
        data["providers"][0]["acceptance"] = "beta"
        data["providers"][0]["unresolved"] = ["Stable approval"]
        data["stableApprovedCount"] = sum(not p["unresolved"] for p in data["providers"])
        data["stableReady"] = False
        with patch.object(freeze, "check", return_value=data):
            with self.assertRaisesRegex(ValueError, "not approved"):
                freeze.require_stable("fixture-sha", data["providers"])
            with self.assertRaisesRegex(ValueError, "differs"):
                freeze.require_stable("fixture-sha", data["providers"][:-1])


if __name__ == "__main__":
    unittest.main()
