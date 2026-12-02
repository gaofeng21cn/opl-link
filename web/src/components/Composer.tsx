import { useId, useRef } from "react";
import type { HarnessDescriptor } from "../protocol/index.ts";
import {
  describeHarnessModelBehavior, formatByteSize, formatEffortLabel, formatHarnessShortName, getDefaultModelChoice,
  resolveEffortChoices, supportsHarnessModels, type ModelChoice,
} from "../ui-helpers.ts";
import {
  IconArrowUp, IconBrain, IconCheck, IconChevronDown, IconCpu, IconEye, IconFolder, IconPaperclip, IconRefresh,
  IconSliders, IconStop, IconTerminal, IconX,
} from "./Icons.tsx";

export interface ProjectDirectoryOption {
  path: string;
  label: string;
}

interface ComposerProps {
  mode: "centered" | "docked";
  isReadOnlyThread: boolean;
  agyCliOnline: boolean;
  isNewThread: boolean;
  harnesses: HarnessDescriptor[];
  activeHarness: HarnessDescriptor | null;
  newHarnessId: string;
  onSelectNewHarness: (id: string) => void;
  models: ModelChoice[];
  selectedModel: string;
  onSelectModel: (id: string) => void;
  selectedEffort: string;
  onSelectEffort: (effort: string) => void;
  draft: string;
  onDraftChange: (value: string) => void;
  activeTurnRunning: boolean;
  submitting: boolean;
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
  isReadOnlyThread,
  agyCliOnline,
  isNewThread,
  harnesses,
  activeHarness,
  newHarnessId,
  onSelectNewHarness,
  models,
  selectedModel,
  onSelectModel,
  selectedEffort,
  onSelectEffort,
  draft,
  onDraftChange,
  activeTurnRunning,
  submitting,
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
  const effortPopId = `${uid}-effort`;
  const harnessPopRef = useRef<HTMLDivElement | null>(null);
  const projectPopRef = useRef<HTMLDivElement | null>(null);
  const modelPopRef = useRef<HTMLDivElement | null>(null);
  const effortPopRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const popDirClass = mode === "centered" ? "popover-down" : "popover-up";

