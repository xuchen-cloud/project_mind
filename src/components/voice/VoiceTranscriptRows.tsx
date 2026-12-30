import { useEffect, useImperativeHandle, useMemo, useState, type Ref, type RefObject } from "react";

import type { VoiceTranscriptSegment } from "../../lib/voice-types";
import { Tooltip, useControlTooltips } from "../../ui/components/Tooltip";
import { formatTime } from "./voice-time";

// Transcript pages are ordered by (startMs, id). Gaps have no current sentence.
function currentSegment(segments: VoiceTranscriptSegment[], ms: number) {
  let low = 0, high = segments.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (segments[middle].startMs <= ms) low = middle + 1;
    else high = middle;
  }
  const segment = segments[low - 1];
  return segment && ms < segment.endMs ? segment.id : null;
}

export type TranscriptSpeaker = { key: string; name: string };
type Turn = { speaker?: TranscriptSpeaker; parts: VoiceTranscriptSegment[] };

// Keep streaming paragraphs stable by breaking only at segment boundaries.
// Prefer a pause or a sentence ending, but also bound unpunctuated speech.
function startsParagraph(turn: Turn, next: VoiceTranscriptSegment, length: number) {
  const previous = turn.parts[turn.parts.length - 1];
  if (next.startMs - previous.endMs >= 2500 || length >= 160) return true;
  return (length >= 90 || turn.parts.length >= 4) && /[。！？.!?…][”’」』"']*\s*$/u.test(previous.text);
}

// Keep each original segment for seeking. Omitted search results split turns.
function groupTurns(segments: VoiceTranscriptSegment[], labels: Map<string, TranscriptSpeaker>, pattern: RegExp | null) {
  const turns: Turn[] = [];
  let last: Turn | undefined;
  let length = 0;
  for (const segment of segments) {
    if (pattern && !pattern.test(segment.text)) {
      last = undefined;
      continue;
    }
    const label = labels.get(segment.id);
    const speaker = label?.key ? label : undefined;
    if (!last || last.speaker?.key !== speaker?.key || (!speaker && startsParagraph(last, segment, length))) {
      last = { speaker, parts: [] };
      turns.push(last);
      length = 0;
    }
    last.parts.push(segment);
    length += segment.text.length;
  }
  return turns;
}

export function VoiceTranscriptRows({ segments, labels, query, availableMs, seek, position, listener }: {
  segments: VoiceTranscriptSegment[];
  labels: Map<string, TranscriptSpeaker>;
  query: string;
  availableMs: number;
  seek: (ms: number) => void;
  position: RefObject<number>;
  listener: Ref<(ms: number) => void>;
}) {
  const [current, setCurrent] = useState<string | null>(null);
  useImperativeHandle(listener, () => ms => setCurrent(currentSegment(segments, ms)), [segments]);
  useEffect(() => setCurrent(currentSegment(segments, position.current)), [segments, position]);
  const term = query.trim();
  const tooltips = useControlTooltips();
  const pattern = useMemo(() => term ? new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "i") : null, [term]);
  const turns = useMemo(() => groupTurns(segments, labels, pattern), [segments, labels, pattern]);
  if (!turns.length && segments.length) return <p role="status" className="text-body text-text-muted">已加载的原文中没有匹配内容。</p>;
  return <ol className="voice-transcript">
    {turns.map(({ speaker, parts }) => (
      <li key={parts[0].id}>
        {speaker && <strong>{speaker.name}：</strong>}
        {parts.map((segment, index) => {
          const time = formatTime(segment.startMs);
          const unavailable = segment.startMs > availableMs;
          const hint = unavailable ? `${time} · 对应音频尚不可用` : `定位到 ${time}`;
          const space = index > 0 && /[a-z0-9.!?]$/i.test(parts[index - 1].text) && /^[a-z0-9]/i.test(segment.text);
          // A native button interrupts drag selection across adjacent segments.
          return <Tooltip key={segment.id} label={hint}>
            <span className="voice-transcript__part" role="button" tabIndex={unavailable ? undefined : 0}
              title={tooltips ? undefined : hint} aria-label={`定位到 ${time}`}
              aria-description={segment.text} aria-disabled={unavailable || undefined}
              aria-current={segment.id === current || undefined}
              onMouseDown={event => {
                if (unavailable || event.button !== 0) return;
                // Chromium won't start a text selection on a focusable inline
                // element. Allow the native mousedown action, then restore Tab.
                const part = event.currentTarget;
                part.removeAttribute("tabindex");
                requestAnimationFrame(() => { part.tabIndex = 0; });
              }}
              onClick={() => {
                if (!unavailable && window.getSelection()?.isCollapsed !== false) seek(segment.startMs);
              }}
              onKeyDown={event => {
                if (unavailable || (event.key !== "Enter" && event.key !== " ")) return;
                event.preventDefault();
                if (!event.repeat) seek(segment.startMs);
              }}>
              {space && " "}
              {pattern ? segment.text.split(pattern).map((part, i) =>
                i % 2 ? <mark key={i}>{part}</mark> : part) : segment.text}
            </span>
          </Tooltip>;
        })}
      </li>
    ))}
  </ol>;
}
