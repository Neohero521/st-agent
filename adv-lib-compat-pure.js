/**
 * 双端兼容层（纯函数，零 ST / 零浏览器依赖）。
 *
 * 这一层只做三件事，全部可被 node:test 直接覆盖：
 *   1. 版本解析与比较（SillyTavern 1.19.x / 酒馆助手 4.13.x 的口径）；
 *   2. TavernHelper 能力注册表（哪个函数属于哪个域，缺哪个就降级到哪条通道）；
 *   3. 通道计划（每个域按「酒馆助手 API → 原生前端 API → REST 端点」排优先级）。
 *
 * 运行时探针在 adv-lib-compat.js；这里不 import 任何 ST 模块，避免测试与被测代码互相拖死。
 */

export const ST_BASELINE = '1.19.1';
export const JSR_BASELINE = '4.13.1';
export const ST_MIN = '1.12.0';
export const JSR_MIN = '4.0.0';

/** '4.13.1-beta.2' → [4, 13, 1]；解析不了给 null */
export function parseVersion(input) {
    if (input === null || input === undefined) return null;
    if (Array.isArray(input)) return input.map(Number);
    const m = String(input).trim().match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
}

/** a<b → -1，a=b → 0，a>b → 1；任一侧解析不了按 0 处理（未知版本不阻断） */
export function cmpVersion(a, b) {
    const pa = parseVersion(a) || [0, 0, 0];
    const pb = parseVersion(b) || [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) < (pb[i] || 0)) return -1;
        if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    }
    return 0;
}

export function gteVersion(a, b) {
    return cmpVersion(a, b) >= 0;
}

/**
 * TavernHelper 能力表：按域分组，列出「用到了就必须在」的函数。
 * 取自 JS-Slash-Runner 4.13.1 的 src/function/index.ts（getTavernHelper 返回的全部键）。
 */
export const CAP_GROUPS = {
    character: ['getCharacterNames', 'getCharacterIds', 'getCharacter', 'createCharacter', 'createOrReplaceCharacter', 'replaceCharacter', 'updateCharacterWith', 'deleteCharacter', 'getCurrentCharacterName', 'getCurrentCharacterId'],
    chat_message: ['getChatMessages', 'setChatMessages', 'setChatMessage', 'createChatMessages', 'deleteChatMessages', 'rotateChatMessages'],
    variables: ['getVariables', 'replaceVariables', 'updateVariablesWith', 'insertOrAssignVariables', 'insertVariables', 'deleteVariable'],
    worldbook: ['getWorldbookNames', 'getWorldbook', 'replaceWorldbook', 'updateWorldbookWith', 'createWorldbook', 'createOrReplaceWorldbook', 'deleteWorldbook', 'createWorldbookEntries', 'deleteWorldbookEntries', 'getGlobalWorldbookNames', 'rebindGlobalWorldbooks', 'getCharWorldbookNames', 'rebindCharWorldbooks', 'getChatWorldbookName', 'rebindChatWorldbook', 'getOrCreateChatWorldbook'],
    lorebook_entry: ['getLorebookEntries', 'replaceLorebookEntries', 'updateLorebookEntriesWith', 'setLorebookEntries', 'createLorebookEntries', 'createLorebookEntry', 'deleteLorebookEntries', 'deleteLorebookEntry'],
    preset: ['getPresetNames', 'getPreset', 'loadPreset', 'createPreset', 'createOrReplacePreset', 'replacePreset', 'updatePresetWith', 'setPreset', 'deletePreset', 'getLoadedPresetName'],
    persona: ['getPersonaNames', 'getPersona', 'createPersona', 'createOrReplacePersona', 'replacePersona', 'updatePersonaWith', 'deletePersona', 'getCurrentPersonaName'],
    script: ['getScriptTrees', 'replaceScriptTrees', 'updateScriptTreesWith', 'getAllEnabledScriptButtons'],
    regex: ['getTavernRegexes', 'replaceTavernRegexes', 'updateTavernRegexesWith', 'formatAsTavernRegexedString', 'isCharacterTavernRegexesEnabled'],
    inject: ['injectPrompts', 'uninjectPrompts'],
    generate: ['generate', 'generateRaw', 'getModelList', 'getProxyPresetNames', 'stopAllGeneration', 'stopGenerationById'],
    import: ['importRawCharacter', 'importRawPreset', 'importRawChat', 'importRawWorldbook', 'importRawTavernRegex'],
    extension: ['isAdmin', 'getExtensionType', 'getExtensionStatus', 'isInstalledExtension', 'installExtension', 'uninstallExtension', 'reinstallExtension', 'updateExtension'],
    file: ['getTavernFile', 'uploadTavernFile', 'deleteTavernFile'],
    event: ['tavern_events', 'iframe_events'],
    slash: ['triggerSlash'],
    util: ['substitudeMacros', 'getLastMessageId', 'getMessageId', 'errorCatched', 'formatAsDisplayedMessage', 'retrieveDisplayedMessage', 'refreshOneMessage'],
    version: ['getTavernHelperVersion', 'getFrontendVersion', 'getTavernVersion', 'updateTavernHelper'],
    audio: ['playAudio', 'pauseAudio', 'getAudioList', 'replaceAudioList', 'appendAudioList', 'getAudioSettings', 'setAudioSettings', 'getCurrentAudio'],
};

