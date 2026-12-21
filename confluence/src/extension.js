'use strict';
const vscode=require('vscode');
const {randomUUID}=require('node:crypto');
const manifest=require('./package.json');
const ops=require('./operations');
const markdown=require('./markdown');
const configKey='confluence.connection';
const scheme='confluence-change-preview';
const previews=new Map();
let busy=false;
function previewText(value){
    // Visible spelling for control and directional formatting characters in untrusted page data.
    return JSON.stringify(value,null,2).replace(/[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
const result=value=>new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(value)]);
async function configure(ctx){
    const previous=ctx.globalState.get(configKey);
    const edition=await vscode.window.showQuickPick(['Server / Data Center (PAT)','Cloud (Email + API Token)'],{title:'Confluence：选择认证方式'});
    if(!edition)return;
    const cloud=edition.startsWith('Cloud');
    const address=await vscode.window.showInputBox({title:'Confluence：HTTPS 站点地址',value:previous?.base??'',ignoreFocusOut:true,validateInput:s=>{try{ops.normalizeSite(s,cloud);}catch{return '输入可信的 HTTPS 站点地址，可包含站点上下文路径。';}}});
    if(address===undefined)return;
    const base=ops.normalizeSite(address,cloud);
    const email=cloud?await vscode.window.showInputBox({title:'Atlassian 邮箱',ignoreFocusOut:true,validateInput:s=>/^[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+$/.test(s.trim())?undefined:'输入有效邮箱。'}):'';
    if(email===undefined)return;
    if(await vscode.window.showWarningMessage(`Confluence 凭据将发往 ${base}。请确认这是受信任的 Confluence 站点。`,{modal:true},'继续')!=='继续')return;
    const token=await vscode.window.showInputBox({title:'Confluence 令牌（不要加认证前缀）',password:true,ignoreFocusOut:true,validateInput:s=>/^[\x21-\x7e]{1,4096}$/.test(s.trim())?undefined:'请提供令牌原文。'});
    if(!token)return;
    const secret='confluence.token.'+randomUUID();
    await ctx.secrets.store(secret,token.trim());
    try{await ctx.globalState.update(configKey,{base,cloud,email:email.trim(),secret,writes:false});}catch(e){await ctx.secrets.delete(secret);throw e;}
    if(previous?.secret?.startsWith('confluence.token.'))await ctx.secrets.delete(previous.secret);
    vscode.window.showInformationMessage('Confluence 已配置，写入默认关闭。');
}
async function options(ctx){
    const conf=ctx.globalState.get(configKey);
    if(!conf){vscode.window.showInformationMessage('请先运行 Confluence Tools: Configure Connection。');return;}
    const toggle=conf.writes?'关闭写入':'启用写入（每次仍须勾选确认）';
    const clear='清除 Confluence 配置和令牌';
    const action=await vscode.window.showQuickPick([toggle,clear],{title:'Confluence 安全设置'});
    if(action===toggle){
        if(!conf.writes&&await vscode.window.showWarningMessage(`允许对 ${conf.base} 提议修改？实际提交仍必须勾选。`,{modal:true},'启用写入')!=='启用写入')return;
        await ctx.globalState.update(configKey,{...conf,writes:!conf.writes});
    }else if(action===clear){
        if(await vscode.window.showWarningMessage('清除本机 Confluence 配置和令牌？',{modal:true},'清除')!=='清除')return;
        await ctx.secrets.delete(conf.secret);
        await ctx.globalState.update(configKey,undefined);
    }
}
async function approve(base,target,changes,signal){
    if(signal.aborted)return new Set();
    const uri=vscode.Uri.parse(`${scheme}:/Confluence-change-${randomUUID()}.json`);
    previews.set(uri.toString(),previewText({site:base,target,changes:changes.map((change,i)=>({number:i+1,...change}))}));
    try{
        const doc=await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc,{preview:true,preserveFocus:false});
        if(signal.aborted)return new Set();
        const next='选择要提交的项目';
        const ready=await new Promise(resolve=>{
            const abort=()=>finish(false);
            const finish=allow=>{clearTimeout(timer);signal.removeEventListener('abort',abort);resolve(allow);};
            const timer=setTimeout(abort,120000);
            signal.addEventListener('abort',abort,{once:true});
            vscode.window.showInformationMessage('请先阅读编辑器中的 Confluence 修改预览，再选择要提交的项目。',next).then(v=>finish(v===next),abort);
        });
        if(!ready||signal.aborted)return new Set();
        return await new Promise(resolve=>{
            const pick=vscode.window.createQuickPick();
            pick.title='Confluence：确认要提交的修改';
            pick.placeholder='按空格勾选；回车提交勾选项；Esc 取消。完整详情见只读预览。';
            pick.canSelectMany=true;
            pick.ignoreFocusOut=false;
            pick.items=changes.map((c,i)=>({label:`${i+1}. ${c.label.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,'�')}`,key:c.key}));
            pick.selectedItems=[];
            let done=false;
            const finish=selected=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',abort);for(const d of subs)d.dispose();pick.dispose();resolve(selected);};
            const abort=()=>finish(new Set());
            const subs=[pick.onDidHide(abort),pick.onDidAccept(()=>finish(new Set(pick.selectedItems.map(i=>i.key))))];
            const timer=setTimeout(abort,120000);
            signal.addEventListener('abort',abort,{once:true});
            if(signal.aborted)abort();else pick.show();
        });
    }finally{previews.delete(uri.toString());}
}
function activate(ctx){
    ctx.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(scheme,{provideTextDocumentContent:uri=>previews.get(uri.toString())??''}));
    for(const [command,f] of [['localConfluence.configure',configure],['localConfluence.options',options]]){
        ctx.subscriptions.push(vscode.commands.registerCommand(command,async()=>{
            if(busy){vscode.window.showWarningMessage('另一个 Confluence 操作正在进行。');return;}
            busy=true;try{await f(ctx);}catch{vscode.window.showErrorMessage('无法完成 Confluence 配置操作。');}finally{busy=false;}
        }));
    }
    for(const tool of manifest.contributes.languageModelTools){
        ctx.subscriptions.push(vscode.lm.registerTool(tool.name,{async invoke(invocation,cancel){
            if(!vscode.workspace.isTrusted)return result('工作区不受信任。');
            if(busy)return result('另一个 Confluence 操作正在进行；不要自动重试写入。');
            busy=true;
            const abort=new AbortController();
            const sub=cancel.onCancellationRequested(()=>abort.abort());
            const timer=setTimeout(()=>abort.abort(),240000);
            const check=()=>{if(abort.signal.aborted||cancel.isCancellationRequested||!vscode.workspace.isTrusted)throw Error('操作已取消；如果已发送写请求，请先核对结果。');};
            try{
                check();
                const name=tool.toolReferenceName,a=invocation.input??{};
                let out;
                if(name.startsWith('md2cf_'))out=await markdown.run(name,a,vscode,cancel);
                else{
                    const conf=ctx.globalState.get(configKey);
                    if(!conf)throw Error('请先运行 Confluence Tools: Configure Connection。');
                    if(!conf.secret?.startsWith('confluence.token.'))throw Error('Confluence 配置无效，请重新配置。');
                    const token=await ctx.secrets.get(conf.secret);
                    if(!token)throw Error('没有 Confluence 令牌，请重新配置。');
                    const base=ops.normalizeSite(conf.base,conf.cloud);
                    const auth=conf.cloud?'Basic '+Buffer.from(conf.email+':'+token).toString('base64'):'Bearer '+token;
                    out=await ops.run(name,a,{request:ops.client(base,auth,abort.signal),approve:(t,c)=>approve(base,t,c,abort.signal),enabled:conf.writes===true,check});
                }
                const json=JSON.stringify(out);
                return result(Buffer.byteLength(json)>786432?'结果太大；请缩小范围。若已提交写入，请先到 Confluence 核对结果。':json);
            }catch(e){return result(JSON.stringify({error:e.message||'Confluence 操作失败。'}));}
            finally{clearTimeout(timer);sub.dispose();busy=false;}
        }}));
    }
}
module.exports={activate};
