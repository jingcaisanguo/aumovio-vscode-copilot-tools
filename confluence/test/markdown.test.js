'use strict';

const assert = require('node:assert/strict');
const { promises: fs } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { run } = require('../src/markdown');

const root = path.resolve(__dirname, '..');
const other = path.resolve(root, '..', 'outside');
const editor = { workspace: { isTrusted: true, workspaceFolders: [{ name: 'docs', uri: { scheme: 'file', fsPath: root } }] } };
const environment = 'md2cf_check_environment';
const list = 'md2cf_list_markdown_files';
const prepare = 'md2cf_prepare';
const batch = 'md2cf_prepare_batch';
const inline = markdown => run(prepare, { markdown });

// In-memory filesystem fixtures: tests exercise the path/descriptor checks
// without creating files, following real links or needing Windows link privileges.
function setup(t) {
  const entries = new Map();
  const opened = [];
  const reads = [];
  const listed = [];
  let next = 0n;
  function add(relative, type, data = '', options = {}) {
    const absolute = path.resolve(root, ...relative.split('/'));
    const bytes = Buffer.from(data);
    const stat = {
      isFile: () => type === 'file', isDirectory: () => type === 'dir',
      isSymbolicLink: () => type === 'link', size: BigInt(bytes.length), nlink: 1n,
      dev: 1n, ino: ++next, mtimeNs: 1n, ctimeNs: 1n, ...options.stat,
    };
    entries.set(absolute, { stat, bytes, real: options.real ?? absolute });
    return stat;
  }
  function get(absolute) {
    if (!entries.has(absolute)) throw Object.assign(new Error('Missing ' + absolute), { code: 'ENOENT' });
    return entries.get(absolute);
  }
  add('', 'dir');
  t.mock.method(fs, 'lstat', async absolute => get(absolute).stat);
  t.mock.method(fs, 'realpath', async absolute => get(absolute).real);
  t.mock.method(fs, 'open', async absolute => {
    opened.push(absolute);
    const entry = get(absolute);
    return {
      stat: async () => entry.stat,
      read: async (buffer, offset, length, position) => {
        reads.push(absolute);
        const bytesRead = entry.bytes.copy(buffer, offset, position, Math.min(entry.bytes.length, position + length));
        return { bytesRead };
      },
      close: async () => {},
    };
  });
  t.mock.method(fs, 'opendir', async absolute => {
    listed.push(absolute);
    const children = [...entries].filter(([p]) => p !== absolute && path.dirname(p) === absolute).map(([p, { stat }]) =>
      ({ name: path.basename(p), isFile: stat.isFile, isDirectory: stat.isDirectory }));
    return { read: async () => children.shift() ?? null, close: async () => {} };
  });
  return { add, opened, reads, listed };
}

test('standalone environment and workspace trust', async () => {
  const info = await run(environment, {}, editor);
  assert.deepEqual(info.workspaceFolders, ['docs']);
  assert.equal(info.networkRequired, false);
  assert.equal(info.writesFiles, false);
  assert.deepEqual((await run(environment)).workspaceFolders, []);
  assert.equal((await inline('')).storage, '');
  await assert.rejects(run(prepare, { path: 'a.md' }), /trusted/);
  await assert.rejects(run(list, {}, { workspace: { ...editor.workspace, isTrusted: false } }), /trusted/);
  await assert.rejects(run(environment, {}, editor, { isCancellationRequested: true }), /cancelled/);
});