/** 写入类函数：th.call 时按这里判风险（只读白名单之外的都算写） */
export const TH_READONLY = new Set([
    'getCharacterNames', 'getCharacterIds', 'getCharacter', 'getCurrentCharacterName', 'getCurrentCharacterId', 'getCharData', 'getCharAvatarPath', 'getChatHistoryBrief', 'getChatHistoryDetail',
    'getChatMessages', 'getLastMessageId', 'getMessageId',
    'getVariables', 'getAllVariables',
    'getWorldbookNames', 'getWorldbook', 'getGlobalWorldbookNames', 'getCharWorldbookNames', 'getChatWorldbookName', 'getLorebookEntries', 'getLorebookSettings', 'getLorebooks', 'getCurrentCharPrimaryLorebook', 'getChatLorebook',
    'getPresetNames', 'getPreset', 'getLoadedPresetName', 'getPersonaNames', 'getPersona', 'getCurrentPersonaName', 'getPersonaAvatarPath',
    'getScriptTrees', 'getAllEnabledScriptButtons', 'getTavernRegexes', 'isCharacterTavernRegexesEnabled', 'formatAsTavernRegexedString', 'formatAsDisplayedMessage', 'retrieveDisplayedMessage',
    'getTavernHelperVersion', 'getFrontendVersion', 'getTavernVersion', 'getModelList', 'getProxyPresetNames', 'getExtensionStatus', 'getExtensionType', 'isInstalledExtension', 'isAdmin',
    'getTavernFile', 'getAudioList', 'getAudioSettings', 'getCurrentAudio', 'substitudeMacros', 'builtin',
]);

/** 高危：会删东西 / 装扩展 / 停生成 / 覆盖整份预设或世界书 */
export const TH_DANGEROUS = new Set([
    'deleteCharacter', 'deleteChatMessages', 'deleteWorldbook', 'deleteWorldbookEntries', 'deleteLorebook', 'deleteLorebookEntries', 'deleteLorebookEntry',
    'deletePreset', 'deletePersona', 'deleteTavernFile', 'uninstallExtension', 'installExtension', 'reinstallExtension', 'updateExtension', 'updateTavernHelper',
    'replaceWorldbook', 'replaceScriptTrees', 'replacePreset', 'replacePersona', 'replaceVariables', 'stopAllGeneration', 'stopGenerationById',
]);

export function thRisk(fn) {
    if (TH_DANGEROUS.has(fn)) return 'dangerous';
    if (TH_READONLY.has(fn)) return 'read';
    return 'write';
}

/**
 * 能力报告：给一个 TavernHelper 对象（或它的键数组），返回每个域缺了哪些函数。
 * @param {object|string[]|null} api
 */
export function capReport(api) {
    const keys = Array.isArray(api) ? api : (api && typeof api === 'object' ? Object.keys(api) : []);
    const have = new Set(keys);
    const groups = {};
    const missingAll = [];
    for (const [domain, funcs] of Object.entries(CAP_GROUPS)) {
        const missing = funcs.filter(f => !have.has(f));
        groups[domain] = {
            total: funcs.length,
            present: funcs.length - missing.length,
            missing,
            ok: missing.length === 0,
        };
        missingAll.push(...missing);
    }
    return {
        installed: keys.length > 0,
        methods: keys.length,
        groups,
        missing: missingAll,
        /** 核心三件套在不在：不在就只能走原生通道 */
        core: {
            scripts: groups.script.ok,
            worldbook: groups.worldbook.present >= 8,
            chat: groups.chat_message.present >= 3,
            regex: groups.regex.present >= 3,
        },
    };
}

/**
 * 通道计划：每个域按优先级给出可用通道。
 * th = 酒馆助手 API（内存 + 官方落盘，事件的触发者）；st = 酒馆原生前端 API；rest = 服务端端点；dom = 只能点界面。
 */
export const DOMAIN_CHANNELS = {
    character: ['th', 'edit-attribute', 'merge-attributes', 'th-replace'],
    character_settings: ['th', 'extension-field', 'edit-attribute'],
    worldbook: ['th', 'st-api'],
    lorebook_entry: ['th', 'st-api'],
    chat_message: ['th', 'st-api'],
    variables: ['th', 'st-api'],
    preset: ['th', 'rest'],
    persona: ['th', 'st-api'],
    script: ['th', 'storage'],
    regex: ['th', 'st-api'],
    inject: ['th', 'st-api'],
    generate: ['th', 'st-api'],
    import: ['th', 'rest'],
};

/**
 * 根据运行时探针结果计算每个域实际走哪条通道。
 * @param {{th?:object|null, stVersion?:string, features?:object}} probe
 */
