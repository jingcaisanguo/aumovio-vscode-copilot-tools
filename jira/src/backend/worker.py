"""Private one-shot worker; not an MCP service."""
import json
import os
import sys

from full_catalog import TOOLS
from full_operations import execute
from server import JiraError


def main():
    try:
        raw = sys.stdin.buffer.read(131073)
        if len(raw) > 131072:
            raise JiraError('Request too large.')
        req = json.loads(raw)
        name, args = req['name'], req['args']
        if name not in TOOLS:
            raise JiraError('Invalid tool name.')
        if sys.platform != 'win32' or not os.environ.get('JIRA_BASE_URL'):
            raise JiraError('Requires local Windows and Jira configuration.')
        result = execute(name, args, lambda: False)
        data = json.dumps(result, ensure_ascii=True, allow_nan=False)
        if len(data) > 262144:
            raise JiraError('Result too large; narrow the request.')
    except JiraError as exc:
        print(json.dumps({'error': str(exc)}, ensure_ascii=True))
    except Exception:
        print(json.dumps({'error': 'Operation failed. For a write, verify Jira or the file destination before retrying.'}))
    else:
        print(data)


if __name__ == '__main__':
    main()
