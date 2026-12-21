"""19 Jira operations. The network write payload is reconstructed from native UI selections."""
import hashlib
import json
import os
from pathlib import Path
import re
from urllib.error import URLError

import approval
from full_catalog import TOOLS, WRITE, FILES
from full_http import FullJira, MAX_FILE
from server import JiraError, as_dict, as_list, get_key, issue_brief, text, FIELDS as DEFAULT_FIELDS

FIELD = re.compile(r'[A-Za-z][A-Za-z0-9_]{0,79}')
EXTRA = {'description', 'priority', 'assignee', 'labels', 'components', 'fixVersions', 'versions', 'duedate',
         'environment', 'reporter', 'security', 'issuetype', 'timetracking'}
DIGITS = re.compile(r'[0-9]{1,20}')
PROJECT = re.compile(r'[A-Za-z][A-Za-z0-9_]{0,63}')


def bad(message):
    raise JiraError(message)


def string(value, name, limit=255, empty=False):
    if not isinstance(value, str) or len(value) > limit or '\x00' in value or (not empty and not value.strip()):
        bad(f'{name} must be text within {limit} characters' + ('.' if empty else ' and cannot be blank.'))
    return value


def validate(name, args):
    schema = TOOLS[name]['inputSchema']
    props = schema['properties']
    if not isinstance(args, dict) or set(args) - props.keys() or set(schema['required']) - args.keys():
        bad('Missing required arguments or unexpected argument. Approval is never a tool argument.')
    for key, value in args.items():
        spec = props[key]
        kind = spec['type']
        if kind == 'string':
            limit = 12000 if key in ('description', 'comment') else 4096 if key == 'next_page_token' else 2000 if key == 'jql' else 255
            string(value, key, limit, empty=key in ('description', 'query', 'expand'))
        elif kind == 'integer' and (type(value) is not int or not spec['minimum'] <= value <= spec['maximum']):
            bad(f'{key} is outside its allowed integer range.')
        elif kind == 'boolean' and type(value) is not bool:
            bad(f'{key} must be true or false.')
        elif kind == 'object' and not isinstance(value, dict):
            bad(f'{key} must be an object.')
        elif kind == 'array':
            if not isinstance(value, list) or not spec['minItems'] <= len(value) <= spec['maxItems']:
                bad(f'{key} has an invalid number of items.')
            for item in value:
                string(item, key)
    try:
        serialized = json.dumps(args, ensure_ascii=True, allow_nan=False)
        if len(serialized) > 64000:
            bad('Tool arguments too large for review.')
    except (ValueError, TypeError, RecursionError):
        bad('Tool arguments are not valid JSON.')


def key_of(args, name='issue_key'):
    return get_key({'issue_key': args.get(name)})


def ids(values):
    if any(not FIELD.fullmatch(value) for value in values):
        bad('Invalid Jira field identifier.')
    return list(dict.fromkeys(values))


def listing(result, name, keys):
    return [{k: value[k] for k in keys if k in value} for value in as_list(result) if isinstance(value, dict)][:100]


def compact(obj, *keys):
    obj = as_dict(obj)
    return {k: obj[k] for k in keys if k in obj}


def render_body(jira, plain):
    if jira.version == '2':
        return plain
    return {'type': 'doc', 'version': 1, 'content': [
        {'type': 'paragraph', 'content': [{'type': 'text', 'text': line}] if line else []}
        for line in plain.split('\n')]}


def extra_fields(jira, args):
    fields = dict(args.get('fields', {}))
    if len(fields) > 20 or any(k not in EXTRA and not re.fullmatch(r'customfield_[0-9]{1,15}', k) for k in fields):
        bad('Unsupported field ID in fields. Use standard editable IDs or customfield_12345. Use dedicated tools for issue links, status, and attachments.')
    if 'description' in args:
        if 'description' in fields:
            bad('Provide description only once.')
        fields['description'] = args['description']
    for name in ('description', 'environment'):
        if name in fields and isinstance(fields[name], str):
            fields[name] = render_body(jira, string(fields[name], name, 12000, True))
    return fields


