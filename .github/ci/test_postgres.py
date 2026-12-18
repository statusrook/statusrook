"""Negative cases for database scan classification. Synthetic advisories only."""
import copy
import unittest
from postgres import classify, stream, platforms, database_image


class DatabaseScanTests(unittest.TestCase):
    def test_only_pinned_known_database_repositories_are_accepted(self):
        digest = "@sha256:" + "a"*64
        for image in ("postgres:17-alpine" + digest, "statusrook/postgres:candidate-123-1" + digest):
            self.assertEqual(database_image(image), image)
        for image in ("postgres:latest", "statusrook/postgres:latest" + digest,
                      "other/postgres:candidate-123-1" + digest, "postgres:17-alpine@sha256:invalid",
                      "statusrook/postgres:candidate-123-1" + digest + "\n"):
            with self.subTest(image=image), self.assertRaises(ValueError):
                database_image(image)

    def setUp(self):
        self.report = {"Results": [{"Type": "gobinary", "Target": "usr/local/bin/gosu",
            "Vulnerabilities": [{"VulnerabilityID": "CVE-fixture", "PkgName": "stdlib"}]}]}
        self.go = [{"config": {"scan_level": "symbol", "scan_mode": "binary"}},
                   {"osv": {"id": "GO-fixture", "aliases": ["CVE-fixture"]}},
                   {"finding": {"osv": "GO-fixture", "trace": [{"module": "stdlib", "package": "os"}]}}]

    def test_platforms_resolve_distinct_immutable_children(self):
        children = [{"platform": {"os": "linux", "architecture": arch}, "digest": "sha256:" + char * 64}
                    for arch, char in (("amd64", "a"), ("arm64", "b"))]
        self.assertEqual(platforms({"manifests": children}), {"amd64": "sha256:" + "a"*64, "arm64": "sha256:" + "b"*64})
        for bad in ({}, {"manifests": children[:1]}, {"manifests": children + children[:1]},
                    {"manifests": [children[0], {**children[1], "digest": "tag"}]}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                platforms(bad)

    def test_only_analyzed_absent_symbols_pass(self):
        self.assertEqual(classify(self.report, self.go), ["CVE-fixture"])
        self.assertEqual(classify({"Results": []}, self.go), [])
        self.assertEqual(stream(' {"a":1}\n {"b":2} '), [{"a": 1}, {"b": 2}])

    def test_present_symbol_blocks_even_with_module_only_finding(self):
        self.go.append({"finding": {"osv": "GO-fixture", "trace": [{"function": "Vulnerable"}]}})
        with self.assertRaises(ValueError):
            classify(self.report, self.go)

    def test_os_other_binary_and_unknown_advisory_block(self):
        for key, value in (("Type", "alpine"), ("Target", "another-program")):
            bad = copy.deepcopy(self.report)
            bad["Results"][0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                classify(bad, self.go)
        for key, value in (("PkgName", "libxml2"), ("VulnerabilityID", "CVE-new")):
            bad = copy.deepcopy(self.report)
            bad["Results"][0]["Vulnerabilities"][0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                classify(bad, self.go)

    def test_module_only_binary_fallback_blocks(self):
        self.go[-1]["finding"]["trace"] = [{"module": "stdlib"}]
        with self.assertRaises(ValueError):
            classify(self.report, self.go)

    def test_missing_or_weaker_analysis_blocks(self):
        for config in ({}, {"scan_level": "package", "scan_mode": "binary"},
                       {"scan_level": "symbol", "scan_mode": "source"}):
            with self.subTest(config=config), self.assertRaises(ValueError):
                classify(self.report, [{"config": config}, *self.go[1:]])


if __name__ == "__main__":
    unittest.main()
