import { memo, useMemo, useState, type ReactNode } from "react";
import remend from "remend";
import { parseMarkdownBlocks, prepareStreamingMarkdown, tokenizeInline, type MarkdownBlock } from "../ui-helpers.ts";
import { IconCheck, IconCopy } from "./Icons.tsx";

function renderInline(text: string): ReactNode[] {
  return tokenizeInline(text).map((tok, idx) => {
    if (tok.kind === "code") return <code key={idx} className="md-code-inline">{tok.text}</code>;
    if (tok.kind === "strong") return <strong key={idx}>{tok.text}</strong>;
    if (tok.kind === "em") return <em key={idx}>{tok.text}</em>;
    if (tok.kind === "del") return <del key={idx}>{tok.text}</del>;
    if (tok.kind === "link") {
      return (
        <a key={idx} href={tok.href} target="_blank" rel="noopener noreferrer">
          {tok.label}
        </a>
      );
    }
    return <span key={idx}>{tok.text}</span>;
  });
}

function CodeFence({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span>{lang || "text"}</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>
          {copied ? <IconCheck /> : <IconCopy />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre className="code-pre scroller">{code}</pre>
    </div>
  );
}

const BlockNode = memo(function BlockNode({ block }: { block: MarkdownBlock }) {
  switch (block.kind) {
    case "heading":
      if (block.level === 1) return <h1>{renderInline(block.text)}</h1>;
      if (block.level === 2) return <h2>{renderInline(block.text)}</h2>;
      if (block.level === 3) return <h3>{renderInline(block.text)}</h3>;
      if (block.level === 4) return <h4>{renderInline(block.text)}</h4>;
      if (block.level === 5) return <h5>{renderInline(block.text)}</h5>;
      return <h6>{renderInline(block.text)}</h6>;
    case "hr":
      return <hr className="md-hr" />;
    case "paragraph":
      return <p>{renderInline(block.text)}</p>;
    case "blockquote":
      return <blockquote>{renderInline(block.text)}</blockquote>;
    case "list": {
      const renderItems = () => block.items.map((item, idx) => {
        const depth = block.depths?.[idx] ?? 0;
        return (
          <li key={idx} style={depth > 0 ? { marginInlineStart: `${depth * 18}px` } : undefined}>
            {renderInline(item)}
          </li>
        );
      });
      return block.ordered ? <ol>{renderItems()}</ol> : <ul>{renderItems()}</ul>;
    }
    case "code":
      return <CodeFence lang={block.lang} code={block.code} />;
    case "table":
      return (
        <div className="md-table-wrap scroller">
          <table className="md-table">
            <thead>
              <tr>{block.headers.map((h, i) => <th key={i}>{renderInline(h)}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri}>
                  {block.headers.map((_, ci) => <td key={ci}>{renderInline(row[ci] ?? "")}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
});

export function MarkdownView({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const { stable, active } = useMemo(
    () => (streaming ? prepareStreamingMarkdown(text, remend) : { stable: text, active: "" }),
    [text, streaming],
  );
  const stableBlocks = useMemo(() => (stable ? parseMarkdownBlocks(stable) : []), [stable]);
  const activeBlocks = useMemo(() => (active ? parseMarkdownBlocks(active) : []), [active]);
  return (
    <div className="md-body">
      {stableBlocks.map((block, idx) => <BlockNode key={`s-${idx}`} block={block} />)}
      {activeBlocks.map((block, idx) => <BlockNode key={`a-${idx}`} block={block} />)}
    </div>
  );
}
