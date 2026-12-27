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

- 安装包内置云同步公开配置，启动后可使用邮箱和密码登录。
- 区分账号登录与高级项目配置，避免把邮箱、密码填入项目地址和公钥字段。
- 统一校验公开项目配置，并在发布构建中阻止缺少配置的安装包。
- 改进教务系统内嵌登录、课表解析及 Windows、Android 和 360px 窄屏兼容性。

## 下载与使用

- Windows 安装版：\`tasks-${version}-windows-x64-setup.exe\`，双击安装。
- Windows 便携版：\`tasks-${version}-windows-x64-portable.exe\`，单文件启动，无需解压。
- Android 调试版：\`tasks-${version}-android-debug.apk\`，供测试验证；本次发布因此标记为预发行版。
- \`SHA256SUMS.txt\` 包含所有安装包的 SHA-256 校验值。

本次构建先校验并嵌入仓库配置的 Supabase 公开项目地址和公钥，再将同一份网页构建打包到 Windows 和 Android。配置缺失时会终止发布。

## Android 签名与已有数据

“日程清单（测试版）”使用独立包名和调试签名，可与正式版、v1.1.5 并排安装。保留旧版，先在旧版导出 JSON 备份。测试版有独立的本地数据，云端数据请登录同一账号同步。若日程只保存在旧版本机，可在测试版中导入备份。不同构建机的调试签名可能不同，正式版覆盖升级仍需原签名。

Windows 安装包目前没有发行者代码签名。
`);
console.log(`Prepared ${expected.length} release assets and SHA256SUMS.txt for v${version}.`);
