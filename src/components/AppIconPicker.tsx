import { Check } from 'lucide-react';
import {
  APP_ICON_OPTIONS,
  getAppIconUrl,
  type AppIconId,
} from '../utils/appIcon';
import { playSoftSwitchTick } from '../utils/uiSound';

interface AppIconPickerProps {
  value: AppIconId;
  onChange: (id: AppIconId) => void;
}

export function AppIconPicker({ value, onChange }: AppIconPickerProps) {
  return (
    <div className="app-icon-grid" role="radiogroup" aria-label="选择应用图标">
      {APP_ICON_OPTIONS.map((opt) => {
        const selected = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={selected}
            className={`app-icon-card ${selected ? 'selected' : ''}`}
            onClick={() => {
              if (opt.id !== value) {
                playSoftSwitchTick();
                onChange(opt.id);
              }
            }}
          >
            <div className="app-icon-thumb-wrap">
              <img
                src={getAppIconUrl(opt.id)}
                alt={opt.label}
                className="app-icon-thumb"
                loading="lazy"
              />
              {selected && (
                <span className="app-icon-check" aria-hidden="true">
                  <Check size={11} strokeWidth={3} />
                </span>
              )}
            </div>
            <div className="app-icon-meta">
              <span className="app-icon-name">
                {opt.label}
                {opt.badge && <span className="dock-mode-badge">{opt.badge}</span>}
              </span>
              <span className="app-icon-desc">{opt.desc}</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
