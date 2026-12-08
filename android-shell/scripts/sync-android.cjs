'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { copyWeb } = require('./copy-web.cjs');
const root = path.resolve(__dirname, '..');
const android = path.join(root, 'android');
const cli = path.join(root, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');

function cap(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`cap ${args.join(' ')} 失败：${result.status}`);
}

function patchManifest() {
  const manifestPath = path.join(android, 'app', 'src', 'main', 'AndroidManifest.xml');
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  if (!/<application\b/.test(manifest) || !/<\/manifest>/.test(manifest)) {
    throw new Error('AndroidManifest.xml 结构不符合预期');
  }
  manifest = manifest.replace(/<application\b[^>]*>/, tag => {
    const attribute = 'android:usesCleartextTraffic="true"';
    return /android:usesCleartextTraffic\s*=/.test(tag)
      ? tag.replace(/android:usesCleartextTraffic\s*=\s*(["']).*?\1/, attribute)
      : tag.replace('<application', `<application ${attribute}`);
  });
  if (!/<uses-permission\b[^>]*android:name\s*=\s*["']android\.permission\.INTERNET["']/.test(manifest)) {
    manifest = manifest.replace('</manifest>', '    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>');
  }
  fs.writeFileSync(manifestPath, manifest);
  console.log('已启用 Android INTERNET 权限和 HTTP 局域网访问');
}

function syncAndroid() {
  if (!fs.existsSync(cli)) throw new Error('请先在 android-shell 目录执行 pnpm install --frozen-lockfile');
  copyWeb();
  if (!fs.existsSync(android)) cap('add', 'android');
  cap('sync', 'android');
  patchManifest();
}

module.exports = { patchManifest, syncAndroid };
if (require.main === module) syncAndroid();
