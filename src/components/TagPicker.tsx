import { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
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
}

export function TagPicker({
  selectedTags,
  availableTags,
  onChange,
  onCreateCustomTag,
  onDeleteCustomTag,
}: TagPickerProps) {
  const [addingCustom, setAddingCustom] = useState(false);
  const [draft, setDraft] = useState('');

  const toggleTag = (tag: string) => {
    onChange(selectedTags.includes(tag) ? [] : [tag]);
  };

  const commitCustomTag = () => {
    const clean = normalizeTagName(draft);
    if (clean) {
      onCreateCustomTag(clean);
      onChange([clean]);
    }
    setDraft('');
    setAddingCustom(false);
  };

  const isPreset = (name: string) => PRESET_TAGS.some((p) => p.name === name);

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
              aria-pressed={active}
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
            autoFocus
            aria-label="新标签名"
            type="text"
            className="tag-inline-input"
            placeholder="输入标签名"
            maxLength={16}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitCustomTag}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                commitCustomTag();
              } else if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                e.stopPropagation();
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
          onClick={() => setAddingCustom(true)}
        >
          <Plus size={12} />
          <span>自定义</span>
        </button>
      )}
    </div>
  );
}
