"""Offline regression checks for the Docker trial entrypoints."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'distribution/trial'))
import keys
import start


class TrialTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.addCleanup(os.umask, os.umask(0o077))

    @patch.object(keys.os, 'chown')
    def test_keys_survive_restart_and_partial_loss_is_rejected(self, chown):
        dirs = [self.root / name for name in ('db', 'api', 'web')]
        for d in dirs:
            d.mkdir()
        keys.initialize(*dirs)
        before = {p: p.read_bytes() for p in self.root.glob('*/*') if p.name != 'ready'}
        self.assertEqual(len(set(before.values())), 5)
        keys.initialize(*dirs)
        self.assertEqual(chown.call_count, 5)
        for path, value in before.items():
            self.assertEqual(path.read_bytes(), value)
            self.assertEqual(path.stat().st_mode & 0o077, 0)
        (dirs[1] / 'jwt').unlink()
        with self.assertRaises(RuntimeError):
            keys.initialize(*dirs)

    @patch.object(start, 'initialized', return_value=False)
    @patch.object(start.subprocess, 'Popen', side_effect=OSError)
    def test_failed_bootstrap_does_not_replay(self, child, status):
        form = dict(mode='blank', company='Test', email='a@example.test', password='fixture-only')
        with patch.object(start, 'STATE', self.root):
            with self.assertRaises(OSError):
                start.install(form)
            with self.assertRaises(FileExistsError):
                start.install(form)
            child.assert_called_once()
            self.assertFalse((self.root / 'completed').exists())

    @patch.object(start, 'initialized', return_value=True)
    def test_existing_database_cannot_be_reseeded(self, status):
        with patch.object(start, 'STATE', self.root):
            with self.assertRaises(RuntimeError):
                start.install({'mode': 'demo'})
            self.assertFalse((self.root / 'started').exists())

    def test_local_build_compose_and_offline_packager_share_revision(self):
        import importlib.util
        from zipfile import ZipFile
        trial = Path(__file__).resolve().parents[1] / 'distribution/trial'
        spec = importlib.util.spec_from_file_location('offline', trial / 'package-offline.py')
        offline = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(offline)
        archive = self.root / 'images.tar.gz'
        archive.write_bytes(b'fixture')
        output = self.root / 'offline.zip'
        offline.package(archive, output, trial.parents[1])
        with ZipFile(output) as bundle:
            compose = bundle.read('auraboot-trial/compose.yaml').decode()
        build = (trial / 'build.sh').read_text()
        self.assertIn('trial-${pair#*:}:1.0.0-3', build)
        for image in ('db', 'core', 'web'):
            self.assertIn('image: auraboot-local/trial-' + image + ':1.0.0-3', compose)
