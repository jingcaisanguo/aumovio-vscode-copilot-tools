import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch


BACKEND = Path(__file__).resolve().parents[1] / 'src' / 'backend'
sys.path.insert(0, str(BACKEND))

from approval import choose as native_choose
from full_catalog import TOOLS
from full_http import FullJira
from full_operations import execute
from server import JiraError

KEY = {'issue_key': 'ABC-123'}


class FullTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.jira = Mock(spec=FullJira)
        self.jira.base = 'https://example.invalid/jira'
        self.jira.version = '2'
        self.issue = {'key': 'ABC-123', 'fields': {'project': {'key': 'ABC'}, 'summary': 'Old', 'labels': ['old'],
                      'attachment': [{'id': '10', 'filename': 'a.txt', 'size': 1}, {'id': '11', 'filename': 'b.txt', 'size': 2}]}}
        self.jira.get.side_effect = self.get
        self.jira.api.side_effect = self.api
        self.jira.upload.return_value = [{'id': '12'}]
        self.jira.attachment.return_value = b'Q'
        for p in (patch.dict(os.environ, {'JIRA_ENABLE_WRITES': 'yes', 'JIRA_ATTACHMENT_DIR': str(self.root)}),
                  patch('full_operations.FullJira', return_value=self.jira)):
            p.start()
            self.addCleanup(p.stop)
        p = patch('approval.choose', side_effect=lambda _, rows, c, needed: {i for i, _, _ in rows})
        self.choose = p.start()
        self.addCleanup(p.stop)

    def get(self, path, **kw):
        if path.endswith('/transitions'):
            return {'transitions': [{'id': '32', 'name': 'Done', 'to': {'name': 'Resolved'}}]}
        if path.endswith('/comment'):
            return {'comments': [{'id': '1', 'body': 'ok'}]}
        if path.startswith('/search'):
            return {'issues': [self.issue], 'nextPageToken': 'TOKEN'}
        if path == '/myself':
            return {'displayName': 'Test'}
        if path == '/issueLinkType':
            return {'issueLinkTypes': [{'id': '1', 'name': 'Blocks'}]}
        if path == '/project/search':
            return {'values': [{'key': 'ABC'}], 'total': 1}
        if path == '/issue/ABC-123':
            return self.issue
        raise AssertionError(path)

    def api(self, method, path, **kw):
        if method != 'GET':
            return {'id': '123', 'key': 'ABC-124'}
        return {'/project': [{'key': 'ABC'}], '/user/search': [{'name': 'user'}],
                '/field': [{'id': 'summary'}]}[path]

    def call(self, name, args, cancelled=lambda: False):
        return execute('jira_' + name, args, cancelled)

    def test_ten_read_operations(self):
        cases = {'myself': ({}, 'connected'), 'get_issue': (KEY, 'issue'), 'search_issues': ({'jql': 'project=ABC'}, 'issues'),
                 'get_issue_comments': (KEY, 'comments'), 'list_projects': ({}, 'projects'), 'search_users': ({'query': 'user'}, 'users'),
                 'list_transitions': (KEY, 'transitions'), 'list_link_types': ({}, 'link_types'),
                 'get_issue_field': ({**KEY, 'field_ids': ['summary', 'customfield_10']}, 'fields'), 'list_fields': ({'query': 'summ'}, 'fields')}
        for name, (args, result) in cases.items():
            with self.subTest(name=name):
                self.assertIn(result, self.call(name, args))
        self.choose.assert_not_called()
        self.assertTrue(all(c.args[0] == 'GET' for c in self.jira.api.call_args_list))
        self.jira.version = '3'
        self.assertEqual(self.call('search_issues', {'jql': 'project=ABC', 'next_page_token': 'first'})['next_page_token'], 'TOKEN')
        self.assertEqual(self.jira.get.call_args.args[0], '/search/jql')
        self.assertEqual(self.jira.get.call_args.kwargs['nextPageToken'], 'first')
        self.assertEqual(self.call('list_projects', {})['projects'], [{'key': 'ABC'}])
        self.call('search_users', {'query': 'name'})
        self.assertEqual(self.jira.api.call_args.kwargs['query'], 'name')

    def test_seven_writes_and_individual_choices(self):
        cases = [
            ('create_issue', {'project_key': 'ABC', 'summary': 'New', 'description': 'excluded'}, {'create'}, 'POST', '/issue', {'fields': {'project': {'key': 'ABC'}, 'issuetype': {'name': 'Task'}, 'summary': 'New'}}),
            ('create_subtask', {'parent_issue_key': 'ABC-123', 'summary': 'Sub'}, {'create'}, 'POST', '/issue', {'fields': {'project': {'key': 'ABC'}, 'issuetype': {'name': 'Sub-task'}, 'summary': 'Sub', 'parent': {'key': 'ABC-123'}}}),
            ('add_comment', {**KEY, 'comment': 'hello'}, {'comment'}, 'POST', '/issue/ABC-123/comment', {'body': 'hello'}),
            ('assign_issue', {**KEY, 'username': 'js'}, {'assignee'}, 'PUT', '/issue/ABC-123/assignee', {'name': 'js'}),
            ('transition_issue', {**KEY, 'transition_name': 'Done', 'comment': 'excluded'}, {'transition'}, 'POST', '/issue/ABC-123/transitions', {'transition': {'id': '32'}}),
            ('update_issue', {**KEY, 'summary': 'New', 'fields': {'labels': ['new']}, 'notify_users': True}, {'field:summary'}, 'PUT', '/issue/ABC-123', {'fields': {'summary': 'New'}}),
            ('link_issues', {'inward_issue_key': 'ABC-123', 'outward_issue_key': 'ABC-124', 'link_type': 'Blocks', 'comment': 'excluded'}, {'link'}, 'POST', '/issueLink', {'type': {'name': 'Blocks'}, 'inwardIssue': {'key': 'ABC-123'}, 'outwardIssue': {'key': 'ABC-124'}}),
        ]
        self.choose.side_effect = None
        for name, args, selected, method, route, body in cases:
            with self.subTest(name=name):
                self.choose.return_value = selected
                self.assertTrue(self.call(name, args)['applied'])
                self.assertEqual(self.jira.api.call_args.args, (method, route))
                self.assertEqual(self.jira.api.call_args.kwargs['body'], body)
                if name == 'update_issue':
                    self.assertEqual(self.jira.api.call_args.kwargs['notifyUsers'], 'false')
                    self.assertIn(('field:summary', '字段 / summary', {'当前': 'Old', '拟改为': 'New'}), self.choose.call_args.args[1])

    def test_cancel_disabled_unknown_selection_and_client_bypass(self):
        params = {**KEY, 'comment': 'hello'}
        with patch.dict(os.environ, {'JIRA_ENABLE_WRITES': 'no'}):
            with self.assertRaisesRegex(JiraError, 'disabled'):
                self.call('add_comment', params)
        self.choose.assert_not_called()
        with self.assertRaisesRegex(JiraError, 'unexpected argument'):
            self.call('add_comment', {**params, 'approved': True})
        with self.assertRaisesRegex(JiraError, 'no longer active'):
            self.call('add_comment', params, lambda: True)
        self.choose.assert_not_called()
        self.choose.side_effect = None
        for result in (set(), {'fake'}, {'comment', 'fake'}):
            self.choose.return_value = result
            with self.assertRaisesRegex(JiraError, 'No changes submitted'):
                self.call('add_comment', params)
        self.choose.return_value = {'field:description'}
        with self.assertRaisesRegex(JiraError, 'required items'):
            self.call('create_issue', {'project_key': 'ABC', 'summary': 'New', 'description': 'skip'})
        self.jira.api.assert_not_called()

    def test_cloud_adf_and_no_write_retry(self):
        self.jira.version = '3'
        self.jira.api.side_effect = JiraError('Jira HTTP 502. Verify Jira.')
        with self.assertRaisesRegex(JiraError, 'Verify Jira'):
            self.call('add_comment', {**KEY, 'comment': 'hello'})
        self.assertEqual(self.jira.api.call_count, 1)
        self.assertEqual(self.jira.api.call_args.kwargs['body']['body']['type'], 'doc')

    def test_attachment_selection_traversal_and_no_overwrite(self):
        (self.root / 'a.txt').write_bytes(b'A')
        (self.root / 'b.txt').write_bytes(b'B')
        self.choose.side_effect = None
        self.choose.return_value = {'upload:1'}
        self.call('upload_attachment', {**KEY, 'file_names': ['a.txt', 'b.txt']})
        self.jira.upload.assert_called_once_with('ABC-123', 'b.txt', b'B')
        for name in ('../a.txt', 'C:\\a.txt', 'a.txt:alternate', 'NUL.txt'):
            with self.assertRaises(JiraError):
                self.call('upload_attachment', {**KEY, 'file_names': [name]})
        self.choose.return_value = {'11'}
        self.call('download_attachment', KEY)
        self.assertFalse((self.root / '10-a.txt').exists())
        self.assertEqual((self.root / '11-b.txt').read_bytes(), b'Q')
        with self.assertRaisesRegex(JiraError, 'already present'):
            self.call('download_attachment', {**KEY, 'attachment_ids': ['11']})
        self.assertEqual(self.jira.attachment.call_count, 1)
        self.choose.return_value = set()
        with self.assertRaisesRegex(JiraError, 'No changes submitted'):
            self.call('download_attachment', {**KEY, 'attachment_ids': ['10']})
        self.assertFalse((self.root / '10-a.txt').exists())

    def test_attachment_trusted_url(self):
        client = object.__new__(FullJira)
        client.base, client.version = 'https://example.invalid/jira', '2'
        client._send = Mock(return_value=b'ab')
        for url in ('https://evil.invalid/jira/secure/attachment/10/a.txt',
                    'https://example.invalid/jira/secure/attachment/11/a.txt',
                    'https://example.invalid/jira/secure/attachment/10/%2e%2e%2fx'):
            with self.assertRaises(JiraError):
                client.attachment({'id': '10', 'content': url})
        client._send.assert_not_called()
        url = client.base + '/secure/attachment/10/a.txt'
        self.assertEqual(client.attachment({'id': '10', 'content': url}), b'ab')
        client._send.assert_called_once_with('GET', url, binary=True)

    def test_native_confirmation_failure_closes(self):
        with patch.dict(sys.modules, {'tkinter': None}):
            self.assertEqual(native_choose({'target': 'ABC-123'}, [('x', 'x', 'y')], lambda: False), set())


class WorkerTests(unittest.TestCase):
    def worker(self, name, args):
        bootstrap = 'import runpy,sys;sys.path.insert(0,sys.argv[1]);runpy.run_path(sys.argv[1]+"/worker.py",run_name="__main__")'
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith('JIRA_')}
        env.update(JIRA_BASE_URL='https://example.invalid/jira', JIRA_ENABLE_WRITES='no')
        proc = subprocess.run([sys.executable, '-I', '-B', '-u', '-c', bootstrap, str(BACKEND)],
                              input=json.dumps({'name': name, 'args': args}), capture_output=True,
                              env=env, text=True, timeout=10, check=True)
        self.assertEqual(proc.stderr, '')
        return json.loads(proc.stdout)

    def test_unknown_tool_rejected(self):
        self.assertEqual(self.worker('not_a_tool', {}), {'error': 'Invalid tool name.'})

    @unittest.skipUnless(sys.platform == 'win32', 'Jira worker requires Windows')
    def test_worker_denies_writes_by_default(self):
        self.assertIn('disabled', self.worker('jira_add_comment', {**KEY, 'comment': 'test'})['error'])
