import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const schools = JSON.parse(await readFile('src/data/schools.json', 'utf8'));
const shortcuts = JSON.parse(await readFile('src/data/school-shortcuts.json', 'utf8'));
const directCount = Object.values(shortcuts).filter(s => s.academic || s.identity || s.vpn).length;
const directory = 'release-artifacts';
const expected = [
  `tasks-${version}-windows-x64-setup.exe`,
  `tasks-${version}-windows-x64-portable.exe`,
  `tasks-${version}-android-debug.apk`,
].sort();
const actual = (await readdir(directory)).sort();
if (JSON.stringify(actual) !== JSON.stringify(expected)) {
  throw new Error('Expected exactly the Windows Setup EXE, Portable EXE, and Android debug APK.');
}

const checksums = [];
for (const filename of expected) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path.join(directory, filename))) hash.update(chunk);
  checksums.push(`${hash.digest('hex')}  ${filename}`);
}
await writeFile(path.join(directory, 'SHA256SUMS.txt'), `${checksums.join('\n')}\n`);
await writeFile('release-notes.md', `# 日程清单 v${version}

## 本次更新

- 在「课表 → 导入与设置 → 教务登录导课」输入校名即可查找官网。内置 ${schools.length} 条学校记录，支持简称、旧名和英文缩写。重名时请核对地区和域名后再选。
- ${directCount} 所学校收录了部分教务管理系统、统一身份认证或 WebVPN 直达链接。未收录的入口可点击必应站内搜索，或直接粘贴学校提供的网址。
- 输入校名时在本机匹配。点击搜索才向必应发送查询，搜索链接不写入最近入口。登录前请核实域名，验证码和身份认证由本人完成。
- 优化 360px 手机端亮暗主题布局。修复纯数字学号被当作 IP 地址打开的问题。

## 下载与使用

- Windows 安装版 \`tasks-${version}-windows-x64-setup.exe\`，双击安装。
- Windows 便携版 \`tasks-${version}-windows-x64-portable.exe\`，双击启动，无需解压。
- Android 测试版 \`tasks-${version}-android-debug.apk\`，使用调试签名。
- \`SHA256SUMS.txt\` 包含三个安装包的 SHA-256 校验值。

Windows 和 Android 可在内嵌窗口登录后打开整周课表，点击「提取当前页课表」。网页版请在新窗口登录，保存课表网页、PDF 或截图后返回导入。

## 安装与数据迁移

GitHub 构建机的调试签名可能不同。「日程清单 ${version}（测试版）」可与旧版并排安装，保留旧版本机数据。已同步的数据可登录同一账号获取。仅存在手机本机的数据，请先在旧版导出 JSON 备份，再到测试版导入。确认数据完整前请保留旧版。

Windows 安装包目前没有发行者代码签名。
`);
console.log(`Prepared ${expected.length} release assets and SHA256SUMS.txt for v${version}.`);
