// 模块求值标记：用来区分「模块没执行」和「执行后初始化失败」
try { document.documentElement.dataset.staMod = String(Date.now()); } catch (e) {}

import { getContext } from '../../../extensions.js';
import { MODULE, BRIDGE_ID, DEFAULT_SETTINGS, settings, abortController, running, bridgeOnline, generateOverride, messages, currentView, setSettings, setAbortController, setRunning, setBridgeOnline, setMessages, setCurrentView, setGenerateOverride, uiHooks } from './index-state.js';
import { ctx, loadSettings, saveSettings, pingBridge, getProfiles, generateRawFn, getGenerateRaw, serializeHistory, rawGenerate } from './index-boot.js';
import { typewrite, MODEL_FIELD, buildChatPayload, streamChatCompletion } from './index-stream.js';
import { buildSystemPrompt } from './index-prompt.js';
import { parseToolCalls, repairJson, buildCall, extractFinal, sumChars, compactHistory, stepGenerate } from './index-loop.js';
import { HIGH_RISK_PATTERNS, RISK_META, riskOf, batchLines, executeTool, summarizeArgs, briefArgs } from './index-risk.js';
import { runAgent } from './index-agent.js';
import { html, buildPanel, bindPanel } from './index-ui.js';
import { buildMenuEntry, togglePanel, setBusy, updateStatus, addLog, addStreamingDraft, paintPlanChip, paintSubChip } from './index-ui2.js';
import { askPlan, askApprovalBatch, askApproval, askPlanReview, submitTask, populateProfiles, syncSettingsUI } from './index-ui3.js';
import { setSubSink, listSubs } from './index-sub.js';
import { registerChatTools, clearStaleInjectPrompts, syncChatTools, purgeChatTools, chatToolState } from './index-tools.js';
import { enforceQuiet, scanIsolation, cleanIsolation } from './adv-lib-isolation.js';
import { initSessions, flushSessions, getActiveSession, getSession, createSession, installSessionPersistence } from './index-sessions.js';
import { toolByName, toolsPrompt, activeTools } from './tools.js';
import { ADV_TOOLS, advToolByName, advToolsPrompt, helperInfo } from './adv-tools.js';

/* ------------------------------ 初始化 ------------------------------ */

export async function refreshBridgeState() {
    const online = await pingBridge();
    const th = helperInfo();
    if (currentView) {
        const parts = ['酒馆内工具（角色卡 / 世界书 / 聊天 / 变量 / 注入 / 正则 / STscript）'];
        if (th.online) parts.push(`酒馆助手 v${th.version}（脚本树可控）`);
        if (online) parts.push('磁盘桥接（任意文件 + 命令）');
        currentView.root.querySelector('.sta-bridge-state').textContent = parts.join(' + ');
        updateStatus('就绪');
    }
    return online;
}

