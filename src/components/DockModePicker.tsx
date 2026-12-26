import { Check } from 'lucide-react';
import {
  MOBILE_DOCK_MODE_OPTIONS,
  type MobileDockMode,
} from '../utils/dockMode';
import { playSoftSwitchTick } from '../utils/uiSound';
import { GeminiStarIcon } from './GeminiStarIcon';

interface DockModePickerProps {
  value: MobileDockMode;
  onChange: (mode: MobileDockMode) => void;
  compact?: boolean;
}

function DockPreviewDiagram({ mode }: { mode: MobileDockMode }) {
  if (mode === 'split') {
    return (
      <div className="dock-preview-stage" aria-hidden="true">
        <div className="dock-preview-row">
          <div className="dock-preview-pill dock-preview-pill-3">
            <span className="dock-preview-orb" />
            <span className="dock-preview-dot active" />
            <span className="dock-preview-dot" />
            <span className="dock-preview-dot" />
          </div>
          <div className="dock-preview-ai-circle">
            <GeminiStarIcon size={11} variant="gemini" />
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'google-fab') {
    return (
      <div className="dock-preview-stage" aria-hidden="true">
        <div className="dock-preview-fab-float">
          <GeminiStarIcon size={10} variant="gemini" />
        </div>
        <div className="dock-preview-row">
          <div className="dock-preview-pill dock-preview-pill-3">
            <span className="dock-preview-orb" />
            <span className="dock-preview-dot active" />
            <span className="dock-preview-dot" />
            <span className="dock-preview-dot" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="dock-preview-stage" aria-hidden="true">
      <div className="dock-preview-row">
        <div className="dock-preview-pill dock-preview-pill-4">
          <span className="dock-preview-orb" />
          <span className="dock-preview-dot active" />
          <span className="dock-preview-dot" />
          <span className="dock-preview-dot" />
          <span className="dock-preview-star-slot">
            <GeminiStarIcon size={9} variant="gemini" />
          </span>
        </div>
      </div>
    </div>
  );
}

export function DockModePicker({ value, onChange, compact = false }: DockModePickerProps) {
  return (
    <div className={`dock-mode-picker ${compact ? 'compact' : ''}`}>
      <div className="dock-mode-grid" role="radiogroup" aria-label="移动端底栏与 AI 入口样式">
        {MOBILE_DOCK_MODE_OPTIONS.map((opt) => {
          const selected = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`dock-mode-card ${selected ? 'selected' : ''}`}
              onClick={() => {
                if (opt.id !== value) {
                  playSoftSwitchTick();
                  onChange(opt.id);
                }
              }}
            >
              <DockPreviewDiagram mode={opt.id} />
              <div className="dock-mode-card-head">
                <span className="dock-mode-card-title">{opt.label}</span>
                {opt.badge && <span className="dock-mode-badge">{opt.badge}</span>}
                {selected && (
                  <span className="dock-mode-check" aria-hidden="true">
                    <Check size={12} strokeWidth={2.8} />
                  </span>
                )}
              </div>
              <p className="dock-mode-card-desc">{opt.desc}</p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
