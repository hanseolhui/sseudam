"""새 버전 확인 실패 문구: 파이썬 오류 원문이 화면에 나가지 않는다 (2026-12-22)."""
import io
import os
import sys
import unittest
import urllib.error

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))

import update  # noqa: E402


class UpdateMessageTest(unittest.TestCase):
    def test_offline_message_has_no_raw_error(self):
        text = update.check_error_text(urllib.error.URLError("[Errno 8] nodename nor servname provided"))
        self.assertIn("인터넷", text)
        self.assertNotIn("urlopen", text)
        self.assertNotIn("Errno", text)

    def test_timeout_is_treated_as_offline(self):
        self.assertIn("인터넷", update.check_error_text(TimeoutError("timed out")))

    def test_rate_limit_and_server_error(self):
        def http(code):
            return urllib.error.HTTPError("https://example.invalid", code, "x", {}, io.BytesIO(b""))
        self.assertIn("한 시간", update.check_error_text(http(403)))
        self.assertIn("500", update.check_error_text(http(500)))

    def test_unknown_error_is_generic(self):
        text = update.check_error_text(ValueError("bad json <x>"))
        self.assertNotIn("bad json", text)


if __name__ == "__main__":
    unittest.main()
