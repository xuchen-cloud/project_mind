use super::local_asr::LocalAsrResult;

const MAX_BOUNDARY_CHARS: usize = 16;
const SAMPLE_RATE: u64 = 16_000;
const SOFT_LIMIT_SAMPLES: u64 = 12 * SAMPLE_RATE;
pub(super) const HARD_LIMIT_SAMPLES: u64 = 30 * SAMPLE_RATE;

/// Holds unfinished text across an audio safety split. SenseVoice often adds
/// terminal punctuation at the end of a forced chunk even when speech continues.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct SentenceAssembler {
    pending: String,
    #[serde(default)]
    terminal: String,
    // A bounded flush can end in the middle of continuous speech. Only
    // compare this suffix when the next window contains the same audio.
    #[serde(default)]
    flushed_suffix: String,
    start_sample: Option<u64>,
    end_sample: u64,
}

impl SentenceAssembler {
    pub(crate) fn checkpoint_valid(&self, start: u64, end: u64) -> bool {
        self.start_sample.is_none_or(|pending| {
            pending >= start
                && self.end_sample <= end
                && self.end_sample.saturating_sub(pending) <= HARD_LIMIT_SAMPLES
        })
    }

    pub(crate) fn pending_start(&self) -> Option<u64> {
        self.start_sample
    }

    pub(super) fn pending_end(&self) -> Option<u64> {
        self.start_sample.map(|_| self.end_sample)
    }

    pub fn new() -> Self {
        Self {
            pending: String::new(),
            terminal: String::new(),
            flushed_suffix: String::new(),
            start_sample: None,
            end_sample: 0,
        }
    }

    pub fn push(&mut self, result: LocalAsrResult) -> Vec<LocalAsrResult> {
        let mut completed = Vec::new();
        let overlaps = result.start_sample < self.end_sample;
        if !overlaps {
            completed.extend(self.finish());
        }
        let text = result.text.trim();
        let incoming = if result.forced_split {
            text.trim_end_matches(|ch: char| ch.is_whitespace() || is_terminal(ch))
        } else {
            text
        };
        if incoming.is_empty() {
            return completed;
        }
        // Restore punctuation if a pause proves this was a complete sentence.
        self.terminal = text[incoming.len()..].to_owned();
        let overlap = if !overlaps {
            0
        } else if self.pending.is_empty() {
            common_boundary_chars(&self.flushed_suffix, incoming)
        } else {
            common_boundary_chars(&self.pending, incoming)
        };
        self.flushed_suffix.clear();
        self.start_sample
            .get_or_insert(result.start_sample.max(self.end_sample));
        self.end_sample = result.end_sample;
        let incoming = incoming.chars().skip(overlap).collect::<String>();
        if self
            .pending
            .chars()
            .last()
            .is_some_and(|ch| ch.is_ascii_alphanumeric())
            && incoming
                .chars()
                .next()
                .is_some_and(|ch| ch.is_ascii_alphanumeric())
        {
            self.pending.push(' ');
        }
        self.pending.push_str(&incoming);

        while let Some(boundary) = sentence_boundary(&self.pending) {
            completed.push(self.drain_through(boundary));
        }
        if self
            .start_sample
            .is_some_and(|start| self.end_sample.saturating_sub(start) >= SOFT_LIMIT_SAMPLES)
        {
            if let Some(boundary) = clause_boundary(&self.pending) {
                completed.push(self.drain_through(boundary));
            }
        }
        if self
            .start_sample
            .is_some_and(|start| self.end_sample.saturating_sub(start) >= HARD_LIMIT_SAMPLES)
        {
            if let Some(tail) = self.finish() {
                completed.push(tail);
            }
        }
        if !result.forced_split {
            if let Some(tail) = self.finish() {
                completed.push(tail);
            }
        }
        completed
    }

    pub fn finish(&mut self) -> Option<LocalAsrResult> {
        if self.pending.trim().is_empty() {
            self.pending.clear();
            self.start_sample = None;
            return None;
        }
        let tail = self
            .pending
            .char_indices()
            .rev()
            .nth(MAX_BOUNDARY_CHARS - 1)
            .map_or(0, |(i, _)| i);
        self.flushed_suffix = self.pending[tail..].to_owned();
        self.pending.push_str(&self.terminal);
        self.terminal.clear();
        let text = std::mem::take(&mut self.pending).trim().to_string();
        let start_sample = self.start_sample.take().unwrap_or(self.end_sample);
        Some(LocalAsrResult {
            start_sample,
            end_sample: self.end_sample.max(start_sample + 1),
            text,
            forced_split: false,
        })
    }

    fn drain_through(&mut self, byte_end: usize) -> LocalAsrResult {
        let total_chars = self.pending.chars().count().max(1) as u64;
        let drained_chars = self.pending[..byte_end].chars().count() as u64;
        let start_sample = self.start_sample.unwrap_or(self.end_sample);
        let end_sample = start_sample
            + self.end_sample.saturating_sub(start_sample) * drained_chars / total_chars;
        let text = self
            .pending
            .drain(..byte_end)
            .collect::<String>()
            .trim()
            .to_string();
        self.pending = self.pending.trim_start().to_string();
        self.start_sample = if self.pending.is_empty() {
            None
        } else {
            Some(end_sample)
        };
        LocalAsrResult {
            start_sample,
            end_sample: end_sample.max(start_sample + 1),
            text,
            forced_split: false,
        }
    }
}

fn is_terminal(ch: char) -> bool {
    matches!(ch, '。' | '！' | '？' | '.' | '!' | '?')
}

