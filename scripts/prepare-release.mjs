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

- **独立「导入原图」按钮与画质检测**：课表导入、考试导入和 AI 助手均新增独立「导入原图」入口（直接走系统文件管理，绕过手机相册二次压缩），实时展示图片像素尺寸与体积，疑似模糊压缩图在发送前即刻预警。
- **超长截屏自适应安全分块与分段接力识图**：针对「分享课表」等纵向超长截屏（高宽比 ≥ 3.0），自动按手机单屏安全高度无损拆块并每批 2 段接力识别后自动合并去重，彻底解决超长图被模型拒收、糊成马赛克或安卓 WebView Canvas 溢出问题。
- **识图排错提示与预览优化**：当所选模型不支持视觉识图时自动给出切换多模态模型的明确引导；修复超长截屏在 AI 聊天气泡中缩成细线的预览显示。
- **Android 正式签名覆盖更新**：支持使用固定正式签名构建 \`com.longer.tasks\` 正式版 APK，后续升级可直接原地更新，不再重复多出新应用图标。

## 云端同步

Android、Windows 和网页版已内置同一项目的公开连接配置。在各端点击右上角头像，使用同一邮箱账号「登录并同步」。已有账号可直接登录，无需填写项目地址或密钥。新注册后如收到验证邮件，请先完成邮箱验证。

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
