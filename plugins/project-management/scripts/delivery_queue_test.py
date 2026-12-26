"""Readback requirements for the optional local work queue."""
import unittest
from datetime import timedelta

from delivery_queue import install


class DeliveryQueueTest(unittest.TestCase):
    def seed(self, omit=None):
        saved = {'original': ('Baseline', 'todo')}

        def execute(command, payload, pid=None):
            if command == 'tpm:create_task':
                pid = str(len(saved))
                saved[pid] = (payload['tpm_ts_title'], 'todo')
            else:
                action = command.split(':')[1]
                saved[pid] = (saved[pid][0], dict(start_task='in_progress',
                              review_task='in_review', complete_task='done')[action])
            return pid

        def read(_):
            return {'records': [dict(pid=k, tpm_ts_title=t, tpm_ts_status=s)
                                for k, (t, s) in saved.items() if k != omit]}

        return install([('供应链协同平台', '华辰制造', '', '待验收', '', '林晓', '', '', '', '12月01日')],
                       [dict(pid='project', tasks=['original'])], ['林晓', '周宁'],
                       timedelta(), execute, read)

    def test_review_stage(self):
        self.assertEqual([s for _, s in self.seed().values()], ['done'] * 5 + ['in_review', 'todo'])

    def test_detects_missing_baseline_and_missing_addition(self):
        for key in ('original', '1'):
            with self.assertRaises(ValueError):
                self.seed(key)


if __name__ == '__main__':
    unittest.main()
