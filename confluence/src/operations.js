'use strict';
const https = require('node:https');
const { isDeepStrictEqual } = require('node:util');
const root = '/rest/api';
const safe = s => typeof s === 'string' && /^[1-9][0-9]{0,29}$/.test(s);
const id = s => { if (!safe(s)) throw Error('请提供纯数字页面 ID。'); return s; };
const text = (s, max) => { if (typeof s !== 'string' || !s.trim() || s.length > max || s.includes('\0')) throw Error('文本为空或超出限制。'); return s; };
const storage = value => ({storage:{value, representation:'storage'}});
const path = p => '/content/'+id(p);
const title = s => text(s,255);
const version = p => { const n=p.version?.number; if (!Number.isSafeInteger(n)||n<1||n>=Number.MAX_SAFE_INTEGER) throw Error('无法确定当前页面版本。'); return n; };
const limited = (n,d,min,max) => { n=n??d; if (!Number.isSafeInteger(n)||n<min||n>max) throw Error('分页参数超出限制。'); return n; };
const bounds = (a,d=25) => ({limit:limited(a.limit,d,1,50),start:limited(a.start,0,0,100000)});
const dry = a => a.dry_run!==false;
const writes = new Set(['confluence_create_page','confluence_update_page','confluence_add_comment','confluence_copy_page','confluence_move_pages']);
function normalizeSite(input, cloud) {
    const u = new URL(input.trim());
    if (u.protocol!=='https:' || u.username || u.password || u.search || u.hash || /[%\\]/.test(u.pathname) || /\/rest\/api(?:\/|$)/i.test(u.pathname)) throw Error('使用可信的 HTTPS 站点根地址；不要包含 /rest/api、查询参数或凭据。');
    const p=u.pathname.replace(/\/+$/,'');
    return u.origin+(cloud&&!p?'/wiki':p);
}
function client(base, auth, signal) {
    return (method, route, params, body) => new Promise((resolve,reject) => {
        if (!/^\/[\w/-]+$/.test(route) || route.includes('//')) { reject(Error('无效的 Confluence 路径。')); return; }
        const url = new URL(base+root+route);
        for (const [k,v] of Object.entries(params??{})) url.searchParams.set(k,v);
        const payload = body===undefined?undefined:Buffer.from(JSON.stringify(body));
        const headers = {Accept:'application/json',Authorization:auth};
        if (payload) Object.assign(headers,{'Content-Type':'application/json','Content-Length':payload.length});
        const req=https.request(url,{method,headers,signal,rejectUnauthorized:true},res=>{
            if (res.statusCode<200 || res.statusCode>=300) {
                res.destroy(); reject(Error(`Confluence HTTP ${res.statusCode}。不跟随重定向；若已发送写请求，请先核对结果。`)); return;
            }
            let size=0; const chunks=[];
            res.on('error',()=>reject(Error('Confluence 响应中断；若已提交写入，请先核对结果。')));
            res.on('data',chunk=>{size+=chunk.length;if(size>2*1024*1024){reject(Error('Confluence 响应过大，请缩小范围。'));res.destroy();}else chunks.push(chunk);});
            res.on('end',()=>{try {resolve(size?JSON.parse(Buffer.concat(chunks).toString('utf8')):{});}catch{reject(Error('Confluence 未返回预期 JSON；请核对站点和操作结果。'));}});
        });
        const timer=setTimeout(()=>req.destroy(Error('timeout')),25000);
        req.once('close',()=>clearTimeout(timer));
        req.on('error',()=>reject(Error('Confluence 请求失败或已取消；若已发送写请求，请先核对结果。')));
        req.end(payload);
    });
}
function pageInfo(p) {
    if (p.type!=='page'||p.status!=='current'||typeof p.space?.key!=='string'||!Array.isArray(p.ancestors)) throw Error('无法确认当前页面、空间或祖先信息。');
    return {id:id(String(p.id)), title:title(p.title),space:p.space.key, version:version(p),ancestors:p.ancestors.map(x=>id(String(x.id)))};
}
async function run(name,a,{request:r,approve,enabled,check=()=>{}}) {
    check();
    if(writes.has(name)&&!enabled&&!(['confluence_copy_page','confluence_move_pages'].includes(name)&&dry(a))) throw Error('Confluence 写入默认禁用。请在安全设置中主动启用。');
    const get=(p,body=false)=>r('GET',path(p),{expand:'version,space,ancestors'+(body?',body.storage':'')});
    const info=async p=>{const out=pageInfo(await get(p));if(out.id!==p)throw Error('页面 ID 不一致。');return out;};
    const confirm=async (target,items)=>{const selected=await approve(target,items);check();return selected;};
    const unchanged=async snapshot=>{if(!isDeepStrictEqual(await info(snapshot.id),snapshot))throw Error('页面在预览后已变化；请重新预览。');};
    const send=(...args)=>{check();return r(...args);};
    const option=(key,label,before,after)=>({key,label,before,after});
    switch(name){
    case 'confluence_myself':return r('GET','/user/current');
    case 'confluence_list_spaces':return r('GET','/space',bounds(a));
    case 'confluence_search_cql':return r('GET','/content/search',{...bounds(a,10),cql:text(a.cql,4000),...(a.expand?{expand:text(a.expand,300)}:{})});
    case 'confluence_get_page':return r('GET',path(a.page_id),{expand:a.expand?text(a.expand,300):'body.storage,version,space,ancestors'});
    case 'confluence_get_page_by_title':return r('GET','/content',{...bounds(a,5),type:'page',spaceKey:text(a.space_key,128),title:title(a.title),expand:'version,space'});
    case 'confluence_list_attachments':return r('GET',path(a.page_id)+'/child/attachment',bounds(a));
    case 'confluence_create_page':{
        const space=text(a.space_key,128), t=title(a.title), body=text(a.body_storage,131072);
        const parent=a.parent_id?await info(id(a.parent_id)):null;
        if(parent&&parent.space!==space) throw Error('父页不属于指定空间。');
        const selected=await confirm({operation:'创建页面',space,parent},[option('create','创建页面（标题和正文）',null,{title:t,body_storage:body})]);
        if(!selected.has('create')) return {cancelled:true};
        if(parent) await unchanged(parent);
        return send('POST','/content',null,{type:'page',title:t,space:{key:space},...(parent?{ancestors:[{id:parent.id}]}:{}),body:storage(body)});
    }
    case 'confluence_update_page':{
        const p=id(a.page_id), current=await get(p,true), target=pageInfo(current), before=current.body?.storage?.value;
        if(target.id!==p||typeof before!=='string'||before.length>262144)throw Error('不能完整预览现有正文。');
        const items=[];
        if(a.title!==undefined&&title(a.title)!==target.title)items.push(option('title','修改标题',target.title,a.title));
        if(a.body_storage!==undefined&&text(a.body_storage,131072)!==before)items.push(option('body','替换正文',before,a.body_storage));
        if(!items.length)return {unchanged:true};
        const s=await confirm({operation:'更新页面',...target},items);
        if(!s.size)return {cancelled:true};
        // Legacy API PUT can replace the whole page. For unselected fields preserve the versioned snapshot verbatim.
        const payload={id:p,type:'page',status:'current',title:s.has('title')?a.title:target.title,version:{number:target.version+1},body:storage(s.has('body')?a.body_storage:before)};
        return send('PUT',path(p),null,payload);
    }
    case 'confluence_add_comment':{
        const body=text(a.body_storage,131072), target=await info(id(a.page_id));
        const s=await confirm({operation:'添加评论',...target},[option('comment','提交评论',null,body)]);
        if(!s.has('comment'))return {cancelled:true};
        await unchanged(target);
        return send('POST','/content',null,{type:'comment',container:{id:target.id,type:'page'},body:storage(body)});
    }
    case 'confluence_copy_page':{
        const source=await info(id(a.source_page_id)), target=await info(id(a.target_parent_id));
        const t=a.new_title===undefined?source.title:title(a.new_title);
        if(source.id===target.id||target.ancestors.includes(source.id))throw Error('不允许复制到自身或其子树下。');
        const warning='新页按目标位置权限可见；复制不保留源页权限限制。子树复制为服务端整批异步任务，实际子树以提交时为准。';
        const preview={operation:'复制页面',source,target,new_title:t,warning};
        const items=[option('page','复制页面正文',source.title,t)];
        if(a.recursive===true){
            if(t!==source.title)throw Error('子树复制不能同时重命名：服务端会对多个标题应用规则。请取消 new_title，或改为单页复制。');
            items.push(option('recursive','连同整棵子树一起复制',false,true));
        }
        if(a.copy_attachments===true)items.push(option('attachments','同时复制附件（含选中范围内的附件）',false,true));
        if(a.copy_labels===true)items.push(option('labels','同时复制标签（含选中范围内的标签）',false,true));
        if(dry(a))return {dry_run:true,preview,options:items};
        const s=await confirm(preview,items); if(!s.has('page'))return {cancelled:true};
        await unchanged(source);await unchanged(target);
        const extras={copyAttachments:s.has('attachments'),copyLabels:s.has('labels'),copyPermissions:false,copyProperties:false,copyCustomContents:false};
        if(s.has('recursive')){
            const task=await send('POST',path(source.id)+'/pagehierarchy/copy',null,{...extras,destinationPageId:target.id,titleOptions:{prefix:'',search:t===source.title?'':source.title,replace:t===source.title?'':t}});
            return {submitted:true,note:'已发起服务端任务，不代表复制完成；请在 Confluence 查看。',task};
        }
        return send('POST',path(source.id)+'/copy',null,{...extras,pageTitle:t,destination:{type:'parent_page',value:target.id}});
    }
    case 'confluence_move_pages':{
        const target=await info(id(a.target_parent_id));
        if(a.page_ids!==undefined&&(!Array.isArray(a.page_ids)||a.page_ids.length>20))throw Error('每次最多移动 20 页。');
        const ids=new Set((a.page_ids??[]).map(id));
        if(a.source_parent_id){
            const limit=50;
            const result=await r('GET',path(a.source_parent_id)+'/child/page',{limit,start:0});
            if(!Array.isArray(result.results)||result._links?.next||result.results.length>=limit)throw Error('子页面列表不完整或过多，请明确提供页面 ID。');
            for(const p of result.results)if(!a.title_contains||String(p.title??'').toLowerCase().includes(text(a.title_contains,255).toLowerCase()))ids.add(id(String(p.id)));
        }
        if(!ids.size||ids.size>20)throw Error('请指定 1 至 20 个待移动页面。');
        const pages=[];
        for(const p of ids){const source=await info(p);
            if(source.space!==target.space||p===target.id||target.ancestors.includes(p))throw Error('不支持跨空间、移入自身或移入自身子树。');
            if(source.ancestors.at(-1)!==target.id)pages.push(source);
        }
        if(!pages.length)return {unchanged:true};
        if(pages.some(p=>p.ancestors.some(x=>ids.has(x))))throw Error('请勿同时选中父页及其后代；移动父页会带动子树。');
        const preview={operation:'移动页面',target,warning:'移动父页会带动其子树，目标位置可能改变页面可见性。'};
        const items=pages.map(p=>option(p.id,`${p.title} [${p.id}]`,p,{parent:target.id}));
        if(dry(a))return {dry_run:true,preview,options:items};
        const selected=await confirm(preview,items), results=[];
        for(const p of pages.filter(p=>selected.has(p.id))){
            try{
                await unchanged(target);
                const current=await get(p.id,true), body=current.body?.storage?.value;
                if(!isDeepStrictEqual(pageInfo(current),p)||typeof body!=='string'||body.length>262144)throw Error('页面已变化或无法安全保留原正文，请重新预览。');
                const out=await send('PUT',path(p.id),null,{id:p.id,type:'page',status:'current',title:p.title,version:{number:p.version+1},ancestors:[{id:target.id}],body:storage(body)});
                results.push({id:p.id,acknowledged:true,parent_confirmed:String(out?.ancestors?.at(-1)?.id??'')===target.id});
            }
            catch(e){return {completed:results,stopped_at:p.id,error:e.message,note:'未继续其余页面；先核对已经发送的请求。'};}
        }
        return selected.size?{results}:{cancelled:true};
    }
    default:throw Error('未知工具。');
    }
}
module.exports={normalizeSite,client,run};