def run_read(jira, name, args):
    start, size = args.get('start_at', 0), args.get('max_results', 20)
    if name in ('jira_get_issue', 'jira_search_issues'):
        requested = ids(args.get('fields', []))
        defaults = DEFAULT_FIELDS.split(',') + (['description', 'reporter'] if name == 'jira_get_issue' else [])
        fields = list(dict.fromkeys(defaults + requested))
        query = {'fields': ','.join(fields)}
        if args.get('expand'):
            query['expand'] = args['expand']
        def brief(data):
            result = issue_brief(jira, data, name == 'jira_get_issue')
            if requested:
                raw = as_dict(data.get('fields'))
                result['fields'] = {k: raw[k] for k in requested if k in raw}
            return result
        if name == 'jira_get_issue':
            return {'issue': brief(jira.get('/issue/' + key_of(args), **query))}
        query.update(jql=args['jql'].strip(), maxResults=size)
        if jira.version == '3':
            if start:
                bad('Cloud search uses next_page_token, not start_at.')
            if args.get('next_page_token'):
                query['nextPageToken'] = args['next_page_token']
            data = jira.get('/search/jql', **query)
            page = {'next_page_token': data.get('nextPageToken'), 'is_last': data.get('isLast')}
        else:
            if args.get('next_page_token'):
                bad('Server/DC search uses start_at, not next_page_token.')
            data = jira.get('/search', startAt=start, **query)
            page = {'start_at': data.get('startAt', start), 'total': data.get('total')}
        page['issues'] = [brief(item) for item in as_list(data.get('issues'))[:size] if isinstance(item, dict)]
        return page
    if name == 'jira_get_issue_field':
        selected = ids(args['field_ids'])
        issue = jira.get('/issue/' + key_of(args), fields=','.join(selected))
        fields = as_dict(issue.get('fields'))
        return {'issue_key': issue.get('key'), 'fields': {k: fields[k] for k in selected if k in fields},
                'missing': [k for k in selected if k not in fields]}
    if name == 'jira_list_projects':
        if jira.version == '3':
            data = jira.get('/project/search', startAt=start, maxResults=size)
            values, total = data.get('values'), data.get('total')
        else:
            data = as_list(jira.api('GET', '/project'))
            values, total = data[start:start + size], len(data)
        return {'projects': listing(values, name, ('id', 'key', 'name', 'projectTypeKey'))[:size], 'total': total, 'start_at': start}
    if name == 'jira_search_users':
        term = string(args['query'], 'query').strip()
        spec = {'query' if jira.version == '3' else 'username': term}
        data = jira.api('GET', '/user/search', startAt=start, maxResults=size, **spec)
        return {'users': listing(data, name, ('accountId', 'key', 'name', 'displayName', 'active'))[:size], 'start_at': start}
    if name == 'jira_list_transitions':
        data = jira.get('/issue/' + key_of(args) + '/transitions', expand='transitions.fields')
        choices = listing(data.get('transitions'), name, ('id', 'name', 'to', 'fields'))
        return {'transitions': choices}
    if name == 'jira_list_link_types':
        data = jira.get('/issueLinkType')
        return {'link_types': listing(data.get('issueLinkTypes'), name, ('id', 'name', 'inward', 'outward'))}
    if name == 'jira_list_fields':
        data = [x for x in as_list(jira.api('GET', '/field')) if isinstance(x, dict)]
        q = args.get('query', '').strip().casefold()
        data = [f for f in data if q in str(f.get('id', '')).casefold() or q in str(f.get('name', '')).casefold()]
        return {'fields': listing(data[start:start + size], name, ('id', 'name', 'custom', 'schema')), 'total': len(data), 'start_at': start}
    if name == 'jira_myself':
        data = jira.get('/myself')
        return {'connected': True, 'display_name': data.get('displayName'), 'api_version': jira.version}
    if name == 'jira_get_issue_comments':
        key = key_of(args)
        size = args.get('max_results', 10)
        data = jira.get('/issue/' + key + '/comment', startAt=start, maxResults=size)
        comments = [{'id': x.get('id'), 'author': as_dict(x.get('author')).get('displayName'),
                     'created': x.get('created'), 'body': text(x.get('body'), 2000)}
                    for x in as_list(data.get('comments'))[:size] if isinstance(x, dict)]
        return {'issue_key': key, 'comments': comments, 'start_at': data.get('startAt', start), 'total': data.get('total')}
    bad('Unknown Jira read operation.')


