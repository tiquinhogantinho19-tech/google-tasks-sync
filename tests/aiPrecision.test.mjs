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
  isLikelyTextOnlyModel,
  resolveGlmOcrCredentials,
} from '../src/services/aiConfigStore.ts';
import { parseGlmOcrStructuredOutput } from '../src/services/glmOcrService.ts';
import {
  classifyAndParseQrPayload,
  extractHttpUrlFromQrText,
} from '../src/utils/qrTimetable.ts';
import {
  formatAiRequestError,
  isInstantLocalScheduleQuery,
  isNetworkFetchError,
  needsActionSchemaPrompt,
  parseOpenAiSseLine,
  stripStreamingActionTag,
} from '../src/utils/aiStream.ts';
import { parsePortalTimetable } from '../src/utils/timetableParser.ts';
import { DEFAULT_PERIODS } from '../src/utils/timetable.ts';
import {
  isStructuredExamWorkbook,
  normalizeExamClock,
  parseExamsLocally,
  parseStructuredExamWorkbook,
  prefilterLargeExamText,
  resolveExamDateFields,
} from '../src/utils/examParser.ts';
import { extractClockRange } from '../src/utils/timetableParser.ts';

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

test('非周课表通用表格输出无损 Markdown，空单元格显式占位并向下展开纵向合并值', () => {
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
  assert.match(text, /\| 数据结构 \| 第19周 \| 教1-405 \| 上机 \|/);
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

test('扫码链接识别：教务系统与第三方网页链接自动提取网址并开启内置登录，纯文本不误跳', async () => {
  const settings = {
    semesterName: '2026秋',
    semesterStartDate: '2026-09-07',
    totalWeeks: 20,
    periods: DEFAULT_PERIODS,
  };

  // 1. 教务系统分享文案提取实际网址（去除末尾中文标点）
  const jwxtText = '查看我的学期课表：https://jwxt.example.edu.cn/course/schedule?term=2026。';
  assert.equal(
    extractHttpUrlFromQrText(jwxtText),
    'https://jwxt.example.edu.cn/course/schedule?term=2026',
  );
  const jwxtRes = await classifyAndParseQrPayload(jwxtText, settings);
  assert.equal(jwxtRes.kind, 'auth_gated');
  assert.equal(jwxtRes.autoOpenPortal, true);
  assert.equal(jwxtRes.portalUrl, 'https://jwxt.example.edu.cn/course/schedule?term=2026');

  // 2. 普通第三方/自建网页课表链接同样支持自动跳转登录并识别
  const genericUrl = await classifyAndParseQrPayload('https://kb.mycampus.cn/mobile/table', settings);
  assert.equal(genericUrl.kind, 'auth_gated');
  assert.equal(genericUrl.autoOpenPortal, true);
  assert.equal(genericUrl.portalUrl, 'https://kb.mycampus.cn/mobile/table');

  // 3. 私有非 http(s) 协议与纯文本不误当网址跳转
  const schemeText = await classifyAndParseQrPayload('myapp://course/share?id=123', settings);
  assert.equal(schemeText.kind, 'unsupported');
  const plain = await classifyAndParseQrPayload('只是一段普通文字', settings);
  assert.equal(plain.kind, 'unsupported');
});

test('纯文本模型与多模态识图模型启发式判断准确（用于决定 GLM-OCR 无表时是否保留原图）', () => {
  assert.equal(isLikelyTextOnlyModel('deepseek-chat'), true);
  assert.equal(isLikelyTextOnlyModel('deepseek-reasoner'), true);
  assert.equal(isLikelyTextOnlyModel('qwen-plus'), true);
  assert.equal(isLikelyTextOnlyModel('glm-4-flash'), true);
  assert.equal(isLikelyTextOnlyModel('glm-5.2'), true);

  assert.equal(isLikelyTextOnlyModel('qwen-vl-plus'), false);
  assert.equal(isLikelyTextOnlyModel('glm-4v-flash'), false);
  assert.equal(isLikelyTextOnlyModel('glm-4.5v'), false);
  assert.equal(isLikelyTextOnlyModel('gpt-4o-mini'), false);
  assert.equal(isLikelyTextOnlyModel('gemini-2.5-flash'), false);
  assert.equal(isLikelyTextOnlyModel('custom-vision-model'), false);
});

test('移动端 H5 多行卡片列表课表本地直出解析，不误把教师名当课名', () => {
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

test('AI 聊天流式 SSE 解析、动作标签实时隐藏与本地快捷查询路由正确', () => {
  assert.deepEqual(
    parseOpenAiSseLine('data: {"choices":[{"delta":{"content":"你好"}}]}'),
    { content: '你好', reasoning: '', done: false },
  );
  assert.deepEqual(
    parseOpenAiSseLine('data: {"choices":[{"delta":{"reasoning_content":"先算一下"}}]}'),
    { content: '', reasoning: '先算一下', done: false },
  );
  assert.deepEqual(
    parseOpenAiSseLine('data: {"choices":[{"delta":{"reasoning":"中转推理字段"}}]}'),
    { content: '', reasoning: '中转推理字段', done: false },
  );
  assert.equal(isNetworkFetchError(new TypeError('Failed to fetch')), true);
  assert.match(formatAiRequestError(new TypeError('Failed to fetch')), /无法连接到 AI 接口/);
  assert.match(
    formatAiRequestError(new TypeError('Failed to fetch'), {
      hasImages: true,
      model: 'deepseek-v4-pro',
      likelyTextOnly: true,
    }),
    /可能不支持识图/,
  );
  assert.deepEqual(parseOpenAiSseLine('data: [DONE]'), { content: '', reasoning: '', done: true });
  assert.equal(parseOpenAiSseLine(': keep-alive'), null);

  assert.equal(stripStreamingActionTag('已帮你安排好。\n<ACTIONS_JSON>[{"kind":"create_task"}]'), '已帮你安排好。');
  assert.equal(stripStreamingActionTag('已帮你安排好。<ACT'), '已帮你安排好。');
  assert.equal(stripStreamingActionTag('正常回复 < 5 分钟'), '正常回复 < 5 分钟');

  // Instant local queries (0ms)
  assert.equal(isInstantLocalScheduleQuery('下一节课在什么时候？在哪个教室？'), true);
  assert.equal(isInstantLocalScheduleQuery('明天有哪些课？分别在什么时间和教室？'), true);
  assert.equal(isInstantLocalScheduleQuery('最近有哪些考试？分别在什么时间和考场？'), true);
  assert.equal(isInstantLocalScheduleQuery('我未来 7 天有哪些待办或限时任务？'), true);
  assert.equal(isInstantLocalScheduleQuery('明天有哪些课，顺便帮我加个复习任务'), false);
  assert.equal(isInstantLocalScheduleQuery('帮我规划一下未来7天怎么复习'), false);

  // Action schema prompt routing
  assert.equal(needsActionSchemaPrompt('你好，帮我总结下这周'), false);
  assert.equal(needsActionSchemaPrompt('明天晚上8点提醒我交作业'), true);
  assert.equal(needsActionSchemaPrompt('确认改成周四', ['帮我把高数调课']), true);
});

test('大型考试表按班级预过滤与本地解析：纵向合并考试时间不丢失、支持班级区间与非标准日期时间归一化', () => {
  const settings = {
    semesterName: '2026-2027学年第一学期',
    semesterStartDate: '2026-09-07',
    totalWeeks: 20,
    periods: DEFAULT_PERIODS,
  };

  // 1. 模拟多工作表考试总表（第18周考试时间跨行合并，2521804 位于合并块下方行，另有一行用区间 2521801-806）
  const rawRows = [
    ['软件学院2026-2027学年第一学期第18周考试安排表（福临校园）', '', '', '', '', ''],
    ['考试时间', '课程名称', '专业', '班级', '考试形式', '考试地点'],
    ['2027年1月6日\n星期三\n14:00-15:40', '高等数学', '软件工程', '2521801;2521802', '闭卷', '毓泰B101'],
    ['', '地球科学概论', '软件工程', '2521803;2521804', '闭卷', '毓泰B106'],
    ['', '大学物理', '软件工程', '2521801-806', '闭卷', '毓泰B201'],
  ];
  const merges = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 5 } },
    { s: { r: 2, c: 0 }, e: { r: 4, c: 0 } },
  ];
  const matrix = buildCellMatrixFromExcel(rawRows, merges, '第18周');
  const { text: mdTable } = formatStructuredTablesForAi([matrix]);

  // 展开后的 Markdown 每一行都自带完整考试日期与时间
  assert.match(mdTable, /2027年1月6日 \/ 星期三 \/ 14:00-15:40 \| 地球科学概论 \| 软件工程 \| 2521803;2521804 \| 闭卷 \| 毓泰B106/);

  // 模拟超长多表文本强制触发 prefilterLargeExamText，同时测试旧式 | ↑ | 行也能继承上方时间
  const legacyArrowTable = [
    '### 工作表：第19周',
    '| 考试时间 | 课程名称 | 专业 | 班级 | 考试形式 | 考试地点 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 2027年1月11日 星期一 08:20-10:00 (跨3行) | 离散数学 | 软件工程 | 2521801 | 闭卷 | 教1-101 |',
    '| ↑ | 线性代数 | 软件工程 | 2521803;2521804 | 闭卷 | 教1-202 |',
  ].join('\n');
  const hugePadding = Array.from(
    { length: 400 },
    (_, i) => `| 2027年1月2日 09:00-11:00 | 占位课程${i} | 计科 | 2529901 | 闭卷 | 教9-${i} |`,
  ).join('\n');
  const combined = `${mdTable}\n\n${hugePadding}\n\n${legacyArrowTable}`;

  const pre = prefilterLargeExamText(combined, '2521804', [], false, 4000);
  assert.equal(pre.wasPrefiltered, true);
  assert.match(pre.text, /### 工作表：第18周/);
  assert.match(pre.text, /2027年1月6日 \/ 星期三 \/ 14:00-15:40 \| 地球科学概论/);
  assert.match(pre.text, /2027年1月6日 \/ 星期三 \/ 14:00-15:40 \| 大学物理 \| 软件工程 \| 2521801-806/);
  assert.match(pre.text, /### 工作表：第19周/);
  assert.match(pre.text, /2027年1月11日 星期一 08:20-10:00 \| 线性代数 \| 软件工程 \| 2521803;2521804/);
  assert.doesNotMatch(pre.text, /\| ↑ \|/);

  // 2. 本地表格解析也能继承纵向合并的空考试时间并匹配班级区间
  const tsvWithBlanks = [
    '考试时间\t课程名称\t班级\t考试地点\t考试形式',
    '2027年1月6日 星期三 14:00-15:40\t高等数学\t2521801;2521802\t毓泰B101\t闭卷',
    '\t地球科学概论\t2521803;2521804\t毓泰B106\t闭卷',
    '↑\t大学物理\t2521801-806\t毓泰B201\t闭卷',
  ].join('\n');
  const localRes = parseExamsLocally(tsvWithBlanks, settings, { filterKeyword: '2521804' });
  assert.equal(localRes.exams.length, 2);
  assert.equal(localRes.exams[0].courseName, '地球科学概论');
  assert.equal(localRes.exams[0].examDate, '2027-01-06');
  assert.equal(localRes.exams[0].startTime, '14:00');
  assert.equal(localRes.exams[0].endTime, '15:40');
  assert.equal(localRes.exams[1].courseName, '大学物理');
  assert.equal(localRes.exams[1].examDate, '2027-01-06');

  // 3. 非标准日期与单小时时钟（如 2027-1-6、8:20:00）准确归一化，不丢失日期也不截成 "8:20:"
  assert.equal(normalizeExamClock('8:20:00'), '08:20');
  assert.equal(normalizeExamClock('14：00'), '14:00');
  const norm = resolveExamDateFields(
    {
      courseName: '高等数学',
      weekNumber: null,
      dayOfWeek: null,
      examDate: '2027-1-11',
      startTime: '8:20:00',
      endTime: '10:00:00',
      location: '毓泰B106',
      targetClass: '2521804',
      notes: '闭卷',
    },
    settings,
  );
  assert.equal(norm.examDate, '2027-01-11');
  assert.equal(norm.weekNumber, 19);
  assert.equal(norm.dayOfWeek, 1);
  assert.equal(norm.startTime, '08:20');
  assert.equal(norm.endTime, '10:00');
});

test('公共课横幅式考试总表（时间在表上方+单Sheet多子表+带空格日期与双短横线时间）完整解析且预过滤不丢时间', () => {
  const settings = {
    semesterName: '2026-2027学年第一学期',
    semesterStartDate: '2026-09-07',
    totalWeeks: 20,
    periods: DEFAULT_PERIODS,
  };

  // 验证双短横线和中文冒号破折号时钟区间
  assert.deepEqual(extractClockRange('下午 14:30--16:30'), {
    start: '14:30',
    end: '16:30',
    rawMatch: '14:30--16:30',
  });
  assert.deepEqual(extractClockRange('上午9：00—11：00'), {
    start: '09:00',
    end: '11:00',
    rawMatch: '9：00—11：00',
  });

  const sheets = [
    {
      name: '第4场  马克思主义基本原理+工程化学',
      rows: [
        ['《马克思主义基本原理》考试安排（学府校园）'],
        ['考试时间：2027 年 1月 13 日（第19周 周三）下午 14:30--16:30，请按时参加！'],
        ['序号', '班级', '专业', '人数', '地点', '学院', '监考教师', '学院', '监考教师'],
        ['1', '2523301', '生物技术', '34', '2-102', '马院', '刘斌', '理学院', '姜俊坡'],
        ['《工程化学基础》考试安排（学府校园）'],
        ['考试时间：2027 年 1月 13 日（第19周 周三）下午 14:30--16:30，请按时参加！'],
        ['序号', '班级', '专业', '人数', '地点', '学院', '监考教师', '学院', '监考教师'],
        ['1', '2622401', '机械工程', '30', '2-207', '理学院', '冒赵伟', '文法', '施琴'],
        ['考务办：阶十，请监考老师提前20分钟到考办领取试卷'],
        ['《马克思主义基本原理》考试安排（福临校园）'],
        ['考试时间：2027 年 1月 13 日（第19周 周三）下午 14:30--16:30，请按时参加！'],
        ['序号', '班级', '专业', '人数', '地点', '学院', '监考教师', '学院', '监考教师'],
        ['4', '2521804', '软件工程', '31', '毓泰A203', '马院', '兰雅静', '体艺', '卢芳'],
        ['考务人员：黄鑫 李茂兰'],
      ],
    },
    {
      name: '第6场  大学进阶英语',
      rows: [
        ['《大学进阶英语》考试安排（福临校园）'],
        ['考试时间：2027年 1月 15 日（第19周 周五）上午9：00—11：00，请按时参加！'],
        ['序号', '班级', '专业', '人数', '地点', '学院', '监考教师', '学院', '监考教师'],
        ['4', '2521804', '软件工程', '31', '毓泰A203', '理学院', '朱丽环', '马院', '张正'],
      ],
    },
    {
      name: '第7场  线性代数',
      rows: [
        ['《线性代数》考试安排（福临校园）'],
        ['考试时间：2027年 1月 15 日（第19周 周五）下午14：30—16：30，请按时参加！'],
        ['序号', '班级', '专业', '人数', '地点', '学院', '监考教师', '学院', '监考教师'],
        ['4', '2521804', '软件工程', '31', '毓泰A203', '理学院', '杨俊', '体艺', '刘祎恒'],
      ],
    },
  ];

  // 1. isStructuredExamWorkbook & parseStructuredExamWorkbook 原生识别公共课横幅式总表
  assert.equal(isStructuredExamWorkbook(sheets), true);
  const res = parseStructuredExamWorkbook(sheets, settings, {
    filterKeyword: '2521804考试时间在表格的上面',
  });
  assert.equal(res.examSheetsScanned, 3);
  assert.equal(res.exams.length, 3);

  assert.equal(res.exams[0].courseName, '马克思主义基本原理');
  assert.equal(res.exams[0].examDate, '2027-01-13');
  assert.equal(res.exams[0].weekNumber, 19);
  assert.equal(res.exams[0].dayOfWeek, 3);
  assert.equal(res.exams[0].startTime, '14:30');
  assert.equal(res.exams[0].endTime, '16:30');
  assert.equal(res.exams[0].location, '毓泰A203');

  assert.equal(res.exams[1].courseName, '大学进阶英语');
  assert.equal(res.exams[1].examDate, '2027-01-15');
  assert.equal(res.exams[1].weekNumber, 19);
  assert.equal(res.exams[1].dayOfWeek, 5);
  assert.equal(res.exams[1].startTime, '09:00');
  assert.equal(res.exams[1].endTime, '11:00');
  assert.equal(res.exams[1].location, '毓泰A203');

  assert.equal(res.exams[2].courseName, '线性代数');
  assert.equal(res.exams[2].examDate, '2027-01-15');
  assert.equal(res.exams[2].weekNumber, 19);
  assert.equal(res.exams[2].dayOfWeek, 5);
  assert.equal(res.exams[2].startTime, '14:30');
  assert.equal(res.exams[2].endTime, '16:30');
  assert.equal(res.exams[2].location, '毓泰A203');

  // 确认同一工作表中的第二个子表（工程化学基础）课程名不串表
  const chemRes = parseStructuredExamWorkbook(sheets, settings, { filterKeyword: '2622401' });
  assert.equal(chemRes.exams.length, 1);
  assert.equal(chemRes.exams[0].courseName, '工程化学基础');
  assert.equal(chemRes.exams[0].examDate, '2027-01-13');
  assert.equal(chemRes.exams[0].startTime, '14:30');
  assert.equal(chemRes.exams[0].endTime, '16:30');
  assert.equal(chemRes.exams[0].location, '2-207');

  // 2. prefilterLargeExamText 在超长文档走通用 AI 路径时，也必须保留「考试时间：...」横幅行
  const paddingRows = Array.from(
    { length: 220 },
    (_, i) => `| ${i + 10} | 25299${String(i).padStart(2, '0')} | 其他专业 | 30 | 2-901 | 某院 | 某老师 | 某院 | 某老师 |`,
  ).join('\n');
  const mdText = [
    '### 工作表：第4场  马克思主义基本原理+工程化学',
    '| 《马克思主义基本原理》考试安排（福临校园） (跨9列) |',
    '| 考试时间：2027 年 1月 13 日（第19周 周三）下午 14:30--16:30，请按时参加！ (跨9列) |',
    '| 序号 | 班级 | 专业 | 人数 | 地点 | 学院 | 监考教师 | 学院 | 监考教师 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    paddingRows,
    '| 4 | 2521804 | 软件工程 | 31 | 毓泰A203 | 马院 | 兰雅静 | 体艺 | 卢芳 |',
  ].join('\n');
  const pre = prefilterLargeExamText(mdText, '2521804考试时间在表格的上面', [], false, 4000);
  assert.equal(pre.wasPrefiltered, true);
  assert.match(pre.text, /《马克思主义基本原理》考试安排（福临校园）/);
  assert.match(pre.text, /考试时间：2027 年 1月 13 日（第19周 周三）下午 14:30--16:30/);
  assert.match(pre.text, /2521804 \| 软件工程 \| 31 \| 毓泰A203/);

  // 3. parseExamsLocally 直接粘贴 TSV 同样能解析出完整日期和起止时间
  const tsvText = sheets
    .map((s) => `=== 工作表: ${s.name} ===\n${s.rows.map((r) => r.join('\t')).join('\n')}`)
    .join('\n');
  const localRes = parseExamsLocally(tsvText, settings, {
    filterKeyword: '2521804考试时间在表格的上面',
  });
  assert.equal(localRes.exams.length, 3);
  assert.deepEqual(
    localRes.exams.map((e) => [e.courseName, e.examDate, e.startTime, e.endTime, e.location]),
    [
      ['马克思主义基本原理', '2027-01-13', '14:30', '16:30', '毓泰A203'],
      ['大学进阶英语', '2027-01-15', '09:00', '11:00', '毓泰A203'],
      ['线性代数', '2027-01-15', '14:30', '16:30', '毓泰A203'],
    ],
  );
});
