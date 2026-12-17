import test from 'node:test';
import assert from 'node:assert/strict';
import { arrange, HELP } from './rex-layout.mjs';
const leaf = block_id => ({block_id});
const split = (before,after,direction='horizontal',ratio=.5) => ({split:{before,after,direction,ratio}});
const view = (layout,ids) => ({ok:true,session_id:'S',window_id:'W',block_id:'a',layers:[{kind:'tiled',layout,blocks:ids.map(leaf)}]});
const [a,b,c,d] = [...'abcd'].map(leaf);
const one = view(a,['a']);
const two = view(split(a,b),['a','b']);
const three = view(split(a,split(b,c,'vertical')),['a','b','c']);
const four = (r,t) => view(split(a,split(b,split(c,d,'vertical'),'vertical',t),'horizontal',r),[...'abcd']);

test('帮助同时列出原生放置和布局',()=>{
  assert.match(HELP,/machine:'local'/);
  assert.match(HELP,/action:'layout',run:/);
});
test('预览与重复执行均不发写命令',async()=>{
  assert.equal((await arrange(4,false,()=>one,assert.fail)).add,3);
  assert.equal((await arrange(4,true,()=>four(.42,1/3),assert.fail)).add,0);
});
test('只增加空窗格，第四窗格创建后调整两层比例',async()=>{
  const views = [one,one,two,two,three,three,four(.5,.5),four(.5,1/3),four(.42,1/3)];
  const ids=['b','c','d']; const ratios=[];
  const result=await arrange(4,true,()=>views.shift(),args=>{
    if(args[0]==='split'){
      assert.ok(!args.includes('--') && args.includes('--focus=false'));
      return {block_ids:[ids.shift()]};
    }
    if(args[1]==='describe') return {input_schema:{required:['session_id','direction','before_block_id','after_block_id','ratio']}};
    ratios.push(JSON.parse(args.at(-1)).ratio);
  });
  assert.equal(result.verified,4);
  assert.deepEqual(ratios,[1/3,.42]);
});
test('拒绝超限、缩减、自定义布局和窗口变化',async()=>{
  await assert.rejects(arrange(5,true,()=>one,assert.fail),/总窗格数/);
  await assert.rejects(arrange(2,true,()=>three,assert.fail),/不会关闭/);
  await assert.rejects(arrange(3,true,()=>view(split(a,b,'horizontal',.7),['a','b']),assert.fail),/比例/);
  const views=[one,{...one,window_id:'other'}];
  await assert.rejects(arrange(2,true,()=>views.shift(),assert.fail),/窗口或顺序/);
});
