import { useMemo } from "react";
import { useModernLayout } from "../../state/layout-mode";
import { getRenderableRichTextHtml, RichTextViewer } from "../rich-editor";

export function HomeRecordPreview({ html, markdown, active, hideEmpty = false }: { html: string; markdown: string; active: boolean; hideEmpty?: boolean }) {
  const modern = useModernLayout();
  const preview = useMemo(() => {
    const document = new DOMParser().parseFromString(getRenderableRichTextHtml({ html, markdown }), "text/html");
    const image = document.querySelector("img");
    const attachment = document.querySelector('[data-type="attachment"]');
    if (modern) document.querySelectorAll('[data-type="attachment"]').forEach((node) => node.remove());
    document.querySelectorAll("p,li,div,h1,h2,h3,h4,pre").forEach((node) => node.append(" "));
    return { text: document.body.textContent?.replace(/\s+/gu, " ").trim() || "", image: image?.outerHTML, attachment: attachment?.getAttribute("data-title") };
  }, [html, markdown, modern]);
  const text = preview.text || (!modern || (!hideEmpty && !preview.image && !preview.attachment) ? "空记录" : "");
  if (!text && !preview.image && !preview.attachment) return null;
  return <div className="home-record-preview">{text ? <p>{text}</p> : null}{preview.image ? <div className="home-record-preview__image" aria-hidden="true"><RichTextViewer html={preview.image} markdown="" active={active} deferUntilVisible eagerManagedImages /></div> : preview.attachment ? <span className="home-record-preview__attachment">{preview.attachment}</span> : null}</div>;
}