test('common Markdown produces Storage XHTML', async () => {
  const { storage, warnings } = await inline([
    '# Title ##', '', 'A *small* **bold** ~~example~~, `x < 3` and a [link](https://example.com/?a=1&b=2).',
    '', 'Setext', '---', '', '> Quote', '> second line', '', '- one', '- two', '', '3. three', '4. four',
    '', '---', '', '| A | B |', '| :--- | ---: |', '| a \\| b | c |', '', '```js', 'x < y; // ]]>', '```',
  ].join('\r\n'));
  assert.match(storage, /<h1>Title<\/h1>/);
  assert.match(storage, /<em>small<\/em> <strong>bold<\/strong> <del>example<\/del>, <code>x &lt; 3<\/code>/);
  assert.match(storage, /href="https:\/\/example\.com\/\?a=1&amp;b=2"/);
  assert.match(storage, /<h2>Setext<\/h2>/);
  assert.match(storage, /<blockquote>[\s\S]*Quote[\s\S]*second line[\s\S]*<\/blockquote>/);
  assert.match(storage, /<ul>\s*<li>one<\/li>\s*<li>two<\/li>\s*<\/ul>/);
  assert.match(storage, /<ol start="3">\s*<li>three<\/li>\s*<li>four<\/li>/);
  assert.match(storage, /<hr \/>/);
  assert.match(storage, /<table><tbody><tr><th>A<\/th><th>B<\/th><\/tr>\s*<tr><td>a \| b<\/td><td>c<\/td><\/tr>/);
  assert.match(storage, /<ac:parameter ac:name="language">javascript<\/ac:parameter>/);
  assert.ok(storage.includes('<![CDATA[x < y; // ]]]]><![CDATA[>]]>'));
  assert.deepEqual(warnings, []);
});

test('input markup, unsafe links, images and invalid XML characters', async t => {
  const fixture = setup(t);
  const { storage, warnings } = await inline('<script>alert(1)</script> <ac:link> &\u0000\ud800😊\n\n' +
    '[bad](javascript:alert) [bad2](//example.com) [bad3](data:text/html,hi) ' +
    '![Alt & text](hidden-attachment.png) ![remote](https://example.com/image.png) ' +
    '[anchor](#section) [mail](mailto:user@example.com)');
  assert.match(storage, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &lt;ac:link&gt; &amp;��😊/);
  assert.doesNotMatch(storage, /javascript:|data:text|href="\/\/|hidden-attachment|image\.png|<img/);
  assert.match(storage, /Alt &amp; text remote <a href="#section">anchor<\/a>/);
  assert.match(storage, /href="mailto:user@example\.com"/);
  assert.equal(warnings.length, 3);
  assert.deepEqual(fixture.opened, []);
});

test('read, list and prepare batch use a selected workspace', async t => {
  const fixture = setup(t);
  fixture.add('Guide', 'dir');
  fixture.add('z.md', 'file', 'last');
  fixture.add('Guide/a.MARKDOWN', 'file', '# First');
  fixture.add('Guide/b.mkd', 'file', 'second');
  fixture.add('.git', 'dir');
  fixture.add('.git/hidden.md', 'file', 'hidden');
  fixture.add('node_modules', 'dir');
  fixture.add('node_modules/dependency.md', 'file', 'hidden');
  fixture.add('oversize.md', 'file', 'x'.repeat(131073));
  fixture.add('ignored.png', 'file', 'ignored');
  const multi = { workspace: { ...editor.workspace, workspaceFolders: [...editor.workspace.workspaceFolders,
    { name: 'other', uri: { scheme: 'file', fsPath: other } },
    { name: 'remote', uri: { scheme: 'file', authority: 'server', fsPath: other } }] } };
  await assert.rejects(run(list, {}, multi), /exactly one/);
  const found = await run(list, { workspaceFolder: 'docs', limit: 2 }, multi);
  assert.deepEqual(found.files, [{ path: 'Guide/a.MARKDOWN', bytes: 7 }, { path: 'Guide/b.mkd', bytes: 6 }]);
  assert.equal(found.truncated, true);
  assert.deepEqual(fixture.opened, []);
  assert.equal((await run(list, { directory: 'Guide' }, editor)).truncated, false);
  const result = await run(batch, { paths: ['z.md', 'Guide\\a.MARKDOWN'] }, editor);
  assert.deepEqual(result.documents.map(doc => doc.path), ['z.md', 'Guide/a.MARKDOWN']);
  assert.equal(result.documents[1].storage, '<h1>First</h1>');
  assert.equal((await run(prepare, { path: 'z.md' }, editor)).source, 'file');
});

test('reject traversal, reserved paths, links and redirected directories before reading', async t => {
  const f = setup(t);
  f.add('source.md', 'file', 'ok');
  f.add('linked.md', 'link');
  f.add('hard.md', 'file', 'not safe', { stat: { nlink: 2n } });
  f.add('junction', 'dir', '', { real: other });
  f.add('alias', 'dir', '', { real: path.join(root, 'different') });
  for (const p of ['../outside.md', 'dir/../../outside.md', '/outside.md', 'Z:/outside.md', '//host/share/a.md',
    'x.md:stream', 'NUL.md', 'file.md.', 'dir /file.md', 'dir//file.md', 'file.txt']) {
    await assert.rejects(run(prepare, { path: p }, editor), /path|Markdown file/i);
  }
  for (const p of ['linked.md', 'hard.md', 'junction/file.md', 'alias/file.md']) {
    await assert.rejects(run(prepare, { path: p }, editor), /links|redirect/i);
  }
  await assert.rejects(run(list, { directory: 'junction' }, editor), /redirect/);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.listed, []);
});

