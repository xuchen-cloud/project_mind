import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { Button, Dialog } from "../../ui/components";

// A panel can contain more than one independently saved form.
const Drafts = createContext<Map<symbol, "dirty" | "saving"> | null>(null);

export function useSettingsDraft(dirty: boolean, saving = false) {
  const drafts = useContext(Drafts);
  useLayoutEffect(() => {
    if (!drafts || (!dirty && !saving)) return;
    const form = Symbol();
    drafts.set(form, saving ? "saving" : "dirty");
    return () => { drafts.delete(form); };
  }, [drafts, dirty, saving]);
}

export function SettingsDraftBoundary({ children, dirty = false }: {
  dirty?: boolean;
  children: (requestLeave: (leave: () => void) => void) => ReactNode;
}) {
  const [drafts] = useState(() => new Map<symbol, "dirty" | "saving">());
  const [pending, setPending] = useState<{ leave: () => void; saving: boolean } | null>(null);
  const requestLeave = (leave: () => void) => {
    if (!dirty && !drafts.size) return leave();
    setPending({ leave, saving: [...drafts.values()].includes("saving") });
  };
  return <Drafts.Provider value={drafts}>
    {children(requestLeave)}
    <Dialog open={!!pending} title={pending?.saving ? "正在保存" : "放弃未保存的更改？"}
      onClose={() => setPending(null)} layerClassName="z-50" bodyClassName="settings-form-body"
      footer={<>
        <Button onClick={() => setPending(null)}>{pending?.saving ? "返回设置" : "继续编辑"}</Button>
        {!pending?.saving && <Button variant="danger" onClick={() => { setPending(null); pending?.leave(); }}>放弃更改</Button>}
      </>}>
      <p>{pending?.saving ? "保存还未完成，请稍后再离开。" : "离开后，未保存的内容将丢失。已保存的设置不会改变。"}</p>
    </Dialog>
  </Drafts.Provider>;
}
