/**
 * 一键全检编排器 — 本地串行调用 13 个检测项目，归一化结果写入 D:\检测站\报告库。
 * 所有 Key 只通过参数或子进程环境变量传递，绝不写入报告文件。
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { STATION_ROOT } from './report-scanner.ts'

const PY = join(STATION_ROOT, '_env', 'Scripts', 'python.exe')
const BUN = join(STATION_ROOT, '_tools', 'bun', 'bun.exe')
const GO_BIN = join(STATION_ROOT, '_tools', 'go', 'bin')
const NODE = process.execPath
const PROJECTS = {
  dubias: join(STATION_ROOT, '01-fingerprint', 'dubias'),
  ModelTrace: join(STATION_ROOT, '01-fingerprint', 'ModelTrace'),
  meow: join(STATION_ROOT, '01-fingerprint', 'meow'),
  'LLMprobe-engine': join(STATION_ROOT, '02-hybrid', 'LLMprobe-engine'),
  ccfingerprint: join(STATION_ROOT, '02-hybrid', 'ccfingerprint'),
  veridrop: join(STATION_ROOT, '03-protocol', 'veridrop'),
  'casbin-gateway': join(STATION_ROOT, '03-protocol', 'casbin-gateway'),
  'api-relay-audit': join(STATION_ROOT, '04-audit', 'api-relay-audit'),
  julius: join(STATION_ROOT, '04-audit', 'julius'),
  stealthprint: join(STATION_ROOT, '05-others', 'stealthprint'),
  relaycheck: join(STATION_ROOT, '05-others', 'relaycheck'),
  'model-provenance-kit': join(STATION_ROOT, '05-others', 'model-provenance-kit'),
  'llm-relay-assessment': join(STATION_ROOT, '05-others', 'llm-relay-assessment'),
} as const

export type ProjectId = keyof typeof PROJECTS

export interface BatchConfig {
  baseUrl: string
  apiKey: string
  model: string
  claimedModel?: string
  protocol?: 'auto' | 'openai' | 'anthropic'
  mode?: 'quick' | 'standard' | 'full'
  projects: ProjectId[]
}

export interface JobResult {
  project: ProjectId
  category: string
  status: 'pending' | 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled'
  startedAt?: string
  finishedAt?: string
  durationMs?: number
  verdict?: string
  summary?: string
  reportFile?: string
  error?: string
  exitCode?: number
}

export interface BatchState {
  id: string
  status: 'idle' | 'running' | 'done' | 'cancelled'
  config: Omit<BatchConfig, 'apiKey'> & { keyFingerprint: string }
  jobs: JobResult[]
  startedAt: string
  finishedAt?: string
}

const state: BatchState = {
  id: '', status: 'idle',
  config: { baseUrl: '', model: '', keyFingerprint: '', projects: [] },
  jobs: [], startedAt: '',
}
let controller: AbortController | null = null

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

function keyFingerprint(key: string): string {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return `sk-…${h.toString(16).slice(-4)}`
}

/** Run a command; resolve even on non-zero exit so each tool decides its own verdict. */
function runCmd(
  cmd: string, args: string[], cwd: string,
  env: Record<string, string> = {}, timeoutMs = 900_000,
  signal?: AbortSignal,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const child = spawn(cmd, args, {
      cwd, env: { ...process.env, ...env },
      windowsHide: true, shell: false,
    })
    let stdout = '', stderr = '', done = false
    const finish = (code: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code, stdout, stderr })
    }
    const onAbort = () => { child.kill('SIGKILL'); finish(130) }
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(124) }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) { onAbort(); return }
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString('utf8').slice(0, 64_000) })
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString('utf8').slice(0, 64_000) })
    child.on('error', (e) => { stderr += String(e); finish(127) })
    child.on('close', (code) => finish(code ?? 1))
  })
}

