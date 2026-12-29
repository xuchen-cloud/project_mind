import "../tags/entity-tags.css";
import { Plus, X } from "lucide-react";
import { Button, IconButton, SearchField } from "../../ui/components";

export function HomeRecordFilters({ title, query, tag, onQuery, onClearTag, onClearFilters, onCreate }: {
  title: string; query: string; tag?: string; onQuery: (value: string) => void; onClearTag: () => void; onClearFilters: () => void; onCreate: () => void;
}) {
  return <div className="home-record-filters">
    <h2>{title}</h2>
    {tag ? <Button variant="ghost" size="sm" className="home-record-filters__tag entity-tag-chip" aria-label={`清除标签筛选：${tag}`} onClick={onClearTag}><span># {tag}</span><X size={13} aria-hidden="true" /></Button> : null}
    <SearchField aria-label="搜索记录" placeholder="搜索记录" value={query} onChange={event => onQuery(event.target.value)} />
    {query || tag ? <IconButton size="sm" aria-label="清除筛选" onClick={onClearFilters}><X size={16} /></IconButton> : null}
    <IconButton size="sm" aria-label="新增记录" onClick={onCreate}><Plus size={16} /></IconButton>
  </div>;
}