def select(jira, operation, target, rows, cancelled, required=()):
    required = set(required)
    if not rows or cancelled():
        bad('Operation cancelled. No changes submitted.')
    choices = approval.choose({'Jira': jira.base, '操作': operation, '目标': target}, rows, cancelled, required)
    if cancelled() or not choices or not choices >= required or choices - {item[0] for item in rows}:
        bad('No changes submitted: approval cancelled, expired, unavailable, or required items not selected.')
    return choices


def require_active(cancelled):
    if cancelled():
        bad('Request no longer active. No further changes submitted.')


def rows_for_fields(fields, current=None):
    return [('field:' + name, '字段 / ' + name, value if current is None else {'当前': current.get(name), '拟改为': value})
            for name, value in fields.items()]


def picked_fields(fields, selected):
    return {key: value for key, value in fields.items() if 'field:' + key in selected}


def optional_comment(jira, args, rows):
    if 'comment' in args:
        rows.append(('comment', '添加评论', args['comment']))
        return {'body': render_body(jira, args['comment'])}
    return None


def run_write(jira, name, args, cancelled):
    path = '/issue'
    method = 'POST'
    query = {}
    if name in ('jira_create_issue', 'jira_create_subtask'):
        fields = extra_fields(jira, args)
        task = name == 'jira_create_subtask'
        if task:
            parent = key_of(args, 'parent_issue_key')
            data = jira.get('/issue/' + parent, fields='project')
            project = as_dict(as_dict(data.get('fields')).get('project')).get('key')
        else:
            parent, project = None, args['project_key'].upper()
        if not isinstance(project, str) or not PROJECT.fullmatch(project):
            bad('Could not validate the Jira project key.')
        if 'issuetype' in fields:
            bad('Provide issue type as issue_type, not fields.issuetype.')
        base = {'project': {'key': project}, 'issuetype': {'name': args.get('issue_type', 'Sub-task' if task else 'Task')},
                'summary': args['summary']}
        if parent:
            base['parent'] = {'key': parent}
        rows = [('create', '创建工单（项目、类型、标题及上级一起确认）', base)] + rows_for_fields(fields)
        selected = select(jira, '创建子任务' if task else '创建工单', parent or project, rows, cancelled, ('create',))
        payload = {'fields': {**base, **picked_fields(fields, selected)}}
    elif name == 'jira_link_issues':
        inward, outward = key_of(args, 'inward_issue_key'), key_of(args, 'outward_issue_key')
        if inward == outward:
            bad('Issue link endpoints must be distinct.')
        path = '/issueLink'
        payload = {'type': {'name': args['link_type']}, 'inwardIssue': {'key': inward}, 'outwardIssue': {'key': outward}}
        rows = [('link', '创建关联（含方向）', payload)]
        comment = optional_comment(jira, args, rows)
        selected = select(jira, '创建 Issue 关联', [inward, outward], rows, cancelled, ('link',))
        if 'comment' in selected:
            payload = {**payload, 'comment': comment}
    else:
        key = key_of(args)
        path = '/issue/' + key
        if name == 'jira_update_issue':
            method = 'PUT'
            fields = extra_fields(jira, args)
            if 'summary' in args:
                fields['summary'] = args['summary']
            if not fields:
                bad('No changes specified.')
            raw = jira.get(path, fields=','.join(fields))
            current = as_dict(raw.get('fields'))
            # Current values are optional context; exact proposed values are never truncated.
            old = {k: (str(v)[:370] + '…' if len(str(v)) > 370 else v) for k, v in current.items() if k in fields}
            rows = rows_for_fields(fields, old)
            if args.get('notify_users'):
                rows.append(('notify', '发送 Jira 变更通知', True))
            selected = select(jira, '更新工单', key, rows, cancelled)
            fields = picked_fields(fields, selected)
            if not fields:
                bad('No Jira field selected. No changes submitted.')
            query['notifyUsers'] = 'true' if 'notify' in selected else 'false'
            payload = {'fields': fields}
        elif name == 'jira_add_comment':
            path += '/comment'
            rows = [('comment', '添加评论', args['comment'])]
            selected = select(jira, '添加评论', key, rows, cancelled, ('comment',))
            payload = {'body': render_body(jira, args['comment'])}
        elif name == 'jira_assign_issue':
            path += '/assignee'
            method = 'PUT'
            cloud = jira.version == '3'
            choice = 'account_id' if cloud else 'username'
            if (('username' if cloud else 'account_id') in args or (bool(args.get(choice)) == bool(args.get('unassign')))):
                bad(f'Provide exactly one of {choice} or unassign=true for this Jira edition.')
            payload = {('accountId' if cloud else 'name'): None if args.get('unassign') else args[choice]}
            selected = select(jira, '指派工单', key, [('assignee', '负责人', payload)], cancelled, ('assignee',))
        elif name == 'jira_transition_issue':
            path += '/transitions'
            if ('transition_id' in args) == ('transition_name' in args):
                bad('Provide exactly one transition ID or name.')
            data = jira.get(path, expand='transitions.fields')
            candidates = [x for x in as_list(data.get('transitions')) if isinstance(x, dict) and (
                str(x.get('id')) == args['transition_id'] if 'transition_id' in args
                else str(x.get('name', '')).casefold() == args['transition_name'].casefold())]
            if len(candidates) != 1 or not DIGITS.fullmatch(str(candidates[0].get('id', ''))):
                bad('Transition unavailable or name ambiguous. List transitions and choose an ID.')
            item = candidates[0]
            fields = extra_fields(jira, args)
            rows = [('transition', '状态流转', {'id': str(item['id']), '流转': item.get('name'), '目标状态': as_dict(item.get('to')).get('name')})]
            rows += rows_for_fields(fields)
            comment = optional_comment(jira, args, rows)
            selected = select(jira, '工单流转', key, rows, cancelled, ('transition',))
            payload = {'transition': {'id': str(item['id'])}}
            if picked_fields(fields, selected):
                payload['fields'] = picked_fields(fields, selected)
            if 'comment' in selected:
                payload['update'] = {'comment': [{'add': comment}]}
        else:
            bad('Unsupported write operation.')
    require_active(cancelled)
    response = jira.api(method, path, body=payload, **query)
    return {'applied': True, 'operation': name, 'selected': sorted(selected), 'jira_result': compact(response, 'id', 'key')}


