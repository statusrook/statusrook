"""Synthetic evidence only. Never use these samples to approve a provider."""
import csv
import hashlib
import unittest
from datetime import datetime, timedelta, timezone

from observations import register, verify


class ObservationTests(unittest.TestCase):
    def setUp(self):
        with register.open(newline="", encoding="utf-8") as handle:
            self.row = next(r for r in csv.DictReader(handle) if r["Batch"] == "B04")
        self.now = datetime(2026, 12, 16, tzinfo=timezone.utc)
        digest = hashlib.sha256(self.row["Feed URL"].encode()).hexdigest()
        self.log = [{"provider": self.row["ID"], "endpointSha256": digest,
                     "utc": (self.now - timedelta(minutes=5*(288-i))).strftime("%Y-%m-%dT%H:%M:%SZ"),
                     "result": "unchanged" if i else "valid"} for i in range(289)]

    def test_full_day(self):
        report = verify(self.row, self.log, self.now)
        self.assertEqual((report["hours"], report["valid"], report["unchanged"]), (24, 1, 288))

    def test_mixed_batches_and_reserve(self):
        with register.open(newline="", encoding="utf-8") as handle:
            rows = [row for row in csv.DictReader(handle)
                    if row["Batch"] in ("B08", "B09", "B10", "B11") or row["ID"] == "hugging-face"]
        self.assertEqual(len(rows), 21)
        for row in rows:
            with self.subTest(provider=row["ID"]):
                if row["ID"] == "railway":
                    with self.assertRaisesRegex(ValueError, "No verified feed"):
                        verify(row, [], self.now)
                    continue
                step = 1 if row["Adapter lead or next check"] == "statuspage" else 3
                digest = hashlib.sha256(row["Feed URL"].encode()).hexdigest()
                log = [{**entry, "provider": row["ID"], "endpointSha256": digest}
                       for entry in self.log[::step]]
                self.assertEqual(verify(row, log, self.now)["hours"], 24)
                if step == 3:
                    early = {**log[1], "utc": self.log[1]["utc"]}
                    with self.assertRaisesRegex(ValueError, "too close"):
                        verify(row, [log[0], early, *log[1:]], self.now)

    def test_invalid_evidence(self):
        for change in [{"provider": "other"}, {"endpointSha256": "other"}, {"result": "unchanged"},
                       {"result": "failed"}, {"body": "forbidden"}, {"utc": "2030-01-01T12:00:00Z"}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify(self.row, [{**self.log[0], **change}] + self.log[1:], self.now)
        for invalid in [[], self.log[:-1], self.log[:1] + self.log, self.log[:1] + self.log[3:]]:
            with self.assertRaises(ValueError):
                verify(self.row, invalid, self.now)


if __name__ == "__main__":
    unittest.main()
