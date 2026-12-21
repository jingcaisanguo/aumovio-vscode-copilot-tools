"""Jira REST operations that are not present in the read-only prototype."""
import json
import re
import uuid
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, unquote, urlsplit
from urllib.request import Request

from server import Jira, JiraError, MAX_BODY

MAX_FILE = 8 * 1024 * 1024


class FullJira(Jira):
    def _send(self, method, url, body=None, headers=None, binary=False):
        merged = {'Accept': '*/*' if binary else 'application/json', 'Authorization': self.auth}
        merged.update(headers or {})
        req = Request(url, method=method, data=body, headers=merged)
        effect_uncertain = method != 'GET'
        try:
            with self.opener.open(req, timeout=15) as response:
                if binary:
                    limit = MAX_FILE
                else:
                    limit = MAX_BODY
                    if response.status != 204 and response.headers.get_content_type() != 'application/json':
                        tail = ' Verify Jira before retrying; write may have succeeded.' if effect_uncertain else ''
                        raise JiraError('Unexpected Jira response type.' + tail)
                data = response.read(limit + 1)
                if len(data) > limit:
                    tail = ' Verify Jira before retrying; write may have succeeded.' if effect_uncertain else ''
                    raise JiraError('Jira response exceeds the size limit.' + tail)
        except HTTPError as exc:
            status = exc.code
            exc.close()
            tail = ' Verify Jira before retrying; write outcome unknown.' if effect_uncertain and (status >= 500 or status == 408) else ''
            if 300 <= status < 400:
                tail = ' Redirect was blocked.'
            raise JiraError(f'Jira HTTP {status}.' + tail) from None
        except (URLError, OSError) as exc:
            tail = ' Verify Jira before retrying; write outcome unknown.' if effect_uncertain else ''
            raise JiraError('Jira network/TLS request failed.' + tail) from None
        if binary:
            return data
        if not data:
            return {}
        try:
            return json.loads(data)
        except (ValueError, UnicodeError):
            tail = ' Verify Jira before retrying; write may have succeeded.' if effect_uncertain else ''
            raise JiraError('Invalid Jira response.' + tail) from None

    def api(self, method, path, body=None, **query):
        if method not in ('GET', 'POST', 'PUT') or not path.startswith('/'):
            raise JiraError('Unsupported Jira operation.')
        url = self.base + '/rest/api/' + self.version + path
        if query:
            url += '?' + urlencode(query)
        data = None if body is None else json.dumps(body, ensure_ascii=True, allow_nan=False).encode('utf-8')
        return self._send(method, url, data, {'Content-Type': 'application/json'} if data is not None else None)

    def upload(self, key, name, data):
        boundary = uuid.uuid4().hex
        head = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
                'Content-Type: application/octet-stream\r\n\r\n').encode('utf-8')
        body = head + data + f'\r\n--{boundary}--\r\n'.encode('ascii')
        url = self.base + '/rest/api/' + self.version + '/issue/' + key + '/attachments'
        return self._send('POST', url, body, {'X-Atlassian-Token': 'no-check',
                                              'Content-Type': 'multipart/form-data; boundary=' + boundary})

    def attachment(self, item):
        aid = str(item.get('id', ''))
        if not re.fullmatch(r'[0-9]{1,20}', aid):
            raise JiraError('Invalid Jira attachment ID.')
        if self.version == '3':
            url = self.base + '/rest/api/3/attachment/content/' + aid + '?redirect=false'
        else:
            url = item.get('content') or ''
            host, content = urlsplit(self.base), urlsplit(url)
            prefix = host.path.rstrip('/') + '/secure/attachment/' + aid + '/'
            decoded = unquote(content.path)
            if ((content.scheme, content.hostname, content.port or 443) != (host.scheme, host.hostname, host.port or 443)
                    or content.username is not None or content.password is not None or content.query or content.fragment
                    or any(ord(c) < 33 for c in url) or not decoded.startswith(prefix)
                    or '/' in decoded[len(prefix):] or '\\' in decoded or '%' in decoded
                    or decoded[len(prefix):] in ('', '.', '..')):
                raise JiraError('Attachment URL does not match the trusted Jira site and attachment ID.')
        return self._send('GET', url, binary=True)