test('checks opened file identity before content reads', async t => {
  const f = setup(t);
  f.add('swap.md', 'file', 'expected');
  const wrongFile = f.add('other.md', 'file', 'unexpected');
  let closed = false;
  fs.open.mock.mockImplementation(async () => ({ stat: async () => wrongFile,
    read: async () => assert.fail('Read before checking file identity'), close: async () => { closed = true; } }));
  await assert.rejects(run(prepare, { path: 'swap.md' }, editor), /changed during open/);
  assert.equal(closed, true);
});

test('input, output and batch bounds and UTF-8 validation', async t => {
  const f = setup(t);
  const { limits } = await run(environment, {});
  f.add('bad.md', 'file', Buffer.from([0xc3, 0x28]));
  f.add('full.md', 'file', 'x'.repeat(limits.inputBytes));
  f.add('heavy.md', 'file', '"'.repeat(41000));
  f.add('small.md', 'file', 'x');
  await assert.rejects(inline('é'.repeat(limits.inputBytes)), /byte limit/);
  await assert.rejects(inline('&'.repeat(60000)), /storage.*byte limit/);
  await assert.rejects(run(prepare, { path: 'bad.md' }, editor), /UTF-8/);
  await assert.rejects(run(batch, { paths: Array(5).fill('full.md') }, editor), /batch byte limit/);
  await assert.rejects(run(batch, { paths: Array(4).fill('heavy.md') }, editor), /response byte limit/);
  await assert.rejects(run(batch, { paths: Array(17).fill('small.md') }, editor), /1 to 16/);
  await assert.rejects(run(list, { limit: 101 }, editor), /1 to 100/);
  await assert.rejects(run(prepare, { path: 'small.md', markdown: '' }, editor), /exactly one/);
});

test('listing stops at the scan limit and checks cancellation during filesystem work', async t => {
  const f = setup(t);
  const { limits } = await run(environment, {});
  for (let i = 0; i <= limits.scannedEntries; i++) f.add(`${i}.png`, 'file');
  await assert.rejects(run(list, {}, editor), /scan limit/);
  const cancellation = new AbortController();
  let closed = false;
  fs.opendir.mock.mockImplementation(async () => ({
    read: async () => {
      cancellation.abort();
      return { name: 'asset.png', isDirectory: () => false, isFile: () => true };
    },
    close: async () => { closed = true; },
  }));
  await assert.rejects(run(list, {}, editor, cancellation.signal), /cancelled/);
  assert.equal(closed, true);
  assert.deepEqual(f.opened, []);
});