export function planChannels(probe = {}) {
    const caps = capReport(probe.th || null);
    const features = probe.features || {};
    const out = {};
    for (const [domain, order] of Object.entries(DOMAIN_CHANNELS)) {
        const usable = order.filter(ch => {
            switch (ch) {
                case 'th':
                    if (!caps.installed) return false;
                    if (domain === 'script') return caps.groups.script.present >= 2;
                    if (domain === 'worldbook' || domain === 'lorebook_entry') return caps.groups.worldbook.present >= 6;
                    if (domain === 'chat_message') return caps.groups.chat_message.present >= 3;
                    if (domain === 'regex') return caps.groups.regex.present >= 3;
                    if (domain === 'inject') return caps.groups.inject.ok;
                    if (domain === 'preset') return caps.groups.preset.present >= 4;
                    if (domain === 'persona') return caps.groups.persona.present >= 4;
                    if (domain === 'generate') return caps.groups.generate.present >= 3;
                    if (domain === 'import') return caps.groups.import.present >= 3;
                    return true;
                case 'st-api':
                    return features.getContext !== false;
                case 'storage':
                    return features.extensionSettings !== false;
                case 'rest':
                    return features.fetch !== false;
                default:
                    return true;
            }
        });
        out[domain] = { channels: usable, primary: usable[0] || 'dom', degraded: usable[0] !== 'th' };
    }
    return out;
}

/** 跑通一个通道就返回，失败按顺序回退；tried 里保留每一级的错误，便于面板展示 */
export async function runChannels(plan, runners) {
    const tried = [];
    for (const ch of plan) {
        const fn = runners[ch];
        if (!fn) continue;
        try {
            const value = await fn();
            tried.push(`${ch}:ok`);
            return { ok: true, channel: ch, value, tried };
        } catch (err) {
            tried.push(`${ch}:${(err && err.message) || err}`);
        }
    }
    const error = new Error(`所有通道都失败：${tried.join(' | ')}`);
    error.tried = tried;
    throw error;
}

/** 递归 JSON 化：函数/undefined 丢掉，BigInt 转字符串，循环引用置 '[circular]'，超长字符串截断 */
export function jsonSafe(value, { depth = 0, maxDepth = 8, maxString = 20000 } = {}) {
    if (value === null || value === undefined) return value ?? null;
    const t = typeof value;
    if (t === 'string') return value.length > maxString ? `${value.slice(0, maxString)}…(${value.length} chars)` : value;
    if (t === 'number' || t === 'boolean') return value;
    if (t === 'bigint') return String(value);
    if (t === 'function') return undefined;
    if (t === 'symbol') return undefined;
    if (depth >= maxDepth) return Array.isArray(value) ? `[array ${value.length}]` : '[object]';
    if (Array.isArray(value)) {
        return value.slice(0, 500).map(v => jsonSafe(v, { depth: depth + 1, maxDepth, maxString })).map(v => (v === undefined ? null : v));
    }
    if (t === 'object') {
        if (value instanceof Date) return value.toISOString();
        const out = {};
        let n = 0;
        for (const [k, v] of Object.entries(value)) {
            if (n++ > 500) { out.__truncated__ = true; break; }
            const safe = jsonSafe(v, { depth: depth + 1, maxDepth, maxString });
            if (safe !== undefined) out[k] = safe;
        }
        return out;
    }
    return String(value);
}

/** 版本诊断文案：给 st.probe / 面板直接展示 */
export function versionVerdict({ stVersion, jsrVersion } = {}) {
    const notes = [];
    if (!stVersion) notes.push('没拿到酒馆版本（/version 不可达或前端被代理），按 1.19 口径处理');
    else if (cmpVersion(stVersion, ST_MIN) < 0) notes.push(`酒馆 ${stVersion} 低于 ${ST_MIN}，部分端点（merge-attributes / bulk）不存在，写入会退到 edit-attribute`);
    else if (cmpVersion(stVersion, ST_BASELINE) < 0) notes.push(`酒馆 ${stVersion} 低于基线 ${ST_BASELINE}，世界书 8 个 position / 正则 minDepth 等字段可能不完整`);
    if (!jsrVersion) notes.push('没检测到酒馆助手（JS-Slash-Runner），脚本树 / 正则语义 / 注入只能走原生通道');
    else if (cmpVersion(jsrVersion, JSR_MIN) < 0) notes.push(`酒馆助手 ${jsrVersion} 低于 4.x，getScriptTrees 等 API 不可用`);
    else if (cmpVersion(jsrVersion, JSR_BASELINE) < 0) notes.push(`酒馆助手 ${jsrVersion} 低于基线 ${JSR_BASELINE}，世界书脚本绑定 / 预设脚本 / 正则 source-destination 可能读不到`);
    return {
        st: { version: stVersion || null, baseline: ST_BASELINE, ok: !!stVersion && gteVersion(stVersion, ST_MIN) },
        jsr: { version: jsrVersion || null, baseline: JSR_BASELINE, ok: !!jsrVersion && gteVersion(jsrVersion, JSR_MIN) },
        notes,
    };
}