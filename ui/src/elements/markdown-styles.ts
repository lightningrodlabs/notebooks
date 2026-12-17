import { css } from 'lit';

/**
 * Tables and code blocks in rendered markdown. A column's own alignment is an
 * inline style, which wins over the one here. The code colors are highlight.js's
 * "vs" theme, with other colors on a dark background (see theme.css).
 */
export const markdownStyles = css`
  table {
    border-collapse: collapse;
    margin: 16px 0;
  }
  th,
  td {
    border: 1px solid var(--sl-color-neutral-300);
    padding: 8px 14px;
    line-height: 1.5;
    text-align: left;
  }
  th {
    background-color: var(--sl-color-neutral-100);
  }
  pre code.hljs{display:block;overflow-x:auto;padding:1em}
  code.hljs{padding:3px 5px}
  .hljs{background:var(--sl-color-neutral-0);color:var(--sl-color-neutral-1000)}
  .hljs-comment,.hljs-quote,.hljs-variable{color:var(--nb-code-green, green)}
  .hljs-built_in,.hljs-keyword,.hljs-name,.hljs-selector-tag,.hljs-tag{color:var(--nb-code-blue, #00f)}
  .hljs-addition,.hljs-attribute,.hljs-literal,.hljs-section,.hljs-string,.hljs-template-tag,.hljs-template-variable,.hljs-title,.hljs-type{color:var(--nb-code-red, #a31515)}
  .hljs-deletion,.hljs-meta,.hljs-selector-attr,.hljs-selector-pseudo{color:var(--nb-code-teal, #2b91af)}
  .hljs-doctag{color:var(--nb-code-gray, grey)}
  .hljs-attr{color:var(--nb-code-orange, red)}
  .hljs-bullet,.hljs-link,.hljs-symbol{color:var(--nb-code-teal, #00b0e8)}
  .hljs-emphasis{font-style:italic}
  .hljs-strong{font-weight:700}
`;
