import { expect, it, vi, afterEach } from "vitest";
import {
  copyDiagram,
  supportsSvgClipboard,
} from "../src/adapters/diagramClipboard";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("copies source as text", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await copyDiagram("source", "graph TD", "<svg/>");
  expect(writeText).toHaveBeenCalledWith("graph TD");
});
it("writes promised PNG during the gesture and propagates rejection", async () => {
  let value: Record<string, Promise<Blob>> | undefined;
  class Item {
    constructor(v: Record<string, Promise<Blob>>) {
      value = v;
    }
  }
  vi.stubGlobal("ClipboardItem", Item);
  const write = vi.fn().mockRejectedValue(new Error("denied"));
  vi.stubGlobal("navigator", { clipboard: { write } });
  const pending = copyDiagram("png", "", "<svg/>");
  expect(write).toHaveBeenCalledOnce();
  await expect(pending).rejects.toThrow("denied");
  await expect(value!["image/png"]).rejects.toThrow();
});
it("copies SVG markup as text when vector clipboard data is unsupported", async () => {
  class Item {
    static supports() {
      return false;
    }
  }
  vi.stubGlobal("ClipboardItem", Item);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  expect(supportsSvgClipboard()).toBe(false);
  await copyDiagram("svg", "", "<svg/>");
  expect(writeText).toHaveBeenCalledWith("<svg/>");
});
it("uses native viewBox, 3x resolution, and caps raster resources", async () => {
  const sizes: number[][] = [];
  const inputs: Blob[] = [];
  vi.stubGlobal("URL", {
    createObjectURL: (blob: Blob) => {
      inputs.push(blob);
      return "blob:test";
    },
    revokeObjectURL: vi.fn(),
  });
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_: string) {
        this.onload?.();
      }
    },
  );
  const context = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
  ) {
    sizes.push([this.width, this.height]);
    callback(new Blob(["png"], { type: "image/png" }));
  });
  const { diagramPng } = await import("../src/adapters/diagramClipboard");
  expect(
    (
      await diagramPng(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"/>',
      )
    ).type,
  ).toBe("image/png");
  await diagramPng(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10000 10000"/>',
  );
  expect(sizes).toEqual([
    [300, 150],
    [4000, 4000],
  ]);
  const markup = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(inputs[0]);
  });
  expect(markup).toContain('width="300"');
  expect(markup).toContain('height="150"');
  expect(inputs[0].type).toBe("image/svg+xml");
  vi.restoreAllMocks();
});

it('copies the same vector as an SVG image and editable markup', async () => {
  class Item {
    static supports(type: string) { return type === 'image/svg+xml'; }
    constructor(public data: Record<string, Blob>) {}
  }
  vi.stubGlobal('ClipboardItem', Item);
  const write = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { write } });
  await copyDiagram('svg', '', '<svg/>');
  const item = write.mock.calls[0][0][0] as Item;
  expect(item.data['image/svg+xml']).toMatchObject({ type: 'image/svg+xml', size: 6 });
  expect(item.data['text/plain']).toMatchObject({ type: 'text/plain', size: 6 });
});
