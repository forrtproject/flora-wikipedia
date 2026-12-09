import importlib.util, pathlib, unittest
root = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('pin', root / 'scripts/pin_retractions.py')
pin = importlib.util.module_from_spec(spec); spec.loader.exec_module(pin)


def rec(doi, nature='Retraction', notice='10.9/notice', rid='1', reason='Fake Data;'):
    return {'OriginalPaperDOI': doi, 'RetractionDOI': notice, 'RetractionNature': nature,
            'Record ID': rid, 'Reason': reason, 'Title': 'T', 'Author': 'A', 'Journal': 'J',
            'OriginalPaperDate': '3/14/2019 0:00', 'RetractionDate': '1/2/2021 0:00', 'Subject': '(SOC) Psychology;'}


class ConvertTests(unittest.TestCase):
    def test_scope_and_pairs(self):
        pairs, counts = pin.convert([
            rec('https://doi.org/10.1/A'),                                  # kept, normalised
            rec('10.1/a', rid='2'),                                         # duplicate pair dropped
            rec('10.1/b', notice='unavailable', rid='3'),                   # placeholder notice
            rec('10.1/c', nature='Correction'),                             # not a retraction
            rec('10.1/d'), rec('10.1/d', nature='Reinstatement', rid='5'),  # reinstated
            rec('', rid='6')])                                              # no paper DOI
        by = {p['doi_o']: p for p in pairs}
        self.assertEqual(sorted(by), ['10.1/a', '10.1/b'])
        self.assertEqual(by['10.1/a']['doi_r'], '10.9/notice')
        self.assertEqual(by['10.1/a']['year_o'], '2019')
        self.assertEqual(by['10.1/b']['doi_r'], pin.MISSING_PREFIX + '3')
        self.assertEqual(by['10.1/b']['notice_doi_missing'], 'TRUE')
        self.assertEqual((counts['reinstated'], counts['no_retraction_record'], counts['pairs']), (1, 1, 2))


if __name__ == '__main__':
    unittest.main()
