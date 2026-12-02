import { useEffect, useId, useRef, useState, type FormEvent } from "react";

interface RenameThreadDialogProps {
  open: boolean;
  initialName: string;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (nextName: string) => void;
}

export function RenameThreadDialog({
  open,
  initialName,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: RenameThreadDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [name, setName] = useState(initialName);

  useEffect(() => {
    if (open) setName(initialName);
  }, [open, initialName]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    onConfirm(trimmed);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <div className="dialog-head">
        <h1 id={titleId} className="dialog-title">重命名对话</h1>
      </div>
      <form onSubmit={handleSubmit}>
        <div className="dialog-body">
          <label htmlFor={`${titleId}-input`} className="field-label">对话名称</label>
          <input
            id={`${titleId}-input`}
            type="text"
            className="field-input"
            value={name}
            maxLength={120}
            autoFocus
            disabled={busy}
            placeholder="输入新的对话名称"
            onChange={e => setName(e.target.value)}
          />
          {error && <div className="error-banner" role="alert">{error}</div>}
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn btn-subtle" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
