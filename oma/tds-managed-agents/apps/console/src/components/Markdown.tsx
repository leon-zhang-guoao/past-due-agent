import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { createLowlight } from "lowlight";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import yaml from "highlight.js/lib/languages/yaml";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import javascript from "highlight.js/lib/languages/javascript";
import plaintext from "highlight.js/lib/languages/plaintext";

/**
 * Hand-rolled syntax highlighting registry. Replaces rehype-highlight,
 * which pulls all 36+ languages from lowlight's `common` set (>500 KB
 * gzipped). The console only renders bash/json/yaml/python/ts/js in
 * chat output — registering only those keeps the bundle lean.
 *
 * To add a language: import from `highlight.js/lib/languages/<name>`
 * and add it (plus any aliases) to the createLowlight() call.
 */
const lowlight = createLowlight({
  bash,
  sh: bash,
  shell: bash,
  zsh: bash,
  json,
  yaml,
  yml: yaml,
  python,
  py: python,
  typescript,
  ts: typescript,
  javascript,
  js: javascript,
  jsx: javascript,
  tsx: typescript,
  plaintext,
  text: plaintext,
});

const jsxRuntime = { Fragment, jsx, jsxs } as Parameters<typeof toJsxRuntime>[1];

/** Convert TeX delimiters before Markdown consumes their backslashes. */
function normalizeTexMath(markdown: string): string {
  let result = "";
  let index = 0;
  let fence: { marker: string; length: number } | null = null;

  while (index < markdown.length) {
    if (index === 0 || markdown[index - 1] === "\n") {
      const lineEnd = markdown.indexOf("\n", index);
      const end = lineEnd < 0 ? markdown.length : lineEnd + 1;
      const line = markdown.slice(index, end);
      if (fence) {
        const close = line.match(/^ {0,3}(`+|~+)[ \t]*\r?\n?$/);
        if (close && close[1][0] === fence.marker && close[1].length >= fence.length) {
          fence = null;
        }
        result += line;
        index = end;
        continue;
      }
      const open = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (open) {
        fence = { marker: open[1][0], length: open[1].length };
        result += line;
        index = end;
        continue;
      }
    }

    if (markdown[index] === "`") {
      let length = 1;
      while (markdown[index + length] === "`") length++;
      let close = index + length;
      while (close < markdown.length) {
        close = markdown.indexOf("`", close);
        if (close < 0) break;
        let closeLength = 1;
        while (markdown[close + closeLength] === "`") closeLength++;
        if (closeLength === length) break;
        close += closeLength;
      }
      if (close >= 0) {
        const end = close + length;
        result += markdown.slice(index, end);
        index = end;
        continue;
      }
      result += markdown.slice(index, index + length);
      index += length;
      continue;
    }

    const delimiter = markdown.slice(index, index + 2);
    if (delimiter === "\\(" || delimiter === "\\[") {
      const closeDelimiter = delimiter === "\\(" ? "\\)" : "\\]";
      const close = markdown.indexOf(closeDelimiter, index + 2);
      if (close >= 0) {
        const content = markdown.slice(index + 2, close);
        result += delimiter === "\\(" ? `$${content}$` : `\n$$\n${content}\n$$\n`;
        index = close + 2;
        continue;
      }
    }

    result += markdown[index];
    index++;
  }

  return result;
}

export function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 1000, maxSize: 20 }]]}
      components={{
        pre: ({ children }) => (
          <pre className="bg-bg-surface border border-border rounded-md p-3 overflow-x-auto my-2 text-[13px]">
            {children}
          </pre>
        ),
        code: ({ className, children, ...props }) => {
          const isInline = !className;
          if (isInline) {
            return (
              <code className="bg-bg-surface px-1 py-0.5 rounded text-[0.85em] font-mono" {...props}>
                {children}
              </code>
            );
          }
          // Block code with a language hint — apply syntax highlighting if
          // the language is in our registered set, otherwise render plain.
          const langMatch = /language-([\w-]+)/.exec(className || "");
          const lang = langMatch?.[1];
          const codeText = typeof children === "string"
            ? children
            : Array.isArray(children) ? children.join("") : String(children ?? "");
          if (lang && lowlight.registered(lang)) {
            const tree = lowlight.highlight(lang, codeText.replace(/\n$/, ""));
            return (
              <code className={`${className} font-mono hljs`} {...props}>
                {toJsxRuntime(tree, jsxRuntime)}
              </code>
            );
          }
          return (
            <code className={`${className} font-mono`} {...props}>
              {children}
            </code>
          );
        },
        p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
        ul: ({ children }) => <ul className="list-disc pl-5 my-1">{children}</ul>,
        ol: ({ children }) => <ol className="list-decimal pl-5 my-1">{children}</ol>,
        li: ({ children }) => <li className="my-0.5">{children}</li>,
        h1: ({ children }) => <h1 className="font-display text-lg font-semibold mt-3 mb-1 text-fg">{children}</h1>,
        h2: ({ children }) => <h2 className="font-display text-base font-semibold mt-2 mb-1 text-fg">{children}</h2>,
        h3: ({ children }) => <h3 className="font-semibold mt-2 mb-1 text-fg">{children}</h3>,
        blockquote: ({ children }) => (
          <blockquote className="border-l-2 border-border-strong pl-3 my-2 text-fg-muted">{children}</blockquote>
        ),
        table: ({ children }) => (
          <table className="border-collapse my-2 text-sm w-full">{children}</table>
        ),
        th: ({ children }) => (
          <th className="border border-border px-2 py-1 bg-bg-surface text-left text-fg">{children}</th>
        ),
        td: ({ children }) => (
          <td className="border border-border px-2 py-1 text-fg">{children}</td>
        ),
      }}
    >
      {normalizeTexMath(children)}
    </ReactMarkdown>
  );
}
