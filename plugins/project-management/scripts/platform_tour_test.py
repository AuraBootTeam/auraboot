import unittest
from datetime import date
from pathlib import Path
from unittest.mock import Mock

import platform_tour as tour


class TourTest(unittest.TestCase):
    def test_readback_and_personal_views(self):
        data, views = {}, []

        def create(code, fields):
            self.assertEqual(code, 'sc:create_showcase')
            self.assertNotIn('sc_status', fields)
            pid = str(len(data))
            data[pid] = fields
            return pid

        def call(path, payload=None):
            if path == '/api/views':
                self.assertEqual(payload['scope'], 'personal')
                views.append(dict(payload, pid=str(len(views))))
            elif path.startswith('/api/views/accessible'):
                return views
            else:
                return data[path.split('/')[-1]]

        result = tour.install(date.today(), create, call)
        self.assertEqual(len({row['sc_name'] for row in data.values()}), 6)
        self.assertEqual(len(set(result['views'].values())), 8)
        self.assertEqual(sum(view['isDefault'] for view in views), 1)
        self.assertEqual(len({view['viewType'] for view in views}), 8)
        with self.assertRaisesRegex(ValueError, 'missing'):
            tour.install(date.today(), create, lambda p, x=None: [] if 'accessible' in p else call(p, x))

    def test_archive_is_scoped_and_disabled(self):
        root = Path(__file__).resolve().parents[1]
        tasks = {'old': ('closed', 'done'), 'target': ('demo', 'in_review')}
        saved = dict(pid='flow', enabled=False, modelCode='tpm_task', triggerType='on_state_change')
        call = Mock(return_value=saved)
        self.assertEqual(tour.install_automation(root, tasks, call), dict(pid='flow', task='target'))
        cfg = call.call_args.args[1]
        self.assertIs(cfg['enabled'], False)
        self.assertIn("recordId == 'target'", str(cfg['flowConfig']))
        self.assertNotIn('REPLACE_WITH', str(cfg))
        saved['enabled'] = True
        with self.assertRaisesRegex(ValueError, 'Unexpected'):
            tour.install_automation(root, tasks, call)
