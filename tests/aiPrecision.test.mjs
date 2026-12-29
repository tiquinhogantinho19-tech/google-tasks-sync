// Node 22.13+：node --experimental-strip-types --test tests/aiPrecision.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCellMatrixFromExcel,
  formatStructuredTablesForAi,
  reconstructGenericPdfTable,
  structuredSheetToTsvText,
} from '../src/utils/tableStructure.ts';
import {
  computeTimetableTilePlan,
  detectImageQualityWarning,
  formatImageByteSize,
  isUltraTallImage,
} from '../src/utils/imageVision.ts';
import {
  createDefaultAiConfig,
  hasGlmOcrReady,
  resolveGlmOcrCredentials,
} from '../src/services/aiConfigStore.ts';
import { parseGlmOcrStructuredOutput } from '../src/services/glmOcrService.ts';
import {
  classifyAndParseQrPayload,
  extractHttpUrlFromQrText,
  extractPerfectCampusLink,
} from '../src/utils/qrTimetable.ts';
import { parsePortalTimetable } from '../src/utils/timetableParser.ts';
import { DEFAULT_PERIODS } from '../src/utils/timetable.ts';

test('稀疏周课表 Excel 完整展开合并单元格并保留同格换行与星期节次坐标，绝不串列', () => {
  const rawRows = [
    ['2026-2027学年 个人课表'],
    ['节次', '时间', '星期一', '星期二', '星期三', '星期四', '星期五'],
    ['1', '08:00-08:45', '', '', '', '', ''],
    ['2', '08:55-09:40', '', '', '', '', ''],
    ['3', '10:00-10:45', '', '', '线性代数\n1-8周 张老师 教3-204\n地球科学概论\n10-17周 李老师 教1-102', '', '体育\n1-16周 操场'],
    ['4', '10:55-11:40', '', '', '', '', ''],
  ];
  // 星期三第3-4节纵向合并，星期五第3-4节纵向合并
  const merges = [
    { s: { r: 4, c: 4 }, e: { r: 5, c: 4 } },
    { s: { r: 4, c: 6 }, e: { r: 5, c: 6 } },
  ];

  const matrix = buildCellMatrixFromExcel(rawRows, merges, '课表');
  const { text, isWeeklyCoordinate } = formatStructuredTablesForAi([matrix]);

  assert.equal(isWeeklyCoordinate, true);
  assert.match(text, /【结构化课表坐标/);
  assert.match(text, /【节次作息时间】/);
  assert.match(text, /第3节 10:00-10:45/);
  assert.match(text, /【星期三】/);
  assert.match(text, /- \[第3-4节 \| 10:00-11:40\]/);
  assert.match(text, /线性代数/);
  assert.match(text, /地球科学概论/);
  assert.match(text, /【星期五】[\s\S]*- \[第3-4节 \| 10:00-11:40\][\s\S]*体育/);
  // 合并单元格覆盖的第4行不应重复输出第二份课程
  assert.equal((text.match(/线性代数/g) || []).length, 1);
  // 空列星期一/星期二不应出现错位课程
  assert.doesNotMatch(text, /【星期一】/);
  assert.doesNotMatch(text, /【星期二】/);
});

test('非周课表通用表格输出无损 Markdown，空单元格显式占位且保留跨行信息', () => {
  const rawRows = [
    ['课程名称', '考试周次', '考场', '备注'],
    ['数据结构', '第18周', '', '闭卷\n携带学生证'],
    ['', '第19周', '教1-405', '上机'],
  ];
  const merges = [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }];
  const matrix = buildCellMatrixFromExcel(rawRows, merges, '考试表');
  const { text, isWeeklyCoordinate } = formatStructuredTablesForAi([matrix]);

  assert.equal(isWeeklyCoordinate, false);
  assert.match(text, /\| 课程名称 \| 考试周次 \| 考场 \| 备注 \|/);
  assert.match(text, /数据结构 \(跨2行\) \| 第18周 \| - \| 闭卷 \/ 携带学生证 \|/);
  assert.match(text, /\| ↑ \| 第19周 \| 教1-405 \| 上机 \|/);
});

