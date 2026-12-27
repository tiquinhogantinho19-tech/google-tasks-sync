"""Rebuild the offline directory from the three snapshots listed in public/school-sources.txt.
Usage: python3 scripts/build-school-directory.py <websites.json> <domains.json> <ror.zip>
No network access or school logins are required.
"""
import csv
import io
import json
import re
import sys
import unicodedata
import zipfile
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit


def normalize(name):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', name))


def host(raw):
    url = urlsplit(raw.strip())
    name = url.hostname or ''
    if url.scheme in ('http', 'https') and not url.username and re.fullmatch(
            r'(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}', name):
        return name
    return ''


def root(domain):
    return domain.removeprefix('www.')


def educational(domain):
    return (domain.endswith(('.edu.cn', '.edu.hk', '.edu.tw', '.edu.mo', '.ac.cn'))
            or root(domain) in ('hku.hk', 'eduhk.hk'))


# Chinese labels missing or mistranslated in this ROR snapshot.
LOCAL_LABELS = {
    'hku.hk': '香港大學', 'hkbu.edu.hk': '香港浸會大學', 'cityu.edu.hk': '香港城市大學',
    'must.edu.mo': '澳門科技大學', 'um.edu.mo': '澳門大學', 'www2.kwnc.edu.mo': '澳門鏡湖護理學院',
    'szai.com': '苏州农业职业技术学院',
}

# Keep the original display name, and index common simplified spellings of the
# characters appearing in this snapshot. No translation service is contacted.
SIMPLIFIED = str.maketrans(dict((
    '亞亚 傳传 僑侨 創创 動动 吳吴 國国 學学 實实 寧宁 專专 嶺岭 師师 愛爱 應应 會会 東东 '
    '業业 榮荣 樹树 濟济 灣湾 環环 範范 約约 經经 義义 聖圣 聯联 臺台 華华 萬万 葉叶 藝艺 '
    '藥药 蘭兰 術术 觀观 計计 設设 語语 護护 財财 踐践 輔辅 遊游 運运 達达 遠远 醫医 銘铭 '
    '鏡镜 長长 門门 開开 陽阳 際际 雲云 靜静 馬马 體体 鳳凤 龍龙'
).split()))


def labels(field, lang):
    return [item.strip() for group in re.findall(r'(?:^|; )' + lang + r': ([^;]+)', field)
            for item in group.split(',') if item.strip()]


def load_ror(path):
    regions = dict(zip(
        'Anhui Beijing Chongqing Fujian Gansu Guangdong Guangxi Guizhou Hainan Hebei Heilongjiang Henan Hubei Hunan InnerMongolia Jiangsu Jiangxi Jilin Liaoning Ningxia Qinghai Shaanxi Shandong Shanghai Shanxi Sichuan Tianjin Tibet Xinjiang Yunnan Zhejiang'.split(),
        '安徽 北京 重庆 福建 甘肃 广东 广西 贵州 海南 河北 黑龙江 河南 湖北 湖南 内蒙古 江苏 江西 吉林 辽宁 宁夏 青海 陕西 山东 上海 山西 四川 天津 西藏 新疆 云南 浙江'.split()))
    result = {}
    with zipfile.ZipFile(path) as archive:
        csv_name = next(n for n in archive.namelist() if n.endswith('.csv'))
        records = csv.DictReader(io.TextIOWrapper(archive.open(csv_name), encoding='utf-8'))
        for row in records:
            country = row['locations.geonames_details.country_code']
            if row['status'] != 'active' or 'education' not in row['types'] or country not in ('CN', 'HK', 'MO', 'TW'):
                continue
            region = regions.get(row['locations.geonames_details.country_subdivision_name'].replace(' ', ''))
            region = {'HK': '香港', 'MO': '澳门', 'TW': '台湾'}.get(country, region)
            domain = host(row['links.type.website'])
            if not region or not domain or domain == 'en.wxgyxy.edu.cn':  # incorrect name and province in this snapshot
                continue
            names = [n.removeprefix('有 ') for n in labels(row['names.types.label'], 'zh')
                     if re.search(r'(大学|大學|学院|學院|专科学校|專科學校)([（(].+[）)])?$', n)
                     and not n.endswith('科学院')]
            if root(domain) in LOCAL_LABELS:
                names = [LOCAL_LABELS[root(domain)]]
            if not names:
                continue
            name = next((n for n in names if n.endswith('职业技术大学')), names[0])
            aliases = names + labels(row['names.types.alias'], 'zh')
            aliases += [s for s in labels(row['names.types.acronym'], r'\w+') if re.fullmatch('[a-zA-Z]{2,12}', s)]
            recent = row['admin.last_modified.date'] >= '2025-01-01' and row['links.type.website'].startswith('https://')
            result[normalize(name)] = (name, region, domain, aliases, recent)
    return result


