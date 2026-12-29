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

- **AI 助手极速响应与流式出字**　「下一节课 / 明日课表 / 近期考试 / 未来 7 天」改为本地 0 延迟秒出；自由对话接入 SSE 流式实时输出（不兼容接口自动回退），普通问答按需精简提示词体积约 70%，并修复重复携带末尾消息的问题。
- **随时停止生成 & 修复清空卡死**　AI 生成时发送键切换为「停止」按钮并支持耗时读秒，点击停止、清空对话、切模型或关闭抽屉都会立即中止进行中的网络请求，彻底消除退回欢迎页后仍残留思考状态的问题。
- **延续极简界面与账号 ID 登录**　保留精简无废话弹窗布局、账号 ID（UID）/ 邮箱双兼容登录，以及 Android 仅联网权限与系统分享魔数识图。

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
