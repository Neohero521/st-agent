import { getContext } from '../../../extensions.js';
import { MODULE, BRIDGE_ID, DEFAULT_SETTINGS, settings, abortController, running, bridgeOnline, generateOverride, messages, currentView, setSettings, setAbortController, setRunning, setBridgeOnline, setMessages, setCurrentView, setGenerateOverride } from './index-state.js';
import { ctx, loadSettings, saveSettings, pingBridge, getProfiles, generateRawFn, getGenerateRaw, serializeHistory, rawGenerate } from './index-boot.js';
import { typewrite, MODEL_FIELD, buildChatPayload, streamChatCompletion } from './index-stream.js';
import { buildSystemPrompt } from './index-prompt.js';
import { parseToolCalls, repairJson, buildCall, extractFinal, sumChars, compactHistory, stepGenerate } from './index-loop.js';
import { HIGH_RISK_PATTERNS, RISK_META, riskOf, batchLines, executeTool, summarizeArgs, briefArgs } from './index-risk.js';
import { runAgent } from './index-agent.js';
import { html, buildPanel, bindPanel } from './index-ui.js';
import { buildMenuEntry, togglePanel, setBusy, updateStatus, addLog, addStreamingDraft } from './index-ui2.js';
import { registerChatTools } from './index-tools.js';

/** 停止键按下时把等待中的确认卡收掉：否则那个 Promise 永远不 resolve，面板会一直转圈 */
function bindAbort(signal, onAbort) {
    if (!signal) return () => {};
    if (signal.aborted) { onAbort(); return () => {}; }
    const handler = () => onAbort();
    signal.addEventListener('abort', handler, { once: true });
    return () => signal.removeEventListener('abort', handler);
}

/**
 * 计划卡：模型给了 <plan> 且本轮要写东西时，先把计划和待执行清单摆出来，
 * 用户点「按此执行」才真的往下走（写卡器 plan-mode 的同款语义：未批准不落盘）。
 */
export function askPlan(planText, calls, signal) {
    return new Promise(resolve => {
        let settled = false;
        const card = document.createElement('div');
        card.className = 'sta-log-item sta-plan-card';
        card.innerHTML = `
            <div class="sta-plan-head"><span class="sta-plan-icon">◇</span><span class="sta-plan-title">执行计划</span></div>
            <div class="sta-plan-body"></div>
            <div class="sta-plan-list"></div>
            <div class="sta-plan-actions">
                <button class="sta-btn ghost sta-plan-no">取消</button>
                <button class="sta-btn primary sta-plan-yes">按此执行</button>
            </div>`;
        card.querySelector('.sta-plan-body').textContent = planText || '（模型没有写计划说明）';

        const list = card.querySelector('.sta-plan-list');
        const pushRow = (toolName, args, label, isSub = false) => {
            const level = riskOf({ name: toolName, args });
            const row = document.createElement('div');
            row.className = `sta-plan-row ${RISK_META[level].cls}${isSub ? ' sta-plan-sub' : ''}`;
            row.innerHTML = '<span class="sta-plan-idx"></span><span class="sta-plan-tool"></span><span class="sta-risk-badge"></span><span class="sta-plan-target"></span>';
            row.querySelector('.sta-plan-idx').textContent = label;
            row.querySelector('.sta-plan-tool').textContent = toolName;
            const badge = row.querySelector('.sta-risk-badge');
            badge.classList.add(RISK_META[level].cls);
            badge.textContent = RISK_META[level].label;
            row.querySelector('.sta-plan-target').textContent = briefArgs(toolName, args);
            list.appendChild(row);
        };
        calls.forEach((call, i) => {
            pushRow(call.name, call.args, `${i + 1}.`);
            // 批处理把明细展开：用户要看到这里面到底动了哪几条
            if ((call.name === 'ops.plan' || call.name === 'ops.apply') && Array.isArray(call.args?.ops)) {
                call.args.ops.forEach(op => {
                    const inner = String(op?.tool || op?.name || '?');
                    pushRow(inner, op?.args || {}, '·', true);
                });
            }
        });

        currentView.log.appendChild(card);
        currentView.log.scrollTop = currentView.log.scrollHeight;

        let unbind = () => {};
        const done = value => {
            if (settled) return;
            settled = true;
            unbind();
            card.querySelectorAll('button').forEach(button => { button.disabled = true; });
            card.classList.add(value ? 'sta-plan-approved' : 'sta-plan-rejected');
            resolve(value);
        };
        unbind = bindAbort(signal, () => {
            if (settled) return;
            settled = true;
            card.querySelectorAll('button').forEach(button => { button.disabled = true; });
            card.classList.add('sta-plan-rejected');
            card.querySelector('.sta-plan-title').textContent = '已停止';
            resolve(false);
        });
        card.querySelector('.sta-plan-yes').addEventListener('click', () => done(true));
        card.querySelector('.sta-plan-no').addEventListener('click', () => done(false));
    });
}

