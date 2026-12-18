/**
 * Agent 生成内容的隔离 Markdown 渲染。
 *
 * 复用 SillyTavern 已加载的 Showdown + DOMPurify，不把模型输出直接当可信 HTML。
 * 渲染器未就绪时退化为 textContent，保证启动和测试环境不被可选依赖阻塞。
 */

let converter = null;
let purifier = null;
let initPromise = null;

const SANITIZE_CONFIG = Object.freeze({
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: [
        'style', 'form', 'input', 'button', 'iframe', 'object', 'embed',
        'link', 'meta', 'base', 'script',
    ],
    FORBID_ATTR: ['style', 'formaction', 'srcdoc', 'onerror', 'onload'],
});

export function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 去掉少量 Agent 协议残标签；工具调用块由调用方先用 stripToolMarkup 处理。 */
export function displayMarkdownText(text) {
    return String(text ?? '')
        .replace(/<\/?final\b[^>]*>/gi, '')
        .trim();
}

export function initMarkdown() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
        try {
            let showdown = window.showdown;
            let DOMPurify = window.DOMPurify;
            if (!showdown || !DOMPurify) {
                const lib = await import('../../../../lib.js');
                showdown = showdown || lib.showdown;
                DOMPurify = DOMPurify || lib.DOMPurify;
            }
            if (!showdown || !DOMPurify) return false;

            converter = new showdown.Converter({
                tables: true,
                strikethrough: true,
                tasklists: true,
                simplifiedAutoLink: true,
                openLinksInNewWindow: true,
                omitExtraWLInCodeBlocks: true,
                simpleLineBreaks: true,
                ghCompatibleHeaderId: true,
                smoothLivePreview: true,
            });
            purifier = DOMPurify;
            return true;
        } catch (error) {
            console.warn('[st-agent] Markdown 渲染器不可用，使用纯文本：', error);
            converter = null;
            purifier = null;
            return false;
        }
    })();
    return initPromise;
}

function copyCode(code, button) {
    const text = String(code?.innerText || '');
    const done = () => {
        const old = button.textContent;
        button.textContent = '已复制';
        button.classList.add('is-copied');
        setTimeout(() => {
            button.textContent = old;
            button.classList.remove('is-copied');
        }, 1200);
    };
    if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
        fallbackCopy(text, done);
    }
}

function fallbackCopy(text, done) {
    try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
        done();
    } catch { /* 非安全上下文或浏览器拒绝时静默，不影响阅读 */ }
}

function enhanceDom(root) {
    root.querySelectorAll('a[href]').forEach(a => {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
    });
    root.querySelectorAll('img[src]').forEach(img => {
        img.setAttribute('loading', 'lazy');
        img.setAttribute('referrerpolicy', 'no-referrer');
    });
    root.querySelectorAll('pre').forEach(pre => {
        if (pre.querySelector('.sta-code-copy')) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sta-code-copy';
        button.textContent = '复制';
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            copyCode(pre.querySelector('code') || pre, button);
        });
        pre.appendChild(button);
    });
}

export function markdownHtml(text) {
    if (!converter || !purifier) return null;
    const source = displayMarkdownText(text);
    if (!source) return '';
    const raw = converter.makeHtml(source);
    return purifier.sanitize(raw, SANITIZE_CONFIG);
}

/**
 * 把 Markdown 写入已有容器。渲染器不可用时安全退化为 textContent。
 * @returns {boolean} 是否使用了 HTML 渲染
 */
export function paintMarkdown(element, text) {
    if (!element) return false;
    const source = displayMarkdownText(text);
    const html = markdownHtml(source);
    element.classList.add('sta-md');
    if (html === null) {
        element.classList.add('sta-md-plain');
        element.textContent = source;
        return false;
    }
    element.classList.remove('sta-md-plain');
    element.innerHTML = html;
    enhanceDom(element);
    return true;
}
