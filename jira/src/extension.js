const vscode = require('vscode');
const { spawn } = require('node:child_process');
const path = require('node:path');
const manifest = require('./package.json');
const key = 'jira.connection';
const storageKey = 'jira.token';
let running = false;
let configuring = false;
let child;
const output = value => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(value)]);

function site(value) {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || /\/rest\/api/i.test(url.pathname)) {
        throw new Error('Use a trusted HTTPS site root, without /rest/api.');
    }
    return url.href.replace(/\/+$/, '');
}

async function configure(ctx) {
    if (running || configuring) return;
    configuring = true;
    try {
        const prev = ctx.globalState.get(key);
        const base = await vscode.window.showInputBox({title: 'Jira: HTTPS 站点地址', value: prev?.base || '',
            validateInput: value => { try { site(value); } catch (_) { return '请输入可信的 Jira HTTPS 站点地址，不要包含令牌或 /rest/api。'; } }});
        if (base === undefined) return;
        const edition = await vscode.window.showQuickPick(['Server / Data Center (PAT)', 'Cloud (Email + API Token)'], {title: 'Jira: 选择认证方式'});
        if (!edition) return;
        const cloud = edition.startsWith('Cloud');
        const email = cloud ? await vscode.window.showInputBox({title: 'Jira: Atlassian 邮箱', value: prev?.email || '',
            validateInput: value => value.includes('@') && !value.includes(':') ? undefined : '请输入邮箱。'}) : '';
        if (email === undefined) return;
        const token = await vscode.window.showInputBox({title: 'Jira: 令牌（存储在 VS Code SecretStorage）', password: true,
            validateInput: value => /^[\x21-\x7e]+$/.test(value.trim()) ? undefined : '请输入不带前缀的令牌。'});
        if (!token) return;
        // Bind the secret to the selected site so interrupted configuration does not cross sites.
        const baseUrl = site(base);
        const secretKey = [storageKey, baseUrl, cloud ? 'cloud' : 'dc', email.trim()].join('|');
        await ctx.secrets.store(secretKey, token.trim());
        await ctx.globalState.update(key, {base: baseUrl, cloud, email: email.trim(), secretKey, writes: false, folder: ''});
        if (prev?.secretKey && prev.secretKey !== secretKey) await ctx.secrets.delete(prev.secretKey);
        vscode.window.showInformationMessage('Jira 已配置；写入和附件默认关闭。');
    } catch (_) {
        vscode.window.showErrorMessage('Jira 配置失败，未能完成保存。');
    } finally { configuring = false; }
}

async function options(ctx) {
    if (running || configuring) return;
    configuring = true;
    try {
        const conf = ctx.globalState.get(key);
        if (!conf) { vscode.window.showWarningMessage('请先运行 Jira Tools: Configure Connection。'); return; }
        const items = [conf.writes ? '关闭写入' : '启用写入（每次仍需勾选确认）', '选择专用附件目录', '关闭附件', '清除 Jira 配置与令牌'];
        const action = await vscode.window.showQuickPick(items, {title: 'Jira Tools: 安全设置'});
        if (action === items[0]) {
            if (!conf.writes && await vscode.window.showWarningMessage(`允许对 ${conf.base} 提议修改？每次提交仍须单独确认。`, {modal: true}, '启用写入') !== '启用写入') return;
            await ctx.globalState.update(key, {...conf, writes: !conf.writes});
        } else if (action === items[1]) {
            const choice = await vscode.window.showOpenDialog({canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: '选由自己控制的专用附件目录'});
            if (choice?.[0]?.scheme === 'file') await ctx.globalState.update(key, {...conf, folder: choice[0].fsPath});
        } else if (action === items[2]) {
            await ctx.globalState.update(key, {...conf, folder: ''});
        } else if (action === items[3]) {
            await ctx.secrets.delete(conf.secretKey);
            await ctx.globalState.update(key, undefined);
        }
    } finally { configuring = false; }
}

