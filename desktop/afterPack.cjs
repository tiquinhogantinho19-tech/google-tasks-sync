const path = require('path');
const fs = require('fs');
const rceditPkg = require('rcedit');
const rcedit = typeof rceditPkg === 'function' ? rceditPkg : (rceditPkg.rcedit || rceditPkg.default);

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const iconPath = path.join(__dirname, 'build', 'icon.ico');
  if (!fs.existsSync(exePath) || !fs.existsSync(iconPath)) return;

  await rcedit(exePath, {
    icon: iconPath,
    'version-string': {
      ProductName: '日程清单',
      FileDescription: '日程清单 · Google 风格多端同步',
      CompanyName: 'longer',
      OriginalFilename: '日程清单.exe',
      InternalName: '日程清单',
    },
    'file-version': '1.0.4.0',
    'product-version': '1.0.4.0',
  });
  console.log('Stamped icon and metadata on', exePath);
};