export function initialize() {
    loadSettings();
    // 调试 / 二次开发出口
    // 跨层钩子（见 index-state 的 uiHooks 注释）：避免底层模块反向 import UI 绕成依赖环
    uiHooks.askApproval = askApproval;
    uiHooks.askPlanReview = askPlanReview;
    uiHooks.getSession = getActiveSession;
    uiHooks.flush = flushSessions;
    uiHooks.paintPlan = paintPlanChip;
    uiHooks.paintSub = paintSubChip;
    uiHooks.listSub = listSubs;

    // 子任务完成通知的本地等价：结论写进父会话，下一轮 historyForContext 就能看见（DSH 的完成通知）
    setSubSink((parentId, sub) => {
        const session = getSession(parentId) || getActiveSession();
        if (!session) return;
        const head = sub.status === 'done' ? '完成' : sub.status === 'failed' ? '失败' : sub.status;
        const body = String(sub.result || sub.error || '').trim();
        const entry = {
            role: 'assistant',
            kind: 'final',
            content: `[子任务 ${sub.name}] ${head}（${sub.steps} 步 / ${sub.toolsUsed} 次工具）\n${body}`.slice(0, 4000),
            meta: `sub:${sub.name}`,
        };
        session.messages.push(entry);
        session.updatedAt = Date.now();
        try { flushSessions(); } catch { /* 卸载路径不抛 */ }
        try {
            if (currentView && currentView.log && currentView.log.dataset.sessId === session.id) {
                addLog('final', `子任务 ${sub.name} ${head}：${body.slice(0, 400) || '（无输出）'}`, `${sub.steps} 步`);
            }
        } catch { /* 面板没建时忽略 */ }
    });

    window.STAgent = {
        run: runAgent,
        executeTool,
        parseToolCalls,
        get tools() { return [...activeTools(), ...ADV_TOOLS]; },
        mockGenerate: fn => { setGenerateOverride(typeof fn === 'function' ? fn : null); },
        get settings() { return settings; },
        stop: () => abortController?.abort(),
        open: () => togglePanel(true),
        close: () => togglePanel(false),
        riskOf,
        // 聊天内工具：默认不注册；state 看当前有没有附着到聊天请求、purge 一键清掉
        chatTools: { state: () => chatToolState(), sync: () => syncChatTools(), purge: () => purgeChatTools() },
        // v1.55 隔离：scan 看这个扩展有没有漏进正常聊天；clean 收拾干净；restore 还原预设
        isolate: { scan: () => scanIsolation(), clean: opts => cleanIsolation(opts || {}), quiet: () => enforceQuiet() },
        streamChat: (list, handlers) => streamChatCompletion(list, handlers),
        askPlan,
        askApprovalBatch,
        sessions: {
            list: () => getActiveSession(),
            create: title => createSession(title),
        },
    };
    // 先清掉可能残留的聊天内工具注册与全局注入：旧版本会把 244 个工具注册进 ST 的
    // ToolManager，只要预设勾了「函数调用」，正常角色卡聊天每一轮都会带着这些工具定义。
    try {
        registerChatTools();
        // v1.55：启动即静默——ToolManager 注册 + extensionPrompts 自己的注入槽一起清。
        // 这两条是「别的输入框发出去的内容被插件带偏」的主要通道，不需要用户先发现再点清理。
        enforceQuiet();
        clearStaleInjectPrompts();
    } catch { /* 清不动不影响面板 */ }
    if (!settings.enabled) return;
    const existingRoot = document.querySelector('.sta-root');
    if (existingRoot) {
        // 幂等：正常重复加载不叠加面板；但若上一次启动在 bind 后、菜单注册前中断，
        // 不能因为残根直接 return，否则手机魔法棒里永远没有入口。
        if (currentView?.panel?.isConnected) {
            buildMenuEntry();
            return;
        }
        existingRoot.remove();
    }
    buildPanel();
    // 菜单入口优先于会话恢复/模型列表等非关键路径；旧会话数据异常不能让手机端打不开面板。
    buildMenuEntry();
    try {
        initSessions();
        installSessionPersistence();
        window.addEventListener('beforeunload', flushSessions);
    } catch (error) {
        console.error('[st-agent] 会话恢复失败，面板仍可使用：', error);
    }
    try {
        populateProfiles();
        syncSettingsUI();
    } catch (error) {
        console.error('[st-agent] 设置界面初始化失败，面板仍可使用：', error);
    }
    // 预设是被插件影响得最狠的一条：preset.promptAdd/Edit 改的是「当前预设」，
    // 而任何输入框发出的请求都用这份预设。启动时扫一次，有残留就在面板里说清楚怎么清。
    try {
        const leaks = scanIsolation();
        if (leaks.total > 0) {
            addLog('warn', `隔离自检：有 ${leaks.total} 处本插件产物可能影响正常聊天（约 ${leaks.leak_chars} 字符/轮）。在面板里跑 st.isolate {"action":"clean","deep":true,"confirm":true} 清理，或用设置里的「一键清理残留」。`);
        }
    } catch { /* 自检失败不影响使用 */ }
    refreshBridgeState().then(() => registerChatTools());

    // 打开扩展设置面板时同步
    const settingsHost = document.getElementById('extensions_settings');
    if (settingsHost) {
        const card = document.createElement('div');
        card.className = 'sta-settings-card';
        card.innerHTML = '<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header"><b>ST Agent</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><p>打开面板：桌面端点右下角「Agent」悬浮球；手机端点输入框上方的魔杖菜单 → ST Agent。</p><p>模型默认用酒馆「API 连接」里配的当前 API，不需要另建连接配置。</p><p>任意磁盘读写与 shell 需额外安装可选插件 <code>st-agent-bridge</code>（config.yaml 设 <code>enableServerPlugins: true</code>）。</p></div></div>';
        settingsHost.appendChild(card);
    }
}

/**
 * 启动。
 *
 * 这里不用 jQuery(...) 包一层：酒馆 1.19 起前端脚本的注入时机前移，
 * 模块求值时全局 jQuery 可能还没挂上，`jQuery is not defined` 会让整个模块
 * 在顶层就抛掉——表现就是「扩展列表里有 ST Agent，但面板/悬浮球一个都不出现」，
 * 而且控制台看不出是谁的锅。改成原生 DOM ready + 上下文就绪重试，与 jQuery 无关。
 */
let bootAttempts = 0;

function contextReady() {
    try {
        if (typeof getContext !== 'function') return false;
        const c = getContext();
        return !!(c && typeof c === 'object');
    } catch { return false; }
}

function boot() {
    if (window.__staBooted) return;
    try {
        if (!contextReady()) throw new Error('酒馆上下文还没就绪');
        initialize();
        window.__staBooted = true;
        console.log('[st-agent] booted. panel =', !!document.querySelector('.sta-panel'));
    } catch (error) {
        bootAttempts += 1;
        if (bootAttempts <= 6) {
            // 400ms / 800ms / 1.2s… 逐次退避，最多 6 次；手机端弱机冷启动也够用
            setTimeout(boot, 400 * bootAttempts);
        } else {
            console.error('[st-agent] 初始化失败：', error);
        }
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
    boot();
}

// 极端情况：ST 把脚本注入到还没建好的 body 上（1.19 的 extensions 注入时序），
// 模块虽执行了但 DOM 不完整。再排一次到 window load，幂等，重复调用无副作用。
window.addEventListener('load', () => { setTimeout(boot, 0); }, { once: true });
