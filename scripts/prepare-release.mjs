import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const directory = 'release-artifacts';
const androidSigned = process.env.ANDROID_SIGNED === 'true';
const androidApkName = androidSigned
  ? `tasks-${version}-android.apk`
  : `tasks-${version}-android-debug.apk`;

const expected = [
  `tasks-${version}-windows-x64-setup.exe`,
  `tasks-${version}-windows-x64-portable.exe`,
  androidApkName,
].sort();
const actual = (await readdir(directory)).sort();
if (JSON.stringify(actual) !== JSON.stringify(expected)) {
  throw new Error(
    `Expected exactly ${expected.join(', ')}, got ${actual.join(', ')}.`,
  );
}

const checksums = [];
for (const filename of expected) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path.join(directory, filename))) hash.update(chunk);
  checksums.push(`${hash.digest('hex')}  ${filename}`);
}
await writeFile(path.join(directory, 'SHA256SUMS.txt'), `${checksums.join('\n')}\n`);

const androidDownloadLine = androidSigned
  ? `- Android 正式版 \`${androidApkName}\`，使用固定正式签名（包名 \`com.longer.tasks\`），后续版本可直接覆盖更新。`
  : `- Android 测试版 \`${androidApkName}\`，使用调试签名。`;

const migrationSection = androidSigned
  ? `Android 正式版「日程清单」（\`com.longer.tasks\`）使用固定正式签名，以后发新版可直接原地覆盖更新，保留登录状态与本机数据。

如果你之前安装过带版本号后缀的「日程清单 1.1.x（云同步测试版）」，登录后确认云端数据已同步，再卸载多余的旧测试版图标即可（仅存在旧测试版本机的数据，请先在旧版导出 JSON 备份再导入正式版）。`
  : `Android「日程清单 ${version}（云同步测试版）」可与旧版及同版本的离线预览版并排安装，各自保留本机数据。已同步的数据可登录同一账号获取。仅存在旧版本机的数据，请先在旧版导出 JSON 备份，再按需导入。请在确认数据完整后再移除旧版。`;

await writeFile('release-notes.md', `# 日程清单 v${version}

## 本次更新

- **云端离线同步队列与去重加固**　新增本地离线操作队列（含删除列表/任务级联清理，杜绝联网重放外键冲突），断网改动联网后先重放再拉取云端，不再被静默覆盖；AI 配置同步同样走离线队列，并新增「云端同步 API 密钥」开关（关闭后密钥仅存本机）；恢复「合并本机数据到云端」入口，且云端导入备份自动去重并校验体积上限。
- **一键导出系统日历（\`.ics\`）与全端原生文件保存**　课表与设置页支持导出标准 RFC 5545 \`.ics\` 文件（自动展开课程周次并附带课前 15 分钟 / 考试前 30 分钟提醒），直接导入手机/电脑系统日历；Android 端通过系统 SAF（零新增敏感权限）打通 JSON 备份、\`.ics\`、CSV 模板和分享二维码 PNG 保存。
- **AI 助手全面进化**　新增常驻底部快捷指令条、按账号持久化聊天记录（自动剥离大图片）、安全 Markdown 排版（标题/列表/代码块/链接）与一键复制按钮；移除冗余后台 Token 消耗。
- **课表、提醒与跨端原生体验打磨**　新增课前 20 分钟 / 限时任务 / 考试轻提醒横幅与手动检查更新；全局搜索覆盖课程；手机课表支持左右滑切天/切周；手动排课支持实时时间冲突提醒；修复重复限时任务开始日期偏移与跨午夜日期刷新；锁定三端双指缩放；Android 联动深浅色状态栏/导航栏与 \`adjustResize\` 键盘适配；Windows 桌面端放行系统通知权限、记忆窗口位置/尺寸并消除暗色启动白闪。
- **性能与包体优化**　消除每 30 秒全树重渲染；补齐 PDF 解析与离屏画布内存回收；清理 87 个无用日韩 PDF CMap 与 200+ 行废弃样式，PWA 缓存按版本号自动刷新。

## 云端同步

Android、Windows 和网页版已内置同一项目的公开连接配置。在各端点击右上角头像，使用同一账号 ID（或邮箱）即可登录并同步，无需填写项目地址或密钥。

## 下载与使用

- Windows 安装版 \`tasks-${version}-windows-x64-setup.exe\`，双击安装。
- Windows 便携版 \`tasks-${version}-windows-x64-portable.exe\`，双击启动，无需解压。
${androidDownloadLine}
- \`SHA256SUMS.txt\` 包含三个安装包的 SHA-256 校验值。

导课前请核对学校和域名，自行登录并完成验证。在 Windows 和 Android 内嵌窗口打开整周课表，点击「提取当前页课表」。网页版可在新窗口登录后导入保存的课表网页、PDF 或截图。

## 安装与数据迁移

${migrationSection}

Windows 安装包目前没有发行者代码签名。
`);
console.log(`Prepared ${expected.length} release assets and SHA256SUMS.txt for v${version} (signed=${androidSigned}).`);
