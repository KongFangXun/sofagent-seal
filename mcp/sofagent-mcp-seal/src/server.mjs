// server.mjs — sofagent-mcp-seal stdio 薄壳
// JSON-RPC 2.0 行分隔 stdio；只包仓内既有 CLI 的 `check` / `trail` 两个只读命令，零新判定、零运行时依赖。
// 协议面对齐宿主 engine/mcp：initialize · notifications/initialized（忽略）· ping · tools/list · tools/call。
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve as resolvePath } from 'node:path';
import readline from 'node:readline';
import { TOOLS, toolByName, validateArgs, buildArgv } from './schema.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_NAME = 'sofagent-mcp-seal';
const SERVER_VERSION = '1.0.0';
const TIMEOUT_MS = 30_000;
const MAX_BUFFER = 10 * 1024 * 1024;

// 仓根：mcp/sofagent-mcp-seal/dist/server.mjs 上溯三级到仓根（不写死绝对路径）。
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const cliPath = join(repoRoot, 'dist', 'cli.js');

// 子进程 env 白名单最小集：基础运行时变量 + 本仓前缀变量；不透传全量 process.env。
const ENV_BASE = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'NODE_OPTIONS'];
const ENV_PREFIXES = ['SOFAGENT_', 'SEAL_'];

function buildEnv() {
  const env = {};
  for (const k of ENV_BASE) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  for (const k of Object.keys(process.env)) {
    if (ENV_PREFIXES.some((p) => k.startsWith(p))) env[k] = process.env[k];
  }
  return env;
}

let initialized = false;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message, data) {
  send({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
}

function failClosed(reason, detail) {
  const e = new Error(detail);
  e.data = { reason, detail };
  return e;
}

/** 解析 CLI --json 读数：check 单行对象原样返回；trail 与多行 NDJSON 均为 `{ header, records }`。 */
function parseReadout(stdout, isTrail = false) {
  const lines = stdout.split('\n').map((s) => s.trimEnd()).filter((s) => s.trim().length > 0);
  if (lines.length === 0) throw failClosed('EMPTY_READOUT', '下游未返回 --json 读数');
  if (lines.length === 1) {
    const one = JSON.parse(lines[0]);
    return isTrail ? { header: one, records: [] } : one;
  }
  const header = JSON.parse(lines[0]);
  const records = lines.slice(1).map((l) => JSON.parse(l));
  return { header, records };
}

/**
 * 调子进程 CLI，退出码映射照施工卡：
 * rc=0 → content 为 --json 读数原样；rc=2 → isError:true + _meta.data.rc=2，读数原文进 content；
 * rc=1 / 超时 / 不可达 / 非 JSON 读数 → -32603 fail-closed，不补值。
 */
function runCli(tool, args) {
  return new Promise((resolve, reject) => {
    const cwdAbs = typeof args.cwd === 'string' ? resolvePath(process.cwd(), args.cwd) : process.cwd();
    const argv = [cliPath, tool.cliCommand, ...buildArgv(tool, { ...args, cwd: cwdAbs }), '--json'];
    let child;
    try {
      child = execFile(process.execPath, argv, {
        cwd: cwdAbs,
        env: buildEnv(),
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        encoding: 'utf8',
      });
    } catch (e) {
      reject(failClosed('DOWNSTREAM_UNAVAILABLE', String((e && e.message) || e)));
      return;
    }
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.stdin.on('error', () => {}); // 子进程提前退出时忽略 EPIPE
    child.stdin.end(); // 立即交付 EOF：diff-file "-" 从 stdin 读到结束而非挂起
    child.on('error', (e) => reject(failClosed('DOWNSTREAM_UNAVAILABLE', String((e && e.message) || e))));
    child.on('close', (code) => {
      if (code === null) {
        reject(failClosed('TIMEOUT', (err.trim() || out.trim()).slice(0, 500)));
        return;
      }
      if (code === 1) {
        reject(failClosed('RUNTIME_ERROR', (err.trim() || out.trim()).slice(0, 500)));
        return;
      }
      let readout = null;
      try {
        readout = parseReadout(out, tool.cliCommand === 'trail');
      } catch {
        readout = null; // 非 JSON / 残缺读数：rc=2 时原文进 content，其余走 fail-closed
      }
      const text = readout === null ? out.trim() : JSON.stringify(readout);
      if (code === 2) {
        resolve({
          content: [{ type: 'text', text }],
          isError: true,
          _meta: { data: { rc: 2 } },
        });
        return;
      }
      if (code === 0) {
        if (readout === null) {
          reject(failClosed('READOUT_NOT_JSON', '下游 --json 读数残缺或非 JSON'));
          return;
        }
        resolve({ content: [{ type: 'text', text: JSON.stringify(readout) }] });
        return;
      }
      reject(failClosed(`EXIT_${code}`, (err.trim() || out.trim()).slice(0, 500)));
    });
  });
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  switch (method) {
    case 'initialize':
      initialized = true;
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        capabilities: { tools: { listChanged: false } },
      });
      return;
    case 'notifications/initialized':
      return; // 通知：不回包
    case 'ping':
      reply(id, {});
      return;
    case 'tools/list': {
      if (!initialized) { replyError(id, -32002, 'Server not initialized'); return; }
      reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      return;
    }
    case 'tools/call': {
      if (!initialized) { replyError(id, -32002, 'Server not initialized'); return; }
      const p = params ?? {};
      if (typeof p.name !== 'string' || p.name.length === 0) {
        replyError(id, -32602, 'tools/call 须带 name', { reason: 'INVALID_ARGUMENTS' });
        return;
      }
      const tool = toolByName(p.name);
      if (!tool) {
        replyError(id, -32602, `未知工具：${p.name}`, { reason: 'UNKNOWN_TOOL' });
        return;
      }
      let args;
      try {
        args = validateArgs(tool, p.arguments);
      } catch (e) {
        replyError(id, -32602, e.message, e.data);
        return;
      }
      try {
        const result = await runCli(tool, args);
        reply(id, result);
      } catch (e) {
        replyError(id, -32603, 'Downstream failed', e.data);
      }
      return;
    }
    default:
      replyError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    replyError(null, -32602, 'Malformed JSON-RPC message');
    return;
  }
  handleMessage(msg).catch((e) => {
    replyError(msg.id, -32603, 'Internal error', e && e.data);
  });
});
rl.on('close', () => process.exit(0));
