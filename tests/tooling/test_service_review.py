import datetime as dt
import unittest

from scripts.service_review import report


class ReviewTests(unittest.TestCase):
    def test_queue(self):
        now = dt.datetime(2026, 12, 23, tzinfo=dt.timezone.utc)
        items = [
            dict(number=n, title="[오류] private", created_at=f"2026-12-{n:02}T00:00:00Z")
            for n in range(1, 18)
        ]
        items.append(dict(items[0], pull_request={}, number=99))
        items.append(dict(items[0], title="[제안] private", number=100))
        items.append(dict(items[0], title="private", number=101))
        output = report(items, now)
        self.assertIn("오류 17건 (7일 이상 16건)", output)
        for kind in ("PR", "제안", "기타 문의"):
            self.assertIn(kind + " 1건", output)
        self.assertNotIn("private", output)
        self.assertLess(output.index("[#1]"), output.index("[#10]"))
        self.assertNotIn("[#11]", output)
        self.assertIn("오류 0건", report([], now))
