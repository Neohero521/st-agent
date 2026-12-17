/**
 * v1.55 隔离工具：一条命令回答「这个扩展到底有没有影响我正常聊天」并收拾干净。
 */
import { scanIsolation, cleanIsolation, enforceQuiet, restorePresetSnapshot, snapshotPreset } from './adv-lib-isolation.js';

function isolateScan() {
    return scanIsolation();
}

function isolateClean({ deep = false, confirm = false, triggers = true } = {}) {
    if (deep && !confirm) {
        return {
            ok: false,
            need_confirm: true,
            hint: 'deep 清理会删掉本插件写进当前预设的提示词、停用本插件的全局正则。确认要清就再调一次 st.isolate {"action":"clean","deep":true,"confirm":true}。',
            preview: scanIsolation(),
        };
    }
    const r = cleanIsolation({ deep: !!deep, confirm: !!confirm, triggers: triggers !== false });
    return { ...r, after: scanIsolation() };
}

function isolateRestore({ confirm = false } = {}) {
    return restorePresetSnapshot({ confirm: !!confirm });
}

function isolateSnapshot() {
    return snapshotPreset('in_use');
}

export const TOOLS = [
    {
        name: 'st.isolate', kind: 'write',
        desc: '隔离自检：查这个扩展有没有漏进「正常聊天」——① ToolManager 里挂着的工具（会进每一次请求的 data.tools）② 全局注入槽 extensionPrompts ③ 当前预设里带本插件署名的提示词（任何输入框发出的请求都用这份预设）④ 还活着的事件触发器 ⑤ 本插件的全局正则。action=scan 只读；clean 默认只清工具注册与注入槽（零风险），deep+confirm 才动预设与全局正则；restore 把预设还原到上一次本插件改动前的快照。',
        params: {
            action: 'scan | clean | restore | snapshot，默认 scan',
            deep: 'clean 时是否连预设提示词与全局正则一起清，默认 false',
            confirm: 'deep / restore 必须 true',
            triggers: 'clean 时是否停用本插件触发器，默认 true',
        },
        run: a => {
            const action = String(a.action || 'scan');
            if (action === 'clean') return isolateClean(a);
            if (action === 'restore') return isolateRestore(a);
            if (action === 'snapshot') return isolateSnapshot();
            return isolateScan();
        },
    },
    {
        name: 'st.quiet', kind: 'write',
        desc: '立刻执行一次静默：清掉 ToolManager 里本插件的工具注册 + extensionPrompts 里本插件的注入槽，不碰预设、不碰触发器。装完/升级后手动跑一次即可确认「这次真的没往请求里加东西」。',
        params: {},
        run: () => enforceQuiet({ force: true }),
    },
];
