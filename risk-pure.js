/**
 * 不依赖工具注册表和酒馆运行时的风险规则，便于单测。
 * 基础等级由工具 kind / 高危方法正则决定；这里只放需要读取参数的动态提权。
 */
export function adjustRiskLevel(name, args, level) {
    if (name === 'sub.spawn' && args && args.allowWrite === true) {
        return Math.max(Number(level) || 1, 3);
    }
    return level;
}
