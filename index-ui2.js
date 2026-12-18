import { getContext } from '../../../extensions.js';
import { MODULE, BRIDGE_ID, DEFAULT_SETTINGS, settings, abortController, running, bridgeOnline, generateOverride, messages, currentView, setSettings, setAbortController, setRunning, setBridgeOnline, setMessages, setCurrentView, setGenerateOverride, uiHooks } from './index-state.js';
import { ctx, loadSettings, saveSettings, pingBridge, getProfiles, generateRawFn, getGenerateRaw, serializeHistory, rawGenerate } from './index-boot.js';
import { typewrite, MODEL_FIELD, buildChatPayload, streamChatCompletion } from './index-stream.js';
import { buildSystemPrompt } from './index-prompt.js';
import { parseToolCalls, repairJson, buildCall, extractFinal, stripToolMarkup, sumChars, compactHistory, stepGenerate } from './index-loop.js';
import { HIGH_RISK_PATTERNS, RISK_META, riskOf, batchLines, executeTool, summarizeArgs, briefArgs } from './index-risk.js';
import { runAgent } from './index-agent.js';
import { html, buildPanel, bindPanel } from './index-ui.js';
import { askPlan, askApprovalBatch, askApproval, submitTask, populateProfiles, syncSettingsUI } from './index-ui3.js';
import { registerChatTools } from './index-tools.js';
import { paintMarkdown } from './markdown.js';

/** 用户是不是还贴着底部在看。贴底才自动滚——不然往上翻历史会被一直拽回来。 */
function nearBottom(el) {
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
}

function stickToBottom(force = false) {
    const log = currentView && currentView.log;
    if (!log) return;
    if (force || nearBottom(log)) log.scrollTop = log.scrollHeight;
}

let menuObserver = null;
let menuDelegationBound = false;

/**
 * 魔法棒菜单点击入口。
 *
 * 移动端 ST 的扩展菜单会经过 Popper、键盘可交互化和全局 html 关闭逻辑，
 * 个别 WebView 上直接挂在条目上的 click 可能在菜单重绘/节点替换后丢失。
 * 因此在 document 捕获阶段做一次事件委托；togglePanel(true) 本身幂等。
 */
function bindMenuDelegation() {
    if (menuDelegationBound) return;
    menuDelegationBound = true;
    document.addEventListener('click', event => {
        const item = event.target?.closest?.('.sta-menu-item');
        if (!item) return;
        event.preventDefault();
        openAgentPanelFromMenu();
    }, true);
}

function openAgentPanelFromMenu() {
    try {
        if (!currentView?.panel || !currentView?.root?.isConnected) {
            // 启动中途失败 / 扩展重载留下残根时，菜单仍应能把面板重建出来。
            document.querySelectorAll('.sta-root').forEach(node => node.remove());
            buildPanel();
        }
        togglePanel(true);
    } catch (error) {
        console.error('[st-agent] 魔法棒入口打开面板失败：', error);
        // 最后兜底：至少把错误暴露出来，避免手机端表现为“点了没反应”。
        try {
            window.alert?.(`ST Agent 面板打开失败：${error?.message || error}`);
        } catch { /* alert 不可用时只保留 console */ }
    }
}

export function buildMenuEntry() {
    bindMenuDelegation();
    const menu = document.getElementById('extensionsMenu');
    if (!menu) {
        setTimeout(buildMenuEntry, 600);
        return;
    }
    if (!menu.querySelector('.sta-menu-item')) {
        const item = document.createElement('div');
        item.className = 'list-group-item flex-container flexGap5 interactable sta-menu-item';
        item.setAttribute('role', 'button');
        item.setAttribute('tabindex', '0');
        item.innerHTML = '<div class="fa-solid fa-wand-magic-sparkles extensionsMenuExtensionButton"></div><span>ST Agent</span>';
        item.title = 'ST Agent · 在酒馆内自主执行的 Agent';
        item.setAttribute('aria-label', '打开 ST Agent');
        menu.appendChild(item);
    }
    if (menuObserver) menuObserver.disconnect();
    menuObserver = new MutationObserver(() => {
        if (!document.getElementById('extensionsMenu')?.querySelector('.sta-menu-item')) {
            buildMenuEntry();
        }
    });
    menuObserver.observe(menu, { childList: true });
}

