import { useEffect, useRef, useState } from 'react';
import { Check, Plus, Tag, X } from 'lucide-react';
import {
  PRESET_TAGS,
  getTagColorStyle,
  normalizeTagName,
} from '../utils/tags';

interface TagPickerProps {
  selectedTags: string[];
  availableTags: string[];
  onChange: (nextTags: string[]) => void;
  onCreateCustomTag: (tagName: string) => void;
  onDeleteCustomTag?: (tagName: string) => void;
  /** 'popover' keeps quick-add ultra-clean like Gmail's Label button; 'inline' shows chips directly in Detail Panel */
  mode?: 'inline' | 'popover';
}

export function TagPicker({
  selectedTags,
  availableTags,
  onChange,
  onCreateCustomTag,
  onDeleteCustomTag,
  mode = 'inline',
}: TagPickerProps) {
  const [open, setOpen] = useState(false);
  const [addingCustom, setAddingCustom] = useState(false);
  const [draft, setDraft] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setAddingCustom(false);
        setDraft('');
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setAddingCustom(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const toggleTag = (tag: string) => {
    // Single-select category model (Google style): pick one label or tap again to clear
    if (selectedTags.includes(tag)) {
      onChange([]);
    } else {
      onChange([tag]);
    }
    if (mode === 'popover') {
      setOpen(false);
    }
  };

  const commitCustomTag = () => {
    const clean = normalizeTagName(draft);
    if (!clean) {
      setAddingCustom(false);
      setDraft('');
      return;
    }
    onCreateCustomTag(clean);
    onChange([clean]);
    setDraft('');
    setAddingCustom(false);
    if (mode === 'popover') {
      setOpen(false);
    }
  };

  const isPreset = (name: string) => PRESET_TAGS.some((p) => p.name === name);

  if (mode === 'popover') {
    const picked = selectedTags[0];
    const pickedStyle = picked ? getTagColorStyle(picked) : undefined;
    return (
      <div className="g-menu-wrap" ref={wrapRef}>
        <button
          type="button"
          className={`chip-btn ${picked ? 'active' : ''}`}
          style={
            pickedStyle
              ? { color: pickedStyle.color, background: pickedStyle.background, borderColor: 'transparent' }
              : undefined
          }
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          title="选择任务分类标签（单选）"
        >
          <Tag size={12} />
          {picked || '标签'}
        </button>

        {open && (
          <div className="g-menu tag-popover-menu" role="menu">
            <div className="tag-popover-list">
              {availableTags.map((tag) => {
                const active = selectedTags.includes(tag);
                const style = getTagColorStyle(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    className={`g-menu-item ${active ? 'tag-row-active' : ''}`}
                    role="menuitemcheckbox"
                    aria-checked={active}
                    onClick={() => toggleTag(tag)}
                  >
                    <span className="g-menu-check">{active && <Check size={14} />}</span>
                    <span
                      className="tag-color-dot"
                      style={{ background: style.color }}
                    />
                    <span className="g-menu-text">{tag}</span>
                  </button>
                );
              })}
            </div>

            <div className="g-menu-divider" />

            <div className="tag-custom-row">
              <input
                ref={inputRef}
                type="text"
                className="tag-custom-input"
                placeholder="新建自定义标签..."
                maxLength={16}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    commitCustomTag();
                  }
                }}
              />
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                style={{ width: 26, height: 26 }}
                disabled={!draft.trim()}
                onClick={commitCustomTag}
                title="添加自定义标签"
                aria-label="添加自定义标签"
              >
                <Plus size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Inline Google M3 Filter Chips (used in Detail Panel & Mobile Sheet)
  return (
    <div className="tag-inline-wrap">
      {availableTags.map((tag) => {
        const active = selectedTags.includes(tag);
        const style = getTagColorStyle(tag);
        const custom = !isPreset(tag);
        return (
          <span key={tag} className="tag-chip-slot">
            <button
              type="button"
              className={`tag-select-chip ${active ? 'active' : ''}`}
              style={active ? { color: style.color, background: style.background, borderColor: 'transparent' } : undefined}
              onClick={() => toggleTag(tag)}
            >
              {active && <Check size={12} strokeWidth={2.5} />}
              {!active && <span className="tag-color-dot" style={{ background: style.color }} />}
              <span>{tag}</span>
            </button>
            {custom && onDeleteCustomTag && !active && (
              <button
                type="button"
                className="tag-chip-remove"
                title={`移除自定义标签「${tag}」`}
                aria-label={`移除自定义标签 ${tag}`}
                onClick={() => onDeleteCustomTag(tag)}
              >
                <X size={10} />
              </button>
            )}
          </span>
        );
      })}

      {addingCustom ? (
        <div className="tag-inline-creator">
          <input
            ref={inputRef}
            type="text"
            className="tag-inline-input"
            placeholder="输入标签名"
            maxLength={16}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitCustomTag}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitCustomTag();
              } else if (e.key === 'Escape') {
                setAddingCustom(false);
                setDraft('');
              }
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          className="tag-select-chip add-custom"
          onClick={() => {
            setAddingCustom(true);
            setTimeout(() => inputRef.current?.focus(), 20);
          }}
        >
          <Plus size={12} />
          <span>自定义</span>
        </button>
      )}
    </div>
  );
}
