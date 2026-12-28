import { useEffect, useRef, useState } from 'react';
import { Check, Plus, SlidersHorizontal, X } from 'lucide-react';
import type { SortMode } from '../types';
import { getTagColorStyle, normalizeTagName } from '../utils/tags';

interface TaskFiltersProps {
  sortMode: SortMode;
  onSort: (mode: SortMode) => void;
  availableTags: string[];
  selectedTag: string;
  onSelect: (tag: string) => void;
  onCreate: (tag: string) => void;
}

const orders: Record<SortMode, string> = {
  due_date: '截止时间',
  starred: '星标优先',
  created_at: '创建时间',
  manual: '手动排序',
};

export function TaskFilters({ sortMode, onSort, availableTags, selectedTag, onSelect, onCreate }: TaskFiltersProps) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const choose = (tag: string) => {
    onSelect(tag);
    setOpen(false);
    setAdding(false);
    setDraft('');
    trigger.current?.focus();
  };

  function createTag() {
    const tag = normalizeTagName(draft);
    if (!tag) return;
    onCreate(tag);
    choose(tag);
  }

  return (
    <div className="g-menu-wrap task-filters" ref={wrap}>
      <button type="button" ref={trigger} className={`icon-btn ${open || selectedTag ? 'active' : ''}`}
        aria-label="筛选与排序" title="筛选与排序" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <SlidersHorizontal size={18} />
      </button>
      {open && (
        <div className="g-menu g-menu-right filters-panel" role="group" aria-label="筛选与排序">
          <div className="filters-label">排序</div>
          {(Object.keys(orders) as SortMode[]).map(mode => (
            <button type="button" className="g-menu-item" key={mode} aria-pressed={mode === sortMode}
              onClick={() => { onSort(mode); setOpen(false); trigger.current?.focus(); }}>
              <span className="g-menu-text">{orders[mode]}</span>
              {mode === sortMode && <Check size={16} />}
            </button>
          ))}
          <div className="g-menu-divider" />
          <div className="filters-label">标签</div>
          <div className="tag-filter-bar">
            <button type="button" className={`tag-filter-chip ${!selectedTag ? 'active' : ''}`}
              aria-pressed={!selectedTag} onClick={() => choose('')}>全部</button>
            {availableTags.map(tag => (
              <button type="button" key={tag} className={`tag-filter-chip ${selectedTag === tag ? 'active' : ''}`}
                aria-pressed={selectedTag === tag} onClick={() => choose(selectedTag === tag ? '' : tag)}>
                <span className="tag-color-dot" style={{ background: getTagColorStyle(tag).color }} />
                {tag}
              </button>
            ))}
            {!adding && (
              <button type="button" className="tag-filter-chip add-custom" onClick={() => setAdding(true)}>
                <Plus size={13} />新标签
              </button>
            )}
          </div>
          {adding && (
            <div className="filter-tag-add">
              <input className="field-control" value={draft} onChange={e => setDraft(e.target.value)}
                autoFocus maxLength={16} placeholder="标签名称" aria-label="标签名称"
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    createTag();
                  }
                }} />
              <button type="button" className="icon-btn" onClick={createTag} disabled={!normalizeTagName(draft)} aria-label="创建标签"><Check size={16} /></button>
              <button type="button" className="icon-btn" onClick={() => setAdding(false)} aria-label="取消创建"><X size={16} /></button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
