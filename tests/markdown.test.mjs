import test from 'node:test';
import assert from 'node:assert/strict';

import { displayMarkdownText, escapeHtml, paintMarkdown } from '../markdown.js';

test('displayMarkdownText 去掉 final 协议残标签并裁剪空白', () => {
    assert.equal(displayMarkdownText('\n<final>\n你好\n</final>\n'), '你好');
    assert.equal(displayMarkdownText('<FINAL>ok</FINAL>'), 'ok');
});

test('escapeHtml 转义模型文本中的 HTML 特殊字符', () => {
    assert.equal(
        escapeHtml(`<a href="x">&'`),
        '&lt;a href=&quot;x&quot;&gt;&amp;&#39;',
    );
});

test('渲染器未初始化时 paintMarkdown 退化为安全纯文本', () => {
    const classes = [];
    const element = {
        classList: { add: name => classes.push(name) },
        textContent: '',
    };
    const html = paintMarkdown(element, '<script>alert(1)</script>');
    assert.equal(html, false);
    assert.deepEqual(classes, ['sta-md', 'sta-md-plain']);
    assert.equal(element.textContent, '<script>alert(1)</script>');
});
