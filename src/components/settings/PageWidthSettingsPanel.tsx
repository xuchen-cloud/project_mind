import { useUiStore, type PageWidthMode } from "../../state/ui-store";

const PAGE_WIDTH_OPTIONS: { value: PageWidthMode; label: string; description: string }[] = [
  { value: "adaptive", label: "自适应", description: "根据页面类型调整内容宽度" },
  { value: "narrow", label: "窄", description: "缩短每行文字，适合专注阅读和写作" },
  { value: "wide", label: "宽", description: "减少换行，适合长文档和并排内容" },
  { value: "full", label: "全宽", description: "铺满可用空间，适合表格和长列表" },
];

export function PageWidthSettingsPanel() {
  const pageWidthMode = useUiStore((state) => state.pageWidthMode);
  const setPageWidthMode = useUiStore((state) => state.setPageWidthMode);
  const current = PAGE_WIDTH_OPTIONS.find((option) => option.value === pageWidthMode)!;

  return (
    <section data-testid="page-width-settings-panel" className="grid gap-4 border-b border-border pb-4">
      <h2 className="text-title font-medium text-text">编辑器外观</h2>
      <div className="editor-width">
        <div>
          <h3 className="text-body font-medium">页面宽度</h3>
          <p className="mt-1 text-ui text-text-muted">立即应用到本机的工作区、项目首页和笔记页。</p>
        </div>
        <div className="editor-width__choices" role="group" aria-label="页面宽度">
          {PAGE_WIDTH_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              title={option.description}
              aria-pressed={option.value === pageWidthMode}
              onClick={() => setPageWidthMode(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <p className="text-ui text-text-soft" role="note">
        {current.description}。
      </p>
    </section>
  );
}
