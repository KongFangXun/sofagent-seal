// cordis-plugin-sofagent-seal · src/index.ts（纯 JS 子集 · 零依赖 · 前置拦截 + 执行后验真）
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const PLUGIN_NAME = 'sofagent-seal'
// 子进程超时阈值 10s（高负载实测 check 冷启动 ~2.5s）；超时按 fail-closed 拒绝执行，不放行。
const TIMEOUT_MS = 10000

// 子进程 env 白名单最小集：仅基础运行时变量 + 本仓前缀变量，不透传全量 process.env。
const ENV_BASE = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'NODE_OPTIONS']
const ENV_PREFIXES = ['SOFAGENT_', 'SEAL_']

function buildEnv() {
  const env = {}
  for (const k of ENV_BASE) if (process.env[k] !== undefined) env[k] = process.env[k]
  for (const k of Object.keys(process.env)) {
    if (ENV_PREFIXES.some((p) => k.startsWith(p))) env[k] = process.env[k]
  }
  return env
}

// 仓根解析：plugin/<pkg>/dist/index.js 上溯三级到仓根。
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

// 调仓内 CLI：check --json 为前置只读审计（不落链、不写 .seal/）；verify 为只读验链。
// 信封 { allow, code, reason }；本插件不持有密钥、不写链、不产出审批结论。
function runCli(kind) {
  return new Promise((resolve) => {
    const cli = join(repoRoot, 'dist', 'cli.js')
    const argv = kind === 'verify' ? ['trail', '--verify'] : ['check', '--json']
    let child
    try {
      child = execFile(process.execPath, [cli, ...argv], {
        cwd: repoRoot,
        timeout: TIMEOUT_MS,
        env: buildEnv(),
      })
    } catch (e) {
      resolve({ allow: false, code: 'DOWNSTREAM_UNAVAILABLE', reason: String((e && e.message) || e) })
      return
    }
    let out = ''
    let err = ''
    let settled = false
    const done = (v) => { if (!settled) { settled = true; resolve(v) } }
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => {
      done({ allow: false, code: 'DOWNSTREAM_UNAVAILABLE', reason: String((e && e.message) || e) })
    })
    child.on('close', (code) => {
      const reason = (err.trim() || out.trim()).slice(0, 500)
      if (code === 0) done({ allow: true, code: 0, reason: '' })
      else if (kind === 'check' && code === 2) {
        const fails = parseFailFindings(out)
        if (fails === null) done({ allow: false, code: 'BAD_JSON', reason })
        else if (fails.length > 0) done({ allow: false, code: 2, reason: failReason(fails) })
        else done({ allow: false, code: 'UNCOVERED', reason })
      } else if (code === 2) done({ allow: false, code: 2, reason })
      else if (code === null) done({ allow: false, code: 'TIMEOUT', reason })
      else done({ allow: false, code: `EXIT_${code}`, reason })
    })
  })
}

// 解析 `check --json` 单行信封：只取 verdict === 'fail' 的 findings；解析失败返回 null。
function parseFailFindings(out) {
  try {
    const env = JSON.parse(out.trim())
    if (!env || !Array.isArray(env.findings)) return null
    return env.findings.filter((f) => f && f.verdict === 'fail')
  } catch { return null }
}

// 否决理由：由每条 fail 命中的 ruleId / subject / message.zh 组装，「；」连接，总长 ≤ 500。
function failReason(fails) {
  return fails.map((f) => `${f.ruleId || '-'} ${f.subject || '-'}：${(f.message && f.message.zh) || ''}`).join('；').slice(0, 500)
}

// 前置拦截：仅 check rc=2 且 findings 含 fail 才按审计否决；rc=2 但零覆盖 / 无 fail 命中记未审放行（契约：干净仓不拦）；
// 其余「判定源不可用」（超时 / 坏 JSON / 非零退出 / 进程不可达 / 异常）一律 fail-closed 拒绝执行——
// 判不出就不放行：慢响应下真实 fail 不能因超时被放过去（所有者口径「不要有任何的问题」）。
async function preExecute(exec, next) {
  let verdict
  try {
    verdict = await runCli('check')
  } catch (e) {
    verdict = { allow: false, code: 'DOWNSTREAM_ERROR', reason: String((e && e.message) || e) }
  }
  if (verdict.code === 2) {
    console.error(`[${PLUGIN_NAME}] 审计否决：${verdict.reason || 'seal check 返回拦截码'}`)
    return { kind: 'deny', reason: `sofagent seal 审计否决：${verdict.reason || '命中审计面'}`.slice(0, 500) }
  }
  if (verdict.allow) return await next()
  if (verdict.code === 'UNCOVERED') {
    console.error(`[${PLUGIN_NAME}] 零覆盖未审（check rc=2 但 findings 无 fail 命中）：降级放行`)
    return await next()
  }
  const detail = `code=${verdict.code}${verdict.reason ? ` reason=${verdict.reason}` : ''}`
  console.error(`[${PLUGIN_NAME}] 判定源不可用，已拒绝执行（fail-closed）：${detail}。请确认仓内 dist/cli.js 可运行后重试`)
  return { kind: 'deny', reason: `sofagent seal 判定源不可用，已拒绝执行（fail-closed）：${detail}；请确认仓内 dist/cli.js 可运行后重试`.slice(0, 500) }
}

// 工具执行后验真：只读 trail --verify 验链（rc=0 已验 / 其余记未审）；不持密钥、不调签名 API、不签发事件落链命令。
async function postExecute(exec, next) {
  let verdict
  try {
    verdict = await runCli('verify')
  } catch (e) {
    verdict = { allow: false, code: 'DOWNSTREAM_ERROR', reason: String((e && e.message) || e) }
  }
  if (!verdict.allow) {
    console.error(`[${PLUGIN_NAME}] 执行后验链不可用（${verdict.code}）：${verdict.reason || ''}（未审，放行）`)
  }
  return typeof next === 'function' ? await next() : undefined
}

export const pluginMeta = {
  id: PLUGIN_NAME,
  version: '1.0.0',
  description: 'seal 审计面双向转发（seam: tools/pre-execute + tools/post-execute）',
  seam: 'tools/pre-execute + tools/post-execute',
}

export default {
  name: PLUGIN_NAME,
  apply(ctx) {
    const disposers = []
    if (ctx && typeof ctx.on === 'function') {
      disposers.push(ctx.on('tools/pre-execute', preExecute))
      disposers.push(ctx.on('tools/post-execute', postExecute))
    }
    const api = {
      async verify() { return runCli('verify') },
    }
    if (ctx && typeof ctx.provide === 'function') ctx.provide('sofagent.seal', api)
    else if (ctx) ctx.sofagent = { ...(ctx.sofagent || {}), seal: api }
    return () => disposers.forEach((d) => typeof d === 'function' && d())
  },
}
