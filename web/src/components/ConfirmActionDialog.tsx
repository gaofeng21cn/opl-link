import { useEffect, useRef } from "react";

interface ConfirmActionDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  confirmStyle?: "primary" | "danger";
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmActionDialog({
  open,
  title,
  description,
  confirmLabel,
  confirmStyle = "primary",
  onCancel,
  onConfirm,
}: ConfirmActionDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const handleNativeClose = () => {
    const dialog = dialogRef.current;
    const result = dialog?.returnValue;
    if (dialog) dialog.returnValue = "";
    if (result === "confirm") onConfirm();
    else onCancel();
  };

  return (
    <dialog ref={dialogRef} aria-labelledby="confirm-action-title" onClose={handleNativeClose}>
      <div className="dialog-head">
        <h1 id="confirm-action-title" className="dialog-title">{title}</h1>
      </div>
      <div className="dialog-body">
        <p>{description}</p>
      </div>
      <form method="dialog" className="dialog-foot">
        <button type="submit" value="cancel" className="btn btn-subtle" autoFocus>取消</button>
        <button
          type="submit"
          value="confirm"
          className={`btn ${confirmStyle === "danger" ? "btn-danger" : "btn-primary"}`}
        >
          {confirmLabel}
        </button>
      </form>
    </dialog>
  );
}
