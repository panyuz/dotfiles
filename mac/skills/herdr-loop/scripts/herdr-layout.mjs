#!/usr/bin/env bun
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';

export const help = `Herdr 按进程显示。先在主终端 list，复制当前进程标识。示例中的标识需替换。
list                              列出本机直接子终端，核对程序、PID、启动时间
check t7@1700000000000@123         检查进程和当前 tab
show <进程标识> [锚点进程标识]       首次在右，之后指定右侧进程向下分，最多一主三从
park t7@1700000000000@123          隐藏指定进程的窗格，进程继续运行，取消 core keep
resize t7@1700000000000@123 up 40  按像素移动边界，方向 left/right/up/down
swap <进程标识> <进程标识>          交换当前 tab 的两个子进程窗格
只按明确要求改变界面。先核对 herdr-app status。已有进程不重复启动。
独立主会话自行委派。受管 peer 用 herdr_loop context/status，后台子代理由 pi-subagents 管。`;

function run(bin,args) {
  const path = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA ?? '', 'Programs', bin === 'hc' ? 'herdr-core' : 'herdr-app', bin+'.exe')
    : join(homedir(),'.local','bin',bin);
  const raw=execFileSync(existsSync(path)?path:bin,args,{encoding:'utf8',timeout:8000,stdio:['ignore','pipe','pipe'],maxBuffer:8*1024*1024});
  const result=raw.trim()?JSON.parse(raw):{};
  if(result?.error) throw Error('Herdr 拒绝操作，请检查窗口状态');
  return result;
}

function requireOk(value,message) { if(!value) throw Error(message); }
const local = id => /^t[0-9a-z]+$/.test(id??'');
export function manage(args,call=run,env=process.env) {
  const [op,key,other,px]=args;
  if(!args.length || op==='--help' || op==='-h') return help;
  const arity=new Map([['list',1],['check',2],['show',2],['park',2],['resize',4],['swap',3]]);
  requireOk(arity.get(op)===args.length||(op==='show'&&args.length===3),'参数不符，请查 --help');
  const root=env.HC_TERMINAL_ID;
  requireOk(local(root),'请在运行 Herdr 的本机主终端操作');
  const read=id=>call('hc',['get',id,'--json']);
  const main=read(root);
  requireOk(main.address===root && main.state==='live','主进程不可用');
  function child(id) {
    requireOk(local(id)&&id!==root,'目标必须是本机子终端');
    const t=read(id);
    requireOk(t.address===id && t.parent===root && t.state==='live','子进程已退出或归属不符');
    requireOk(Number.isSafeInteger(t.created_ms)&&t.created_ms>0&&Number.isSafeInteger(t.pid)&&t.pid>0,'进程标识不完整');
    return {key:[id,t.created_ms,t.pid].join('@'),name:t.name,app:t.status?.app,status:t.status?.state};
  }
  if(op==='list')return call('hc',['ls','--json']).terminals
    .filter(t=>local(t.address)&&t.parent===root&&t.state==='live').map(t=>child(t.address));
  const target=key.split('@')[0], second=(op==='swap'||(op==='show'&&other))?other.split('@')[0]:null;
  function checkProcess() {
    requireOk(child(target).key===key,'进程已变更，请重新 list');
    if(second) requireOk(second!==target&&child(second).key===other,'第二个进程已变更');
  }
  function snapshot(){
    const current=read(root);
    requireOk(current.address===root && current.state==='live' && current.pid===main.pid && current.created_ms===main.created_ms,'主进程已变化');
    checkProcess();
    const view=call('herdr-app',['ls']);
    const tabs=view.spaces.flatMap(s=>s.tabs.map(t=>({...t,space:s.id})));
    const find=id=>tabs.flatMap(t=>t.terminals.filter(v=>v.terminal===id&&v.pane).map(v=>({tab:t,pane:v.pane})));
    const owner=find(root);
    requireOk(owner.length===1,'主终端未显示或有多个视图');
    const {tab,pane}=owner[0];
    requireOk(tab.id&&tab.space&&(!main.labels?.['herdr.tab']||main.labels['herdr.tab']===tab.id)&&(!main.labels?.['herdr.space']||main.labels['herdr.space']===tab.space),'主终端位置不一致');
    const locate=id=>{
      const hits=find(id);
      requireOk(!hits.length||(hits.length===1&&hits[0].tab===tab),'目标已在其他位置显示，保留原布局');
      return hits[0]?.pane??null;
    };
    const visible=tab.terminals.filter(t=>t.pane);
    requireOk(new Set(visible.map(t=>t.pane)).size===visible.length,'窗格映射不唯一');
    return {tab:tab.id,space:tab.space,main:pane,pane:locate(target),other:second?locate(second):null,visible};
  }
  const before=snapshot();
  if(op==='check')return {key,tab:before.tab,pane:before.pane,terminals:before.visible.length};
  requireOk(env.PI_LOOP_ROLE!=='peer'&&env.PI_SUBAGENT_CHILD!=='1','受管代理不可调整布局');
  const act=(name,...rest)=>call('herdr-app',['do',name,...rest]);
  const p=before.pane;
  if(op==='show'){
    if(p)return {key,pane:p,changed:false};
    const v=before.visible;
    requireOk(v.length<4,'当前 tab 已满');
    for(const t of v)if(t.terminal!==root)child(t.terminal);
    const anchor=v.length===1&&!second?before.main:before.other;
    requireOk(anchor,'请指定已显示的右侧进程作为锚点');
    act('pane.focus','--pane',anchor);
    const now=snapshot();
    requireOk(now.tab===before.tab&&now.space===before.space&&now.main===before.main&&!now.pane&&now.other===before.other&&now.visible.length===v.length&&v.every(t=>now.visible.some(n=>n.terminal===t.terminal&&n.pane===t.pane)),'焦点切换后布局已变，停止');
    act('terminal.keep','--terminal',target,'--place',v.length===1?'right':'down');
  }else if(op==='park'){
    if(!p)return {key,changed:false};
    act('terminal.park','--terminal',target);
  }else if(op==='swap'){
    requireOk(p&&before.other,'两个进程都需要在本 tab 显示');
    act('pane.swap','--pane',p,'--target',before.other);
  }else{
    requireOk(p&&['left','right','up','down'].includes(other)&&/^[1-9][0-9]{0,2}$/.test(px),'请指定已显示的窗格、方向和 1 到 999 像素');
    act('pane.resize','--pane',p,'--direction',other,'--px',px);
  }
  const after=snapshot();
  requireOk(before.tab===after.tab&&before.space===after.space&&before.main===after.main,'主终端位置变化');
  requireOk(op==='park'?!after.pane:!!after.pane,'未确认显示状态，保留现场');
  const delta=op==='show'?1:op==='park'?-1:0;
  requireOk(after.visible.length===before.visible.length+delta &&
    before.visible.filter(t=>t.terminal!==target).every(t=>after.visible.some(n=>n.terminal===t.terminal)),
    '窗格清单变化，请核对实际窗口');
  if(op==='show')act('pane.focus','--pane',after.main);
  return {key,operation:op,pane:after.pane,terminalCount:after.visible.length,
    verify:op==='resize'||op==='swap'?'请用 herdr-app status 或窗口画面确认几何结果':'已核对进程与可见性'};
}
if(import.meta.main){
  try{console.log(manage(process.argv.slice(2)));}
  catch(e){console.error(e.status!=null?'hc 或 Herdr App 调用失败，请检查本机终端和窗口':e.message,'不要重复创建或强制操作。');process.exitCode=1;}
}
