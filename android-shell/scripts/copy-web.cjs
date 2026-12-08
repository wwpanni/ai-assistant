'use strict';

const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = path.resolve(root, '..', 'web');
const destination = path.join(root, 'www');

function copyWeb() {
  for (const file of ['index.html', 'styles.css', 'app.js']) {
    if (!fs.statSync(path.join(source, file), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`缺少前端文件：${path.join(source, file)}`);
    }
  }
  // Limit cleanup to this package's generated www directory.
  if (path.dirname(destination) !== root || path.basename(destination) !== 'www') {
    throw new Error('拒绝清理非 www 目录');
  }
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  for (const file of ['index.html', 'styles.css', 'app.js']) {
    fs.copyFileSync(path.join(source, file), path.join(destination, file));
  }
  console.log(`已复制前端：${source} -> ${destination}`);
}

module.exports = { copyWeb };
if (require.main === module) copyWeb();
