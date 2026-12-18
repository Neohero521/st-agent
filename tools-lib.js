import { getContext } from '../../../extensions.js';
import { fetchWithTimeout, NET_TIMEOUT_MS } from './adv-lib-net.js';

/**
 * 可选主机桥接与只读 HTTP 封装。
 * 浏览器内的通用 ST/JSR 操控位于 jsr-bridge.js / tools-control.js。
 */

export const c = () => getContext();

export async function apiGet(path, opts = {}) {
    const response = await fetchWithTimeout(path, {
        method: 'GET',
        headers: c().getRequestHeaders(),
    }, opts.timeout || NET_TIMEOUT_MS);
    if (!response.ok) throw new Error(`HTTP ${response.status} ${path}`);
    return response.json();
}

export async function bridge(path, body = {}) {
    const response = await fetchWithTimeout(`/api/plugins/st-agent-bridge${path}`, {
        method: 'POST',
        headers: c().getRequestHeaders(),
        body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }));
    if (!json.ok) throw new Error(json.error || '桥接调用失败');
    return json.data;
}
