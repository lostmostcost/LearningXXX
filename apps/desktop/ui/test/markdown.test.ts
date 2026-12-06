import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { markdownOptions } from '../src/markdown.ts';
const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { ...markdownOptions, children: text }));
test('renders bold, list, fenced code and GFM table as elements', () => {
  const html = render('**굵게**\n\n- 항목\n\n```js\nconst x = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |');
  for (const tag of ['<strong>굵게</strong>', '<ul>', '<pre>', '<table>']) assert.ok(html.includes(tag), tag);
});
test('streaming incomplete Markdown remains readable', () => {
  assert.ok(render('답변 **진행').includes('진행'));
  assert.ok(render('```js\nconst x').includes('const x'));
});
test('untrusted output cannot inject scripts, navigate local files, or request remote images', () => {
  const html = render('<script>alert(1)</script>\n\n[bad](javascript:alert) [file](file:///secret) [web](https://example.org)\n\n![private](https://example.org/tracker.png)');
  for (const forbidden of ['<script', 'href="javascript:', 'file:///secret', '<img', 'tracker.png']) assert.ok(!html.includes(forbidden), forbidden);
  assert.ok(html.includes('href="https://example.org"'));
  assert.ok(html.includes('noopener noreferrer'));
});

test("WBS-083: a single tilde is a range, not strikethrough", () => {
  const html = renderToStaticMarkup(createElement(Markdown, markdownOptions, "[10:01]~[17:26], 10~12시, ~~취소~~"));
  assert.ok(!html.includes("<del>[17:26]") && html.includes("[10:01]~[17:26]"));
  assert.ok(html.includes("<del>취소</del>"));
});

test('WBS-122: inline and display math render with KaTeX', () => {
  const html = render('베이즈 정리: $P(A|B) = \\frac{P(B|A)P(A)}{P(B)}$ 입니다.\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$');
  assert.ok(html.includes('class="katex"'), 'inline math');
  assert.ok(html.includes('katex-display'), 'display math');
  assert.ok(html.includes('<math'), 'MathML for screen readers');
  assert.ok(html.includes('입니다.'));
});

test('WBS-122: dollars used as money stay text', () => {
  for (const text of ['가격은 $5와 $10입니다.', '할인가 $3, 정가 $5', 'costs $5 and $10 total', '$5 to $10']) {
    const html = render(text);
    assert.ok(!html.includes('katex'), text);
    assert.ok(html.includes('$5'), text);
  }
  assert.ok(render('$x$와 $y$').split('class="katex"').length === 3, 'two short formulas are math');
});

test('WBS-122: code keeps dollars, bad formulas do not break the answer, no links from math', () => {
  assert.ok(!render('`$x$`\n\n```sh\necho $HOME $PATH\n```').includes('katex'));
  const bad = render('앞 $\\frac{a$ 뒤');
  assert.ok(bad.includes('앞') && bad.includes('뒤'));
  const link = render('$\\href{javascript:alert(1)}{x}$ $\\url{https://example.org}$');
  assert.ok(!/href="(javascript|https)/.test(link), 'no links from math');
});
