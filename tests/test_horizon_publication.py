import datetime
import runpy
import unittest
from pathlib import Path

publisher = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts' / 'publish-horizon.py'))


class HorizonPublication(unittest.TestCase):
    def test_publisher_generations_and_ema_source_identity(self):
        stamp = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
        def report(ids, items):
            return {'format': 'regpilot-horizon-v1', 'generatedAt': stamp, 'windowStart': stamp,
                    'codeCommit': None, 'runId': None, 'previousAvailable': False, 'limitations': [],
                    'feeds': [dict(id=key, state='available', checkedAt=stamp, total=0, retrieved=0, reason=None) for key in ids],
                    'items': items}
        for generation in publisher['PUBLISHER_GENERATIONS']:
            publisher['validate'](report(generation, []))
        notice = dict(id='a'*32, revision='b'*32, path='/eu-ema/shortages/example',
                      url='https://www.ema.europa.eu/en/medicines/human/shortages/example',
                      title='Example', summary='', documentType='medicine_shortage_notice', kind='Medicine shortage',
                      publisherIds=['eu-ema'], discovery='BASELINE', updatedAt=stamp, firstSeenAt=stamp, observedAt=stamp)
        ids = publisher['ALL_PUBLISHERS']
        publisher['validate'](report(ids, [notice]))
        for changes in [dict(url='https://www.gov.uk/eu-ema/shortages/example'),
                        dict(publisherIds=['eu-ema','mhra']), dict(kind='Safety alert'),
                        dict(publisherIds=['mhra']), dict(documentType='statutory_instrument')]:
            with self.subTest(changes=changes), self.assertRaises(AssertionError):
                publisher['validate'](report(ids, [{**notice, **changes}]))
        with self.assertRaises(AssertionError):
            publisher['validate'](report(ids - {'mhra'}, [notice]))

    def test_text_watch_is_independent_of_metadata(self):
        watchdog = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts' / 'check-horizon-health.py'))
        now = datetime.datetime.now(datetime.timezone.utc)
        prefix = 'Catalogue text check · '
        def sample(codes, text, age=0):
            when = (now - datetime.timedelta(seconds=age)).isoformat()
            return {'generatedAt': when, 'runId': '8', 'codeCommit': 'e'*40, 'pipeline': {'requests': 1},
                    'limitations': [prefix+text, '|'.join(['Catalogue coverage v1', when, '8', 'e'*40, watchdog['MANIFEST'], codes])]}
        health = watchdog['text_health']
        modes = watchdog['MODES']
        message = '48 of 48 automatic texts retrieved · 3 manual.'
        full = sample(modes, message)
        self.assertEqual(health(full), 'current')
        self.assertEqual(health({**full, 'runId':'9'}), 'unknown')
        self.assertEqual(health({**full, 'limitations':[]}), 'unknown')
        self.assertEqual(health(sample('D'+modes[1:], '47 of 48 automatic texts retrieved · 3 manual.')), 'partial')
        self.assertEqual(health(sample('X'+modes[1:], message)), 'unknown')
        self.assertEqual(health(sample(modes, message, 10801)), 'stale')

        self.assertEqual(health(sample('T', '1 of 1 automatic texts retrieved · 0 manual.')), 'unknown')
