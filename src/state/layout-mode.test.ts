import { beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

it("starts in classic, remembers a local switch and can return to classic", async () => {
  const { useLayoutMode } = await import("./layout-mode");
  expect(useLayoutMode.getState().mode).toBe("classic");
  useLayoutMode.getState().choose("modern");
  vi.resetModules();
  const reloaded = (await import("./layout-mode")).useLayoutMode;
  expect(reloaded.getState().mode).toBe("modern");
  reloaded.getState().choose("classic");
  vi.resetModules();
  expect((await import("./layout-mode")).useLayoutMode.getState().mode).toBe("classic");
});

it("does not apply an unrecognized saved layout", async () => {
  localStorage.setItem("mind.layout", "experimental");
  const { useLayoutMode } = await import("./layout-mode");
  expect(useLayoutMode.getState().mode).toBe("classic");
});

it("retains an explicit theme across reloads and ignores unknown values", async () => {
  const { useLayoutMode } = await import("./layout-mode");
  useLayoutMode.getState().chooseTheme("light");
  vi.resetModules();
  expect((await import("./layout-mode")).useLayoutMode.getState().theme).toBe("light");
  localStorage.setItem("mind.layout.theme", "unknown");
  vi.resetModules();
  expect((await import("./layout-mode")).useLayoutMode.getState().theme).toBe("system");
});
