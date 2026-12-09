import { IconRefresh, IconX } from "./Icons.tsx";
import type { AvailableUpdateNotice } from "../update-monitor.ts";

interface UpdateNoticeStripProps {
  notice: AvailableUpdateNotice | null;
  applying: boolean;
  feedback: string | null;
  onApply: () => void;
  onDismiss: () => void;
}

export function UpdateNoticeStrip({
  notice,
  applying,
  feedback,
  onApply,
  onDismiss,
}: UpdateNoticeStripProps) {
  if (!notice) return null;

  return (
    <div className="global-update-strip" role="status" aria-live="polite" data-testid="update-notice-strip">
      <div className="global-approval-text">
        <span className="badge badge-accent">{notice.title}</span>
        <span className="global-approval-title">{feedback || notice.detail}</span>
      </div>
      <div className="global-update-actions">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={applying}
          onClick={onApply}
        >
          <IconRefresh />
          <span>{applying ? (notice.kind === "android" ? "正在下载…" : "正在刷新…") : notice.actionLabel}</span>
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="稍后提醒"
          title="本次会话暂不提醒"
          disabled={applying}
          onClick={onDismiss}
        >
          <IconX />
        </button>
      </div>
    </div>
  );
}
