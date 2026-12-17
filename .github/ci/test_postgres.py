"""Negative cases for database scan classification. Synthetic advisories only."""
import copy
import unittest
from postgres import classify, stream


class DatabaseScanTests(unittest.TestCase):
    def setUp(self):
        self.report = {"Results": [{"Type": "gobinary", "Target": "usr/local/bin/gosu",
            "Vulnerabilities": [{"VulnerabilityID": "CVE-fixture", "PkgName": "stdlib"}]}]}
        self.go = [{"config": {"scan_level": "symbol", "scan_mode": "binary"}},
                   {"osv": {"id": "GO-fixture", "aliases": ["CVE-fixture"]}},
                   {"finding": {"osv": "GO-fixture", "trace": [{"module": "stdlib", "package": "os"}]}}]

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