test('高清切片策略：长竖图切带星期表头的上下片，超宽横图切带节次栏的左右片，小图不切片', () => {
  // iPhone 高清长课表 -> 3 片，第 2/3 片自动拼接顶部星期表头
  const tall = computeTimetableTilePlan(1170, 2532);
  assert.equal(tall.orientation, 'vertical');
  assert.equal(tall.slices.length, 3);
  assert.equal(tall.slices[0].headerRect, undefined);
  assert.ok(tall.slices[1].headerRect && tall.slices[1].headerRect.h >= 48);
  assert.ok(tall.slices[2].headerRect && tall.slices[2].headerRect.h >= 48);
  // 切片间保持重叠，防止边缘课程卡片被拦腰截断
  assert.ok(tall.slices[0].bodyRect.h > tall.slices[1].bodyRect.y);
  assert.ok(tall.slices[1].bodyRect.y + tall.slices[1].bodyRect.h > tall.slices[2].bodyRect.y);

  // 普通竖屏课表 -> 2 片
  const mid = computeTimetableTilePlan(1080, 1600);
  assert.equal(mid.orientation, 'vertical');
  assert.equal(mid.slices.length, 2);
  assert.ok(mid.slices[1].headerRect);

  // 宽屏桌面课表 -> 左右 2 片，右片自动拼接左侧节次时间栏
  const wide = computeTimetableTilePlan(1920, 1080);
  assert.equal(wide.orientation, 'horizontal');
  assert.equal(wide.slices.length, 2);
  assert.equal(wide.slices[0].headerRect, undefined);
  assert.ok(wide.slices[1].headerRect && wide.slices[1].headerRect.w >= 60);
  assert.ok(wide.slices[0].bodyRect.w > wide.slices[1].bodyRect.x);

  // 小图直接发原图
  const small = computeTimetableTilePlan(640, 520);
  assert.equal(small.orientation, 'none');
  assert.equal(small.slices.length, 0);

  assert.equal(formatImageByteSize(640 * 1024), '640 KB');
  assert.equal(formatImageByteSize(2.5 * 1024 * 1024), '2.5 MB');
});

test('超级长截屏（如 1080×14400 分享课表）按单屏安全尺寸自动分块且不发整图，并识别压缩糊图', () => {
  const mega = computeTimetableTilePlan(1080, 14400);
  assert.equal(mega.orientation, 'vertical-scroll');
  assert.equal(mega.includeFullOriginal, false);
  assert.ok(mega.slices.length >= 6 && mega.slices.length <= 12);
  // 每块高度都远低于 Android WebView 4096px Canvas 纹理上限，且无顶部拼接表头
  for (let i = 0; i < mega.slices.length; i++) {
    const s = mega.slices[i];
    assert.equal(s.headerRect, undefined);
    assert.ok(s.bodyRect.h <= 2800 && s.bodyRect.h >= 900);
    if (i > 0) {
      const prev = mega.slices[i - 1].bodyRect;
      assert.ok(prev.y + prev.h > s.bodyRect.y, '相邻分段必须有重叠以防截断课程卡片');
    }
  }
  const last = mega.slices[mega.slices.length - 1].bodyRect;
  assert.equal(last.y + last.h, 14400);

  assert.equal(isUltraTallImage(1080, 14400), true);
  assert.equal(isUltraTallImage(1170, 2532), false);

  // 150×2000 压缩糊长图应立刻触发画质预警，1080×14400 清晰原图不报警
  assert.match(detectImageQualityWarning(150, 2000, 69813) || '', /宽度仅 150px/);
  assert.equal(detectImageQualityWarning(1080, 14400, 2_400_000), null);
});

test('通用 PDF 考试表格列坐标重建：自动缝合折行表头（教师名+称）、合并多行记录并修正时间空格', () => {
  const spans = [
    // 第 1 行表头
    { page: 1, x: 20, y: 80, w: 24, text: '序号' },
    { page: 1, x: 70, y: 80, w: 60, text: '课程名称' },
    { page: 1, x: 200, y: 80, w: 50, text: '教学班组成' },
    { page: 1, x: 310, y: 80, w: 38, text: '教师名' },
    { page: 1, x: 400, y: 80, w: 60, text: '专业组成' },
    { page: 1, x: 520, y: 80, w: 60, text: '考试时间' },
    // 表头第 2 行折行碎片（"称"）
    { page: 1, x: 318, y: 92, w: 12, text: '称' },
    // 记录 1（跨两行折行）
    { page: 1, x: 22, y: 120, w: 10, text: '1' },
    { page: 1, x: 70, y: 120, w: 96, text: '高等数学（基础模块）' },
    { page: 1, x: 200, y: 120, w: 60, text: '26级软工1班' },
    { page: 1, x: 312, y: 120, w: 30, text: '张老师' },
    { page: 1, x: 400, y: 120, w: 60, text: '软件工程' },
    { page: 1, x: 520, y: 120, w: 95, text: '1月11日8: 20-10: 00' },
    { page: 1, x: 200, y: 134, w: 60, text: '26级软工2班' },
    // 记录 2
    { page: 1, x: 22, y: 160, w: 10, text: '2' },
    { page: 1, x: 70, y: 160, w: 80, text: '大学英语（一）' },
    { page: 1, x: 200, y: 160, w: 60, text: '26级全体' },
    { page: 1, x: 312, y: 160, w: 30, text: '李老师' },
    { page: 1, x: 400, y: 160, w: 60, text: '全校公共' },
    { page: 1, x: 520, y: 160, w: 95, text: '1月12日14: 00-16: 00' },
  ];

  const sheet = reconstructGenericPdfTable(spans, [842]);
  assert.ok(sheet);
  assert.equal(sheet.rows.length, 3); // 1 header + 2 logical records
  assert.equal(sheet.rows[0][3].text, '教师名称');
  assert.equal(sheet.rows[1][1].text, '高等数学（基础模块）');
  assert.match(sheet.rows[1][2].text, /26级软工1班[\s\S]*26级软工2班/);
  assert.equal(sheet.rows[1][5].text, '1月11日8:20-10:00');
  assert.equal(sheet.rows[2][5].text, '1月12日14:00-16:00');

  const tsv = structuredSheetToTsvText(sheet);
  assert.match(tsv, /教师名称/);
  assert.match(tsv, /1月11日8:20-10:00/);
});