/**
 * 批次确认：同一轮多个待批准操作只弹一次卡。
 * 返回 'all' | 'safe' | 'none'（safe = 只放行只读与普通写入，高危项跳过）。
 */
export function askApprovalBatch(entries, signal) {
    return new Promise(resolve => {
        let settled = false;
        const box = currentView.root.querySelector('.sta-approval');
        box.hidden = false;
        box.classList.add('sta-approval-batch');

        const text = box.querySelector('.sta-approval-text');
        text.innerHTML = '';
        const title = document.createElement('div');
        title.className = 'sta-approval-title';
        title.textContent = `本轮要执行 ${entries.length} 个操作，确认一次后整批放行：`;
        text.appendChild(title);

        const list = document.createElement('div');
        list.className = 'sta-approval-list';
        entries.forEach(({ call, level }, i) => {
            const row = document.createElement('div');
            row.className = `sta-approval-row ${RISK_META[level].cls}`;
            const name = document.createElement('span');
            name.className = 'sta-approval-name';
            name.textContent = `${i + 1}. ${call.name}`;
            const badge = document.createElement('span');
            badge.className = `sta-risk-badge ${RISK_META[level].cls}`;
            badge.textContent = RISK_META[level].label;
            const target = document.createElement('span');
            target.className = 'sta-approval-target';
            target.textContent = summarizeArgs(call.args);
            row.append(name, badge, target);
            list.appendChild(row);
        });
        text.appendChild(list);

        const actions = box.querySelector('.sta-approval-actions');
        let safeButton = box.querySelector('.sta-approval-safe');
        if (!safeButton) {
            safeButton = document.createElement('button');
            safeButton.className = 'sta-btn ghost sta-approval-safe';
            safeButton.textContent = '只执行安全的';
            actions.insertBefore(safeButton, actions.querySelector('.sta-allow'));
        }
        const hasRisky = entries.some(({ level }) => level > 2);
        safeButton.hidden = !hasRisky;

        const allow = box.querySelector('.sta-allow');
        const deny = box.querySelector('.sta-deny');

        let unbind = () => {};
        const cleanup = value => {
            if (settled) return;
            settled = true;
            unbind();
            box.hidden = true;
            box.classList.remove('sta-approval-batch');
            safeButton.remove();
            allow.removeEventListener('click', onAllow);
            deny.removeEventListener('click', onDeny);
            safeButton.removeEventListener('click', onSafe);
            resolve(value);
        };
        const onAllow = () => cleanup('all');
        const onSafe = () => cleanup('safe');
        const onDeny = () => cleanup('none');
        allow.addEventListener('click', onAllow);
        deny.addEventListener('click', onDeny);
        safeButton.addEventListener('click', onSafe);
        unbind = bindAbort(signal, () => cleanup('none'));
    });
}

export function askApproval(call, signal) {
    return new Promise(resolve => {
        let settled = false;
        const box = currentView.root.querySelector('.sta-approval');
        box.hidden = false;
        box.querySelector('.sta-approval-text').textContent = `待批准：${call.name}  ${summarizeArgs(call.args)}`;
        const allow = box.querySelector('.sta-allow');
        const deny = box.querySelector('.sta-deny');
        let unbind = () => {};
        const cleanup = value => {
            if (settled) return;
            settled = true;
            unbind();
            box.hidden = true;
            allow.removeEventListener('click', onAllow);
            deny.removeEventListener('click', onDeny);
            resolve(value);
        };
        const onAllow = () => cleanup(true);
        const onDeny = () => cleanup(false);
        allow.addEventListener('click', onAllow);
        deny.addEventListener('click', onDeny);
        unbind = bindAbort(signal, () => cleanup(false));
    });
}

/**
 * 计划批准卡（v1.22）：跟普通 askApproval 的区别是——这里必须让用户看到整份计划再按。
 * 只显示「plan.submit 2 条目」就让他批，等于盲签；正文用 textContent 塞进去保排版，
 * 不渲染 markdown（正文是模型写的，不给自己造一个 XSS 面）。
 */
