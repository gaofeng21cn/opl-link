import { useEffect, useRef, useState } from "react";
import { triggerHaptic } from "../native/bridge.ts";
import type { Fields, LinkAPI, PendingServerRequest, ThreadSnapshot } from "../protocol/index.ts";
import { describePendingRequest, formatLinkError, hasReadableApprovalScope } from "../ui-helpers.ts";
import { DiffView } from "./DiffView.tsx";
import { IconRefresh, IconX } from "./Icons.tsx";

interface ApprovalDialogProps {
  api: LinkAPI | null;
  request: PendingServerRequest | null;
  thread: ThreadSnapshot | null;
  syncingThread?: boolean;
  hostLabel?: string;
  threadTitle?: string;
  onExpandTruncatedItem?: (turnId: string, itemId: string) => Promise<void>;
  onReloadChanges?: () => void;
  onClose: () => void;
  onResponded: (requestId: string | number) => void;
}

interface QuestionOption {
  label: string;
  description?: string;
}

interface QuestionSpec {
  id: string;
  question: string;
  isSecret?: boolean;
  multiSelect?: boolean;
  options: QuestionOption[];
}

function parseQuestions(raw: unknown): QuestionSpec[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry, idx) => {
    const obj = (entry && typeof entry === "object" ? entry : {}) as Fields;
    const id = typeof obj.id === "string" && obj.id ? obj.id : `question-${idx}`;
    const question = typeof obj.question === "string" ? obj.question : (typeof obj.header === "string" ? obj.header : "需要你的确认");
    const rawOpts = Array.isArray(obj.options) ? obj.options : [];
    const options = rawOpts.map(o => {
      const opt = (o && typeof o === "object" ? o : {}) as Fields;
      return {
        label: typeof opt.label === "string" ? opt.label : "",
        description: typeof opt.description === "string" ? opt.description : undefined,
      };
    }).filter(o => o.label);
    return { id, question, isSecret: obj.isSecret === true, multiSelect: obj.multiSelect === true, options };
  });
}

function extractScopedChanges(request: PendingServerRequest, thread: ThreadSnapshot | null): { path: string; diff: string }[] {
  if (request.method !== "item/fileChange/requestApproval") return [];
  const itemId = typeof request.params.itemId === "string" ? request.params.itemId : "";
  const turnId = typeof request.params.turnId === "string" ? request.params.turnId : "";
  const found = thread?.turns
    .filter(t => !turnId || t.id === turnId)
    .flatMap(t => t.items)
    .find(it => it.id === itemId);
  const raw = Array.isArray(found?.changes) ? (found.changes as Fields[]) : [];
  return raw.map(ch => ({ path: String(ch?.path || ""), diff: String(ch?.diff || "") })).filter(ch => ch.path);
}