test('GLM-OCR 输出解析（HTML 合并表格与 Markdown 管道表）及智谱 Key 自动复用逻辑', () => {
  const glmHtml = `## 2026-2027 期末考试安排
<table>
  <tr><th>序号</th><th>课程名称</th><th>考试时间</th><th>考场</th></tr>
  <tr><td>1</td><td>高等数学</td><td rowspan="2">2027-01-11 08:20-10:00</td><td>教1-101</td></tr>
  <tr><td>2</td><td>线性代数</td><td>教1-202</td></tr>
</table>`;

  const parsed = parseGlmOcrStructuredOutput(glmHtml, 2);
  assert.equal(parsed.tables.length, 1);
  assert.equal(parsed.tables[0].rows.length, 3);
  assert.equal(parsed.tables[0].rows[1][2].rowSpan, 2);
  assert.match(parsed.aiStructuredText, /高等数学/);
  assert.match(parsed.aiStructuredText, /\(跨2行\)/);
  // TSV 自动展开纵向合并的考试时间列，让本地规则也能识别第 2 行的时间
  const tsvLines = parsed.plainText.split('\n');
  assert.match(tsvLines[2], /线性代数\t2027-01-11 08:20-10:00\t教1-202/);

  // 智谱主服务商开启 GLM-OCR 且独立 Key 留空时，自动复用主 Key
  const zhipuCfg = {
    ...createDefaultAiConfig(),
    providerId: 'zhipu',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKey: 'zhipu-main-key',
    ocrEnabled: true,
    ocrApiKey: '',
  };
  assert.equal(hasGlmOcrReady(zhipuCfg), true);
  assert.equal(resolveGlmOcrCredentials(zhipuCfg).apiKey, 'zhipu-main-key');

  // DeepSeek 主服务商开启 GLM-OCR 但未填智谱 Key 时，不误用 DeepSeek Key
  const dsCfg = {
    ...createDefaultAiConfig(),
    providerId: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'deepseek-key',
    ocrEnabled: true,
    ocrApiKey: '',
  };
  assert.equal(hasGlmOcrReady(dsCfg), false);
  assert.equal(hasGlmOcrReady({ ...dsCfg, ocrApiKey: 'zhipu-ocr-key' }), true);
});

