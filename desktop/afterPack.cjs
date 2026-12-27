const path = require('path');
const fs = require('fs');
const rceditPkg = require('rcedit');
const rcedit = typeof rceditPkg === 'function' ? rceditPkg : (rceditPkg.rcedit || rceditPkg.default);

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const iconPath = path.join(__dirname, 'build', 'icon.ico');
  if (!fs.existsSync(exePath) || !fs.existsSync(iconPath)) return;
  const hasWine64 = process.platform === 'win32' || (process.env.PATH || '').split(path.delimiter).some((dir) => {
    try {
      fs.accessSync(path.join(dir, 'wine64'), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!hasWine64) {
    console.warn('Wine is unavailable. The Windows package will use the Electron executable icon.');
    return;
  }
  const version = context.packager.appInfo.version;
  const fileVersion = /^\d+\.\d+\.\d+$/.test(version) ? `${version}.0` : version;

  await rcedit(exePath, {
    icon: iconPath,
    'version-string': {
      ProductName: '日程清单',
      FileDescription: '日程清单 · Google 风格多端同步',
      CompanyName: 'longer',
      OriginalFilename: '日程清单.exe',
      InternalName: '日程清单',
    },
    'file-version': fileVersion,
    'product-version': fileVersion,
  });
  console.log('Stamped icon and metadata on', exePath);
};
