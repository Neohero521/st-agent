import { CONTROL_TOOLS } from './tools-control.js';
import { RUNTIME_TOOLS } from './tools-runtime.js';
import { BRIDGE_TOOLS } from './tools-bridge.js';
import { TOOLS as PLAN_TOOLS } from './tools-plan.js';
import { TOOLS as SUB_TOOLS } from './tools-sub.js';
import { TOOLS as JOB_TOOLS } from './tools-jobs.js';
import { TOOLS as TEAM_TOOLS } from './tools-team.js';

export { BRIDGE_TOOLS };

/**
 * v1.61 起只保留最小 Agent 工具面：
 * - 通用宿主操控：runtime.info / th.* / st.command / js.eval / ui.reload
 * - Agent 运行时：计划、任务清单、目标、会话、spill、子任务、作业、任务板
 * - 可选桥接：fs.* / exec（仅安装 st-agent-bridge 后出现）
 *
 * 角色卡、世界书、预设、正则、脚本、变量、楼层等专用写卡 CRUD 已全部移除；
 * 需要这些宿主能力时由模型通过 th.call / st.command / js.eval 走真实接口。
 */
export const AGENT_TOOLS = [
    ...CONTROL_TOOLS,
    ...RUNTIME_TOOLS,
    ...PLAN_TOOLS,
    ...SUB_TOOLS,
    ...JOB_TOOLS,
    ...TEAM_TOOLS,
];

export const ST_TOOLS = AGENT_TOOLS;

export function activeTools() {
    return window.__staBridgeOnline ? [...AGENT_TOOLS, ...BRIDGE_TOOLS] : AGENT_TOOLS;
}

export function toolByName(name) {
    return activeTools().find(t => t.name === name) || null;
}

export function toolsPrompt() {
    return activeTools().map(t => {
        const params = Object.entries(t.params || {})
            .map(([k, v]) => `    ${k}: ${v}`)
            .join('\n');
        return [
            `- ${t.name}${t.kind === 'exec' || t.kind === 'dangerous' ? ' ⚠高危' : ''}`,
            `  ${t.desc}`,
            params ? `  参数:\n${params}` : '  参数: 无',
        ].join('\n');
    }).join('\n\n');
}
