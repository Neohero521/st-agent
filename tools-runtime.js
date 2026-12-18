import {
    getActiveSession,
    setTodos,
    listSessionsBrief,
    snapshotSession,
    usageOf,
    listSpill,
    readSpill,
} from './index-sessions.js';
import { getGoal, changeGoal } from './index-goal.js';

function requireSession() {
    const s = getActiveSession();
    if (!s) throw new Error('当前没有活动 Agent 会话');
    return s;
}

export const RUNTIME_TOOLS = [
    {
        name: 'todo.write',
        kind: 'read',
        desc: '整表维护当前 Agent 会话的任务清单。条目为 {content,status}，status=pending/in_progress/completed；每次都传完整列表。',
        params: { todos: 'array 必填，完整任务列表' },
        run: async a => {
            const counts = setTodos(a?.todos, { allowParallelInProgress: true });
            return { ok: true, ...counts };
        },
    },
    {
        name: 'goal.get',
        kind: 'read',
        desc: '读取当前会话的长期目标、阶段、轮次和阻塞信息。',
        params: {},
        run: async () => ({ ok: true, goal: getGoal(requireSession()) }),
    },
    {
        name: 'goal.create',
        kind: 'read',
        desc: '为当前会话创建一个长期目标。仅在任务需要跨多轮持续推进时使用。',
        params: { objective: 'string 目标', maxGoalRounds: 'number 可选轮次上限' },
        run: async a => changeGoal('create', {
            objective: a.objective,
            maxGoalRounds: a.maxGoalRounds,
        }),
    },
    {
        name: 'goal.update',
        kind: 'read',
        desc: '更新当前目标：action=edit/pause/resume/complete/block/clear。block 时提供 blockerCode 与 blockerNote。',
        params: {
            action: 'string',
            revision: 'number 可选',
            objective: 'string 可选',
            maxGoalRounds: 'number 可选',
            blockerCode: 'string 可选',
            blockerNote: 'string 可选',
        },
        run: async a => changeGoal(a.action, {
            revision: a.revision,
            objective: a.objective,
            maxGoalRounds: a.maxGoalRounds,
            blockerCode: a.blockerCode,
            blockerNote: a.blockerNote,
        }),
    },
    {
        name: 'session.list',
        kind: 'read',
        desc: '列出 Agent 会话摘要，当前会话带 active 标记。',
        params: {},
        run: async () => ({ ok: true, items: listSessionsBrief() }),
    },
    {
        name: 'session.peek',
        kind: 'read',
        desc: '读取指定会话的有界快照；省略 id 时读取当前会话。',
        params: { id: 'string 可选', chars: 'number 可选，默认 1200，最大 4000' },
        run: async a => {
            const snap = snapshotSession(a?.id, a?.chars);
            if (!snap) throw new Error('没有找到对应会话');
            return { ok: true, snapshot: snap };
        },
    },
    {
        name: 'usage.get',
        kind: 'read',
        desc: '查看当前会话上下文占用、检查点和压缩阈值。',
        params: {},
        run: async () => ({ ok: true, usage: usageOf(undefined, '') }),
    },
    {
        name: 'spill.list',
        kind: 'read',
        desc: '列出因结果过长而转存的工具输出。',
        params: {},
        run: async () => ({ ok: true, items: listSpill() }),
    },
    {
        name: 'spill.read',
        kind: 'read',
        desc: '按 id 分段读取转存的完整工具输出。',
        params: { id: 'string', offset: 'number 可选', limit: 'number 可选' },
        run: async a => {
            if (!a?.id) throw new Error('spill.read 需要 id');
            const r = readSpill(null, String(a.id), a.offset, a.limit);
            if (!r) throw new Error(`没有找到 spill：${a.id}`);
            return { ok: true, ...r };
        },
    },
];