export function ApprovalDialog({
  api,
  request,
  thread,
  syncingThread = false,
  hostLabel,
  threadTitle,
  onExpandTruncatedItem,
  onReloadChanges,
  onClose,
  onResponded,
}: ApprovalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (request) {
      setAnswers({});
      setCustom({});
      setError(null);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [request]);

  useEffect(() => {
    if (!request || request.method !== "item/fileChange/requestApproval" || !onExpandTruncatedItem) return;
    const itemId = typeof request.params.itemId === "string" ? request.params.itemId : "";
    if (!itemId || !thread) return;
    const turnIdParam = typeof request.params.turnId === "string" ? request.params.turnId : "";
    const targetTurn = thread.turns.find(t => (!turnIdParam || t.id === turnIdParam) && t.items.some(it => it.id === itemId));
    const targetItem = targetTurn?.items.find(it => it.id === itemId);
    if (targetTurn && targetItem?.truncated === true) {
      void onExpandTruncatedItem(targetTurn.id, itemId);
    }
  }, [request, thread, onExpandTruncatedItem]);

  const handleNativeClose = () => {
    if (dialogRef.current) dialogRef.current.returnValue = "";
    onClose();
  };

  if (!request) {
    return <dialog ref={dialogRef} className="approval-dialog" aria-labelledby="approval-dialog-title" onClose={handleNativeClose} />;
  }

  const isQuestion = request.method === "item/tool/requestUserInput";
  const questions = isQuestion ? parseQuestions(request.params.questions) : [];
  const offered = Array.isArray(request.params.availableDecisions) ? request.params.availableDecisions.map(String) : ["accept", "decline"];
  const canApproveMethod = ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(request.method);
  const canAccept = canApproveMethod && offered.includes("accept");
  const canDecline = canApproveMethod && offered.includes("decline");
  const readableScope = hasReadableApprovalScope(request, thread);
  const changes = extractScopedChanges(request, thread);

  const questionsReady = questions.length > 0 && questions.every(q => {
    const picked = answers[q.id]?.length ?? 0;
    const typed = (custom[q.id] ?? "").trim().length > 0;
    return picked > 0 || typed;
  });

  const submit = async (resultPayload: Fields) => {
    if (!api) return;
    void triggerHaptic(resultPayload.decision === "decline" ? "warning" : "medium");
    setBusy(true);
    setError(null);
    try {
      await api.respondToRequest(request.id, { result: resultPayload }, request.harnessId);
      void triggerHaptic("success");
      onResponded(request.id);
      dialogRef.current?.close("submitted");
    } catch (err) {
      void triggerHaptic("warning");
      setError(formatLinkError(err, "提交处理失败"));
    } finally {
      setBusy(false);
    }
  };

  const submitAnswers = () => {
    const packed: Record<string, { answers: string[] }> = {};
    for (const q of questions) {
      const typed = (custom[q.id] ?? "").trim();
      packed[q.id] = { answers: typed ? [typed] : (answers[q.id] ?? []) };
    }
    void submit({ answers: packed });
  };

  const reqInfo = describePendingRequest(request);
  const title = reqInfo.title;
  const contextLine = [hostLabel, threadTitle].filter(Boolean).join(" · ");

  return (
    <dialog ref={dialogRef} className="approval-dialog" aria-labelledby="approval-dialog-title" onClose={handleNativeClose}>
      <div className="dialog-head">
        <div>
          <h1 id="approval-dialog-title" className="dialog-title">{title}</h1>
          {contextLine && <div className="dialog-subtitle">{contextLine}</div>}
        </div>
        <form method="dialog">
          <button type="submit" value="cancel" className="btn btn-ghost btn-sm">
            <IconX />
            <span>稍后</span>
          </button>
        </form>
      </div>

      <div className="dialog-body scroller">
        {isQuestion ? (
          questions.length === 0 ? (
            <p>问题内容尚未同步，请刷新对话后重试。</p>
          ) : (
            questions.map(q => (
              <div key={q.id} className="field-group">
                <span className="field-label">
                  {q.question}
                  {q.multiSelect ? "（可多选）" : ""}
                </span>
                {q.options.map(opt => {
                  const currentList = answers[q.id] ?? [];
                  const selected = currentList.includes(opt.label);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      className={`option-card${selected ? " selected" : ""}`}
                      onClick={() => {
                        setAnswers(prev => {
                          if (!q.multiSelect) return { ...prev, [q.id]: [opt.label] };
                          const existing = prev[q.id] ?? [];
                          const next = existing.includes(opt.label)
                            ? existing.filter(item => item !== opt.label)
                            : [...existing, opt.label];
                          return { ...prev, [q.id]: next };
                        });
                        setCustom(prev => ({ ...prev, [q.id]: "" }));
                      }}
                    >
                      <strong>{opt.label}</strong>
                      {opt.description && <span className="conv-subtitle">{opt.description}</span>}
                    </button>
                  );
                })}
                <input
                  type={q.isSecret ? "password" : "text"}
                  className="field-input"
                  placeholder="或输入自定义回答"
                  value={custom[q.id] ?? ""}
                  onChange={e => {
                    const value = e.target.value;
                    setCustom(prev => ({ ...prev, [q.id]: value }));
                    setAnswers(prev => ({ ...prev, [q.id]: [] }));
                  }}
                />
              </div>
            ))
          )
        ) : (
          <>
            {(typeof request.params.reason === "string" && request.params.reason.trim())
              ? <p className="dialog-summary">{request.params.reason}</p>
              : !request.params.command && <p className="dialog-summary">{reqInfo.summary}</p>}
            {typeof request.params.command === "string" && (
              <pre className="code-pre scroller">{request.params.command}</pre>
            )}
            {typeof request.params.cwd === "string" && (
              <p className="conv-subtitle">工作目录：{request.params.cwd}</p>
            )}
            {!canApproveMethod && (
              <div className="privacy-note">
                此权限超出远程单次审批边界，请回到原设备确认。
              </div>
            )}
            {request.method === "item/fileChange/requestApproval" && (
              <>
                {syncingThread ? (
                  <div className="privacy-note">正在同步对应会话的完整文件差异…</div>
                ) : !readableScope && (
                  <div className="privacy-note privacy-note-with-action">
                    <span>部分变更内容过长或尚未完整取回，建议核对后再允许，或回原设备查看完整 diff。</span>
                    {onReloadChanges && (
                      <button type="button" className="btn btn-sm btn-subtle" disabled={busy} onClick={onReloadChanges}>
                        <IconRefresh />
                        <span>重新拉取变更</span>
                      </button>
                    )}
                  </div>
                )}
                {changes.map(ch => (
                  <div key={ch.path} className="field-group">
                    <span className="field-label">{ch.path}</span>
                    <DiffView diff={ch.diff} label={`文件差异 ${ch.path}`} />
                  </div>
                ))}
              </>
            )}
          </>
        )}

        {error && <p className="field-error" role="alert">{error}</p>}
      </div>

      <div className="dialog-foot">
        {isQuestion ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !questionsReady}
            onClick={submitAnswers}
          >
            {busy ? "正在提交…" : "提交回答"}
          </button>
        ) : canApproveMethod ? (
          <>
            {canDecline && (
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => void submit({ decision: "decline" })}
              >
                拒绝
              </button>
            )}
            {canAccept && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void submit({ decision: "accept" })}
              >
                {busy ? "正在处理…" : "允许本次"}
              </button>
            )}
          </>
        ) : (
          <form method="dialog">
            <button type="submit" value="ok" className="btn btn-primary">知道了</button>
          </form>
        )}
      </div>
    </dialog>
  );
}
