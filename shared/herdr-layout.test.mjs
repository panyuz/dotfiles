import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root=join(import.meta.dirname,'..');
for (const os of ['mac','win']) {
  const dir=join(root,os,'skills/herdr-loop');
  const {manage}=await import(pathToFileURL(join(dir,'scripts/herdr-layout.mjs')));
  function fixture(){
    const terms=['t1','t2','t3','t4','t5'].map((address,i)=>({address,parent:i?'t1':null,pid:i+10,created_ms:i+20,state:'live',status:{app:'pi',state:'working'}}));
    let panes=[{terminal:'t1',pane:'p1'}];
    const actions=[];
    const call=(bin,args)=>{
      const [op,arg,...fields]=args;
      if(bin==='hc')return op==='ls'?{terminals:terms}:terms.find(t=>t.address===arg);
      if(op==='ls')return {spaces:[{id:'s1',tabs:[{id:'b1',terminals:structuredClone(panes)}]}]};
      assert.equal(op,'do');actions.push([arg,...fields]);
      if(arg==='terminal.keep')panes.push({terminal:fields[1],pane:'p'+fields[1].slice(1)});
      if(arg==='terminal.park')panes=panes.filter(t=>t.terminal!==fields[1]);
      return {};
    };
    const run=(...args)=>manage(args,call,{HC_TERMINAL_ID:'t1'});
    return {terms,actions,run,call,keys:run('list').map(t=>t.key)};
  }
  test(os+' 手动入口与路由标记',()=>{
    const s=readFileSync(join(dir,'SKILL.md'),'utf8');
    assert.match(s,/^disable-model-invocation: true$/m);
    const spans=[...s.matchAll(/<!-- pi-orchestrator:herdr-routing:begin -->([\s\S]*?)<!-- pi-orchestrator:herdr-routing:end -->/g)];
    assert.equal(spans.length,1);assert.ok(spans[0][1].length<1200);
  });
  test(os+' 按已存在的进程分配一主三从，同进程不重复显示',()=>{
    const {run,actions,keys:[a,b,c,d]}=fixture();
    assert.equal(run('show',a).pane,'p2');assert.equal(run('show',a).changed,false);
    assert.throws(()=>run('show',b),/锚点/);
    run('show',b,a);run('show',c,b);assert.throws(()=>run('show',d,c),/已满/);
    assert.deepEqual(actions.filter(x=>x[0]==='terminal.keep').map(x=>x.at(-1)),['right','down','down']);
    run('swap',a,b);run('resize',b,'up','40');run('park',a);
    assert.equal(run('check',a).pane,null);assert.equal(run('show',d,c).terminalCount,4);
    assert.ok(actions.every(([k])=>['pane.focus','terminal.keep','terminal.park','pane.swap','pane.resize'].includes(k)));
  });
  test(os+' 拒绝错误归属、进程替换和已经结束的目标',()=>{
    for (const patch of [{pid:90},{created_ms:99},{state:'exited'},{parent:'t8'}]) {
      const {terms,actions,run,keys:[a]}=fixture();Object.assign(terms[1],patch);
      assert.throws(()=>run('show',a));assert.equal(actions.length,0);
    }
  });
  test(os+' 切换焦点时主进程或目标被替换，停止显示',()=>{
    for(const index of [0,1]){
      const {terms,call,actions,keys:[key]}=fixture();
      const changed=(bin,args)=>{
        const out=call(bin,args);
        if(args[1]==='pane.focus')terms[index]={...terms[index],pid:101};
        return out;
      };
      assert.throws(()=>manage(['show',key],changed,{HC_TERMINAL_ID:'t1'}),/进程已变/);
      assert.deepEqual(actions.map(a=>a[0]),['pane.focus']);
    }
  });
  test(os+' 隐藏时保留进程，已隐藏不重复操作',()=>{
    const {run,actions,keys:[a]}=fixture();run('show',a);run('park',a);
    assert.equal(run('park',a).changed,false);
    assert.equal(actions.filter(x=>x[0]==='terminal.park').length,1);
    assert.equal(run('list')[0].key,a);
  });
  test(os+' 帮助离线可用，缺失主地址时不操作',()=>{
    assert.match(manage(['--help'],assert.fail,{}),/PID/);
    assert.throws(()=>manage(['list'],assert.fail,{}));
  });
}
test('两端脚本同步',()=>{
  const source=os=>readFileSync(join(root,os,'skills/herdr-loop/scripts/herdr-layout.mjs'),'utf8');
  assert.equal(source('mac'),source('win'));
});
