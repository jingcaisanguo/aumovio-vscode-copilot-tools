'use strict';

const { constants, promises: fs } = require('node:fs');
const path = require('node:path');
const { TextDecoder } = require('node:util');

const LIMITS = Object.freeze({
  inputBytes: 128 * 1024,
  batchInputBytes: 512 * 1024,
  storageBytes: 256 * 1024,
  responseBytes: 768 * 1024, // JSON-encoded, including metadata and string escaping
  batchFiles: 16,
  listedFiles: 100,
  scannedEntries: 4000,
  directoryDepth: 12,
  relativePathCharacters: 1024,
});
const MARKDOWN_EXT = /\.(?:md|markdown|mdown|mkd)$/i;
const BAD_COMPONENT = /[\x00-\x1f\x7f<>:"|?*\\/]|[ .]$/;
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:[ .]*\.|$)/i;
const SKIP_DIRS = new Set(['node_modules']);
const DECODER = new TextDecoder('utf-8', { fatal: true });

class MarkdownError extends Error {}
function fail(message) { throw new MarkdownError(message); }
function checkCancel(cancel) {
  if (cancel?.isCancellationRequested || cancel?.aborted) fail('Markdown operation cancelled.');
}
function localFolders(vscode) {
  return (vscode?.workspace?.workspaceFolders ?? []).filter(({ uri }) =>
    uri?.scheme === 'file' && !uri.authority && typeof uri.fsPath === 'string' &&
    path.isAbsolute(uri.fsPath) && !/^[\\/]{2}/.test(uri.fsPath) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(uri.fsPath)));
}
function comparable(value) {
  const normalized = path.normalize(value);
  // VS Code and fs.realpath may disagree on the drive letter's case. Do not fold
  // the rest: Windows supports case-sensitive directories as well.
  return process.platform === 'win32' ? normalized.replace(/^[a-z]:/i, s => s.toUpperCase()) : normalized;
}
function isInside(root, value) {
  const base = comparable(root);
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return comparable(value).startsWith(prefix);
}
function validComponent(value) {
  return !!value && value !== '.' && value !== '..' && !BAD_COMPONENT.test(value) && !DEVICE.test(value);
}
function parts(value, directory = false) {
  if (directory && (value === undefined || value === '.')) return [];
  if (typeof value !== 'string' || value.length > LIMITS.relativePathCharacters) {
    fail('Expected a bounded workspace-relative path.');
  }
  const names = value.split(/[\\/]/);
  if (!names.every(validComponent)) fail('Invalid workspace-relative path.');
  if (names.length > LIMITS.directoryDepth + (directory ? 0 : 1)) fail('Path exceeds the directory depth limit.');
  if (!directory && !MARKDOWN_EXT.test(names.at(-1))) fail('Expected a Markdown file (.md, .markdown, .mdown or .mkd).');
  return names;
}
function sameEntry(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}
async function workspaceRoot(vscode, selector, cancel) {
  checkCancel(cancel);
  if (vscode?.workspace?.isTrusted !== true) fail('File access requires a trusted VS Code workspace.');
  const folders = localFolders(vscode);
  if (selector !== undefined && (typeof selector !== 'string' || !selector.length)) fail('workspaceFolder must be a folder name.');
  const selected = selector === undefined ? folders : folders.filter(f => f.name === selector);
  if (selected.length !== 1) fail('Select exactly one local workspace folder by its unique workspaceFolder name.');
  const root = path.resolve(selected[0].uri.fsPath);
  const stat = await fs.lstat(root, { bigint: true });
  if (!stat.isDirectory() || comparable(await fs.realpath(root)) !== comparable(root)) {
    fail('Workspace root must be a canonical local directory, without symlinks or junctions.');
  }
  return { root, stat };
}
async function inspect(workspace, names, directory, cancel) {
  checkCancel(cancel);
  const { root } = workspace;
  const rootNow = await fs.lstat(root, { bigint: true });
  if (!rootNow.isDirectory() || !sameEntry(rootNow, workspace.stat) ||
      comparable(await fs.realpath(root)) !== comparable(root)) fail('Workspace root changed during access.');
  let absolute = root;
  let stat = rootNow;
  for (let i = 0; i < names.length; i++) {
    checkCancel(cancel);
    absolute = path.join(absolute, names[i]);
    if (!isInside(root, absolute)) fail('Path is outside the workspace.');
    stat = await fs.lstat(absolute, { bigint: true });
    const expectDirectory = i !== names.length - 1 || directory;
    if (expectDirectory ? !stat.isDirectory() : (!stat.isFile() || stat.nlink !== 1n)) {
      fail('Only regular Markdown files and directories are allowed; links and special files are not followed.');
    }
    const resolved = await fs.realpath(absolute);
    if (!isInside(root, resolved) || comparable(resolved) !== comparable(absolute)) {
      fail('Path resolves through a link, junction or other redirect.');
    }
  }
  return { absolute, stat };
}
async function readMarkdown(workspace, names, maxBytes, cancel) {
  const entry = await inspect(workspace, names, false, cancel);
  if (entry.stat.size > BigInt(maxBytes)) fail('Markdown input exceeds the file or batch byte limit.');
  checkCancel(cancel);
  // NOFOLLOW protects the final component where supported; NONBLOCK avoids
  // blocking on a FIFO if a concurrent process swaps the entry on POSIX.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await fs.open(entry.absolute, flags);
  let bytes;
  const buffer = Buffer.alloc(maxBytes + 1);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || !sameEntry(entry.stat, opened)) fail('Markdown file changed during open.');
    if (opened.size > BigInt(maxBytes)) fail('Markdown input exceeds the file or batch byte limit.');
    const confirmed = await inspect(workspace, names, false, cancel);
    if (!sameEntry(confirmed.stat, opened)) fail('Markdown file changed during open.');
    bytes = 0;
    while (bytes < buffer.length) {
      checkCancel(cancel);
      const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes, bytes);
      if (bytesRead === 0) break;
      bytes += bytesRead;
    }
    if (bytes > maxBytes) fail('Markdown input exceeds the file or batch byte limit.');
    const after = await inspect(workspace, names, false, cancel);
    const end = await handle.stat({ bigint: true });
    if (!sameEntry(after.stat, opened) || end.nlink !== 1n || end.size !== opened.size ||
        end.mtimeNs !== opened.mtimeNs || end.ctimeNs !== opened.ctimeNs) fail('Markdown file changed during read.');
  } finally {
    await handle.close();
  }
  checkCancel(cancel);
  try { return { markdown: DECODER.decode(buffer.subarray(0, bytes)), bytes }; }
  catch { fail('Markdown file is not valid UTF-8.'); }
}

