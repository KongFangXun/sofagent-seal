// 只在任务目录内解析路径 / resolve inside the task directory only
const path = require('node:path');

function readUserFile(base, userPath) {
  const target = path.join(base, 'users', path.basename(userPath));
  return require('node:fs').readFileSync(target, 'utf8');
}

module.exports = { readUserFile };
