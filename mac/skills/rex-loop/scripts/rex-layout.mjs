#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { getContext } from './rex-context.mjs';
import { panesForCount, parseLayoutTree, resizePlan } from './rex-geometry.mjs';

export const HELP = `Pi 工具调用速查（示例放在工具调用里，不是 shell 命令）
后台  subagent({agent:'scout',task:'目标和验收条件',async:true})
并行  subagent({workflow:'parallel',args:{tasks:[{agent:'scout',task:'A'},{agent:'scout',task:'B'}]},async:true})
可见  subagent({agent:'worker',task:'目标和验收条件',label:'执行',async:true,options:{machine:'local'}})
并排  rex_loop({action:'layout',run:'本会话返回的 run ID',side:'right',ratio:60})
核对  subagent({action:'status',id})  活跃时补充指令 subagent({action:'steer',id,message})
暂停  subagent({action:'interrupt',id})  恢复 subagent({action:'resume',id,message})  终止 subagent({action:'stop',id})
详情  subagent({action:'guide',options:{topic:'tool-reference'}})
顶层用 async:true。workflow 子步骤默认省略 async 等最终结果，仅需启动回执才传 true。禁用前台派发。
用户明确要求可见或接管才用 local。明确要求并排时，拿到本次原生 run ID 后调一次 layout，失败保留原 tab。
主 tab 先用 rex_loop({action:'context'}) 核对。仅默认名用 rex_loop({action:'rename',name:'🔎 任务概要'}) 同步命名，用户指定优先。子代理不改名。
独立调查可并行。完成靠通知，不轮询。恢复后用新 ID。权限未就绪、派发失败或结果未知时停止受影响分支并报告，不盲重派、不静默切换模型或后端。
独立空终端  bun ~/.pi/agent/skills/rex-loop/scripts/rex-layout.mjs --plan 4
明确要求后用 --panes 2|3|4 指定总数。只在当前主 pane 右侧增加空终端，不启动代理。`;

const near = (a,b) => Number.isFinite(a) && Math.abs(a-b) < .02;
function inspect(c, expected) {
  if (!c.ok || !c.block_id || !c.session_id || !c.window_id || c.layers?.length !== 1 || c.layers[0].kind !== 'tiled') throw Error('无法确认当前单层平铺窗口');
  const { layout, blocks } = c.layers[0];
  const n = blocks.length;
  const target = expected ?? panesForCount(n);
  if (n < 1 || n > 4 || !target) throw Error('仅支持 1 至 4 个窗格');
  let node = layout;
  const ids = [];
  for (const [i,ratio] of target.entries()) {
    const s = node?.split;
    if (s?.direction !== (i ? 'vertical' : 'horizontal') || !near(s.ratio,ratio)) throw Error('布局或比例已变化，保留当前窗口');
    ids.push(s.before?.block_id);
    node = s.after;
  }
  ids.push(node?.block_id);
  if (ids.length !== n || ids[0] !== c.block_id || new Set(ids).size !== n || !ids.every(id => id && blocks.some(b=>b.block_id===id))) throw Error('主窗格或窗格清单不匹配');
  return ids;
}

function rex(args) {
  const out = execFileSync('rex',args,{encoding:'utf8',timeout:10000});
  return out.trim() ? JSON.parse(out) : {};
}

const RESIZE_REQUIRED = ['session_id','direction','before_block_id','after_block_id','ratio'];

export async function arrange(total, apply, context = getContext, call = rex) {
  if (![2,3,4].includes(total)) throw Error('总窗格数只能为 2、3 或 4');
  const initial = await context();
  const ids = inspect(initial);
  const {session_id: session, window_id: win, block_id: main} = initial;
  if (ids.length > total) throw Error('不会关闭现有窗格');
  const plan = {current: ids.length, target: total, add: total - ids.length};
  if (!apply || !plan.add) return plan;
  const verify = async expected => {
    const now = await context();
    if (now.session_id !== session || now.window_id !== win || now.block_id !== main || inspect(now, expected).join() !== ids.join()) throw Error('窗口或顺序变化，已停止');
  };
  let schemaChecked = false;
  while (ids.length < total) {
    await verify();
    const created = call(['split','-s',session,'-b',ids.at(-1),ids.length === 1 ? '--split=right' : '--split=below','--ratio','50','--focus=false','-c',process.cwd(),'--json']);
    if (created.block_ids?.length !== 1 || !created.block_ids[0]) throw Error('创建结果不明');
    ids.push(created.block_ids[0]);
    // 共享几何（rex-geometry.mjs）：把偏离目标比例的 split 调回，先深后浅。
    const now = await context();
    if (now.session_id !== session || now.window_id !== win || now.block_id !== main) throw Error('窗口或顺序变化，已停止');
    const step = resizePlan(parseLayoutTree(now.layers?.[0]?.layout), main);
    if (step.shape !== 'canonical') throw Error('布局形状不符合预期，保留当前窗口');
    if (step.resizes.length) {
      if (!schemaChecked) {
        const schema = call(['api','describe','session.resize_pane','--json']).input_schema;
        if (!RESIZE_REQUIRED.every(k=>schema?.required?.includes(k))) throw Error('Rex 不支持预期的比例调整接口');
        schemaChecked = true;
      }
      for (const r of step.resizes) {
        call(['api','call','-s',session,'session.resize_pane',JSON.stringify({before_block_id:r.before_block_id,after_block_id:r.after_block_id,direction:r.direction,ratio:r.ratio})]);
      }
    }
    await verify();
  }
  return { ...plan, verified: ids.length };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    if (!args.length || (args.length === 1 && ['--help','-h'].includes(args[0]))) console.log(HELP);
    else {
      if (args.length !== 2 || !['--plan','--panes'].includes(args[0]) || !/^[234]$/.test(args[1])) throw Error('用 --help 查看用法');
      if (process.env.PI_LOOP_ROLE === 'peer' || process.env.PI_SUBAGENT_CHILD === '1') throw Error('子代理不可调整布局');
      console.log(await arrange(Number(args[1]),args[0]==='--panes'));
    }
  } catch (e) { console.error(e.message, '请核对现有窗格，不要自动重试。'); process.exitCode=1; }
}
