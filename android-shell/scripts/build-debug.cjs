'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const cwd = path.resolve(__dirname, '..', 'android');
// Windows .bat wrappers must run through cmd; POSIX runs the generated script via sh.
const windows = process.platform === 'win32';
const command = windows ? (process.env.ComSpec || 'cmd.exe') : 'sh';
const args = windows
  ? ['/d', '/s', '/c', 'gradlew.bat assembleDebug --no-daemon']
  : ['./gradlew', 'assembleDebug', '--no-daemon'];
const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