def build(websites, domains, ror):
    directory = {normalize(name): (name, region, host(url)) for region, group in websites.items()
                 for name, url in group.items() if name.strip()}
    confirmed = {normalize(row['name']): row['domain'] for row in domains if row['confirmed']}
    counts = Counter(root(h) for _, _, h in directory.values())
    known_regions = {root(h): region for _, region, h in directory.values() if counts[root(h)] == 1}
    rows = {}
    for key in sorted(directory.keys() | ror.keys()):
        rname, rregion, rhost, aliases, recent = ror.get(key, ('', '', '', [], False))
        name, region, primary = directory.get(key, (rname, rregion, ''))
        suffixes = confirmed.get(key, [])
        matches = lambda h: any(h == d or h.endswith('.' + d) for d in suffixes)
        # Prefer Chinese homepages. Avoid redirecting users to unrelated English portals,
        # shared listings, or commercial domains found in only one directory.
        if primary == 'www.njtu.edu.cn' and 'bjtu.edu.cn' in suffixes:
            domain = 'www.bjtu.edu.cn'
        elif recent and educational(rhost) and rhost.startswith('www.') and root(rhost) != root(primary):
            domain = rhost
        elif primary and (matches(primary) or root(primary) == root(rhost)):
            domain = primary
        elif rhost and educational(rhost) and (matches(rhost) or not primary):
            domain = rhost
        elif primary and educational(primary) and counts[root(primary)] == 1:
            domain = primary
        elif rhost and matches(rhost):
            domain = rhost
        else:
            continue
        if not domain or domain.endswith(('.gov.cn', '.mil.cn')) or root(domain) in ('baidu.com', 'qq.com'):
            continue
        if not primary:
            region = known_regions.get(root(domain), region)
        identity = (region, root(domain))
        priority = 3 if recent else 2 if primary else 1
        if identity in rows:
            old_rank, old_name, old_host, old_aliases = rows[identity]
            if old_rank >= priority and old_name not in aliases:
                priority, old_name, name, domain = old_rank, name, old_name, old_host
            aliases = aliases + old_aliases + [old_name]
        rows[identity] = (priority, name, domain, aliases)

    # Retain names from older snapshots as search terms, not separate login
    # destinations, when a newer local record explicitly lists the former name.
    former = {(region, alias) for (region, _), (priority, name, _, aliases) in rows.items()
              if priority == 3 for alias in aliases if alias != name}
    result = []
    for (region, suffix), (priority, name, domain, aliases) in rows.items():
        if priority < 3 and (region, name) in former:
            continue
        terms = set(aliases) | {name, name.translate(SIMPLIFIED)}
        if name.endswith('学院'):
            name = next((n for n in sorted(terms) if n.endswith('大学') and suffix in confirmed.get(n, [])), name)
        result.append([name, region, domain, *sorted(a for a in terms if len(a) <= 40 and a != name)])
    return sorted(result)


if __name__ == '__main__':
    sites, domains, ror = map(Path, sys.argv[1:])
    rows = build(json.loads(sites.read_text(encoding='utf-8')), json.loads(domains.read_text(encoding='utf-8')), load_ror(ror))
    target = Path(__file__).resolve().parents[1] / 'src/data/schools.json'
    target.parent.mkdir(exist_ok=True)
    content = ',\n'.join(json.dumps(row, ensure_ascii=False, separators=(',', ':')) for row in rows)
    target.write_text('[\n' + content + '\n]\n', encoding='utf-8')
    print(len(rows), 'school website records')
