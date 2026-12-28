import { Toggle } from "../../ui/shadcn/toggle";
import { useLayoutMode } from "../../state/layout-mode";
import { useState } from "react";
import { SectionHeader, SingleChoice } from "../../ui/components";
import { useUiStore, type PageWidthMode } from "../../state/ui-store";

const PAGE_WIDTH_OPTIONS: { value: PageWidthMode; label: string; description: string }[] = [
  { value: "adaptive", label: "自适应", description: "根据页面类型调整内容宽度" },
  { value: "narrow", label: "窄", description: "缩短每行文字，适合专注阅读和写作" },
  { value: "wide", label: "宽", description: "减少换行，适合长文档和并排内容" },
  { value: "full", label: "全宽", description: "铺满可用空间，适合表格和长列表" },
];

export function PageWidthSettingsPanel() {
  const mode = useLayoutMode(state => state.mode);
  const choose = useLayoutMode(state => state.choose);
  const theme = useLayoutMode(state => state.theme);
  const chooseTheme = useLayoutMode(state => state.chooseTheme);
  const [layoutError, setLayoutError] = useState("");
  const pageWidthMode = useUiStore((state) => state.pageWidthMode);
  const setPageWidthMode = useUiStore((state) => state.setPageWidthMode);
  const [applied, setApplied] = useState(false);
  const current = PAGE_WIDTH_OPTIONS.find((option) => option.value === pageWidthMode)!;

  return (
    <section data-testid="page-width-settings-panel" className="settings-stack border-b border-border pb-5">
      <SectionHeader title="编辑器外观" description="页面宽度在本机立即生效。笔记排版可以先预览，应用后更新工作区的所有笔记。" />
      <div className="editor-width">
        <div>
          <h3 className="text-body font-medium">界面布局</h3>
          <p className="mt-1 text-ui text-text-muted" role="status">
            {mode === "classic" ? "经典版在顶部排列项目标签。" : "新版在左侧切换项目，工作区首页列出所有项目。"}可随时切换，选择保存在本机。
          </p>
          {layoutError && <p role="alert" className="text-danger">{layoutError}</p>}
        </div>
        <div className="editor-width__choices" role="group" aria-label="界面布局">
          {(["classic", "modern"] as const).map(value => (
            <Toggle type="button" key={value} pressed={mode === value}
              onClick={() => {
                try {
                  choose(value);
                  setLayoutError("");
                } catch {
                  setLayoutError("无法保存布局偏好，已保留当前布局。请检查本机存储后重试。");
                }
              }}>{value === "classic" ? "经典版" : "新版"}</Toggle>
          ))}
        </div>
      </div>
      {mode === "modern" && <div className="editor-width">
        <h3 className="text-body font-medium">颜色模式</h3>
        <SingleChoice ariaLabel="颜色模式" value={theme}
          options={[{ value: "system", label: "跟随系统" }, { value: "light", label: "浅色" }, { value: "dark", label: "深色" }] as const}
          onValueChange={value => {
            try {
              chooseTheme(value);
              setLayoutError("");
            } catch {
              setLayoutError("无法保存颜色偏好，已保留当前颜色。请检查本机存储后重试。");
            }
          }} />
      </div>}
      <div className="editor-width">
        <div>
          <h3 className="text-body font-medium">页面宽度</h3>
          <p className="mt-1 text-ui text-text-muted">{current.description}。{applied && <span role="status">已自动保存到本机</span>}</p>
        </div>
        <div className="editor-width__choices" role="group" aria-label="页面宽度">
          {PAGE_WIDTH_OPTIONS.map((option) => (
            <Toggle
              key={option.value}
              type="button"
              title={option.description}
              pressed={option.value === pageWidthMode}
              onClick={() => { setPageWidthMode(option.value); setApplied(true); }}
            >
              {option.label}
            </Toggle>
          ))}
        </div>
      </div>
    </section>
  );
}
