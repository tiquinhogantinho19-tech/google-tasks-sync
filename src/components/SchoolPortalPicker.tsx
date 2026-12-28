import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { BookOpen, ChevronRight, ExternalLink, Globe, KeyRound, Lock, LogIn, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';
import shortcuts from '../data/school-shortcuts.json';
import {
  buildSchoolIndex, findSchools, isSchoolQuery, schoolDestination, schoolEntrances,
  type School, type SchoolEntrance,
} from '../utils/schoolDirectory';
import { useSchoolLinks } from './useSchoolLinks';

export type PortalLaunch = 'manual' | 'school';

interface Props {
  value: string;
  onChange: (value: string) => void;
  onOpen: (url: string, kind: PortalLaunch) => void;
  onImportFile: () => void;
  embedded: boolean;
  busy: boolean;
}

const icons = { home: Globe, academic: BookOpen, identity: KeyRound, vpn: ShieldCheck };
const entrances = Object.keys(schoolEntrances) as SchoolEntrance[];
let index: School[] | undefined;

export function SchoolPortalPicker({ value, onChange, onOpen, onImportFile, embedded, busy }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const savedPage = useRef<HTMLInputElement>(null);
  const [composing, setComposing] = useState(false);
  const [schools, setSchools] = useState<School[] | undefined>(index);
  const [failed, setFailed] = useState(false);
  const [entrance, setEntrance] = useState<SchoolEntrance>('home');
  const [active, setActive] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const [attempted, setAttempted] = useState(false);

  useEffect(() => {
    if (index) {
      setSchools(index);
      return;
    }
    let cancelled = false;
    import('../data/schools.json').then(({ default: rows }) => {
      index ??= buildSchoolIndex(rows, shortcuts);
      if (!cancelled) setSchools(index);
    }).catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => { cancelled = true; };
  }, []);

  const query = value.trim();
  const byName = isSchoolQuery(query);
  const { match, count, results } = useMemo(() => findSchools(schools ?? [], query), [schools, query]);
  const showList = !match && count > 0 && !dismissed;
  const discovery = useSchoolLinks(composing ? null : match);
  const loading = discovery.status === 'loading';
  const incomplete = discovery.status === 'incomplete';
  const destinations = match ? entrances.map(key => ({ key, dest: schoolDestination(match, key, discovery.links) })) : [];
  const selected = destinations.find(row => row.key === entrance && row.dest) ?? destinations[0];
  const target = selected?.dest;
  const missing = destinations.some(row => !row.dest);
  const note = discovery.message ?? (loading ? '正在从学校官网查找入口…'
    : incomplete ? (embedded ? '部分官网页面暂时无法读取。' : '学校网站可能不允许跨站读取。')
    : discovery.status === 'file' ? '已从本地网页补充入口。'
    : missing ? '官网公开页面中未找到全部入口。' : '');

  function edit(next: string) {
    setActive(-1);
    setDismissed(false);
    setAttempted(false);
    setEntrance('home');
    onChange(next);
  }

  function select(school: School) {
    edit(school.name);
    input.current?.blur();
  }

  function open() {
    if (target) onOpen(target.url, 'school');
    else if (!byName) onOpen(query, 'manual');
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && showList) {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
      setActive(-1);
    } else if (!match && count && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setDismissed(false);
      const next = event.key === 'ArrowDown' ? (active + 1) % results.length
        : (active <= 0 ? results.length : active) - 1;
      setActive(next);
      document.getElementById('school-option-' + next)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && query) {
      event.preventDefault();
      if (showList && (active >= 0 || count === 1)) select(results[Math.max(0, active)]);
      else if (!match && count) {
        setDismissed(false);
        setActive(0);
      } else if (byName) {
        setAttempted(!match);
        input.current?.blur();
      } else open();
    }
  }

  const OpenIcon = embedded ? LogIn : ExternalLink;
  return (
    <div className="portal-login-card">
      <label className="detail-label" htmlFor="portal-url">学校名称或教务网址</label>
      <div className="school-search-field">
        <Search size={17} aria-hidden="true" />
        <input
          id="portal-url"
          ref={input}
          type="text"
          className="field-control"
          placeholder="输入校名、简称或粘贴网址"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={showList ? 'school-results' : undefined}
          aria-activedescendant={showList && active >= 0 ? 'school-option-' + active : undefined}
          value={value}
          disabled={busy}
          onChange={e => edit(e.target.value)}
          onKeyDown={handleKey}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onFocus={() => setDismissed(false)}
          onClick={() => setDismissed(false)}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
        />
        {value && (
          <button type="button" className="icon-btn" aria-label="清空学校或网址" disabled={busy}
            onClick={() => { edit(''); input.current?.focus(); }}>
            <X size={17} />
          </button>
        )}
      </div>
      {byName && !match && (
        <p className={attempted && !count ? 'info-banner error' : 'school-caption'} role="status">
          {failed ? '学校目录加载失败，可粘贴教务网址或联网后重试。'
            : !schools ? '正在加载学校目录…'
            : query.replace(/\s+/g, '').length < 2 ? '请至少输入两个字或字母。'
            : dismissed ? '点击输入框继续选择学校。'
            : count ? (count > results.length ? `找到 ${count} 所，显示前 ${results.length} 所。可继续输入校名。` : '请选择学校')
            : '目录中未找到学校，请核对全名或粘贴教务网址。'}
        </p>
      )}
      {showList && (
        <div id="school-results" role="listbox" aria-label="匹配的学校" className="school-results">
          {results.map((school, i) => (
            <button key={school.name} type="button" role="option" tabIndex={-1}
              id={'school-option-' + i} aria-selected={i === active} disabled={busy}
              onClick={() => select(school)}>
              <span>{school.name}<small>{school.region} · {school.host}</small></span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {match && (
        <div className="school-entrances" role="radiogroup" aria-labelledby="school-name">
          <div className="school-heading">
            <p id="school-name" className="school-caption">{match.name} · {match.region}</p>
            {!loading && missing && (
              <button type="button" className="icon-btn icon-btn-sm" aria-label="重新查找官网入口"
                title="重新查找官网入口" onClick={discovery.refresh} disabled={busy}>
                <RefreshCw size={16} />
              </button>
            )}
          </div>
          {destinations.map(({ key, dest }) => {
            const Icon = icons[key];
            const subtitle = dest
              ? (dest.source === 'preset' ? '内置 · ' : '') + dest.host
              : loading ? '查找中…' : incomplete ? '暂未获取' : '未找到公开链接';
            return (
              <label key={key} className={!dest ? 'unavailable' : selected.key === key ? 'selected' : ''}>
                <Icon size={19} aria-hidden="true" />
                <span>{schoolEntrances[key]}<small>{subtitle}</small></span>
                <input type="radio" name="school-entrance" value={key} checked={selected.key === key}
                  onChange={() => { setEntrance(key); onChange(value); }} disabled={!dest || busy} />
              </label>
            );
          })}
        </div>
      )}
      {match && (note || (!embedded && !loading && missing)) && (
        <div className="school-status" role="status">
          {note}
          {!embedded && !loading && missing && (
            <>
              <input ref={savedPage} type="file" accept=".html,.htm,text/html" hidden
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void discovery.readSaved(file);
                }} />
              <button type="button" onClick={() => savedPage.current?.click()}>识别已保存的官网网页</button>
            </>
          )}
        </div>
      )}
      <div className="portal-action-row">
        {(!byName || target) && (
          <button type="button" className="btn-primary" disabled={!query || busy} onClick={open}>
            <OpenIcon size={16} />
            {busy ? '等待提取…' : target ? '进入' + schoolEntrances[selected.key]
              : embedded ? '打开内嵌教务页' : '新窗口打开教务页'}
          </button>
        )}
        {!embedded && (
          <button type="button" className="btn-tonal" onClick={onImportFile}>导入网页或截图</button>
        )}
      </div>
      <p className="portal-instructions">
        {embedded
          ? '自行登录并打开整周课表，点击「提取当前页课表」，核对后导入。'
          : '网页版请在新窗口登录，保存课表网页、PDF 或整周截图，再回到这里导入。'}
      </p>
      <p className="portal-privacy-note">
        <Lock size={13} />
        <span>
          {/^http:\/\//i.test(query) ? '此网址使用未加密的 HTTP，请尽量改用学校提供的 HTTPS 地址。'
            : '校名在本机匹配，选定后仅读取学校公开页面。登录前请核对域名。'}
        </span>
      </p>
    </div>
  );
}
