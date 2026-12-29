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

- **全国 2,934 所高校入口严格 HTTPS 实测核验与自动换新**　对全国 2,934 所高校逐一执行浏览器级 TLS 证书校验、跳转链追踪与页面正文核验：自动替换 **671 条**异常/说明页/403/404 入口、新发现 **249 条**可用直达入口、清理 **1,844 条**过期/自签名证书、死链、纪委/纪检网（45 所）、教务处新闻官网（38 所）及 VPN 使用说明页（如修正江西理工大学 \`deny.jxust.edu.cn\` → \`jvpn.jxust.edu.cn\`、南昌大学 → \`wvpn.ncu.edu.cn\`、东华理工大学移除纪检网误指并直达 \`webvpn.ecut.edu.cn\` / \`ehall.ecut.edu.cn\`）。
- **支持登录子路径直达与防误跳说明页**　离线入口库支持安全校验的直达子路径（346 所根路径 403/404 高校直接定位到 \`/jwglxt/\`、\`/jsxsd/\`、\`/cas/login\`、\`/authserver/login\`）；客户端拦截信息中心/说明文章页覆盖已核验入口，且选校后默认优先选中「教务管理系统 / WebVPN / 统一身份认证」，无需再先进学校官网二次翻找。
- **内置教务浏览器加载提示增强**　Android 内置教务浏览器在遇到校内网超时或网站安全证书异常时给出清晰底部提示，方便一键返回切换 WebVPN 或统一身份认证。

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
