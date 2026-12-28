import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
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

- 首页先显示今天的课程和待办，未来 7 天的安排在宽屏上并排显示，在手机上向下滚动查看。
- 手机课表首次打开按天显示，可切换到全周。重叠课程在窄屏上会合并显示数量，点开可逐门查看或编辑。
- 打开「课表 → ⋮ → 导入与分享」，可以按校名查找教务入口，也可以导入文件、识别二维码或分享课表。
- 打开右上角头像，可切换深色模式、调整音效与导航样式，或备份和恢复数据。

## 云端同步

Android、Windows 和网页版已内置同一项目的公开连接配置。在各端点击右上角头像，使用同一邮箱账号「登录并同步」。已有账号可直接登录，无需填写项目地址或密钥。新注册后如收到验证邮件，请先完成邮箱验证。

## 下载与使用

- Windows 安装版 \`tasks-${version}-windows-x64-setup.exe\`，双击安装。
- Windows 便携版 \`tasks-${version}-windows-x64-portable.exe\`，双击启动，无需解压。
- Android 测试版 \`tasks-${version}-android-debug.apk\`，使用调试签名。
- \`SHA256SUMS.txt\` 包含三个安装包的 SHA-256 校验值。

导课前请核对学校和域名，自行登录并完成验证。在 Windows 和 Android 内嵌窗口打开整周课表，点击「提取当前页课表」。网页版可在新窗口登录后导入保存的课表网页、PDF 或截图。

## 安装与数据迁移

Android「日程清单 ${version}（云同步测试版）」可与旧版及同版本的离线预览版并排安装，各自保留本机数据。已同步的数据可登录同一账号获取。仅存在旧版本机的数据，请先在旧版导出 JSON 备份，再按需导入。请在确认数据完整后再移除旧版。

Windows 安装包目前没有发行者代码签名。
`);
console.log(`Prepared ${expected.length} release assets and SHA256SUMS.txt for v${version}.`);
