import { useId, useRef, useState, type RefObject } from "react";
import { getNativeCapabilities, openPhoneCapabilities } from "../native/bridge.ts";
import type { PhoneContextItem } from "../phone-context.ts";
import type { HarnessDescriptor } from "../protocol/index.ts";
import {
  describeHarnessModelBehavior, formatByteSize, formatEffortLabel, formatHarnessExecutionName, getDefaultModelChoice,
  resolveEffortChoices, supportsHarnessModels, type ModelChoice,
} from "../ui-helpers.ts";
import {
  IconArrowUp, IconCheck, IconChevronDown, IconCpu, IconEye, IconFolder, IconPaperclip, IconRefresh,
  IconSliders, IconSparkles, IconStop, IconTerminal, IconX,
} from "./Icons.tsx";

export interface ProjectDirectoryOption {
  path: string;
  label: string;
}

interface ComposerProps {
  mode: "centered" | "docked";
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  isReadOnlyThread: boolean;
  agyCliOnline: boolean;
  isNewThread: boolean;
  harnesses: HarnessDescriptor[];
  activeHarness: HarnessDescriptor | null;
  newHarnessId: string;
  onSelectNewHarness: (id: string) => void;
  models: ModelChoice[];
  modelsLoading?: boolean;
  selectedModel: string;
  onSelectModel: (id: string) => void;
  selectedEffort: string;
  onSelectEffort: (effort: string) => void;
  draft: string;
  onDraftChange: (value: string) => void;
  phoneContexts?: PhoneContextItem[];
  onRemovePhoneContext?: (index: number) => void;
  activeTurnRunning: boolean;
  submitting: boolean;
  sendingHint?: boolean;
  disabled?: boolean;
  disconnectedNotice?: string | null;
  onReconnect?: () => void;
  onSend: () => void;
  onInterrupt: () => void;
  onHandoff: () => void;
  projectOptions?: ProjectDirectoryOption[];
  selectedProjectPath?: string;
  onSelectProjectPath?: (path: string) => void;
  attachments?: File[];
  onAddAttachments?: (files: FileList) => void;
  onRemoveAttachment?: (index: number) => void;
}

function hidePopoverSafe(el: HTMLDivElement | null) {
  if (!el) return;
  try {
    el.hidePopover?.();
  } catch { /* ignore when not supported or closed */ }
}

