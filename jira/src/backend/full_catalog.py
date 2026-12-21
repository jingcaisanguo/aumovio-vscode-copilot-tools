"""MCP schemas for 19 tools; logical write switches are operator environment only."""
from copy import deepcopy
from server import TOOLS as CORE, tool, KEY, OFFSET, page_schema

S = {'type': 'string'}
B = {'type': 'boolean'}
O = {'type': 'object'}
IDA = {'type': 'array', 'items': S, 'minItems': 1, 'maxItems': 10}
NAMES = {**IDA, 'maxItems': 5}
PAGING = {'max_results': page_schema(50, 20), 'start_at': OFFSET}
FIELDS = {'type': 'array', 'items': S, 'minItems': 1, 'maxItems': 30}
TOOLS = deepcopy(CORE)
WRITE = {'jira_create_issue', 'jira_create_subtask', 'jira_add_comment', 'jira_assign_issue',
         'jira_transition_issue', 'jira_update_issue', 'jira_link_issues', 'jira_upload_attachment'}
FILES = {'jira_upload_attachment', 'jira_download_attachment'}


def extend(name, **props):
    TOOLS[name]['inputSchema']['properties'].update(props)


extend('jira_get_issue', fields=FIELDS, expand=S)
extend('jira_search_issues', fields=FIELDS, expand=S)


def add(name, description, props, *required):
    entry = tool(name, description, props, required)
    if name in WRITE | FILES:
        entry['description'] += ' Requires explicit approval in a separate local window. Never retry an uncertain write automatically.'
        entry['annotations'] = {'readOnlyHint': False, 'destructiveHint': True, 'idempotentHint': False, 'openWorldHint': True}
    TOOLS[name] = entry


add('jira_list_projects', 'List projects visible to the current Jira user.', PAGING)
add('jira_search_users', 'Search visible Jira users by name.', {'query': S, **PAGING}, 'query')
add('jira_list_transitions', 'List transitions available for an issue.', {'issue_key': KEY}, 'issue_key')
add('jira_list_link_types', 'List Jira issue link types and directions.', {})
add('jira_get_issue_field', 'Read exact values of one or more fields including customfield_ IDs.',
    {'issue_key': KEY, 'field_ids': FIELDS}, 'issue_key', 'field_ids')
add('jira_list_fields', 'List field identifiers, optionally filtering by name or ID.', {'query': S, **PAGING})
add('jira_create_issue', 'Create a Jira issue. Required setup is grouped; optional fields can be individually unchecked.',
    {'project_key': S, 'issue_type': S, 'summary': S, 'description': S, 'fields': O}, 'project_key', 'summary')
add('jira_create_subtask', 'Create a Jira subtask under the selected parent.',
    {'parent_issue_key': KEY, 'issue_type': S, 'summary': S, 'description': S, 'fields': O}, 'parent_issue_key', 'summary')
add('jira_add_comment', 'Add a comment to an issue.', {'issue_key': KEY, 'comment': S}, 'issue_key', 'comment')
add('jira_assign_issue', 'Set assignee (Cloud account_id or DC username), or explicitly unassign.',
    {'issue_key': KEY, 'account_id': S, 'username': S, 'unassign': B}, 'issue_key')
add('jira_transition_issue', 'Move an issue to an allowed transition by ID or exact name; optionally add a comment.',
    {'issue_key': KEY, 'transition_id': S, 'transition_name': S, 'comment': S, 'fields': O}, 'issue_key')
add('jira_update_issue', 'Update selected Jira fields (one checkbox per field). Use field IDs for custom fields.',
    {'issue_key': KEY, 'summary': S, 'description': S, 'fields': O, 'notify_users': B}, 'issue_key')
add('jira_link_issues', 'Link two issues; link type and direction are displayed before approval.',
    {'inward_issue_key': KEY, 'outward_issue_key': KEY, 'link_type': S, 'comment': S}, 'inward_issue_key', 'outward_issue_key', 'link_type')
add('jira_upload_attachment', 'Upload selected files from the operator-configured attachment folder. Supply basenames only.',
    {'issue_key': KEY, 'file_names': NAMES}, 'issue_key', 'file_names')
add('jira_download_attachment', 'Download selected Jira attachments to the configured folder, without overwriting. Omit IDs to choose among the first ten.',
    {'issue_key': KEY, 'attachment_ids': IDA}, 'issue_key')
