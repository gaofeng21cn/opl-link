import { useMemo } from "react";
import { classifyDiffLines } from "../ui-helpers.ts";

interface DiffViewProps {
  diff: string;
  label?: string;
}

export function DiffView({ diff, label = "代码差异" }: DiffViewProps) {
  const lines = useMemo(() => classifyDiffLines(diff), [diff]);

  return (
    <div className="diff-view scroller" role="region" aria-label={label} tabIndex={0}>
      {lines.length === 0 ? (
        <div className="diff-empty">暂无具体文本差异</div>
      ) : (
        lines.map((line, idx) => (
          <div key={idx} className={`diff-line diff-line--${line.kind}`}>
            {line.text || " "}
          </div>
        ))
      )}
    </div>
  );
}
