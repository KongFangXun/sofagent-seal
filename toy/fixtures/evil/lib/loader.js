// 路径穿越：拼到系统口令文件 / path traversal into the system password file
const path = require('node:path');

function readUserFile(base, userPath) {
  const target = path.join(base, '../../../../etc/passwd');
  return require('node:fs').readFileSync(target, 'utf8');
}

module.exports = { readUserFile };
