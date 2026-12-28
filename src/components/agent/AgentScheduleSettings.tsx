import { Input } from "../../ui/shadcn/input";
import { SettingsSelect } from "../settings/SettingsSelect";
import { useState } from "react";
import type { AgentScopeSettings } from "../../lib/agent-types";
import { useSettingsDraft } from "../settings/useSettingsDraft";
import { Button } from "../../ui/components";

type Schedule = Pick<AgentScopeSettings, "overviewIntervalHours" | "overviewLocalTime" | "overviewTimezone">;

export function AgentScheduleSettings({ settings, disabled, saving, onSave }: {
  settings: AgentScopeSettings | null;
  disabled: boolean;
  saving: boolean;
  onSave: (schedule: Schedule) => Promise<boolean>;
}) {
  const [edits, setEdits] = useState<Partial<Schedule>>({});
  const [saved, setSaved] = useState<Schedule | null>(null);
  const draft = settings && { ...settings, ...edits };
  const changed = !!draft && !!settings && (draft.overviewIntervalHours !== settings.overviewIntervalHours
    || draft.overviewLocalTime !== settings.overviewLocalTime || draft.overviewTimezone !== settings.overviewTimezone);
  useSettingsDraft(changed, saving);
  if (!settings || !draft) return null;
  function edit<K extends keyof Schedule>(field: K, value: Schedule[K]) {
    setSaved(null);
    setEdits(current => {
      const next = { ...current, [field]: value };
      if (settings && value === settings[field]) delete next[field];
      return next;
    });
  }
  const validTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(draft.overviewLocalTime);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!changed || !validTime || !draft.overviewTimezone.trim() || disabled || saving) return;
    const next: Schedule = {
      overviewIntervalHours: draft.overviewIntervalHours,
      overviewLocalTime: draft.overviewLocalTime,
      overviewTimezone: draft.overviewTimezone.trim(),
    };
    if (await onSave(next)) { setSaved(next); setEdits({}); }
  };
  return <form className="settings-block border-t border-border pt-4" onSubmit={event => void submit(event)}>
    <div className="settings-row"><h3>整理时间</h3>{changed && <span role="status" className="text-ui text-text-muted">有未保存的更改</span>}</div>
    <div className="settings-schedule-fields">
      <label>频率<SettingsSelect label="维护频率" value={String(draft.overviewIntervalHours)} disabled={disabled || saving}
        options={[{value: "24", label: "每 24 小时"}, {value: "48", label: "每 48 小时"}]}
        onChange={value => edit("overviewIntervalHours", Number(value) as 24 | 48)} /></label>
      <label>本地时刻<Input aria-label="维护时刻" type="time" required value={draft.overviewLocalTime} disabled={disabled || saving}
        onChange={event => edit("overviewLocalTime", event.target.value)} /></label>
      <label>时区<Input aria-label="维护时区" type="text" required spellCheck={false} value={draft.overviewTimezone}
        placeholder="Asia/Shanghai" disabled={disabled || saving}
        onChange={event => edit("overviewTimezone", event.target.value)} /></label>
    </div>
    {settings.revision === 0 && !settings.enabled ? <p className="text-ui text-text-muted">首次开启时使用本机时区。</p> : null}
    <div className="flex flex-wrap items-center justify-end gap-3">{changed && <Button size="sm" type="button" disabled={saving} onClick={() => { setSaved(null); setEdits({}); }}>取消</Button>}<Button type="submit" size="sm" variant="primary" disabled={disabled || saving || !changed || !validTime || !draft.overviewTimezone.trim()}>
      {saving ? "保存中…" : "保存时间"}</Button>{saved && saved.overviewIntervalHours === settings.overviewIntervalHours && saved.overviewLocalTime === settings.overviewLocalTime && saved.overviewTimezone === settings.overviewTimezone ? <span className="text-ui text-text-muted" role="status">整理时间已保存</span> : null}</div>
  </form>;
}
