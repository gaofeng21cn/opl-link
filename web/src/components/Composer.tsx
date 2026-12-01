import { useId, useRef } from "react";
import type { HarnessDescriptor } from "../protocol/index.ts";
import {
  describeHarnessModelBehavior, formatEffortLabel, formatHarnessShortName, getDefaultModelChoice,
  resolveEffortChoices, supportsHarnessModels, type ModelChoice,
} from "../ui-helpers.ts";
import {
  IconArrowUp, IconBrain, IconCheck, IconChevronDown, IconCpu, IconEye, IconSliders, IconStop, IconTerminal,
} from "./Icons.tsx";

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
  onSend: () => void;
  onInterrupt: () => void;
  onHandoff: () => void;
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
  onSend,
  onInterrupt,
  onHandoff,
}: ComposerProps) {
  const uid = useId();
  const harnessPopId = `${uid}-harness`;
  const modelPopId = `${uid}-model`;
  const effortPopId = `${uid}-effort`;
  const harnessPopRef = useRef<HTMLDivElement | null>(null);
  const modelPopRef = useRef<HTMLDivElement | null>(null);
  const effortPopRef = useRef<HTMLDivElement | null>(null);
  const popDirClass = mode === "centered" ? "popover-down" : "popover-up";

  if (isReadOnlyThread) {
    return (
      <div className="readonly-card">
        <div className="readonly-copy">
          <IconEye className="muted-icon" />
          <span>当前为只读会话，可实时查看进展，不支持直接注入回复。</span>
        </div>
        {agyCliOnline && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submitting}
            onClick={onHandoff}
          >
            {submitting ? "正在接力…" : "接力继续对话"}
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
    ? `深度思考 · ${formatEffortLabel(activeEffortValue)}`
    : effortInfo.defaultEffort
      ? `深度思考 · 默认（${formatEffortLabel(effortInfo.defaultEffort)}）`
      : "深度思考 · 默认";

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

  return (
    <div className={`composer-card${mode === "centered" ? " is-centered" : ""}`}>
      <textarea
        className="composer-textarea scroller"
        aria-label="输入消息"
        placeholder={placeholder}
        rows={mode === "centered" ? 3 : 2}
        value={draft}
        onChange={e => onDraftChange(e.target.value)}
        onKeyDown={e => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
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
              title={`${activeHarness?.name ?? "该引擎"} 不单独暴露模型清单，发送时将使用电脑端配置的默认模型`}
            >
              <IconSliders />
              <span>{describeHarnessModelBehavior(activeHarness)}</span>
            </span>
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
              onClick={onInterrupt}
            >
              <IconStop />
            </button>
          )}
          <button
            type="button"
            className="icon-cta primary"
            aria-label={submitting ? "正在发送" : activeTurnRunning ? "发送补充指令" : "发送消息"}
            title={activeTurnRunning ? "发送补充指令" : "发送（Cmd/Ctrl + Enter）"}
            disabled={submitting || !draft.trim()}
            onClick={onSend}
          >
            <IconArrowUp />
          </button>
        </div>
      </div>
    </div>
  );
}
