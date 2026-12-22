import { act, renderHook } from "@testing-library/react";
import { StrictMode, Suspense } from "react";
import { expect, it } from "vitest";
import { useFileDropTarget } from "./useFileDropTarget";
const file = { id: 1, name: "draft.md", revision: 3 };
it("offers immediately and only consumes after the prompt commits", () => {
  const { result } = renderHook(() => useFileDropTarget<typeof file>({ enabled: true, scopeKey: 1 }));
  act(() => { result.current.hover(file); expect(result.current.consume()).toBeNull(); });
  act(() => result.current.hover(file));
  expect(result.current.readyTarget).toEqual(file);
  act(() => { expect(result.current.consume()).toEqual(file); expect(result.current.consume()).toBeNull(); });
});
it("retains the displayed baseline until leaving and clears on scope change", () => {
  const { result, rerender } = renderHook(({ scopeKey }) => useFileDropTarget<typeof file>({ enabled: true, scopeKey }), { initialProps: { scopeKey: 1 } });
  act(() => result.current.hover(file));
  act(() => result.current.hover({ ...file, revision: 9 }));
  expect(result.current.readyTarget).toEqual(file);
  rerender({ scopeKey: 2 }); expect(result.current.consume()).toBeNull();
  act(() => result.current.hover(file)); act(() => result.current.leave());
  expect(result.current.consume()).toBeNull();
});
it("revokes the old prompt synchronously when changing target", () => {
  const { result } = renderHook(() => useFileDropTarget<typeof file>({ enabled: true, scopeKey: 1 }));
  act(() => result.current.hover(file));
  act(() => { result.current.hover({ ...file, id: 2 }); expect(result.current.consume()).toBeNull(); });
});
it("does not authorize a suspended prompt", () => {
  const pending = new Promise<void>(() => {});
  const { result } = renderHook(() => {
    const target = useFileDropTarget<typeof file>({ enabled: true, scopeKey: 1 });
    if (target.readyTarget) throw pending;
    return target;
  }, { wrapper: ({ children }) => <Suspense fallback={null}>{children}</Suspense> });
  act(() => result.current.hover(file)); expect(result.current.consume()).toBeNull();
});
it("clears disabled and unmounted targets", () => {
  const { result, rerender, unmount } = renderHook(({ enabled }) => useFileDropTarget<typeof file>({ enabled, scopeKey: 1 }), { initialProps: { enabled: true }, wrapper: StrictMode });
  act(() => result.current.hover(file)); rerender({ enabled: false });
  act(() => result.current.hover(file)); expect(result.current.readyTarget).toBeNull();
  rerender({ enabled: true }); act(() => result.current.hover(file));
  const consume = result.current.consume; unmount(); expect(consume()).toBeNull();
});
