import unittest
from calibrate import compare


class CalibrationTest(unittest.TestCase):
    def setUp(self):
        self.human = [{"序号": str(i), "参考事实": "reference", "人工判定（1或0）": str(i % 2)}
                      for i in range(20)]
        self.judgments = [{"id": str(i), "source": "reference", "generator": "small", "judge": "large",
                           "verdict": "supported" if i % 2 else "contradiction"} for i in range(20)]

    def test_unavailable_stays_in_denominator(self):
        self.judgments[0]["verdict"] = "unavailable"
        self.assertTrue(compare(self.human, self.judgments)["passed"])
        self.judgments[1]["verdict"] = "insufficient"
        self.assertFalse(compare(self.human, self.judgments)["passed"])

    def test_incomplete_or_self_judged_cannot_pass(self):
        for rows in (self.human[:-1], self.human + self.human[:1]):
            with self.assertRaises(ValueError):
                compare(rows, self.judgments)
        self.judgments[0]["judge"] = "SMALL"
        with self.assertRaises(ValueError):
            compare(self.human, self.judgments)