/** Find first JSON blob in stdout (tools often print progress before JSON). */
function parseJsonLoose(text: string): unknown | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  try { return JSON.parse(trimmed) } catch { /* continue */ }
  const start = trimmed.search(/[{[]/)
  if (start < 0) return null
  // Try progressively shorter prefixes ending at a closing bracket.
  for (let end = trimmed.length; end > start; end--) {
    const ch = trimmed[end - 1]
    if (ch !== '}' && ch !== ']') continue
    try { return JSON.parse(trimmed.slice(start, end)) } catch { /* continue */ }
  }
  return null
}

function verdictOf(text: string): string | undefined {
  const m = text.match(/\b(verdict|conclusion|result|判定|结论|评级)\b[\s:：=]*([^\n\r,，;；]{1,60})/i)
  return m?.[2]?.trim()
}

interface AdapterCtx {
  config: BatchConfig
  cwd: string
  out: string
  signal?: AbortSignal
  extraEnv: Record<string, string>
}

type Adapter = (ctx: AdapterCtx) => Promise<{ report: unknown; verdict?: string; summary?: string }>

/** Put the key in an env var and pass its NAME to tools that refuse --key on argv. */
function envKey(ctx: AdapterCtx, name: string): Record<string, string> {
  return { ...ctx.extraEnv, [name]: ctx.config.apiKey }
}

const adapters: Record<ProjectId, Adapter> = {
  async dubias({ config, cwd, out, signal }) {
    const r = await runCmd(BUN, [
      join(cwd, 'cli', 'fpd.ts'), '-b', config.baseUrl, '-k', config.apiKey,
      '-m', config.claimedModel || config.model, '--json', '--output', out,
      ...(config.mode === 'quick' ? ['--count', '1'] : []),
    ], cwd, {}, 900_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    return { report, verdict: verdictOf(r.stdout), summary: `exit=${r.code}`, }
  },

  async ModelTrace({ config, cwd, out, signal }) {
    // ModelTrace is a Flask app; boot it on an ephemeral port, drive /api/test/auto.
    const port = 18760 + Math.floor(Math.random() * 200)
    // start.py hardcodes port 7860 and opens a browser; drive Flask directly instead.
    const boot = `import webbrowser; webbrowser.open=lambda *a,**k: True\n` +
      `from app import app\napp.run(host="127.0.0.1", port=${port}, debug=False, threaded=True)\n`
    const srv = spawn(PY, ['-c', boot], { cwd, windowsHide: true })
    const kill = () => srv.kill('SIGKILL')
    signal?.addEventListener('abort', kill, { once: true })
    try {
      for (let i = 0; i < 60; i++) {
        if (signal?.aborted) throw new Error('cancelled')
        try {
          const ping = await fetch(`http://127.0.0.1:${port}/api/challenges`, { signal: AbortSignal.timeout(1000) })
          if (ping.ok) break
        } catch { /* not ready */ }
        await sleep(1000)
      }
      const res = await fetch(`http://127.0.0.1:${port}/api/test/auto`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_url: config.baseUrl, api_key: config.apiKey, api_model: config.model }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(600_000)]) : AbortSignal.timeout(600_000),
      })
      if (!res.ok) throw new Error(`ModelTrace HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
      const report = await res.json()
      await writeFile(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
      return { report, verdict: verdictOf(JSON.stringify(report)) }
    } finally { kill() }
  },

  async meow({ config, cwd, out, signal }) {
    // meow is a local server with a bootstrap token; start it and drive the detection API.
    const port = 18700 + Math.floor(Math.random() * 50)
    const dataRoot = join(STATION_ROOT, '_env', 'meow-batch', `run-${Date.now()}`)
    const srv = spawn(PY, ['-m', 'gpt56_vnext', '--port', String(port), '--data-root', dataRoot],
      { cwd, windowsHide: true })
    const kill = () => srv.kill('SIGKILL')
    signal?.addEventListener('abort', kill, { once: true })
    try {
      let token = ''
      for (let i = 0; i < 40; i++) {
        if (signal?.aborted) throw new Error('cancelled')
        try {
          const b = await fetch(`http://127.0.0.1:${port}/api/bootstrap`, { signal: AbortSignal.timeout(1000) })
          if (b.ok) { token = ((await b.json()) as { token: string }).token; break }
        } catch { /* not ready */ }
        await sleep(1000)
      }
      if (!token) throw new Error('meow 服务启动超时')
      const meowHeaders = { Host: `127.0.0.1:${port}`, 'X-Meow-Token': token }
      const snap = await (await fetch(`http://127.0.0.1:${port}/api/snapshot`, {
        headers: meowHeaders,
      })).json() as { packages?: Array<{ id: string; version: string; tiers?: Record<string, unknown> }> }
      const pkg = snap.packages?.find(p => Object.keys(p.tiers ?? {}).length > 0)
      if (!pkg) throw new Error('meow 无可用基准包')
      const tiers = Object.keys(pkg.tiers ?? {})
      const tier = config.mode === 'quick' ? 'low' : (tiers.includes('medium') ? 'medium' : (tiers[0] ?? 'low'))
      const start = await fetch(`http://127.0.0.1:${port}/api/run/start`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...meowHeaders },
        body: JSON.stringify({
          package_id: pkg.id, package_version: pkg.version, tier,
          base_url: config.baseUrl, key: config.apiKey,
          claimed_model: config.claimedModel || config.model, request_model: config.model,
          runtime: { workers: 2 },
        }),
        signal,
      })
      if (!start.ok) throw new Error(`meow run/start HTTP ${start.status}: ${(await start.text()).slice(0, 300)}`)
      const { session_id } = await start.json() as { session_id: string }
      let report: unknown = null
      for (let i = 0; i < 600; i++) {
        if (signal?.aborted) throw new Error('cancelled')
        const r = await fetch(`http://127.0.0.1:${port}/api/report/${encodeURIComponent(session_id)}`, {
          headers: meowHeaders, signal: AbortSignal.timeout(5000),
        })
        if (r.ok) {
          report = await r.json()
          const status = (report as { operational_status?: string }).operational_status
          if (status && !['prepared', 'running', 'stopping'].includes(status)) break
        }
        await sleep(2000)
      }
      if (!report) throw new Error('meow 检测超时')
      await writeFile(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
      return { report, verdict: verdictOf(JSON.stringify(report)) }
    } finally { kill() }
  },

  async 'LLMprobe-engine'({ config, cwd, out, signal }) {
    const r = await runCmd(NODE, [join(cwd, 'dist', 'cli.js'), 'run',
      '--base-url', config.baseUrl, '--api-key', config.apiKey, '--model', config.model,
      '--claimed-model', config.claimedModel || config.model, '--output', out, '--quiet',
    ], cwd, {}, 1_200_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    return { report, verdict: verdictOf(r.stdout) }
  },

  async ccfingerprint({ config, cwd, out, signal, extraEnv }) {
    const r = await runCmd(NODE, [join(cwd, 'bin', 'ccfp.js'), 'probe',
      '--base-url', config.baseUrl, '--model', config.model, '--api-key-env', 'CCFP_API_KEY',
      '--api', config.protocol === 'anthropic' ? 'anthropic' : 'openai',
      ...(config.mode === 'quick' ? ['--quick'] : []),
      '--report', out, '--json',
    ], cwd, envKey({ config, cwd, out, signal, extraEnv }, 'CCFP_API_KEY'), 900_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    return { report, verdict: verdictOf(r.stdout) }
  },

  async veridrop({ config, cwd, out, signal }) {
    const r = await runCmd(PY, ['-m', 'relay_detector.cli', 'detect',
      '--base-url', config.baseUrl, '--api-key', config.apiKey, '--model', config.model,
      '--protocol', config.protocol === 'openai' ? 'openai' : config.protocol === 'anthropic' ? 'anthropic' : 'openai',
      '--mode', config.mode ?? 'standard', '--output', out,
    ], cwd, {}, 1_200_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    return { report, verdict: verdictOf(r.stdout) }
  },

  async 'casbin-gateway'({ config, cwd, out, signal }) {
    const r = await runCmd(join(cwd, 'gateway-probe.exe'), [config.baseUrl,
      '-key', config.apiKey, '-model', config.model,
      '-protocol', config.protocol === 'anthropic' ? 'anthropic' : 'openai',
      '-json', '-no-card', '-lang', 'zh',
    ], cwd, {}, 600_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    await writeFile(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
    return { report, verdict: verdictOf(r.stdout) }
  },

  async 'api-relay-audit'({ config, cwd, out, signal }) {
    const r = await runCmd(PY, [join(cwd, 'audit.py'), '--url', config.baseUrl,
      '--key', config.apiKey, '--model', config.model,
      '--format', 'json', '--output', out,
      ...(config.mode === 'quick' ? ['--fast-context'] : []),
    ], cwd, {}, 1_200_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    return { report, verdict: verdictOf(r.stdout) }
  },

  async julius({ config, cwd, out, signal }) {
    // 适配： julius 不需要 key，但统一带上 Authorization 头对同一端点发探针。
    const r = await runCmd(join(cwd, 'julius.exe'), ['probe', config.baseUrl,
      '-H', `Authorization: Bearer ${config.apiKey}`, '-o', 'json', '--no-color', '-q',
    ], cwd, {}, 300_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    await writeFile(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
    return { report, summary: '基础设施指纹（非模型真伪判定）' }
  },

  async stealthprint({ config, cwd, out, signal }) {
    const r = await runCmd(PY, ['-m', 'stealthprint.cli', '--base-url', config.baseUrl,
      '--model', config.model, '--api-key', config.apiKey, '--json', 'profile',
    ], cwd, {}, 900_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    await writeFile(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
    return { report, verdict: verdictOf(r.stdout) }
  },

  async relaycheck({ config, cwd, out, signal, extraEnv }) {
    const r = await runCmd(NODE, [join(cwd, 'dist', 'cli.js'), config.baseUrl,
      '--model', config.model, '--json', out, '--quiet',
      ...(config.mode === 'quick' ? ['--samples', '8'] : []),
    ], cwd, envKey({ config, cwd, out, signal, extraEnv }, 'RELAY_KEY'), 900_000, signal)
    const report = parseJsonLoose(r.stdout) ?? { stdout: r.stdout.slice(-4000), exitCode: r.code }
    return { report, verdict: verdictOf(r.stdout) }
  },

  async 'model-provenance-kit'({ config, cwd, out, signal }) {
    // 适配： MPK 只分析本地权重，无法用 key 调用。
    // 这里用同一个 key 拉取 /v1/models 生成模型目录快照，供 provenance 比对参考。
    const headers = { Authorization: `Bearer ${config.apiKey}` }
    const base = config.baseUrl.replace(/\/+$/, '')
    const candidates = [`${base}/models`, `${base.replace(/\/v1$/, '')}/v1/models`]
    let catalog: unknown = null
    let httpStatus = 0
    for (const url of candidates) {
      try {
        const res = await fetch(url, { headers, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000) })
        httpStatus = res.status
        if (res.ok) { catalog = await res.json(); break }
      } catch (e) { if (signal?.aborted) throw e; /* try next */ }
    }
    const report = {
      adapter: 'api-catalog-probe',
      note: '原工具分析本地权重，不支持 API Key；本适配器用同一 Key 拉取模型目录，仅作溯源参考，不能判定掺假。',
      baseUrl: config.baseUrl, model: config.model, httpStatus, catalog,
    }
    await writeFile(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
    return { report, summary: `模型目录探测 HTTP ${httpStatus}（非掺假判定）` }
  },

  async 'llm-relay-assessment'({ config, cwd, out, signal }) {
    // 适配： 本仓库只有 PDF 报告，没有可执行检测。
    // 这里生成一份"本次批量检测"的汇总报告模板，等其它项目跑完后由 finalize 填充。
    const report = {
      adapter: 'batch-summary',
      note: '原仓库是研究/测评报告，无检测 CLI；本适配器在本轮全检结束后生成汇总报告。',
      baseUrl: config.baseUrl, model: config.model, createdAt: new Date().toISOString(),
    }
    await writeFile(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
    return { report, summary: '等待汇总' }
  },
}

const CATEGORY: Record<ProjectId, string> = Object.fromEntries(
  Object.keys(PROJECTS).map(id => [id, id === 'dubias' || id === 'ModelTrace' || id === 'meow' ? '01-fingerprint'
    : id === 'LLMprobe-engine' || id === 'ccfingerprint' ? '02-hybrid'
    : id === 'veridrop' || id === 'casbin-gateway' ? '03-protocol'
    : id === 'api-relay-audit' || id === 'julius' ? '04-audit' : '05-others']),
) as Record<ProjectId, string>

export function getState(): BatchState { return state }

export function cancelBatch(): boolean {
  if (state.status !== 'running') return false
  controller?.abort()
  return true
}

export async function startBatch(config: BatchConfig): Promise<BatchState> {
  if (state.status === 'running') throw new Error('已有批量检测在运行')
  const baseUrl = String(config.baseUrl ?? '').trim()
  const apiKey = String(config.apiKey ?? '').trim()
  const model = String(config.model ?? '').trim()
  if (!baseUrl || !apiKey || !model) throw new Error('Base URL / Key / 模型不能为空')
  const requested = Array.isArray(config.projects) ? config.projects : []
  const projects = [...new Set(requested)].filter((p): p is ProjectId => p in PROJECTS)
  if (!projects.length) throw new Error('至少勾选一个项目')

  controller = new AbortController()
  state.id = `batch-${Date.now()}`
  state.status = 'running'
  state.startedAt = new Date().toISOString()
  state.finishedAt = undefined
  state.config = {
    baseUrl, model, claimedModel: config.claimedModel, protocol: config.protocol,
    mode: config.mode, projects, keyFingerprint: keyFingerprint(apiKey),
  }
  state.jobs = projects.map(project => ({ project, category: CATEGORY[project], status: 'pending' }))

  void (async () => {
    const results: Array<{ project: ProjectId; report: unknown; verdict?: string }> = []
    for (const job of state.jobs) {
      if (controller?.signal.aborted) { job.status = 'cancelled'; continue }
      job.status = 'running'
      job.startedAt = new Date().toISOString()
      const t0 = Date.now()
      const outDir = join(STATION_ROOT, '报告库', job.category, job.project)
      await mkdir(outDir, { recursive: true })
      const filename = `检测报告-${stamp()}-${job.project}.json`
      const out = join(outDir, filename)
      try {
        const { report, verdict, summary } = await adapters[job.project]({
          config: { ...config, baseUrl, apiKey, model }, cwd: PROJECTS[job.project],
          out, signal: controller?.signal, extraEnv: {},
        })
        job.reportFile = `报告库/${job.category}/${job.project}/${filename}`
        job.verdict = verdict
        job.summary = summary
        job.status = 'ok'
        results.push({ project: job.project, report, verdict })
      } catch (e) {
        job.status = controller?.signal.aborted ? 'cancelled' : 'failed'
        job.error = (e as Error).message.slice(0, 500)
      } finally {
        job.finishedAt = new Date().toISOString()
        job.durationMs = Date.now() - t0
      }
    }
    // 汇总报告：等其它项目跑完再写，避免空模板。
    const summaryJob = state.jobs.find(j => j.project === 'llm-relay-assessment')
    if (summaryJob && summaryJob.status === 'ok') {
      const overview = {
        adapter: 'batch-summary', id: state.id, scannedAt: new Date().toISOString(),
        baseUrl, model, key: keyFingerprint(apiKey),
        items: state.jobs.map(j => ({ project: j.project, status: j.status, verdict: j.verdict, summary: j.summary, reportFile: j.reportFile, error: j.error, durationMs: j.durationMs })),
        note: '本汇总由适配后端生成：原仓库只有 PDF 测评报告，无检测 CLI。结论见各项目单项报告。',
      }
      const dir = join(STATION_ROOT, '报告库', '05-others', 'llm-relay-assessment')
      await mkdir(dir, { recursive: true })
      const name = `检测报告-${stamp()}-汇总.json`
      await writeFile(join(dir, name), JSON.stringify(overview, null, 2) + '\n', 'utf8')
      summaryJob.reportFile = `报告库/05-others/llm-relay-assessment/${name}`
      summaryJob.summary = `汇总 ${results.length} 项检测结果`
    }
    state.status = controller?.signal.aborted ? 'cancelled' : 'done'
    state.finishedAt = new Date().toISOString()
    controller = null
  })().catch(e => {
    state.status = 'cancelled'
    state.finishedAt = new Date().toISOString()
    state.jobs.forEach(j => { if (j.status === 'running') { j.status = 'failed'; j.error = (e as Error).message } })
    controller = null
  })

  return state
}
