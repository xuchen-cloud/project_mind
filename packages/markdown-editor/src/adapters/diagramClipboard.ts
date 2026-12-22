/** SVG clipboard support must be advertised explicitly; use plain SVG text when the platform does not advertise vector support. */
export function supportsSvgClipboard(): boolean {
  return (
    typeof ClipboardItem !== "undefined" &&
    typeof ClipboardItem.supports === "function" &&
    ClipboardItem.supports("image/svg+xml")
  );
}

/** Rasterize the native diagram, independent of its current editor display size. */
export async function diagramPng(svg: string): Promise<Blob> {
  const root = new DOMParser().parseFromString(
    svg,
    "image/svg+xml",
  ).documentElement;
  if (root.localName !== "svg" || root.querySelector("parsererror"))
    throw new Error("图表 SVG 无效");
  const box = root
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const width =
    box?.length === 4
      ? box[2]
      : Number.parseFloat(root.getAttribute("width") || "");
  const height =
    box?.length === 4
      ? box[3]
      : Number.parseFloat(root.getAttribute("height") || "");
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    throw new Error("图表尺寸无效");
  const ratio = Math.min(
    3,
    4096 / width,
    4096 / height,
    Math.sqrt(16_000_000 / (width * height)),
  );
  const pixelWidth = Math.max(1, Math.floor(width * ratio));
  const pixelHeight = Math.max(1, Math.floor(height * ratio));
  root.setAttribute("width", String(pixelWidth));
  root.setAttribute("height", String(pixelHeight));
  const url = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(root)], {
      type: "image/svg+xml",
    }),
  );
  const image = new Image();
  const canvas = document.createElement("canvas");
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("无法加载图表图像"));
      image.src = url;
    });
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建图表画布");
    // Keep the SVG's own theme background; opaque base also makes transparent light diagrams readable.
    const background = root.style.backgroundColor || root.style.background;
    context.fillStyle =
      background && background !== "transparent" ? background : "#ffffff";
    context.fillRect(0, 0, pixelWidth, pixelHeight);
    context.drawImage(image, 0, 0, pixelWidth, pixelHeight);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("无法生成 PNG 图表")),
        "image/png",
      ),
    );
  } finally {
    image.onload = null;
    image.onerror = null;
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

export async function copyDiagram(
  format: "source" | "svg" | "png",
  source: string,
  svg: string,
): Promise<void> {
  if (format === "source") return navigator.clipboard.writeText(source);
  if (format === "svg" && !supportsSvgClipboard())
    return navigator.clipboard.writeText(svg);
  if (format === "svg") {
    return navigator.clipboard.write([
      new ClipboardItem({
        "image/svg+xml": new Blob([svg], { type: "image/svg+xml" }),
        "text/plain": new Blob([svg], { type: "text/plain" }),
      }),
    ]);
  }
  // The clipboard call must precede awaiting rasterization to retain the browser's user activation.
  const png = diagramPng(svg);
  // A rejected clipboard operation can leave the promised representation unused.
  void png.catch(() => undefined);
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
