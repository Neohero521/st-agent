import { MODULE, BRIDGE_ID, DEFAULT_SETTINGS, settings, abortController, running, bridgeOnline, generateOverride, messages, currentView, setSettings, setAbortController, setRunning, setBridgeOnline, setMessages, setCurrentView, setGenerateOverride } from './index-state.js';
import { ctx, loadSettings, saveSettings, pingBridge, getProfiles, generateRawFn, getGenerateRaw, serializeHistory, rawGenerate } from './index-boot.js';
import { typewrite, MODEL_FIELD, buildChatPayload, streamChatCompletion } from './index-stream.js';
import { buildSystemPrompt } from './index-prompt.js';
import { parseToolCalls, repairJson, buildCall, extractFinal, sumChars, compactHistory, stepGenerate } from './index-loop.js';
import { runAgent } from './index-agent.js';
import { html, buildPanel, bindPanel } from './index-ui.js';
import { buildMenuEntry, togglePanel, setBusy, updateStatus, addLog, addStreamingDraft } from './index-ui2.js';
import { askPlan, askApprovalBatch, askApproval, submitTask, populateProfiles, syncSettingsUI } from './index-ui3.js';
import { registerChatTools } from './index-tools.js';
import { toolByName, activeTools } from './tools.js';
import { planGate } from './index-plan.js';
import { unknownToolHint } from './index-agent-policy.js';

/* ------------------------------ 风险分级 ------------------------------ */

// 风险 3 = 高危（删除 / 整本覆盖 / 改设置 / 执行命令），2 = 写入，1 = 只读
export const HIGH_RISK_PATTERNS = [
    /^th\.call$/,
    /^js\.eval$/,
    /^st\.command$/,
    /^exec$/,
    /^fs\.(write|edit|copy)$/,
];

export const RISK_META = {
    3: { label: '高危', cls: 'sta-risk-3' },
    2: { label: '写入', cls: 'sta-risk-2' },
    1: { label: '只读', cls: 'sta-risk-1' },
};

export function riskOf(call) {
    const tool = toolByName(call.name);
    let level = tool?.kind === 'dangerous' || tool?.kind === 'exec' ? 3 : tool?.kind === 'write' ? 2 : 1;
    if (HIGH_RISK_PATTERNS.some(re => re.test(call.name))) level = 3;
    return level;
}

export function batchLines(calls) {
    return calls.map((call, i) => {
        const level = riskOf(call);
        return `${i + 1}. ${call.name}  ·  ${RISK_META[level].label}  ·  ${summarizeArgs(call.args)}`;
    }).join('\n');
}

/* 重复调用熔断：同一个工具 + 同一份参数 60 秒内第 3 次起直接挡回。
   典型场景是「装扩展失败 → 连删 5 次」「同一个写接口反复重试」——这些不会产生新结果，
   只会让面板一直转、把一轮任务拖成几分钟，用户看到的就是卡死。 */
const _recentCalls = new Map();
function _callFingerprint(name, args) {
    try { return name + '|' + JSON.stringify(args || {}).slice(0, 240); } catch { return name + '|?'; }
}
function circuitBreaker(name, args) {
    const key = _callFingerprint(name, args);
    const now = Date.now();
    if (_recentCalls.size > 60) {
        for (const [k, v] of _recentCalls) if (now - v.first > 120000) _recentCalls.delete(k);
    }
    const ent = _recentCalls.get(key);
    if (!ent || now - ent.first > 60000) {
        _recentCalls.set(key, { first: now, count: 1 });
        return null;
    }
    ent.count += 1;
    if (ent.count >= 3) {
        return {
            ok: false,
            blocked: true,
            reason: `同一个调用（${name}，参数相同）在 60 秒内已是第 ${ent.count} 次，已熔断：重复执行不会产生新结果`,
            hint: '先看上一轮返回的真实内容再决定下一步；如果是安装/删除扩展失败，不要靠反复调用重试 —— 把失败原因和现状告诉用户。',
        };
    }
    return null;
}

export async function executeTool(call) {
    const tool = toolByName(call.name);
    if (!tool) {
        const allNames = activeTools().map(t => t && t.name).filter(Boolean);
        throw new Error(unknownToolHint(call.name, allNames));
    }
    if (call.parseError) throw new Error(`参数不是合法 JSON：${call.parseError}`);

    const tripped = circuitBreaker(call.name, call.args);
    if (tripped) return tripped;

    // 计划门（v1.22）：计划模式下、这份计划还没批准时，写类工具直接挡回。
    // DSH 的 plan-mode 明确只做「软引导」不拦工具；手机端模型爱抢跑，所以这里反过来硬拦——只读工具照常放行。
    try {
        const gate = planGate(call.name, riskOf(call));
        if (gate) return gate;
    } catch (e) {
        console.warn('[st-agent] 计划门异常（放行）：', e && e.message);
    }

    return await tool.run(call.args || {});
}

export function summarizeArgs(args) {
    try {
        const s = JSON.stringify(args);
        return s.length > 160 ? s.slice(0, 160) + '…' : s;
    } catch {
        return String(args);
    }
}

/** 计划卡用的人类可读目标：能读懂"改哪儿"比看一坨 JSON 有用 */
export function briefArgs(name, args) {
    const a = args && typeof args === 'object' ? args : {};
    if (name === 'ops.plan' || name === 'ops.apply') {
        const n = Array.isArray(a.ops) ? a.ops.length : 0;
        return `${n} 条操作`;
    }
    if (a.name && a.comment) return `${a.name} / ${a.comment}`;
    if (a.name && a.newName) return `${a.name} → ${a.newName}`;
    if (a.path) return String(a.path);
    if (a.scriptName) return String(a.scriptName);
    if (a.name) return String(a.name);
    return summarizeArgs(args);
}