def basename(value):
    if (not isinstance(value, str) or not 1 <= len(value) <= 200 or value.startswith('.') or value != value.strip(' .')
            or any(ord(c) < 32 or ord(c) == 127 or c in '<>:"/\\|?*' for c in value)
            or re.fullmatch(r'(?i:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])', value.split('.')[0])):
        bad('Attachments must use a safe file basename, not a path.')
    return value


def folder():
    config = os.getenv('JIRA_ATTACHMENT_DIR', '')
    if not config or config == 'not-set' or not Path(config).is_absolute():
        bad('Configure an existing, trusted JIRA_ATTACHMENT_DIR with an absolute path first.')
    try:
        root = Path(config).resolve(strict=True)
    except OSError:
        bad('Attachment directory does not exist.')
    if not root.is_dir():
        bad('Attachment path is not a directory.')
    return root


def checked_path(root, name):
    path = root / basename(name)
    try:
        if path.resolve() != path or not root.is_dir():
            bad('Attachment path is redirected or outside the approved directory.')
    except (OSError, RuntimeError):
        bad('Attachment path cannot be resolved safely.')
    return path


def upload_files(jira, args, cancelled, root, key):
    snapshots = {}
    rows = []
    for index, name in enumerate(dict.fromkeys(args['file_names'])):
        path = checked_path(root, name)
        if not path.is_file():
            bad('An upload file is missing or is not a regular file.')
        with path.open('rb') as stream:
            data = stream.read(MAX_FILE + 1)
        if len(data) > MAX_FILE:
            bad('Attachment exceeds the 8 MiB limit.')
        item = 'upload:' + str(index)
        snapshots[item] = (path.name, data)
        rows.append((item, '上传附件 ' + str(index + 1), {'文件': str(path), '字节': len(data), 'SHA256': hashlib.sha256(data).hexdigest()}))
    selected = select(jira, '上传到 Jira', key, rows, cancelled)
    results = []
    for item, (name, data) in snapshots.items():
        if item not in selected:
            continue
        if cancelled():
            return {'completed': results, 'stopped': 'Request cancelled; no further files submitted.'}
        try:
            response = jira.upload(key, name, data)
            identifiers = [obj.get('id') for obj in as_list(response) if isinstance(obj, dict)]
            results.append({'file': name, 'jira_ids': identifiers, 'uploaded': True})
        except JiraError as exc:
            results.append({'file': name, 'error': str(exc)})
            return {'completed': results, 'stopped': 'No further files submitted. Verify the Jira issue before retrying.'}
    return {'completed': results}


