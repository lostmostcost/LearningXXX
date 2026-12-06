import { createElement } from 'react';
import type { Components, Options } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

/** Answer text is untrusted. No raw HTML, embedded media, local URLs or remote image requests. */
export function markdownUrl(url: string): string {
  try { return new URL(url).protocol === 'https:' ? url : ''; } catch { return ''; }
}
export const markdownComponents: Components = {
  a: ({ href, children }) => href ? createElement('a', { href, target: '_blank', rel: 'noopener noreferrer' }, children) : createElement('span', null, children),
  img: ({ alt }) => createElement('span', { className: 'markdown-image' }, `[이미지${alt ? `: ${alt}` : ''}]`),
  table: ({ children }) => createElement('div', { className: 'markdown-table' }, createElement('table', null, children)),
};

type MdNode = { type: string; value?: string; children?: MdNode[]; position?: { start: { offset?: number }; end: { offset?: number } } };

/**
 * WBS-122: `$5와 $10` is money, not math. A single-dollar span counts as math only
 * when it neither starts nor ends with a space and no digit follows the closing
 * dollar (the rule Pandoc uses); otherwise its source text is put back as written.
 * `$$…$$` is always math.
 */
export function remarkMoneyIsNotMath() {
  return (tree: MdNode, file: { value: unknown }) => {
    const source = String(file.value ?? '');
    const walk = (node: MdNode) => {
      node.children?.forEach((child, i) => {
        if (child.type !== 'inlineMath') return walk(child);
        const start = child.position?.start.offset, end = child.position?.end.offset;
        if (start === undefined || end === undefined) return;
        const raw = source.slice(start, end);
        if (raw.startsWith('$$')) return;
        if (/^\$\s|\s\$$/.test(raw) || /^\d/.test(source.slice(end))) node.children![i] = { type: 'text', value: raw, position: child.position! };
      });
    };
    walk(tree);
  };
}

// Only ~~text~~ strikes through: Korean writes ranges as "10~12시" and "[01:00]~[02:00]".
// Math: KaTeX keeps its defaults that refuse \href, \url and other trusted commands; sizes are capped.
export const markdownOptions = {
  remarkPlugins: [[remarkGfm, { singleTilde: false }], remarkMath, remarkMoneyIsNotMath] as NonNullable<Options['remarkPlugins']>,
  rehypePlugins: [[rehypeKatex, { trust: false, maxSize: 20, maxExpand: 1000, strict: 'ignore' }]] as NonNullable<Options['rehypePlugins']>,
  skipHtml: true, urlTransform: markdownUrl, components: markdownComponents,
};
