'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run,normalizeSite}=require('../src/operations');
function harness(selection=[],pages={}){
    const log=[], prompts=[];
    const standard=(id)=>({type:'page',status:'current',id,title:'Page '+id,space:{key:'DOC'},ancestors:[],version:{number:3},body:{storage:{value:'<p>Old</p>'}}});
    const gate={enabled:true,request:async(method,route,params,body)=>{
        log.push({method,route,params,body});
        if(method!=='GET')return {id:'22'};
        const id=route.split('/')[2];
        return {...standard(id),...pages[id]};
    },approve:async(t,x)=>{prompts.push([t,x]);return new Set(selection);}};
    return {log,prompts,gate};
}
const update={page_id:'11',title:'New title',body_storage:'<p>New body</p>'};
const copy={source_page_id:'11',target_parent_id:'12',recursive:true,copy_attachments:true,copy_labels:true};
const move={target_parent_id:'12',page_ids:['11','13']};
const sent=h=>h.log.filter(x=>x.method!=='GET');
test('context path and strict HTTPS site',()=>{
    assert.equal(normalizeSite('https://confluence.example/context/',false),'https://confluence.example/context');
    assert.equal(normalizeSite('https://cloud.example',true),'https://cloud.example/wiki');
    for(const u of ['http://a','https://u:p@a','https://a?x=y','https://a/rest/api','https://a/#token'])assert.throws(()=>normalizeSite(u,false));
});
test('disabled writes stop before network; default copy/move preview is read-only',async()=>{
    const h=harness();h.gate.enabled=false;
    await assert.rejects(run('confluence_update_page',update,h.gate),/默认禁用/);
    assert.equal(h.log.length,0);
    assert.equal((await run('confluence_copy_page',copy,h.gate)).dry_run,true);
    assert.equal((await run('confluence_move_pages',move,h.gate)).dry_run,true);
    assert.equal(h.prompts.length,0);assert.equal(sent(h).length,0);
});
test('empty selection never writes',async()=>{
    const h=harness();assert.deepEqual(await run('confluence_update_page',update,h.gate),{cancelled:true});
    assert.deepEqual(await run('confluence_copy_page',{...copy,dry_run:false},h.gate),{cancelled:true});
    assert.deepEqual(await run('confluence_move_pages',{...move,dry_run:false},h.gate),{cancelled:true});
    assert.equal(sent(h).length,0);
});
test('title selected retains verbatim existing body and proposes next version',async()=>{
    const h=harness(['title']);await run('confluence_update_page',update,h.gate);
    assert.equal(h.prompts[0][1].length,2);
    assert.equal(sent(h).length,1);const {body}=sent(h)[0];
    assert.equal(body.title,'New title');assert.equal(body.body.storage.value,'<p>Old</p>');assert.equal(body.version.number,4);
});
test('body selected retains original title; cancellation after approval never writes',async()=>{
    const h=harness(['body']);await run('confluence_update_page',update,h.gate);
    assert.equal(sent(h)[0].body.title,'Page 11');
    assert.equal(sent(h)[0].body.body.storage.value,'<p>New body</p>');
    const h2=harness();let aborted=false;
    h2.gate.approve=async()=>{aborted=true;return new Set(['title']);};
    h2.gate.check=()=>{if(aborted)throw Error('cancelled');};
    await assert.rejects(run('confluence_update_page',update,h2.gate),/cancelled/);
    assert.equal(sent(h2).length,0);
});
test('copy options selected individually and permission copy disabled',async()=>{
    const h=harness(['page','labels']);await run('confluence_copy_page',{...copy,dry_run:false},h.gate);
    const {route,body}=sent(h)[0];
    assert.equal(route,'/content/11/copy');assert.equal(body.copyPermissions,false);
    assert.equal(body.copyAttachments,false);assert.equal(body.copyLabels,true);
});
test('recursive copy returns task submission without repeating the write',async()=>{
    const h=harness(['page','recursive']);
    const out=await run('confluence_copy_page',{...copy,dry_run:false},h.gate);
    assert.equal(out.submitted,true);assert.equal(sent(h).length,1);
    assert.equal(sent(h)[0].route,'/content/11/pagehierarchy/copy');
});
test('move submits only the selected page and preserves body',async()=>{
    const h=harness(['13']);await run('confluence_move_pages',{...move,dry_run:false},h.gate);
    assert.equal(h.prompts[0][1].length,2);assert.equal(sent(h).length,1);
    assert.equal(sent(h)[0].route,'/content/13');assert.deepEqual(sent(h)[0].body.ancestors,[{id:'12'}]);
    assert.equal(sent(h)[0].body.body.storage.value,'<p>Old</p>');
});
test('moves into descendants are refused',async()=>{
    const h=harness(['11'],{'12':{ancestors:[{id:'11'}]}});
    await assert.rejects(run('confluence_move_pages',{...move,dry_run:false},h.gate),/子树/);
    assert.equal(sent(h).length,0);
});