async function listFiles(workspace, start, limit, cancel) {
  const files = [];
  let scanned = 0;
  let eligible = 0;
  let depthLimited = false;
  async function walk(names) {
    const dir = await inspect(workspace, names, true, cancel);
    const stream = await fs.opendir(dir.absolute);
    try {
      const confirmed = await inspect(workspace, names, true, cancel);
      if (!sameEntry(dir.stat, confirmed.stat)) fail('Directory changed during listing.');
      while (true) {
        checkCancel(cancel);
        const entry = await stream.read();
        if (!entry) break;
        if (++scanned > LIMITS.scannedEntries) fail('Directory scan limit exceeded; select a narrower directory.');
        if (!validComponent(entry.name) || entry.name.startsWith('.')) continue;
        const next = [...names, entry.name];
        const relative = next.join('/');
        if (relative.length > LIMITS.relativePathCharacters) continue;
        if (entry.isDirectory() && !SKIP_DIRS.has(entry.name.toLowerCase())) {
          if (next.length <= LIMITS.directoryDepth) await walk(next);
          else depthLimited = true;
        } else if (entry.isFile() && MARKDOWN_EXT.test(entry.name)) {
          const file = await inspect(workspace, next, false, cancel).catch(error => {
            checkCancel(cancel);
            // Skip aliases and entries that disappeared; do not swallow I/O failures.
            if (error instanceof MarkdownError || error?.code === 'ENOENT') return null;
            throw error;
          });
          if (file && file.stat.size <= BigInt(LIMITS.inputBytes)) {
            eligible++;
            files.push({ path: relative, bytes: Number(file.stat.size) });
            files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
            if (files.length > limit) files.pop();
          }
        }
      }
      const after = await inspect(workspace, names, true, cancel);
      if (!sameEntry(dir.stat, after.stat)) fail('Directory changed during listing.');
    } finally {
      await stream.close();
    }
  }
  await walk(start);
  return { files, truncated: eligible > limit || depthLimited, scannedEntries: scanned };
}

