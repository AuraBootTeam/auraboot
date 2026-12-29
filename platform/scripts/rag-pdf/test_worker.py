import unittest
from worker import Matrix, lines


class TableTest(unittest.TestCase):
    def test_merged_coordinates_are_not_duplicated(self):
        parser = Matrix(["field", "a", "b", "1.2 V", "2.0 V", "3 V"])
        parser.feed('<table><tr><td rowspan="2">@0@</td><td>@1@</td><td>@2@</td></tr>'
                    '<tr><td>@3@</td><td>@4@</td></tr><tr><td colspan="2">@5@</td><td></td></tr></table>')
        self.assertEqual(parser.grid(), [["field", "a", "b"], ["", "1.2 V", "2.0 V"], ["3 V", "", ""]])

    def test_document_words_are_not_markup(self):
        parser = Matrix(["</td><td>12 V", "a"])
        parser.feed("<tr><td>@0@</td><td>@1@</td></tr>")
        self.assertEqual(parser.grid(), [["</td><td>12 V", "a"]])

    def test_oversize_span(self):
        with self.assertRaises(ValueError):
            Matrix([]).feed('<tr><td colspan="9999"></td></tr>')

    def test_spatial_order(self):
        def word(x, y, text):
            return [[x, y], [x+5, y+8]], text, 0.99
        self.assertEqual(lines([word(20, 0, "B"), word(0, 2, "A"), word(5, 19, "C")]), "A  B\nC")


if __name__ == "__main__":
    unittest.main()
