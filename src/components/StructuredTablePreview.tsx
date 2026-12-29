import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, FileCode2, Table2 } from 'lucide-react';
import type { StructuredTableSheet } from '../utils/tableStructure';

interface StructuredTablePreviewProps {
  tables: StructuredTableSheet[];
  sourceBadge: string;
  showRawText: boolean;
  onToggleRawText: () => void;
  extraActions?: React.ReactNode;
}

const DEFAULT_ROW_LIMIT = 24;

export function StructuredTablePreview({
  tables,
  sourceBadge,
  showRawText,
  onToggleRawText,
  extraActions,
}: StructuredTablePreviewProps) {
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [expandedAll, setExpandedAll] = useState(false);

  const safeIdx = activeSheetIdx < tables.length ? activeSheetIdx : 0;
  const activeSheet = tables[safeIdx];

  const { nonEmptyRows, colCount } = useMemo(() => {
    if (!activeSheet) return { nonEmptyRows: [], colCount: 0 };
    const filtered = activeSheet.rows.filter((row) =>
      row.some((c) => !c.covered && c.text.length > 0),
    );
    let maxCol = 0;
    for (const row of filtered) {
      for (let c = row.length - 1; c >= 0; c--) {
        if (row[c] && !row[c].covered && row[c].text.length > 0) {
          if (c + 1 > maxCol) maxCol = c + 1;
          break;
        }
      }
    }
    return { nonEmptyRows: filtered, colCount: maxCol };
  }, [activeSheet]);

  if (!activeSheet || nonEmptyRows.length === 0 || colCount === 0) return null;

  const visibleRows = expandedAll
    ? nonEmptyRows
    : nonEmptyRows.slice(0, DEFAULT_ROW_LIMIT);
  const hasMoreRows = nonEmptyRows.length > DEFAULT_ROW_LIMIT;

  return (
    <div className="structured-table-box">
      <div className="structured-table-head">
        <div className="structured-table-title">
          <Table2 size={14} />
          <span>{sourceBadge}</span>
          <span className="structured-table-dim">
            {nonEmptyRows.length} 行 × {colCount} 列
          </span>
        </div>
        <div className="structured-table-tools">
          {extraActions}
          <button
            type="button"
            className="btn-text structured-table-raw-btn"
            onClick={onToggleRawText}
          >
            <FileCode2 size={13} />
            {showRawText ? '收起文本' : '纯文本'}
          </button>
        </div>
      </div>

      {tables.length > 1 && (
        <div className="structured-table-tabs" role="tablist" aria-label="切换表格工作表">
          {tables.map((t, idx) => (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={idx === safeIdx}
              className={`structured-table-tab${idx === safeIdx ? ' active' : ''}`}
              onClick={() => {
                setActiveSheetIdx(idx);
                setExpandedAll(false);
              }}
            >
              {t.name || `表格 ${idx + 1}`}
            </button>
          ))}
        </div>
      )}

      <div className="structured-table-scroll">
        <table className="structured-table-grid">
          <tbody>
            {visibleRows.map((row, rIdx) => (
              <tr key={rIdx} className={rIdx === 0 ? 'is-header-row' : undefined}>
                {row.slice(0, colCount).map((cell, cIdx) => {
                  if (!cell || cell.covered) return null;
                  const CellTag = rIdx === 0 ? 'th' : 'td';
                  return (
                    <CellTag
                      key={cIdx}
                      rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                      colSpan={cell.colSpan > 1 ? Math.min(cell.colSpan, colCount - cIdx) : undefined}
                    >
                      {cell.text || <span className="structured-table-empty">-</span>}
                    </CellTag>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {hasMoreRows && (
        <button
          type="button"
          className="structured-table-more"
          onClick={() => setExpandedAll((v) => !v)}
        >
          {expandedAll ? (
            <>
              <ChevronUp size={13} /> 收起到前 {DEFAULT_ROW_LIMIT} 行
            </>
          ) : (
            <>
              <ChevronDown size={13} /> 展开查看全部 {nonEmptyRows.length} 行
            </>
          )}
        </button>
      )}
    </div>
  );
}