export function Composer({
  mode,
  textareaRef,
  isReadOnlyThread,
  agyCliOnline,
  isNewThread,
  harnesses,
  activeHarness,
  newHarnessId,
  onSelectNewHarness,
  models,
  modelsLoading = false,
  selectedModel,
  onSelectModel,
  selectedEffort,
  onSelectEffort,
  draft,
  onDraftChange,
  phoneContexts = [],
  onRemovePhoneContext,
  activeTurnRunning,
  submitting,
  sendingHint = submitting,
  disabled = false,
  disconnectedNotice = null,
  onReconnect,
  onSend,
  onInterrupt,
  onHandoff,
  projectOptions = [],
  selectedProjectPath = "",
  onSelectProjectPath,
  attachments = [],
  onAddAttachments,
  onRemoveAttachment,
}: ComposerProps) {
  const uid = useId();
  const harnessPopId = `${uid}-harness`;
  const projectPopId = `${uid}-project`;
  const modelPopId = `${uid}-model`;
  const harnessPopRef = useRef<HTMLDivElement | null>(null);
  const projectPopRef = useRef<HTMLDivElement | null>(null);
  const modelPopRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [customPathDraft, setCustomPathDraft] = useState("");
  const popDirClass = mode === "centered" ? "popover-down" : "popover-up";
  const isApplePlatform = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const sendShortcutLabel = isApplePlatform ? "⌘↵ 发送" : "Ctrl+↵ 发送";
  const canSendPayload = activeTurnRunning
    ? Boolean(draft.trim())
    : (Boolean(draft.trim()) || attachments.length > 0 || phoneContexts.length > 0);

  if (isReadOnlyThread) {
    const canHandoffAgy = agyCliOnline && activeHarness?.id === "antigravity-desktop";
    return (
      <div className="readonly-card">
        <div className="readonly-copy">
          <IconEye className="muted-icon" />
          <div className="readonly-copy-text">
            <strong>{activeHarness?.id === "antigravity-desktop" ? "桌面端托管会话（只读监看）" : "只读监看会话"}</strong>
            <span>
              {canHandoffAgy
                ? "可实时查看进展；如需继续发送指令，可切换至 Antigravity CLI 接力延续上下文。"
                : `可实时查看进展；如需继续回复，请在原设备的 ${formatHarnessExecutionName(activeHarness)} 中处理。`}
            </span>
          </div>
        </div>
        {canHandoffAgy && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submitting || disabled}
            onClick={onHandoff}
          >
            {sendingHint ? "正在接力…" : "在 Antigravity CLI 接力继续"}
          </button>
        )}
      </div>
    );
  }

  const writableHarnesses = harnesses.filter(h => h.online && h.mode === "readwrite");
  const canPickModels = supportsHarnessModels(activeHarness);
  const defaultModel = getDefaultModelChoice(models);
  const selectedModelObj = selectedModel ? models.find(m => m.id === selectedModel) : undefined;
  const modelLabel = selectedModelObj
    ? selectedModelObj.label
    : defaultModel
      ? `默认 · ${defaultModel.label}`
      : "沿用设备默认";

  const effortInfo = resolveEffortChoices(models, selectedModel);
  const effortValid = Boolean(selectedEffort && effortInfo.efforts.some(e => e.value === selectedEffort));
  const activeEffortValue = effortValid ? selectedEffort : "";
  const activeEffortText = activeEffortValue
    ? formatEffortLabel(activeEffortValue)
    : effortInfo.defaultEffort
      ? formatEffortLabel(effortInfo.defaultEffort)
      : "";
  const modelButtonLabel = activeEffortText ? `${modelLabel} · ${activeEffortText}` : modelLabel;
  const effortHeadSummary = activeEffortValue
    ? formatEffortLabel(activeEffortValue)
    : effortInfo.defaultEffort
      ? `默认 (${formatEffortLabel(effortInfo.defaultEffort)})`
      : "默认";

  const harnessLabel = activeHarness ? formatHarnessExecutionName(activeHarness) : "选择工具";
  const placeholder = activeTurnRunning
    ? "任务进行中，输入补充指令…"
    : `向 ${activeHarness ? formatHarnessExecutionName(activeHarness) : "当前设备"} 发送指令…`;

  const matchedProject = projectOptions.find(opt => opt.path === selectedProjectPath);
  const activeProject: ProjectDirectoryOption | null = matchedProject
    ?? (selectedProjectPath
      ? { path: selectedProjectPath, label: selectedProjectPath.replace(/\/+$/, "").split(/[\\/]/).filter(Boolean).pop() || selectedProjectPath }
      : projectOptions[0] ?? null);

  return (
    <div className={`composer-card${mode === "centered" ? " is-centered" : ""}${disabled ? " is-disconnected" : ""}`}>
      {disabled && disconnectedNotice && (
        <div className="composer-disconnect-bar" role="status">
          <span>{disconnectedNotice}</span>
          {onReconnect && (
            <button type="button" className="btn btn-sm btn-subtle" onClick={onReconnect}>
              <IconRefresh />
              <span>重新连接</span>
            </button>
          )}
        </div>
      )}
      {(attachments.length > 0 || phoneContexts.length > 0) && (
        <div className="composer-attachments-wrap">
          <div className="composer-attachments" aria-label="待发送附件与手机上下文">
            {phoneContexts.map((ctx, index) => (
              <span key={`phone-${ctx.module}-${ctx.title}-${index}`} className="attachment-chip phone-context-chip">
                <IconSparkles className="attachment-chip-icon" />
                <span className="attachment-chip-name" title={`${ctx.title} · ${ctx.summary}`}>{ctx.title}</span>
                <span className="attachment-chip-size phone-context-chip-summary" title={ctx.summary}>{ctx.summary}</span>
                {onRemovePhoneContext && (
                  <button
                    type="button"
                    className="attachment-chip-remove"
                    aria-label={`移除手机能力 ${ctx.title}`}
                    title={`移除手机能力 ${ctx.title}`}
                    disabled={submitting}
                    onClick={() => onRemovePhoneContext(index)}
                  >
                    <IconX />
                  </button>
                )}
              </span>
            ))}
            {attachments.map((file, index) => (
              <span key={`${file.name}-${file.size}-${index}`} className="attachment-chip">
                <IconPaperclip className="attachment-chip-icon" />
                <span className="attachment-chip-name" title={file.name}>{file.name}</span>
                <span className="attachment-chip-size tabular">{formatByteSize(file.size)}</span>
                {onRemoveAttachment && (
                  <button
                    type="button"
                    className="attachment-chip-remove"
                    aria-label={`移除附件 ${file.name}`}
                    title={`移除附件 ${file.name}`}
                    disabled={submitting}
                    onClick={() => onRemoveAttachment(index)}
                  >
                    <IconX />
                  </button>
                )}
              </span>
            ))}
          </div>
          {activeTurnRunning && (
            <p className="composer-attachments-note" role="status">
              任务进行中仅支持发送文字补充要求；已添加的附件将在本轮完成后发出（或可先移除）。
            </p>
          )}
        </div>
      )}
      <textarea
        ref={textareaRef}
        className="composer-textarea scroller"
        aria-label="输入消息"
        placeholder={placeholder}
        rows={mode === "centered" ? 3 : 2}
        value={draft}
        onChange={e => onDraftChange(e.target.value)}
        onKeyDown={e => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && !disabled && canSendPayload) {
            e.preventDefault();
            onSend();
          }
        }}
        disabled={submitting}
      />

      <div className="composer-toolbar">
        <div className="composer-tools">
          {isNewThread && writableHarnesses.length > 0 ? (
            <>
              <button
                type="button"
                className="tool-btn"
                popoverTarget={harnessPopId}
                title="选择新建对话所使用的执行工具"
              >
                <IconTerminal />
                <span className="tool-pill-label">{harnessLabel}</span>
                <IconChevronDown className="tool-pill-caret" />
              </button>
              <div
                id={harnessPopId}
                ref={harnessPopRef}
                popover="auto"
                className={`popover-panel ${popDirClass}`}
              >
                <div className="popover-heading">选择执行工具</div>
                {writableHarnesses.map(h => {
                  const chosen = h.id === newHarnessId;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      className={`popover-item${chosen ? " selected" : ""}`}
                      onClick={() => {
                        onSelectNewHarness(h.id);
                        hidePopoverSafe(harnessPopRef.current);
                      }}
                    >
                      <span className="popover-item-check">{chosen ? <IconCheck /> : null}</span>
                      <span className="popover-item-body">
                        <span className="popover-item-title">{formatHarnessExecutionName(h)}</span>
                        <span className="popover-item-desc">
                          {supportsHarnessModels(h) ? "支持指定模型与思考深度" : describeHarnessModelBehavior(h)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <span className="tool-chip" title={`当前对话绑定工具：${formatHarnessExecutionName(activeHarness)}`}>
              <IconTerminal />
              <span>{harnessLabel}</span>
            </span>
          )}

          {isNewThread && activeProject && onSelectProjectPath && (
            <>
              <button
                type="button"
                className={`tool-btn${selectedProjectPath ? " is-custom" : ""}`}
                popoverTarget={projectPopId}
                title={`目标项目目录：${activeProject.path}`}
              >
                <IconFolder />
                <span className="tool-pill-label">{activeProject.label}</span>
                <IconChevronDown className="tool-pill-caret" />
              </button>
              <div
                id={projectPopId}
                ref={projectPopRef}
                popover="auto"
                className={`popover-panel popover-wide ${popDirClass}`}
              >
                <div className="popover-heading">选择目标项目</div>
                {projectOptions.map(option => {
                  const chosen = option.path === activeProject.path;
                  return (
                    <button
                      key={option.path}
                      type="button"
                      className={`popover-item${chosen ? " selected" : ""}`}
                      onClick={() => {
                        onSelectProjectPath(option.path);
                        hidePopoverSafe(projectPopRef.current);
                      }}
                    >
                      <span className="popover-item-check">{chosen ? <IconCheck /> : null}</span>
                      <span className="popover-item-body">
                        <span className="popover-item-title">{option.label}</span>
                        <span className="popover-item-desc">{option.path}</span>
                      </span>
                    </button>
                  );
                })}
                <hr className="popover-sep" />
                <form
                  className="popover-custom-path"
                  onSubmit={e => {
                    e.preventDefault();
                    const trimmed = customPathDraft.trim();
                    if (!trimmed) return;
                    onSelectProjectPath(trimmed);
                    setCustomPathDraft("");
                    hidePopoverSafe(projectPopRef.current);
                  }}
                >
                  <input
                    type="text"
                    className="field-input popover-path-input"
                    aria-label="输入其他目录路径"
                    placeholder="输入目录绝对路径，如 /Users/.../proj"
                    value={customPathDraft}
                    onChange={e => setCustomPathDraft(e.target.value)}
                  />
                  <button type="submit" className="btn btn-sm btn-subtle" disabled={!customPathDraft.trim()}>
                    确定
                  </button>
                </form>
              </div>
            </>
          )}

          {canPickModels ? (
            (models.length > 0 || effortInfo.efforts.length > 0) ? (
              <>
                <button
                  type="button"
                  className={`tool-btn${selectedModel || activeEffortValue ? " is-custom" : ""}`}
                  popoverTarget={modelPopId}
                  title="选择模型与思考深度"
                >
                  <IconCpu />
                  <span className="tool-pill-label">{modelButtonLabel}</span>
                  <IconChevronDown className="tool-pill-caret" />
                </button>
                <div
                  id={modelPopId}
                  ref={modelPopRef}
                  popover="auto"
                  className={`popover-panel popover-model-panel ${popDirClass}`}
                >
                  {effortInfo.efforts.length > 0 && (
                    <>
                      <div className="model-effort-section">
                        <div className="model-effort-head">
                          <span>思考深度</span>
                          <span>{effortHeadSummary}</span>
                        </div>
                        <div className="effort-rail" role="group" aria-label="思考深度">
                          <button
                            type="button"
                            className={`effort-option${!activeEffortValue ? " active" : ""}`}
                            aria-pressed={!activeEffortValue}
                            title={effortInfo.defaultEffort ? `沿用默认强度（${formatEffortLabel(effortInfo.defaultEffort)}）` : "默认强度"}
                            onClick={() => onSelectEffort("")}
                          >
                            默认
                          </button>
                          {effortInfo.efforts.map(ef => {
                            const chosen = ef.value === activeEffortValue;
                            return (
                              <button
                                key={ef.value}
                                type="button"
                                className={`effort-option${chosen ? " active" : ""}`}
                                aria-pressed={chosen}
                                title={ef.description || ef.label}
                                onClick={() => onSelectEffort(ef.value)}
                              >
                                {ef.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      {models.length > 0 && <hr className="popover-sep" />}
                    </>
                  )}
                  {models.length > 0 && (
                    <>
                      <div className="popover-heading">可用模型</div>
                      <button
                        type="button"
                        className={`popover-item${!selectedModel ? " selected" : ""}`}
                        onClick={() => {
                          onSelectModel("");
                          hidePopoverSafe(modelPopRef.current);
                        }}
                      >
                        <span className="popover-item-check">{!selectedModel ? <IconCheck /> : null}</span>
                        <span className="popover-item-body">
                          <span className="popover-item-title">沿用设备默认</span>
                          {defaultModel && <span className="popover-item-desc">当前默认：{defaultModel.label}</span>}
                        </span>
                      </button>
                      {models.map(m => {
                        const chosen = m.id === selectedModel;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={`popover-item${chosen ? " selected" : ""}`}
                            onClick={() => {
                              onSelectModel(m.id);
                              hidePopoverSafe(modelPopRef.current);
                            }}
                          >
                            <span className="popover-item-check">{chosen ? <IconCheck /> : null}</span>
                            <span className="popover-item-body">
                              <span className="popover-item-title">{m.label}</span>
                              {m.isDefault && <span className="popover-item-desc">当前设备默认推荐</span>}
                            </span>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              </>
            ) : (
              <span
                className="tool-hint"
                title={describeHarnessModelBehavior(activeHarness)}
              >
                <IconCpu />
                <span>{modelsLoading ? "正在加载模型…" : "沿用设备默认"}</span>
              </span>
            )
          ) : (
            <span
              className="tool-hint"
              title={describeHarnessModelBehavior(activeHarness)}
            >
              <IconSliders />
              <span>沿用设备默认模型</span>
            </span>
          )}

          {!activeTurnRunning && onAddAttachments && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="sr-only-input"
                aria-label="选择附件文件"
                onChange={e => {
                  if (e.target.files && e.target.files.length > 0) {
                    onAddAttachments(e.target.files);
                  }
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className={`tool-btn${attachments.length > 0 ? " active" : ""}`}
                aria-label="添加附件"
                title="添加文件附件（单文件不超过 10 MB）"
                disabled={submitting || disabled}
                onClick={() => fileInputRef.current?.click()}
              >
                <IconPaperclip />
                <span className="tool-attach-label">附件</span>
                {attachments.length > 0 && <span className="tabular">({attachments.length})</span>}
              </button>
            </>
          )}
          {getNativeCapabilities().phoneCapabilities && (
            <button
              type="button"
              className="tool-btn"
              aria-label="手机能力"
              title="读取日历、提醒、位置、照片或健康摘要作为本次上下文"
              disabled={submitting || disabled}
              onClick={() => void openPhoneCapabilities()}
            >
              <IconSparkles />
              <span className="tool-attach-label">手机能力</span>
            </button>
          )}
        </div>

        <div className="composer-actions">
          <span className="composer-kbd" aria-hidden="true">{sendShortcutLabel}</span>
          {activeTurnRunning && (
            <button
              type="button"
              className="icon-cta danger"
              aria-label="停止当前轮次"
              title="停止当前轮次"
              disabled={disabled}
              onClick={onInterrupt}
            >
              <IconStop />
            </button>
          )}
          <button
            type="button"
            className="icon-cta primary"
            aria-label={sendingHint ? "正在发送" : activeTurnRunning ? "发送补充指令" : "发送消息"}
            title={disabled ? "连接恢复后可发送（已保留草稿）" : activeTurnRunning ? "发送补充指令" : `发送（${sendShortcutLabel.replace(" 发送", "")}）`}
            disabled={submitting || disabled || !canSendPayload}
            onClick={onSend}
          >
            <IconArrowUp />
          </button>
        </div>
      </div>
    </div>
  );
}
