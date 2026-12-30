import { useEffect, useImperativeHandle, useState, type Ref, type RefObject } from "react";

import type { VoiceTranscriptSegment } from "../../lib/voice-types";
import { Button } from "../../ui/components";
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

export function VoiceTranscriptRows({ segments, labels, query, availableMs, seek, position, listener }: {
  segments: VoiceTranscriptSegment[];
  labels: Map<string, string>;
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
  const pattern = term && new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "i");
  const rows = pattern ? segments.filter(segment => pattern.test(segment.text)) : segments;
  if (!rows.length && segments.length) return <p role="status" className="text-body text-text-muted">已加载的原文中没有匹配内容。</p>;
  return <ol className="voice-transcript">
    {rows.map(segment => {
      const time = formatTime(segment.startMs);
      const speaker = labels.get(segment.id);
      const unavailable = segment.startMs > availableMs;
      return <li key={segment.id} aria-current={segment.id === current || undefined}>
        <Button type="button" variant="layout" size="layout" className="voice-transcript__time"
          aria-label={`定位到 ${time}`} disabled={unavailable}
          title={unavailable ? "对应音频尚不可用" : `定位到 ${time}`} onClick={() => seek(segment.startMs)}>
          {time}
        </Button>
        <div className={speaker ? "voice-transcript__speech" : undefined}>
          {speaker && <strong title={speaker}>{speaker}</strong>}
          <p>{pattern ? segment.text.split(pattern).map((part, index) =>
            index % 2 ? <mark key={index}>{part}</mark> : part) : segment.text}</p>
        </div>
      </li>;
    })}
  </ol>;
}