test('扫码链接识别：完美校园 H5 与任意网页链接自动提取网址并开启内置登录自动识别，私有协议不误跳', async () => {
  const settings = {
    semesterName: '2026秋',
    semesterStartDate: '2026-09-07',
    totalWeeks: 20,
    periods: DEFAULT_PERIODS,
  };

  // 1. 完美校园课程分享页（course.59wanmei.com / shareCoursePreview）优先推荐一键跳转完美校园 App，不强跳报 TOKEN 为空的白屏网页
  const wanmeiText = '我在完美校园分享了课表，点此查看：https://course.59wanmei.com/course/shareCoursePreview?id=9988。';
  assert.equal(
    extractHttpUrlFromQrText(wanmeiText),
    'https://course.59wanmei.com/course/shareCoursePreview?id=9988',
  );
  const wanmeiRes = await classifyAndParseQrPayload(wanmeiText, settings);
  assert.equal(wanmeiRes.kind, 'auth_gated');
  assert.equal(wanmeiRes.platform, '完美校园');
  assert.equal(wanmeiRes.preferNativeApp, 'perfect_campus');
  assert.equal(wanmeiRes.autoOpenPortal, false);
  assert.equal(wanmeiRes.portalUrl, 'https://course.59wanmei.com/course/shareCoursePreview?id=9988');

  // 2. 完美校园 App 私有协议（非 http/https）同样支持直接跳转完美校园 App
  const wanxiaoScheme = await classifyAndParseQrPayload('wanxiao://course/share?id=123', settings);
  assert.equal(wanxiaoScheme.kind, 'auth_gated');
  assert.equal(wanxiaoScheme.preferNativeApp, 'perfect_campus');
  assert.equal(wanxiaoScheme.autoOpenPortal, false);
  assert.equal(wanxiaoScheme.portalUrl, undefined);

  // 3. 普通第三方/自建网页课表链接同样支持自动跳转登录并识别
  const genericUrl = await classifyAndParseQrPayload('https://kb.mycampus.cn/mobile/table', settings);
  assert.equal(genericUrl.kind, 'auth_gated');
  assert.equal(genericUrl.autoOpenPortal, true);
  assert.equal(genericUrl.portalUrl, 'https://kb.mycampus.cn/mobile/table');

  // 4. 非链接纯文本
  const plain = await classifyAndParseQrPayload('只是一段普通文字', settings);
  assert.equal(plain.kind, 'unsupported');
});

test('完美校园分享文案提取实际链接，无论是否能在网页查看都不自动跳转', async () => {
  const settings = { totalWeeks: 20, periods: DEFAULT_PERIODS };
  for (const [text, url] of [
    ['查看分享：https://H5.59WANMEI.com/view?demo=1。', 'https://h5.59wanmei.com/view?demo=1'],
    ['【课表】 wanxiao://course/share?id=demo。', 'wanxiao://course/share?id=demo'],
    ['course.59wanmei.com/#/shareCoursePreview', 'https://course.59wanmei.com/#/shareCoursePreview'],
    ['https://h5.17wanxiao.com/view。', 'https://h5.17wanxiao.com/view'],
  ]) {
    assert.equal(extractPerfectCampusLink(text), url);
    const outcome = await classifyAndParseQrPayload(text, settings);
    assert.equal(outcome.kind, 'auth_gated');
    assert.equal(outcome.autoOpenPortal, false);
    assert.equal(outcome.rawText, url);
  }
  for (const invalid of [
    '完美校园课表 https://example.org/shareCoursePreview',
    'https://course.59wanmei.com.other.example/',
    'https://example.org/?next=wanxiao://course/share',
    'https://name@course.59wanmei.com/',
  ]) {
    const outcome = await classifyAndParseQrPayload(invalid, settings);
    assert.equal(outcome.kind, 'unsupported');
    assert.equal(outcome.rawText, '');
  }
});

test('完美校园 / 移动端 H5 多行卡片列表课表本地直出解析，不误把教师名当课名', () => {
  const wanmeiPageText = `
分享课表
共有 3 门课
思想道德与法治
周一 1-2节 · 涂建芳 · 地质宫南侧203（一楼）
1-16周
高等数学A1
周一 3-4节 · 张三 · 教1-204
1-8周, 10-16周(单)
大学体育
周二 5-6节 · 刘文涛 · 体育馆
2-16周(双)
放弃
确认导入
`;
  const parsed = parsePortalTimetable('', wanmeiPageText);
  assert.equal(parsed.courses.length, 3);
  assert.equal(parsed.courses[0].name, '思想道德与法治');
  assert.equal(parsed.courses[0].dayOfWeek, 1);
  assert.equal(parsed.courses[0].startPeriod, 1);
  assert.equal(parsed.courses[0].endPeriod, 2);
  assert.equal(parsed.courses[0].teacher, '涂建芳');
  assert.equal(parsed.courses[0].location, '地质宫南侧203（一楼）');
  assert.equal(parsed.courses[0].startWeek, 1);
  assert.equal(parsed.courses[0].endWeek, 16);

  assert.equal(parsed.courses[1].name, '高等数学A1');
  assert.equal(parsed.courses[1].startPeriod, 3);
  assert.equal(parsed.courses[1].endPeriod, 4);
  assert.equal(parsed.courses[1].teacher, '张三');
  assert.equal(parsed.courses[1].location, '教1-204');
  assert.deepEqual(parsed.courses[1].weeks, [1, 2, 3, 4, 5, 6, 7, 8, 11, 13, 15]);

  assert.equal(parsed.courses[2].name, '大学体育');
  assert.equal(parsed.courses[2].dayOfWeek, 2);
  assert.equal(parsed.courses[2].startPeriod, 5);
  assert.equal(parsed.courses[2].endPeriod, 6);
  assert.equal(parsed.courses[2].weekType, 'even');
});