const UNSUPPORTED = Object.freeze([
  'Raw HTML and Confluence macros in the input are never executed; they are escaped.',
  'Images with simple inline destinations become alt text only; image paths are never read or returned as URLs.',
  'Only absolute HTTP(S), mailto and simple fragment links are emitted; no URL is fetched.',
  'Not CommonMark-complete: no reference links, footnotes, nested or multiline list items, task widgets, autolinks, table alignment, or indented code.',
  'Inline delimiters are simplified; unsupported syntax may be shown as literal text.',
]);
const XML_INVALID = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;
const XML_CHARS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
function xml(value) { return value.replace(/[&<>"']/g, ch => XML_CHARS[ch]); }
function safeHref(target) {
  if (/^#[A-Za-z0-9_.:%-]+$/.test(target)) return target;
  if (/[\\\u0000-\u0020\u007f-\u009f\uFFFD]/u.test(target)) return null;
  if (/^mailto:[^/?#]+$/i.test(target)) return target;
  if (!/^https?:\/\//i.test(target)) return null;
  try {
    const parsed = new URL(target); // parsing only, never fetched
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch { return null; }
}

// Deliberately small inline grammar. Bound lookahead even on long malformed lines.
const INLINE_LINK = /(!?)\[((?:\\[^\r\n]|[^\[\]\\\r\n]){0,256})\]\(([^\s()<>\\]{1,768})(?:[ \t]+["'][^"'\r\n]{0,128}["'])?\)/y;
const INLINE_CODE = /(`{1,8})([^`\n]{1,2048})\1(?!`)/y;
const DELIMITERS = [['***', '<strong><em>', '</em></strong>'], ['___', '<strong><em>', '</em></strong>'],
  ['**', '<strong>', '</strong>'], ['__', '<strong>', '</strong>'], ['~~', '<del>', '</del>'],
  ['*', '<em>', '</em>'], ['_', '<em>', '</em>']];
function inline(text, warnings, depth = 0, allowLinks = true) {
  if (depth >= 4) return xml(text);
  let result = '';
  let plain = '';
  const flush = () => { if (plain) { result += xml(plain); plain = ''; } };
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length && /[!-/:-@\[-`{-~]/.test(text[i + 1])) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (c === '`' && text[i - 1] !== '`') {
      INLINE_CODE.lastIndex = i;
      const code = INLINE_CODE.exec(text);
      if (code) {
        flush();
        const body = code[2];
        result += '<code>' + xml(/^ .* $/.test(body) && /\S/.test(body) ? body.slice(1, -1) : body) + '</code>';
        i = INLINE_CODE.lastIndex;
        continue;
      }
    }
    if (allowLinks && (c === '[' || (c === '!' && text[i + 1] === '['))) {
      INLINE_LINK.lastIndex = i;
      const link = INLINE_LINK.exec(text);
      if (link) {
        const end = INLINE_LINK.lastIndex;
        flush();
        if (link[1]) {
          warnings.add('Images were reduced to alt text; no attachment was read or embedded.');
          result += xml(link[2].replace(/\\([!-/:-@\[-`{-~])/g, '$1'));
        } else {
          const href = safeHref(link[3]);
          const label = inline(link[2], warnings, depth + 1, false);
          if (!href) warnings.add('Unsupported link destinations were omitted.');
          result += href ? `<a href="${xml(href)}">${label}</a>` : label;
        }
        i = end;
        continue;
      }
    }
    let matched = false;
    if ((c === '*' || c === '_' || c === '~') && text[i - 1] !== c) {
      for (const [mark, open, close] of DELIMITERS) {
        if (mark[0] !== c || !text.startsWith(mark, i)) continue;
        const begin = i + mark.length;
        if (begin >= text.length || /\s/.test(text[begin]) || text[begin] === c ||
            (c === '_' && /\w/.test(text[i - 1] ?? ''))) continue;
        const stop = Math.min(text.length - mark.length, begin + 512);
        let j = begin + 1;
        for (; j <= stop && text[j] !== '\n'; j++) {
          if (text[j] === c && text.startsWith(mark, j) && text[j - 1] !== c &&
              !/\s/.test(text[j - 1]) && text[j + mark.length] !== c &&
              (c !== '_' || !/\w/.test(text[j + mark.length] ?? ''))) {
            let escapes = 0;
            for (let k = j - 1; k >= begin && text[k] === '\\'; k--) escapes++;
            if (escapes % 2 === 0) break;
          }
        }
        if (j > stop || text[j] === '\n') continue;
        flush();
        result += open + inline(text.slice(begin, j), warnings, depth + 1, allowLinks) + close;
        i = j + mark.length;
        matched = true;
        break;
      }
    }
    if (!matched) { plain += c; i++; }
  }
  flush();
  return result;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/;
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}>[ \t]?/;
const LIST = /^ {0,3}([-+*]|[0-9]{1,9}[.)])[ \t]+(.*)$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const CODE_LANGUAGES = new Map([['js', 'javascript'], ['ts', 'typescript'], ['py', 'python'],
  ['sh', 'bash'], ['bash', 'bash'], ['javascript', 'javascript'], ['typescript', 'typescript'],
  ['python', 'python'], ['java', 'java'], ['sql', 'sql'], ['xml', 'xml'], ['json', 'json'],
  ['yaml', 'yaml'], ['text', 'none'], ['plaintext', 'none']]);
function fenceAt(line) {
  const m = FENCE.exec(line);
  return m && (m[1][0] !== '`' || !m[2].includes('`')) ? m : null;
}
function cells(line) {
  // Simple pipe tables; backslash-escaped pipes are literal. Unescaped pipes
  // inside inline code are not special-cased.
  let value = line.trim();
  if (value[0] === '|') value = value.slice(1);
  const result = [];
  let cell = '';
  let separators = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\' && i + 1 < value.length) cell += value[i] + value[++i];
    else if (value[i] === '|') {
      result.push(cell.trim());
      cell = '';
      separators++;
      if (result.length > 32) return null;
      if (i === value.length - 1) return result;
    } else cell += value[i];
  }
  if (!separators && line.trim()[0] !== '|') return null;
  result.push(cell.trim());
  return result.length <= 32 ? result : null;
}
function tableAt(lines, i) {
  if (i + 1 >= lines.length || !lines[i + 1].includes('-')) return null;
  const header = cells(lines[i]);
  if (!header) return null;
  const delimiter = cells(lines[i + 1]);
  return delimiter?.length === header.length && delimiter.every(c => /^:?-{3,}:?$/.test(c)) ? header : null;
}
function convert(input, cancel) {
  const warnings = new Set();
  const normalized = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(XML_INVALID, () => {
    warnings.add('Characters not permitted in XML were replaced by U+FFFD.');
    return '\uFFFD';
  });
  const chunks = [];
  let total = 0;
  function emit(value) {
    total += Buffer.byteLength(value) + (chunks.length ? 1 : 0);
    if (total > LIMITS.storageBytes) fail('Converted storage exceeds the per-document byte limit.');
    chunks.push(value);
  }
  const render = text => inline(text, warnings);
  function renderBlocks(lines, depth) {
    for (let i = 0; i < lines.length;) {
      checkCancel(cancel);
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = fenceAt(line);
      if (fence) {
        const body = [];
        const closing = fence[1][0];
        let closed = false;
        for (++i; i < lines.length; i++) {
          const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(lines[i]);
          if (close && close[1][0] === closing && close[1].length >= fence[1].length) { closed = true; i++; break; }
          body.push(lines[i]);
        }
        if (!closed) warnings.add('An unclosed code fence was treated as code through end of input.');
        // Use a standard Confluence code macro. Avoid injecting arbitrary info
        // strings as language parameters; split any CDATA terminator in the code.
        const language = fence[2].trim().toLowerCase();
        const mode = CODE_LANGUAGES.get(language);
        if (language && !mode) warnings.add('Unknown code fence languages were rendered as plain code.');
        emit('<ac:structured-macro ac:name="code">' +
          (mode && mode !== 'none' ? `<ac:parameter ac:name="language">${mode}</ac:parameter>` : '') +
          '<ac:plain-text-body><![CDATA[' + body.join('\n').replace(/\]\]>/g, ']]]]><![CDATA[>') +
          ']]></ac:plain-text-body></ac:structured-macro>');
        continue;
      }
      const heading = HEADING.exec(line);
      if (heading) {
        const level = heading[1].length;
        const content = (heading[2] ?? '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim();
        emit(`<h${level}>${render(content)}</h${level}>`);
        i++;
        continue;
      }
      if (RULE.test(line)) { emit('<hr />'); i++; continue; }
      if (depth < 4 && QUOTE.test(line)) {
        const inner = [];
        while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].replace(QUOTE, ''));
        emit('<blockquote>');
        renderBlocks(inner, depth + 1);
        emit('</blockquote>');
        continue;
      }
      const item = LIST.exec(line);
      if (item) {
        const ordered = /^\d/.test(item[1]);
        const tag = ordered ? 'ol' : 'ul';
        const start = ordered ? Number.parseInt(item[1], 10) : 1;
        emit(`<${tag}${start !== 1 ? ` start="${start}"` : ''}>`);
        while (i < lines.length && !RULE.test(lines[i])) {
          const entry = LIST.exec(lines[i]);
          if (!entry || /^\d/.test(entry[1]) !== ordered) break;
          emit(`<li>${render(entry[2])}</li>`);
          i++;
        }
        emit(`</${tag}>`);
        continue;
      }
      const header = tableAt(lines, i);
      if (header) {
        const row = (values, tag) => '<tr>' + values.map(v => `<${tag}>${render(v)}</${tag}>`).join('') + '</tr>';
        emit('<table><tbody>' + row(header, 'th'));
        for (i += 2; i < lines.length; i++) {
          const values = cells(lines[i]);
          if (!values || values.length !== header.length) break;
          emit(row(values, 'td'));
        }
        emit('</tbody></table>');
        continue;
      }
      const underline = SETEXT.exec(lines[i + 1] ?? '');
      if (underline) {
        const level = underline[1][0] === '=' ? 1 : 2;
        emit(`<h${level}>${render(line.trim())}</h${level}>`);
        i += 2;
        continue;
      }
      emit('<p>');
      while (true) {
        const paragraphLine = lines[i++];
        const hardBreak = / {2,}$/.test(paragraphLine);
        emit(render(paragraphLine.trim()));
        const next = lines[i];
        if (!next?.trim() || fenceAt(next) || HEADING.test(next) || RULE.test(next) ||
            (depth < 4 && QUOTE.test(next)) || LIST.test(next) || tableAt(lines, i) ||
            SETEXT.test(lines[i + 1] ?? '')) break;
        emit(hardBreak ? '<br />' : '\n');
      }
      emit('</p>');
    }
  }
  renderBlocks(normalized.split('\n'), 0);
  return { storage: chunks.join('\n'), warnings: [...warnings] };
}

function checkResult(result) {
  if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.responseBytes) fail('Markdown result exceeds the total response byte limit.');
  return result;
}

/** Returns plain data; the VS Code tool adapter owns serialization and presentation. */
async function run(name, args, vscode, cancel) {
  try {
    checkCancel(cancel);
    args ??= {};
    if (typeof args !== 'object' || Array.isArray(args)) fail('Expected an argument object.');
    switch (name) {
      case 'md2cf_check_environment': {
        const workspaceTrusted = vscode?.workspace?.isTrusted === true;
        return checkResult({ inlineAvailable: true, workspaceTrusted,
          workspaceFolders: workspaceTrusted ? localFolders(vscode).map(folder => folder.name) : [],
          networkRequired: false, writesFiles: false, limits: LIMITS, limitations: UNSUPPORTED });
      }
      case 'md2cf_list_markdown_files': {
        const limit = args.limit === undefined ? LIMITS.listedFiles : args.limit;
        if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.listedFiles) fail('limit must be an integer from 1 to 100.');
        const directory = parts(args.directory, true);
        const workspace = await workspaceRoot(vscode, args.workspaceFolder, cancel);
        return checkResult(await listFiles(workspace, directory, limit, cancel));
      }
      case 'md2cf_prepare': {
        const hasInline = args.markdown !== undefined;
        if (hasInline === (args.path !== undefined)) fail('Provide exactly one of markdown or path.');
        if (hasInline) {
          if (typeof args.markdown !== 'string') fail('markdown must be a string.');
          if (args.markdown.length > LIMITS.inputBytes || Buffer.byteLength(args.markdown) > LIMITS.inputBytes) {
            fail('Markdown input exceeds the byte limit.');
          }
          return checkResult({ source: 'inline', ...convert(args.markdown, cancel) });
        }
        const names = parts(args.path);
        const workspace = await workspaceRoot(vscode, args.workspaceFolder, cancel);
        const input = await readMarkdown(workspace, names, LIMITS.inputBytes, cancel);
        return checkResult({ source: 'file', path: names.join('/'), ...convert(input.markdown, cancel) });
      }
      case 'md2cf_prepare_batch': {
        if (!Array.isArray(args.paths) || args.paths.length < 1 || args.paths.length > LIMITS.batchFiles) {
          fail('paths must contain 1 to 16 workspace-relative Markdown file paths.');
        }
        const paths = Array.from(args.paths, value => parts(value));
        const workspace = await workspaceRoot(vscode, args.workspaceFolder, cancel);
        const documents = [];
        let bytesLeft = LIMITS.batchInputBytes;
        for (const names of paths) {
          const input = await readMarkdown(workspace, names, Math.min(bytesLeft, LIMITS.inputBytes), cancel);
          bytesLeft -= input.bytes;
          documents.push({ source: 'file', path: names.join('/'), ...convert(input.markdown, cancel) });
          checkResult({ documents });
        }
        return { documents };
      }
      default: fail('Unknown Markdown tool name.');
    }
  } catch (error) {
    checkCancel(cancel);
    // Node filesystem errors may contain absolute paths; don't disclose them.
    if (error instanceof MarkdownError) throw error;
    if (error?.code === 'ENOENT') fail('Workspace directory or Markdown file was not found.');
    if (error?.code === 'EACCES' || error?.code === 'EPERM') fail('Access to the workspace directory or Markdown file was denied.');
    throw new MarkdownError('Markdown operation failed.');
  }
}

module.exports = { run };