  if (isReadOnlyThread) {
    return (
      <div className="readonly-card">
        <div className="readonly-copy">
          <IconEye className="muted-icon" />
          <div className="readonly-copy-text">
            <strong>桌面端托管会话（实时只读）</strong>
            <span>
              {agyCliOnline
                ? "可实时查看进展；如需继续发送指令，可交由 Antigravity CLI 接力延续上下文。"
                : "可实时查看进展；如需继续回复，请在电脑端 Antigravity 桌面版完成。"}
            </span>
          </div>
        </div>
        {agyCliOnline && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submitting || disabled}
            onClick={onHandoff}
          >
            {submitting ? "正在接力…" : "在 AGY CLI 接力继续"}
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
      : "沿用电脑默认";

  const effortInfo = resolveEffortChoices(models, selectedModel);
  const effortValid = Boolean(selectedEffort && effortInfo.efforts.some(e => e.value === selectedEffort));
  const activeEffortValue = effortValid ? selectedEffort : "";
  const effortLabel = activeEffortValue
    ? `思考 · ${formatEffortLabel(activeEffortValue)}`
    : effortInfo.defaultEffort
      ? `思考 · ${formatEffortLabel(effortInfo.defaultEffort)}`
      : "思考 · 默认";

  const harnessDisplayName = (h: Pick<HarnessDescriptor, "id" | "name"> | null | undefined) => {
    if (!h) return "电脑引擎";
    if (h.id === "codex") return "Codex";
    if (h.id === "antigravity-cli" || h.id === "antigravity-desktop" || h.id === "antigravity") return "Antigravity";
    if (h.id === "dsh") return "DSH";
    return h.name;
  };
  const harnessShort = activeHarness ? formatHarnessShortName(activeHarness) : "选择引擎";
  const placeholder = activeTurnRunning
    ? "任务进行中，输入补充指令…"
    : `向 ${harnessDisplayName(activeHarness)} 发送指令…`;

  const activeProject = projectOptions.find(opt => opt.path === selectedProjectPath) ?? projectOptions[0] ?? null;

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
      {attachments.length > 0 && (
        <div className="composer-attachments" aria-label="待发送附件">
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
      )}
      <textarea
        className="composer-textarea scroller"
        aria-label="输入消息"
        placeholder={placeholder}
        rows={mode === "centered" ? 3 : 2}
        value={draft}
        onChange={e => onDraftChange(e.target.value)}
        onKeyDown={e => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && !disabled && draft.trim()) {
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
                className="tool-pill"
                popoverTarget={harnessPopId}
                title="选择新建对话所使用的运行引擎"
              >
                <IconTerminal />
                <span className="tool-pill-label">{harnessShort}</span>
                <IconChevronDown className="tool-pill-caret" />
              </button>
              <div
                id={harnessPopId}
                ref={harnessPopRef}
                popover="auto"
                className={`popover-panel ${popDirClass}`}
              >
                <div className="popover-heading">选择运行引擎</div>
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
                        <span className="popover-item-title">{harnessDisplayName(h)}</span>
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
            <span className="tool-chip" title={`当前对话绑定引擎：${harnessDisplayName(activeHarness)}`}>
              <IconTerminal />
              <span>{harnessShort}</span>
            </span>
          )}

          {isNewThread && activeProject && onSelectProjectPath && (
            <>
              <button
                type="button"
                className={`tool-pill${selectedProjectPath ? " active" : ""}`}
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
              </div>
            </>
          )}

          {canPickModels ? (
            <>
              {models.length > 0 && (
                <>
                  <button
                    type="button"
                    className={`tool-pill${selectedModel ? " active" : ""}`}
                    popoverTarget={modelPopId}
                    title="选择 Codex 模型"
                  >
                    <IconCpu />
                    <span className="tool-pill-label">{modelLabel}</span>
                    <IconChevronDown className="tool-pill-caret" />
                  </button>
                  <div
                    id={modelPopId}
                    ref={modelPopRef}
                    popover="auto"
                    className={`popover-panel ${popDirClass}`}
                  >
                    <div className="popover-heading">Codex 模型</div>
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
                        <span className="popover-item-title">沿用电脑默认</span>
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
                            {m.isDefault && <span className="popover-item-desc">电脑端默认推荐</span>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              {effortInfo.efforts.length > 0 && (
                <>
                  <button
                    type="button"
                    className={`tool-pill${activeEffortValue ? " active" : ""}`}
                    popoverTarget={effortPopId}
                    title="调整 Codex 深度思考强度"
                  >
                    <IconBrain />
                    <span className="tool-pill-label">{effortLabel}</span>
                    <IconChevronDown className="tool-pill-caret" />
                  </button>
                  <div
                    id={effortPopId}
                    ref={effortPopRef}
                    popover="auto"
                    className={`popover-panel ${popDirClass}`}
                  >
                    <div className="popover-heading">深度思考</div>
                    <button
                      type="button"
                      className={`popover-item${!activeEffortValue ? " selected" : ""}`}
                      onClick={() => {
                        onSelectEffort("");
                        hidePopoverSafe(effortPopRef.current);
                      }}
                    >
                      <span className="popover-item-check">{!activeEffortValue ? <IconCheck /> : null}</span>
                      <span className="popover-item-body">
                        <span className="popover-item-title">默认强度</span>
                        {effortInfo.defaultEffort && (
                          <span className="popover-item-desc">
                            当前默认：{formatEffortLabel(effortInfo.defaultEffort)}
                          </span>
                        )}
                      </span>
                    </button>
                    {effortInfo.efforts.map(ef => {
                      const chosen = ef.value === activeEffortValue;
                      return (
                        <button
                          key={ef.value}
                          type="button"
                          className={`popover-item${chosen ? " selected" : ""}`}
                          onClick={() => {
                            onSelectEffort(ef.value);
                            hidePopoverSafe(effortPopRef.current);
                          }}
                        >
                          <span className="popover-item-check">{chosen ? <IconCheck /> : null}</span>
                          <span className="popover-item-body">
                            <span className="popover-item-title">{ef.label}</span>
                            {ef.description && <span className="popover-item-desc">{ef.description}</span>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          ) : (
            <span
              className="tool-hint"
              title={describeHarnessModelBehavior(activeHarness)}
            >
              <IconSliders />
              <span>沿用本机默认模型</span>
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
                className="tool-pill"
                aria-label="添加附件"
                title="添加文件附件（单文件不超过 10 MB）"
                disabled={submitting || disabled}
                onClick={() => fileInputRef.current?.click()}
              >
                <IconPaperclip />
                <span>附件{attachments.length > 0 ? ` (${attachments.length})` : ""}</span>
              </button>
            </>
          )}
        </div>

        <div className="composer-actions">
          <span className="composer-kbd" aria-hidden="true">⌘↵ 发送</span>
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
            aria-label={submitting ? "正在发送" : activeTurnRunning ? "发送补充指令" : "发送消息"}
            title={disabled ? "连接恢复后可发送（已保留草稿）" : activeTurnRunning ? "发送补充指令" : "发送（Cmd/Ctrl + Enter）"}
            disabled={submitting || disabled || !draft.trim()}
            onClick={onSend}
          >
            <IconArrowUp />
          </button>
        </div>
      </div>
    </div>
  );
}