def download_files(jira, args, cancelled, root, key):
    wanted = args.get('attachment_ids', [])
    if any(not DIGITS.fullmatch(i) for i in wanted):
        bad('Invalid Jira attachment ID.')
    issue = jira.get('/issue/' + key, fields='attachment')
    raw = {str(it.get('id')): it for it in as_list(as_dict(issue.get('fields')).get('attachment'))
           if isinstance(it, dict) and DIGITS.fullmatch(str(it.get('id', '')))}
    if set(wanted) - raw.keys():
        bad('At least one attachment ID is not present on this issue.')
    candidates = {}
    rows = []
    for aid in list(dict.fromkeys(wanted or list(raw)[:10])):
        item = raw[aid]
        path = checked_path(root, aid + '-' + basename(item.get('filename')))
        size = item.get('size')
        if path.exists() or (type(size) is int and size > MAX_FILE):
            if wanted:
                bad('An attachment is already present or exceeds the 8 MiB limit; no file will be overwritten.')
            continue
        candidates[aid] = (item, path)
        rows.append((aid, '下载附件 ' + aid, {'来源': item.get('filename'), '保存到': str(path), '字节': size}))
    if not rows:
        bad('No eligible attachments to download.')
    selected = select(jira, '保存 Jira 附件到本机', key, rows, cancelled)
    results = []
    for aid, (item, path) in candidates.items():
        if aid not in selected:
            continue
        if cancelled():
            return {'completed': results, 'stopped': 'Request cancelled; no further files saved.'}
        try:
            blob = jira.attachment(item)
            if cancelled():
                return {'completed': results, 'stopped': 'Request cancelled; no further files saved.'}
            dest = checked_path(root, path.name)
            with dest.open('xb') as stream:
                stream.write(blob)
            results.append({'id': aid, 'path': str(dest), 'bytes': len(blob)})
        except FileExistsError:
            return {'completed': results, 'stopped': 'Destination already exists; nothing overwritten.'}
        except (OSError, JiraError) as exc:
            detail = str(exc) if isinstance(exc, JiraError) else 'Local disk error; check whether a partial new file exists.'
            return {'completed': results, 'stopped': detail}
    return {'completed': results}


def execute(name, args, cancelled):
    validate(name, args)
    if name in WRITE and os.getenv('JIRA_ENABLE_WRITES') != 'yes':
        bad('Jira writes disabled. The operator must explicitly enable them when starting VS Code.')
    require_active(cancelled)
    jira = FullJira()
    if name in FILES:
        root, key = folder(), key_of(args)
        handler = upload_files if name == 'jira_upload_attachment' else download_files
        return handler(jira, args, cancelled, root, key)
    if name in WRITE:
        return run_write(jira, name, args, cancelled)
    return run_read(jira, name, args)
