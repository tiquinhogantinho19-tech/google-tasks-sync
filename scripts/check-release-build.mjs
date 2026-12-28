import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { validateSupabaseConfig } from '../src/utils/supabaseConfig.ts';

function fail(message) {
  throw new Error(message);
}

async function collectJavaScript(directory) {
  const result = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, item.name);
    if (item.isDirectory()) result.push(...await collectJavaScript(filename));
    else if (item.isFile() && filename.endsWith('.js')) result.push(await readFile(filename, 'utf8'));
  }
  return result;
}

async function main() {
  const url = (process.env.VITE_SUPABASE_URL || '').trim();
  const publishableKey = (process.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  const anonKey = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  if (!url || !(publishableKey || anonKey)) {
    fail('Release configuration is missing. Set repository secrets VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY (or VITE_SUPABASE_ANON_KEY). No package will be published.');
  }
  for (const [name, key] of [
    ['VITE_SUPABASE_PUBLISHABLE_KEY', publishableKey],
    ['VITE_SUPABASE_ANON_KEY', anonKey],
  ]) {
    if (!key) continue;
    const result = validateSupabaseConfig(url, key);
    if (!result.ok) fail(`Invalid public release configuration (${name}): ${result.error}`);
  }

  const app = JSON.parse(await readFile('package.json', 'utf8'));
  const desktop = JSON.parse(await readFile('desktop/package.json', 'utf8'));
  const appLock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  const desktopLock = JSON.parse(await readFile('desktop/package-lock.json', 'utf8'));
  const android = await readFile('mobile/android/app/build.gradle', 'utf8');
  const androidVersion = android.match(/\bversionName\s+["']([^"']+)["']/)?.[1];
  const androidCode = Number(android.match(/\bversionCode\s+(\d+)/)?.[1]);
  if (![desktop.version, appLock.version, appLock.packages[''].version,
    desktopLock.version, desktopLock.packages[''].version, androidVersion].every((version) => version === app.version)) {
    fail('Release versions differ between package manifests, lockfiles, and Android versionName.');
  }
  if (!Number.isSafeInteger(androidCode) || androidCode < 1) fail('Android versionCode is invalid.');
  if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== `v${app.version}`) {
    fail('The release tag must match the version in package.json.');
  }
  if (desktop.build?.win?.signAndEditExecutable !== false) {
    fail('The required desktop signAndEditExecutable: false setting must be preserved.');
  }

  if (process.argv.includes('--built')) {
    await readFile('dist/index.html', 'utf8');
    const schools = JSON.parse(await readFile('src/data/schools.json', 'utf8'));
    const hosts = await readFile('dist/school-hosts.txt', 'utf8');
    if (hosts !== schools.map(row => row[2]).join('\n')) {
      fail('The native school host list does not match the school directory.');
    }
    const bundles = await collectJavaScript('dist/assets');
    for (const value of [url, publishableKey || anonKey]) {
      if (!bundles.some((bundle) => bundle.includes(value))) {
        fail('The built web bundle is missing its expected public Supabase configuration. Packaging is blocked.');
      }
    }
  }
  console.log(`Release configuration and version checks passed for v${app.version} (Android ${androidCode}).`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
