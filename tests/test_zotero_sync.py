from pathlib import Path
import hashlib
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from easyread.bulk import api
from easyread.bulk.runner import Migration
from easyread.library import Library
from easyread.zotero.reader import Entry, Snapshot


class ZoteroSyncTest(unittest.TestCase):
    def test_preview_and_sync_preserve_existing_and_ask_before_reimport(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lib = Library(root / 'library')
            jobs = SimpleNamespace(enqueue=mock.Mock())
            migration = Migration(SimpleNamespace(lib=lib, jobs=jobs))
            migration._save_cats = mock.Mock()
            old_pdf = b'%PDF-1.4 old\n%%EOF'
            new_pdf = b'%PDF-1.4 new\n%%EOF'
            old = root / 'old.pdf'; old.write_bytes(old_pdf)
            new = root / 'new.pdf'; new.write_bytes(new_pdf)
            old_ws, _ = lib.create_from_pdf(old_pdf, old.name)
            old_ws.update('item', lambda item: item.update(tags=['Personal']))
            entries = [Entry(key='OLD', meta={'title_en': 'Old'}, pdf=old, cats=['Zotero']),
                       Entry(key='NEW', meta={'title_en': 'New'}, pdf=new)]
            snap = Snapshot(entries, [])
            def run(selected=()):
                migration.status = {'state': 'running', 'existing': 0, 'imported': 0, 'done': 0, 'skipped': [], 'failed': []}
                migration._run(snap, True, False, sync=True, lib=lib, jobs=jobs, selected=set(selected))
                self.assertEqual(migration.status['state'], 'done')
            run()
            self.assertEqual(old_ws.load('item')['tags'], ['Personal'])
            self.assertFalse(jobs.enqueue.call_args.kwargs['overview'])
            self.assertEqual(migration.status['imported'], 1)
            lib.trash(old_ws.id)
            with mock.patch('easyread.bulk.runner.read', return_value=(snap, str(root))):
                preview = migration.sync_preview(str(root))
            digest = hashlib.sha256(old_pdf).hexdigest()
            self.assertEqual(preview['deleted'], [{'sha256': digest, 'title': 'Old'}])
            run()
            self.assertIsNone(lib.ws(digest[:12]))
            self.assertEqual(len(migration.status['skipped']), 1)
            run([digest])
            self.assertIsNotNone(lib.ws(digest[:12]))
            self.assertEqual(migration.status['imported'], 1)
            self.assertEqual(old.read_bytes(), old_pdf)
            self.assertEqual(new.read_bytes(), new_pdf)
            self.assertTrue(any((lib.root / '.trash').glob(digest[:12] + '-*')))
            other = Library(root / 'other-library')
            other_migration = Migration(SimpleNamespace(lib=other, jobs=jobs))
            with mock.patch('easyread.bulk.runner.read', return_value=(snap, str(root))):
                preview = other_migration.sync_preview(str(root))
            self.assertEqual((preview['deleted'], preview['new']), ([], 2))

    def test_quick_looks_are_only_asked_for_new_papers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            entries = []
            for name in ('old', 'new'):
                pdf = root / f'{name}.pdf'; pdf.write_bytes(f'%PDF-1.4 {name}\n%%EOF'.encode())
                entries.append(Entry(key=name, meta={'title_en': name}, pdf=pdf))
            for sync in (True, False):
                with self.subTest(sync=sync):
                    jobs = SimpleNamespace(enqueue=mock.Mock())
                    target = Library(root / f'library-{sync}')
                    copy, _ = target.create_from_pdf(entries[0].pdf.read_bytes(), 'old.pdf')
                    copy.update('paper', lambda paper: paper['meta'].update(pages=[{'n': 1}]))
                    migration = Migration(SimpleNamespace(lib=target, jobs=jobs))
                    migration._save_cats = mock.Mock()
                    migration.status = {'state': 'running', 'existing': 0, 'imported': 0, 'done': 0, 'skipped': [], 'failed': []}
                    migration._run(Snapshot(entries, []), True, False, sync=sync, lib=target, jobs=jobs, selected=set(), overview=True)
                    self.assertEqual(migration.status['state'], 'done')
                    jobs.enqueue.assert_called_once()
                    self.assertTrue(jobs.enqueue.call_args.kwargs['overview'])
                    self.assertNotEqual(jobs.enqueue.call_args.args[0].id, copy.id)

    def test_sync_remembers_the_quick_look_choice(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lib = Library(root / 'library')
            (root / 'zotero.sqlite').write_bytes(b'')
            token = hashlib.sha256(str(lib.root).encode('utf-8')).hexdigest()
            app = SimpleNamespace(lib=lib, jobs=None)
            saved = {'import': {'zotero_sync': {'path': str(root), 'overview': True}}}
            with mock.patch.object(api.prefs, 'load', return_value=saved), mock.patch.object(api.prefs, 'save') as save, \
                 mock.patch.object(Migration, 'sync_preview', return_value={}), mock.patch.object(Migration, 'start') as start:
                api.post(app, '/api/zotero/sync-preview', {})
                self.assertIs(save.call_args.args[0]['import']['zotero_sync']['overview'], True)
                api.post(app, '/api/zotero/sync', {'library_token': token})
                self.assertIs(start.call_args.kwargs['overview'], True)
                api.post(app, '/api/zotero/sync', {'library_token': token, 'overview': False})
                self.assertIs(start.call_args.kwargs['overview'], False)
                api.post(app, '/api/migrate/start', {'path': str(root)})
                self.assertIs(start.call_args.kwargs['overview'], False)


    def test_sync_api_guards_library_switch_and_saves_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lib = Library(root / 'library')
            app = SimpleNamespace(lib=lib, jobs=SimpleNamespace(enqueue=mock.Mock()))
            folder = root / 'zotero'; folder.mkdir(); (folder / 'zotero.sqlite').write_bytes(b'')
            token = hashlib.sha256(str(lib.root).encode('utf-8')).hexdigest()
            with mock.patch.object(api.prefs, 'load', return_value={}), \
                 mock.patch.object(api.prefs, 'save') as save, \
                 mock.patch.object(Migration, 'sync_preview', return_value={'deleted': [], 'library_token': token}), \
                 mock.patch.object(Migration, 'start', return_value={'state': 'running'}) as start:
                api.post(app, '/api/zotero/sync-preview', {'path': str(folder)})
                self.assertEqual(save.call_args.args[0]['import']['zotero_sync']['path'], str(folder))
                with self.assertRaisesRegex(ValueError, '文獻庫已變更'):
                    api.post(app, '/api/zotero/sync', {'path': str(folder), 'library_token': 'old'})
                start.assert_not_called()
                result = api.post(app, '/api/zotero/sync', {'path': str(folder), 'library_token': token, 'selected': []})
                self.assertEqual(result['state'], 'running')
                self.assertEqual(start.call_args.kwargs['library_token'], token)

    def test_sync_errors_support_english(self):
        with mock.patch('easyread.i18n.lang', return_value='en'), \
             mock.patch.object(api.prefs, 'load', return_value={}):
            with self.assertRaisesRegex(ValueError, 'Set up the Zotero folder first'):
                api.post(SimpleNamespace(), '/api/zotero/sync', {})
            with tempfile.TemporaryDirectory() as tmp:
                lib = Library(Path(tmp) / 'library')
                migration = Migration(SimpleNamespace(lib=lib, jobs=object()))
                with self.assertRaisesRegex(ValueError, 'Invalid sync selection'):
                    migration.start('zotero', tmp, sync=True, selected=['invalid'])

    def test_rejects_invalid_selection_before_reading_database(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp) / 'library')
            migration = Migration(SimpleNamespace(lib=lib, jobs=object()))
            with mock.patch('easyread.bulk.runner.read') as read:
                with self.assertRaises(ValueError):
                    migration.start('zotero', tmp, sync=True, selected=['invalid'])
                read.assert_not_called()


if __name__ == '__main__':
    unittest.main()
