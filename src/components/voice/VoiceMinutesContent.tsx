import { useMemo, type ClipboardEvent, type ReactNode } from "react";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Nodes } from "mdast";
import { Button } from "../../ui/components";
import { formatTime } from "./voice-time";
import "./voice-minutes-content.css";

export function plainMinutes(content: string): string {
  return content.replace(/\[\[t:(\d+)\]\]/g, "");
}

function renderText(value: string, onCitation?: (milliseconds: number) => void): ReactNode {
  return value.split(/(\[\[t:\d+\]\])/g).map((part, index) => {
    const match = /^\[\[t:(\d+)\]\]$/.exec(part);
    if (!match) return part;
    if (!onCitation) return null;
    const milliseconds = Number(match[1]);
    const time = formatTime(milliseconds);
    return <Button key={index} type="button" data-voice-citation={time} variant="layout" size="layout" className="voice-minutes-content__citation" aria-label={`查看 ${time} 的原文`} onClick={() => onCitation(milliseconds)} />;
  });
}

function renderNode(node: Nodes, key: number, onCitation?: (milliseconds: number) => void): ReactNode {
  const children = "children" in node ? node.children.map((child, index) => renderNode(child, index, onCitation)) : null;
  switch (node.type) {
    case "root": return children;
    case "heading": return <h4 key={key}>{children}</h4>;
    case "paragraph": return <p key={key}>{children}</p>;
    case "text": return renderText(node.value, onCitation);
    case "strong": return <strong key={key}>{children}</strong>;
    case "emphasis": return <em key={key}>{children}</em>;
    case "delete": return <del key={key}>{children}</del>;
    case "inlineCode": return <code key={key}>{plainMinutes(node.value)}</code>;
    case "code": return <pre key={key}><code>{plainMinutes(node.value)}</code></pre>;
    case "break": return <br key={key} />;
    case "blockquote": return <blockquote key={key}>{children}</blockquote>;
    case "list": return node.ordered
      ? <ol key={key} start={node.start ?? undefined}>{children}</ol>
      : <ul key={key}>{children}</ul>;
    case "listItem": return <li key={key} className={node.checked == null ? undefined : "voice-minutes-content__task"}>
      {node.checked == null ? null : <span className="voice-minutes-content__task-status" role="img" aria-label={node.checked ? "已完成" : "待完成"}>{node.checked ? "✓" : "–"}</span>}
      {children}
    </li>;
    // Minutes are read-only text: model-generated HTML and URLs never become active DOM.
    case "html": return <span key={key}>{plainMinutes(node.value)}</span>;
    case "image": return <span key={key}>{plainMinutes(node.alt ?? "")}</span>;
    case "thematicBreak": return <hr key={key} />;
    default: return children;
  }
}

// Times are CSS labels, so native plain-text selection contains only the words.
// Strip the controls themselves from rich clipboard payloads as well.
function copySelection(event: ClipboardEvent<HTMLDivElement>) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
  const fragment = range.cloneContents();
  const controls = fragment.querySelectorAll("[data-voice-citation]");
  if (!controls.length) return;
  controls.forEach(control => control.remove());
  const container = document.createElement("div");
  container.append(fragment);
  event.clipboardData.setData("text/plain", selection.toString());
  event.clipboardData.setData("text/html", container.innerHTML);
  event.preventDefault();
}

/** The same Markdown renderer handles persisted minutes and incomplete streamed previews. */
export function VoiceMinutesContent({ content, onCitation }: { content: string; onCitation?: (milliseconds: number) => void }) {
  const document = useMemo(() => fromMarkdown(content, {
    extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()],
  }), [content]);
  return <div className="voice-minutes-content" onCopy={copySelection}>{document.children.map((node, index) => renderNode(node, index, onCitation))}</div>;
}