function run(ctx, name, args, conf, secret, cancel) {
    return new Promise(resolve => {
        if (cancel.isCancellationRequested) { resolve('操作已取消。'); return; }
        const env = {};
        const inherited = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|SYSTEMDRIVE|USERPROFILE|LOCALAPPDATA|APPDATA|TEMP|TMP|HTTPS_PROXY|NO_PROXY)$/i;
        for (const [k, v] of Object.entries(process.env)) if (inherited.test(k)) env[k] = v;
        Object.assign(env, {JIRA_BASE_URL: conf.base, JIRA_TOKEN: secret, JIRA_API_VERSION: conf.cloud ? '3' : '2',
            JIRA_AUTH_MODE: conf.cloud ? 'basic' : 'bearer', JIRA_EMAIL: conf.email,
            JIRA_ENABLE_WRITES: conf.writes ? 'yes' : 'no', JIRA_ATTACHMENT_DIR: conf.folder || ''});
        const dir = path.join(ctx.extensionPath, 'backend');
        // Isolated mode ignores PYTHONPATH and user site packages. The inline bootstrap only loads a bundled constant path.
        const bootstrap = 'import runpy,sys;sys.path.insert(0,sys.argv[1]);runpy.run_path(sys.argv[1]+"/worker.py",run_name="__main__")';
        const proc = spawn('python.exe', ['-I', '-B', '-u', '-c', bootstrap, dir],
            {cwd: dir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], shell: false});
        child = proc;
        let data = '';
        let aborted = '';
        const kill = reason => { aborted ||= reason; proc.kill(); };
        const listener = cancel.onCancellationRequested(() => kill('操作已取消；如果提交已发出，先检查 Jira 或附件目录。'));
        const timer = setTimeout(() => kill('操作超时；如果提交已发出，先检查 Jira 或附件目录。'), 120000);
        let done = false;
        const finish = value => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            listener.dispose();
            if (child === proc) child = undefined;
            resolve(value);
        };
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', chunk => { data += chunk; if (data.length > 270000) kill('Jira 返回内容过大。'); });
        proc.once('error', () => finish('无法启动本地 Jira 工具；请确认 Python 3.9+ 在 PATH 中。'));
        proc.once('close', status => {
            if (aborted) { finish(aborted); return; }
            try { if (status !== 0) throw new Error(); JSON.parse(data); finish(data.trim()); }
            catch (_) { finish('Jira 工具未正常完成；如果是写入，先核对结果再重试。'); }
        });
        proc.stdin.on('error', () => {});
        proc.stdin.end(JSON.stringify({name, args}));
        if (cancel.isCancellationRequested) kill('操作已取消。');
    });
}

function activate(ctx) {
    ctx.subscriptions.push(vscode.commands.registerCommand('localJira.configure', () => configure(ctx)));
    ctx.subscriptions.push(vscode.commands.registerCommand('localJira.options', () => options(ctx)));
    if (!vscode.lm?.registerTool || process.platform !== 'win32') return;
    for (const tool of manifest.contributes.languageModelTools) {
        ctx.subscriptions.push(vscode.lm.registerTool(tool.name, {
            async invoke(invocation, cancel) {
                if (!vscode.workspace.isTrusted) return output('工作区不受信任。');
                if (running || configuring) return output('已有 Jira 工具或配置操作正在进行；不要自动重试写入。');
                const conf = ctx.globalState.get(key);
                if (!conf) return output('请在命令面板运行 Jira Tools: Configure Connection。');
                running = true;
                try {
                    const token = await ctx.secrets.get(conf.secretKey);
                    if (!token) return output('请重新配置 Jira 令牌。');
                    return output(await run(ctx, tool.toolReferenceName, invocation.input, conf, token, cancel));
                } catch (_) {
                    return output('Jira 工具未正常完成；如果是写入，先核对结果再重试。');
                } finally { running = false; }
            }
        }));
    }
}
function deactivate() { if (child) child.kill(); }
module.exports = {activate, deactivate};
