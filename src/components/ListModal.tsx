import { useEffect, useState } from 'react';
import { Check, Trash2, X } from 'lucide-react';
import { LIST_COLORS, type TaskList } from '../types';

interface ListModalProps {
  open: boolean;
  editingList: TaskList | null;
  canDelete: boolean;
  onClose: () => void;
  onSave: (name: string, color: string) => void;
  onDelete?: (listId: string) => void;
}

export function ListModal({
  open,
  editingList,
  canDelete,
  onClose,
  onSave,
  onDelete,
}: ListModalProps) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(LIST_COLORS[0].value);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(editingList?.name || '');
    setColor(editingList?.color || LIST_COLORS[0].value);
    setConfirmingDelete(false);
  }, [open, editingList]);

  if (!open) return null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || confirmingDelete) return;
    onSave(name.trim(), color);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <form className="modal-card" style={{ maxWidth: 390 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-header">
          <h3 className="modal-title">{editingList ? '编辑列表' : '新建列表'}</h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="detail-field">
            <label className="detail-label" htmlFor="list-name-input">
              列表名称
            </label>
            <input
              id="list-name-input"
              type="text"
              className="field-control"
              placeholder="输入列表名称"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>

          <div className="detail-field">
            <span className="detail-label">标识颜色</span>
            <div className="color-palette">
              {LIST_COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  className={`color-swatch ${color === c.value ? 'selected' : ''}`}
                  style={{ background: c.value }}
                  title={c.name}
                  onClick={() => setColor(c.value)}
                >
                  {color === c.value && <Check size={14} strokeWidth={3} />}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          {confirmingDelete && editingList && onDelete ? (
            <div className="course-delete-actions" style={{ width: '100%' }}>
              <span className="list-delete-hint">将同时删除该列表下的任务</span>
              <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
                <button type="button" className="btn-text" onClick={() => setConfirmingDelete(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-text btn-danger-text"
                  onClick={() => {
                    onDelete(editingList.id);
                    onClose();
                  }}
                >
                  确认删除
                </button>
              </div>
            </div>
          ) : (
            <>
              {editingList && canDelete && onDelete ? (
                <button
                  type="button"
                  className="btn-text btn-danger-text"
                  onClick={() => setConfirmingDelete(true)}
                >
                  <Trash2 size={14} />
                  删除列表
                </button>
              ) : (
                <span />
              )}

              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn-text" onClick={onClose}>
                  取消
                </button>
                <button type="submit" className="btn-primary" disabled={!name.trim()}>
                  保存
                </button>
              </div>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
