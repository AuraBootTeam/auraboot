"""Safety checks for the optional delivery acceptance installer."""
import unittest
from pathlib import Path
import approval

ROOT = Path(__file__).resolve().parents[1]


class ApprovalSetupTest(unittest.TestCase):
    def preflight(self, conflict=None):
        writes = []

        def request(path, data=None):
            if data is not None:
                writes.append(path)
                self.fail('Unexpected write before compatibility check')
            if path.startswith('/api/bpm/'):
                if conflict == 'engine':
                    raise RuntimeError('not installed')
                return {'records': [{'processKey': 'tpm_delivery_acceptance'}] if conflict == 'flow' else []}
            if path.startswith('/api/roles'):
                return {'records': [{'code': approval.ROLE}] if conflict == 'role' else []}
            if path.startswith('/api/event-policy'):
                return [{'policyCode': 'tpm_acceptance_registered'}] if conflict == 'policy' else []
            if path.startswith('/api/decision'):
                return {'records': [{'decisionCode': 'tpm_acceptance_route'}] if conflict == 'rule' else []}
            if path == '/api/permissions/matrix':
                return {'modules': []}
            self.fail(path)

        with self.assertRaises(SystemExit):
            approval.prepare(request, ROOT.parent, ROOT / 'examples')
        self.assertEqual(writes, [])

    def test_preflight_refuses_incomplete_and_occupied_runtimes(self):
        for conflict in ('engine', 'flow', 'role', 'policy', 'rule', 'permissions'):
            with self.subTest(conflict=conflict):
                self.preflight(conflict)

    def test_reviewer_permissions(self):
        self.assertEqual(approval.REVIEW, {'bpm.task.read', 'bpm.process.read', 'bpm.process.execute'})


if __name__ == '__main__':
    unittest.main()
