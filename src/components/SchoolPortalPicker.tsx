import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { BookOpen, ChevronRight, ExternalLink, Globe, KeyRound, Lock, LogIn, Search, ShieldCheck, X } from 'lucide-react';
import shortcuts from '../data/school-shortcuts.json';
import {
  buildSchoolIndex, findSchools, isSchoolQuery, schoolDestination, schoolEntrances, schoolWebsiteSearch,
  type School, type SchoolEntrance,
} from '../utils/schoolDirectory';

export type PortalLaunch = 'manual' | 'school' | 'search';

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
  const target = match && schoolDestination(match, entrance);
  const fallback = byName && !count && (schools || failed) ? schoolWebsiteSearch(query) : null;
  const searching = target?.search || !!fallback;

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
    if (target) onOpen(target.url, target.search ? 'search' : 'school');
    else if (fallback) onOpen(fallback, 'search');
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
      } else if (byName && (!match || searching)) {
        // Sending a search to a third party always needs a deliberate click.
        setAttempted(true);
        input.current?.blur();
      } else open();
    }
  }

  const OpenIcon = searching ? Search : embedded ? LogIn : ExternalLink;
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
        <p className={attempted && !count && !fallback ? 'info-banner error' : 'school-caption'} role="status">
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
          <p id="school-name" className="school-caption" aria-live="polite">{match.name} · {match.region}</p>
          {entrances.map(key => {
            const Icon = icons[key];
            const dest = schoolDestination(match, key);
            return (
              <label key={key} className={entrance === key ? 'selected' : ''}>
                <Icon size={19} aria-hidden="true" />
                <span>{schoolEntrances[key]}<small>{dest.search ? '必应站内搜索 · ' + dest.host : dest.host}</small></span>
                <input type="radio" name="school-entrance" value={key} checked={entrance === key}
                  onChange={() => { setEntrance(key); onChange(value); }} disabled={busy} />
              </label>
            );
          })}
        </div>
      )}
      <div className="portal-action-row">
        {(!byName || target || fallback) && (
          <button type="button" className="btn-primary" disabled={!query || busy} onClick={open}>
            <OpenIcon size={16} />
            {busy ? '等待提取…' : fallback ? '用必应搜索学校官网'
              : target ? (target.search ? '用必应查找' : '进入') + schoolEntrances[entrance]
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
            : searching ? '点击搜索才会将校名发送给必应。登录前请核对学校域名。'
            : '校名在本机匹配。登录前请核对域名，最近入口仅在本机保留站点地址。'}
        </span>
      </p>
    </div>
  );
}