export function togglePanel(open) {
    const { panel, root } = currentView;
    panel.classList.toggle('sta-open', open);
    root.classList.toggle('sta-panel-open', open);
    panel.setAttribute('aria-hidden', String(!open));
    document.body.classList.toggle('sta-lock', open);
    if (open && !matchMedia('(max-width: 720px)').matches) currentView.input.focus();
}

export function setBusy(busy) {
    currentView.send.hidden = busy;
    currentView.stop.hidden = !busy;
    currentView.input.disabled = busy;
}

import { getPlan } from './index-plan.js';

export function paintPlanChip() {
    if (!currentView) return;
    const chip = currentView.root.querySelector('.sta-plan-chip');
    if (!chip) return;
    const p = getPlan();
    if (!p || !p.body) { chip.hidden = true; chip.textContent = ''; chip.className = 'sta-plan-chip'; return; }
    const label = { draft: '计划·草稿', pending: '计划·待批', approved: '计划·已批', rejected: '计划·退回' }[p.status] || '计划';
    chip.hidden = false;
    chip.textContent = label;
    chip.className = `sta-plan-chip sta-plan-${p.status}`;
}

export function paintSubChip() {
    if (!currentView) return;
    const chip = currentView.root.querySelector('.sta-sub-chip');
    if (!chip) return;
    let subs = [];
    try { subs = uiHooks.listSub ? uiHooks.listSub() : []; } catch { subs = []; }
    const running = subs.filter(s => s.status === 'running').length;
    if (!running) { chip.hidden = true; chip.textContent = ''; return; }
    chip.hidden = false;
    chip.textContent = `子任务 ${running}`;
}

export function updateStatus(text) {
    if (!currentView) return;
    currentView.status.textContent = text;
    currentView.root.classList.toggle('sta-offline', /离线|失败/.test(text));
    paintPlanChip();
    paintSubChip();
}

export function addLog(type, text, meta = '', state = '', level = 0) {
    const entry = document.createElement('div');
    entry.className = `sta-log-item sta-${type} ${state ? 'sta-' + state : ''} ${level ? RISK_META[level].cls : ''}`;
    const head = document.createElement('div');
    head.className = 'sta-log-head';
    head.textContent = type === 'user' ? '你' : type === 'final' ? 'Agent' : type === 'plan' ? '计划' : type === 'error' ? '异常' : '工具';
    if (level) {
        const badge = document.createElement('span');
        badge.className = `sta-risk-badge ${RISK_META[level].cls}`;
        badge.textContent = RISK_META[level].label;
        head.appendChild(badge);
    }
    const body = document.createElement('div');
    body.className = 'sta-log-body';
    body.textContent = text;
    entry.append(head, body);

    let details = null;
    const api = {
        setResult(payload, ok) {
            if (!details) {
                details = document.createElement('details');
                details.className = 'sta-tool-result';
                details.innerHTML = '<summary>查看结果</summary>';
                const pre = document.createElement('pre');
                details.appendChild(pre);
                entry.appendChild(details);
            }
            details.querySelector('pre').textContent = payload;
            entry.classList.toggle('sta-tool-ok', ok);
            entry.classList.toggle('sta-tool-fail', !ok);
            body.textContent = text;
            entry.dataset.status = ok ? 'ok' : 'fail';
        },
        // 写类工具同步完酒馆界面后打个小标：用户一眼确认"确实刷了，不用再手动刷新"
        setRefresh(list) {
            if (!Array.isArray(list) || !list.length) return;
            const tag = document.createElement('div');
            tag.className = 'sta-refresh-note';
            tag.textContent = '已同步界面：' + list.join('、');
            entry.appendChild(tag);
        },
    };
    if (type === 'final') {
        paintMarkdown(body, text);
        if (meta) {
            const metaEl = document.createElement('div');
            metaEl.className = 'sta-log-meta';
            metaEl.textContent = meta;
            body.appendChild(metaEl);
        }
    } else if (meta) {
        body.textContent = `${text}  ${meta}`;
    }
    // 第一条运行时日志出现时，移除空会话引导卡（回放走 renderSessionLog 重建，不经过这里）
    currentView.log?.querySelector('.sta-empty')?.remove();
    currentView.log.appendChild(entry);
    stickToBottom();
    return api;
}

