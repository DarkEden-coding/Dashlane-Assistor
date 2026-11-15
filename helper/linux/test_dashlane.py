"""Account matching rules shared with the macOS helper. Run: python3 -m unittest helper/linux/test_dashlane.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from dahelper.dashlane import login_from_label, matches  # noqa: E402


class AccountMatchTest(unittest.TestCase):
    def test_dropdown_label_matches_exactly_ignoring_case(self):
        self.assertTrue(matches(login_from_label("jdoe@example.edu: example.edu"), "JDoe@Example.edu"))

    def test_bare_login_matches_email_local_part(self):
        self.assertTrue(matches("jdoe@example.edu", "jdoe"))
        self.assertTrue(matches("jdoe", "jdoe@example.edu"))

    def test_different_accounts_do_not_match(self):
        self.assertFalse(matches("jdoe2@example.edu", "jdoe"))
        self.assertFalse(matches("jdoe@example.edu", "jdoe@example.com"))
        self.assertFalse(matches("jdoe", "jdoe2"))


if __name__ == "__main__":
    unittest.main()
