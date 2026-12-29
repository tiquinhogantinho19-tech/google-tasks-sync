// Node 22.13+：node --experimental-strip-types --test tests/aiPrecision.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCellMatrixFromExcel,
  formatStructuredTablesForAi,
} from '../src/utils/tableStructure.ts';
import {
  computeTimetableTilePlan,
  detectImageQualityWarning,
  formatImageByteSize,
  isUltraTallImage,
} from '../src/utils/imageVision.ts';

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
