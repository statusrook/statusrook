import unittest
import yaml
from contracts import DefinitionLoader, approved_ids


class ProviderTests(unittest.TestCase):
    def test_approval_requires_completed_review(self):
        row = {"ID": "demo", "Accepted": "yes", "Terms and polling review": "publisher approval",
               "Feed URL": "https://example.org/feed", "Minimum cadence": "300 s",
               "Text retention rights": "no source text", "Fixture review": "reviewed evidence"}
        self.assertEqual(approved_ids([row]), {"demo"})
        for key, value in [("Terms and polling review", "hold: check host"), ("Feed URL", "pending"),
                           ("Minimum cadence", "proposed 300 s"), ("Text retention rights", "unconfirmed"),
                           ("Fixture review", "synthetic transitions only"), ("Accepted", "maybe")]:
            with self.subTest(field=key), self.assertRaises(ValueError):
                approved_ids([{**row, key: value}])
        with self.assertRaises(ValueError):
            approved_ids([row, row])
        self.assertEqual(approved_ids([{**row, "Accepted": "no", "Feed URL": "pending"}]), set())

    def test_beta_acceptance_is_separate_from_stable_review(self):
        beta = {"ID": "demo", "Accepted": "beta", "Feed URL": "https://example.org/feed",
                "Terms and polling review": "hold: further stable review"}
        self.assertEqual(approved_ids([beta]), {"demo"})
        with self.assertRaises(ValueError):
            approved_ids([{**beta, "Feed URL": "pending"}])
        with self.assertRaises(ValueError):
            approved_ids([{**beta, "Accepted": "yes"}])

    def test_valid(self):
        self.assertEqual(yaml.load("name: example", Loader=DefinitionLoader), {"name": "example"})

    def test_rejected(self):
        for sample in ["id: a\nid: b", "name: &name abc", "name: !!str test",
                       "prototype: test", "__proto__: {}", "constructor: {}", "2: test"]:
            with self.subTest(sample=sample), self.assertRaises(ValueError):
                yaml.load(sample, Loader=DefinitionLoader)


if __name__ == "__main__":
    unittest.main()