export function addStreamingDraft() {
    const el = document.createElement('div');
    el.className = 'sta-log-item sta-stream';
    el.innerHTML = `
        <div class="sta-log-head">Agent<span class="sta-stream-tag" hidden></span></div>
        <details class="sta-reasoning" hidden>
            <summary><span class="sta-reasoning-glow"></span><span class="sta-reasoning-title">思考中…</span></summary>
            <div class="sta-reasoning-body"></div>
        </details>
        <div class="sta-log-body"><span class="sta-caret"></span></div>`;
    currentView.log.appendChild(el);
    stickToBottom(true);

    const body = el.querySelector('.sta-log-body');
    const caret = el.querySelector('.sta-caret');
    const tag = el.querySelector('.sta-stream-tag');
    const reasoningBox = el.querySelector('.sta-reasoning');
    const reasoningTitle = el.querySelector('.sta-reasoning-title');
    const reasoningBody = el.querySelector('.sta-reasoning-body');

    const timer = setInterval(() => stickToBottom(), 200);
    let firstText = true;
    let pendingText = '';
    let paintFrame = 0;
    const flushPaint = () => {
        paintFrame = 0;
        // 流式阶段模型可能正在写未闭合的 tool_call；先剥协议块，避免把原始 JSON 当正文排版。
        paintMarkdown(body, stripToolMarkup(pendingText));
    };

    const api = {
        setText(text) {
            pendingText = String(text || '');
            body.classList.add('sta-md-live');
            if (!paintFrame && typeof requestAnimationFrame === 'function') {
                paintFrame = requestAnimationFrame(flushPaint);
            } else if (!paintFrame) {
                paintMarkdown(body, pendingText);
            }
            // 正文首字到达：思考行折叠，目光让给正文
            if (firstText && text) {
                firstText = false;
                if (!reasoningBox.hidden) {
                    reasoningBox.open = false;
                    reasoningBox.classList.add('sta-reasoning-done');
                    reasoningTitle.textContent = '思考过程';
                }
            }
        },
        setReasoning(text, done) {
            if (!text) return;
            if (reasoningBox.hidden) {
                reasoningBox.hidden = false;
                reasoningBox.open = true;
            }
            reasoningBody.textContent = text;
            if (done) {
                reasoningBox.classList.add('sta-reasoning-done');
                reasoningTitle.textContent = '思考过程';
            } else {
                // running 摘要：取最后一行，够长就截尾
                const tail = String(text).trim().split(String.fromCharCode(10)).filter(Boolean).pop() || '';
                reasoningTitle.textContent = tail.length > 48 ? '…' + tail.slice(-46) : (tail || '思考中…');
            }
        },
        finish(streamed) {
            if (streamed) {
                tag.hidden = false;
                tag.textContent = '流式';
            }
        },
        /**
         * 收尾：keep=true 保留正文（最终回复），keep=false 移除草稿（含 tool_call 的中间稿），
         * 但把思考行折叠成一条独立日志，不打断阅读。
         */
        finalize({ keep = false, text = '', reasoning = '' } = {}) {
            clearInterval(timer);
            if (paintFrame) cancelAnimationFrame(paintFrame);
            paintFrame = 0;
            body.classList.remove('sta-md-live');
            caret.remove();
            if (keep) {
                paintMarkdown(body, text);
                // 没有思考内容就整块摘掉：留着空的 details 会在卡片里撑出一段空白
                if (!reasoningBox.hidden && reasoning) {
                    reasoningBox.open = false;
                    reasoningBox.classList.add('sta-reasoning-done');
                    reasoningTitle.textContent = '思考过程';
                } else {
                    reasoningBox.remove();
                }
                el.classList.remove('sta-stream');
                el.classList.add('sta-final');
                return;
            }
            el.remove();
            if (reasoning) {
                const item = document.createElement('details');
                item.className = 'sta-log-item sta-reasoning-item';
                item.innerHTML = '<summary><span class="sta-reasoning-title">思考过程</span></summary><div class="sta-reasoning-body"></div>';
                item.querySelector('.sta-reasoning-body').textContent = reasoning;
                currentView.log.appendChild(item);
                stickToBottom();
            }
        },
        cleanup() {
            clearInterval(timer);
            if (paintFrame) cancelAnimationFrame(paintFrame);
            body.classList.remove('sta-md-live');
            caret.remove();
            el.remove();
        },
    };
    return api;
}