export function askPlanReview(plan, signal) {
    return new Promise(resolve => {
        let settled = false;
        const box = currentView.root.querySelector('.sta-approval');
        const text = box.querySelector('.sta-approval-text');
        box.hidden = false;
        box.classList.add('sta-approval-plan');
        box.classList.remove('sta-approval-batch');

        text.innerHTML = '';
        const title = document.createElement('div');
        title.className = 'sta-approval-title';
        title.textContent = `计划待批准：${plan?.title || '(未命名)'}（rev ${plan?.revision || 0}）｜批准后才会放开写盘，拒绝则退回继续完善`;
        const body = document.createElement('div');
        body.className = 'sta-plan-body';
        const full = String(plan?.body || '');
        // v1.30：长计划默认折叠。正文太长时先给前 900 字 + 「展开全文」，
        // 让用户一眼看到计划开头就能判断，也不用滚十几屏才找到按钮。
        const FOLD = 900;
        if (!full.trim()) {
            // 兜底：模型不写正文就 plan.submit（或计划被清）时，别给一张没有任何字的空卡
            body.textContent = '（这份计划没有正文：模型提交时 body 是空的。点「否」退回，让它先 plan.write 把完整计划写完再提交。）';
            text.append(title, body);
        } else if (full.length > FOLD) {
            body.textContent = full.slice(0, FOLD) + '…';
            const more = document.createElement('button');
            more.className = 'sta-btn ghost sta-plan-more';
            more.textContent = `展开全文（${full.length} 字）`;
            more.addEventListener('click', () => {
                body.textContent = full;
                more.remove();
            });
            text.append(title, body, more);
        } else {
            body.textContent = full;
            text.append(title, body);
        }
        if (Array.isArray(plan?.items) && plan.items.length) {
            const items = document.createElement('div');
            items.className = 'sta-plan-items';
            items.textContent = plan.items.map((x, i) => `${i + 1}. ${x?.content || ''}`).join('\n');
            text.appendChild(items);
        }
        box.scrollIntoView?.({ block: 'nearest' });

        const allow = box.querySelector('.sta-allow');
        const deny = box.querySelector('.sta-deny');
        let unbind = () => {};
        const cleanup = value => {
            if (settled) return;
            settled = true;
            unbind();
            box.hidden = true;
            box.classList.remove('sta-approval-plan');
            allow.removeEventListener('click', onAllow);
            deny.removeEventListener('click', onDeny);
            resolve(value);
        };
        const onAllow = () => cleanup(true);
        const onDeny = () => cleanup(false);
        allow.addEventListener('click', onAllow);
        deny.addEventListener('click', onDeny);
        unbind = bindAbort(signal, () => cleanup(false));
    });
}

export function submitTask() {
    if (running) return;
    const text = currentView.input.value.trim();
    if (!text) return;
    currentView.input.value = '';
    currentView.input.style.height = 'auto';
    runAgent(text);
}

export function populateProfiles() {
    if (!currentView) return;
    const list = getProfiles();
    const sel = currentView.profileSel;
    sel.innerHTML = '';
    // 第一项永远是「当前酒馆 API」：直接用「API 连接」里配置的模型与密钥
    const current = document.createElement('option');
    current.value = "";
    const apiLabel = (() => {
        try {
            const c = ctx();
            // ST 1.13+ 把 oai_settings 改名成 chatCompletionSettings；
            // 模型名优先问 getChatCompletionModel()，它知道当前 source 该读哪个字段
            let model = '';
            try {
                model = typeof c.getChatCompletionModel === 'function' ? (c.getChatCompletionModel() || '') : '';
            } catch { model = ''; }
            if (!model) {
                const oai = c.chatCompletionSettings || c.oai_settings || {};
                model = oai.openai_model || '';
            }
            return `当前酒馆 API${model ? '（' + model + '）' : ''}`;
        } catch {
            return '当前酒馆 API';
        }
    })();
    current.textContent = apiLabel;
    sel.appendChild(current);

    for (const p of list) {
        const option = document.createElement('option');
        option.value = p.id;
        option.textContent = `${p.name || p.model || p.id}${p.model ? ' · ' + p.model : ''}`;
        sel.appendChild(option);
    }
    const valid = settings.profileId && list.some(p => p.id === settings.profileId);
    sel.value = valid ? settings.profileId : '';
    settings.profileId = sel.value;
}

export function syncSettingsUI() {
    if (!currentView) return;
    // 面板结构以后还会加字段：这里一律判空，避免某个控件缺失就把整条同步链打断
    if (currentView.maxSteps) currentView.maxSteps.value = settings.maxSteps;
    if (currentView.maxTokens) currentView.maxTokens.value = settings.maxTokens;
    currentView.root?.querySelectorAll('.sta-chip')?.forEach(btn => {
        btn.classList.toggle('is-on', Number(btn.dataset.tokens) === Number(settings.maxTokens));
    });
    if (currentView.policy) currentView.policy.value = settings.approval;
    if (currentView.streamMode) currentView.streamMode.value = settings.streamMode;
    if (currentView.usePreset) currentView.usePreset.checked = settings.usePreset !== false;
    if (currentView.genPreset) currentView.genPreset.checked = settings.genPresetMode === 'preset';
    if (currentView.chatContext) currentView.chatContext.checked = settings.chatContext !== false;
    if (currentView.chatTurns) currentView.chatTurns.value = Number(settings.chatContextTurns) || 8;
    if (currentView.presetLimit) currentView.presetLimit.value = Number(settings.presetCharLimit) || 0;
    if (currentView.planMode) currentView.planMode.checked = !!settings.planMode;
    if (currentView.batchConfirm) currentView.batchConfirm.checked = !!settings.batchConfirm;
    if (currentView.regTools) currentView.regTools.checked = !!settings.registerChatTools;
    if (currentView.quietMode) currentView.quietMode.checked = settings.quietMode !== false;
    const instr = currentView.root?.querySelector?.('.sta-instr');
    if (instr && !instr.matches(':focus')) instr.value = String(settings.instructions || '');
}