fn sentence_boundary(text: &str) -> Option<usize> {
    text.char_indices().find_map(|(at, ch)| {
        (is_terminal(ch)
            && !(ch == '.' && text[at + 1..].starts_with(|next: char| next.is_ascii_digit())))
        .then_some(at + ch.len_utf8())
    })
}

fn clause_boundary(text: &str) -> Option<usize> {
    text.char_indices()
        .filter_map(|(at, ch)| matches!(ch, '，' | ',' | '；' | ';').then_some(at + ch.len_utf8()))
        .last()
}

fn common_boundary_chars(previous: &str, next: &str) -> usize {
    let tail = previous
        .chars()
        .rev()
        .take(MAX_BOUNDARY_CHARS)
        .collect::<Vec<_>>();
    let head = next.chars().take(MAX_BOUNDARY_CHARS).collect::<Vec<_>>();
    (2..=tail.len().min(head.len()))
        .rev()
        .find(|&size| {
            tail[..size]
                .iter()
                .rev()
                .copied()
                .eq(head[..size].iter().copied())
        })
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_overlap_after_a_bounded_flush_is_deduplicated_even_after_restart() {
        let mut assembler = SentenceAssembler::new();
        let first = assembler.push(LocalAsrResult {
            start_sample: 0,
            end_sample: HARD_LIMIT_SAMPLES,
            text: "请确认预算。".into(),
            forced_split: true,
        });
        assert_eq!(first.len(), 1);
        let mut restored: SentenceAssembler =
            serde_json::from_str(&serde_json::to_string(&assembler).unwrap()).unwrap();
        let next = restored.push(LocalAsrResult {
            start_sample: HARD_LIMIT_SAMPLES - 5600,
            end_sample: HARD_LIMIT_SAMPLES + 32000,
            text: "预算是否调整。".into(),
            forced_split: false,
        });
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].text, "是否调整。");
        assert_eq!(next[0].start_sample, HARD_LIMIT_SAMPLES);
    }

    #[test]
    fn repeated_words_after_a_pause_are_two_distinct_utterances() {
        let mut assembler = SentenceAssembler::new();
        assert!(assembler
            .push(LocalAsrResult {
                start_sample: 0,
                end_sample: 198400,
                text: "请确认预算。".into(),
                forced_split: true
            })
            .is_empty());
        let rows = assembler.push(LocalAsrResult {
            start_sample: 320000,
            end_sample: 352000,
            text: "预算不变。".into(),
            forced_split: false,
        });
        assert_eq!(
            rows.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(),
            ["请确认预算。", "预算不变。"]
        );
        assert_eq!((rows[0].end_sample, rows[1].start_sample), (198400, 320000));
    }

    #[test]
    fn joins_forced_chunks_then_emits_at_sentence_boundary() {
        let mut assembler = SentenceAssembler::new();
        assert!(assembler
            .push(LocalAsrResult {
                start_sample: 0,
                end_sample: 160_000,
                text: "朋友们，俄罗斯跟乌克兰打了四年多了，你说现在的经济到底是什么。".into(),
                forced_split: true,
            })
            .is_empty());
        let sentences = assembler.push(LocalAsrResult {
            start_sample: 155_200,
            end_sample: 320_000,
            text: "什么情况？我们最近在新闻上看到的信息越来越少，".into(),
            forced_split: true,
        });
        assert_eq!(sentences.len(), 1);
        assert_eq!(
            sentences[0].text,
            "朋友们，俄罗斯跟乌克兰打了四年多了，你说现在的经济到底是什么情况？"
        );
        assert!(assembler.finish().unwrap().text.starts_with("我们最近"));
    }

    #[test]
    fn separates_multiple_complete_sentences_inside_one_recognition_result() {
        let mut assembler = SentenceAssembler::new();
        let sentences = assembler.push(LocalAsrResult {
            start_sample: 0,
            end_sample: 160_000,
            text: "第一句。第二句？第三句还没完".into(),
            forced_split: true,
        });
        assert_eq!(
            sentences
                .iter()
                .map(|item| item.text.as_str())
                .collect::<Vec<_>>(),
            vec!["第一句。", "第二句？"]
        );
        assert_eq!(assembler.finish().unwrap().text, "第三句还没完");
    }

    #[test]
    fn continuous_speech_uses_clause_boundary_before_waiting_for_a_long_paragraph() {
        let mut assembler = SentenceAssembler::new();
        assert!(assembler
            .push(LocalAsrResult {
                start_sample: 0,
                end_sample: 160_000,
                text: "首先咱们按时间顺序看一下，接下来继续分析".into(),
                forced_split: true,
            })
            .is_empty());
        let output = assembler.push(LocalAsrResult {
            start_sample: 154_400,
            end_sample: 320_000,
            text: "分析两边的经济变化".into(),
            forced_split: true,
        });
        assert_eq!(output.len(), 1);
        assert_eq!(output[0].text, "首先咱们按时间顺序看一下，");
        assert_eq!(
            assembler.finish().unwrap().text,
            "接下来继续分析两边的经济变化"
        );
    }

    #[test]
    fn a_decimal_point_does_not_end_a_sentence() {
        let mut assembler = SentenceAssembler::new();
        let output = assembler.push(LocalAsrResult {
            start_sample: 0,
            end_sample: 80_000,
            text: "增长了3.5%。下一句。".into(),
            forced_split: false,
        });
        assert_eq!(
            output
                .iter()
                .map(|part| part.text.as_str())
                .collect::<Vec<_>>(),
            vec!["增长了3.5%。", "下一句。"]
        );
    }
}
