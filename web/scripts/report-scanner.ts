/**
 * Local report scanner for the detection station.
 * Walks D:\检测站 (resolved relative to this file), finds report files produced by
 * the 13 tools, and normalizes them into a single shape for the 报告中心 UI.
 * No third-party dependencies - Node builtins only.
 */
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const STATION_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const LIBRARY_DIR = join(STATION_ROOT, '报告库')

const SKIP_DIRS = new Set([
  'node_modules', '_env', '_tools', '.git', '.bun', 'dist', 'build', '.cache',
  'web', 'docs', 'data', 'holdout', 'sdk', 'cli', 'shared', 'worker', 'api', 'assets',
  '__pycache__', '.venv', 'venv', 'site-packages', 'coverage', '.next',
])
const REPORT_EXT = new Set(['.json', '.jsonl', '.md', '.markdown', '.txt', '.html', '.htm'])
// 只认明确的检测报告命名，排除 README / TECHNICAL_REPORT 这类项目文档。
const REPORT_HINT = /(^|[-_.])(report|检测报告|检测结果|结论)([-_.]|$)/i
const REPORT_DIR = /(^|\/)(reports?|meow_runs|results?|报告库)(\/|$)/i
const DOC_NOISE = /technical|readme|changelog|contributing|license|notice|seed|fixture.example/i
const MAX_DEPTH = 7
const MAX_FILE = 4 * 1024 * 1024

export interface ReportSummary {
  id: string
  project: string
  category: string
  file: string
  filename: string
  format: string
  size: number
  mtime: string
  title: string
  model?: string
  endpoint?: string
  verdict?: string
  score?: number
  summary: string
  sample: boolean
}

export interface ReportDetail extends ReportSummary {
  raw: string
  parsed: unknown
}

interface ScanError { file: string; message: string }

function toPosix(p: string) { return p.split(sep).join('/') }

function encodeId(rel: string) { return Buffer.from(rel, 'utf8').toString('base64url') }

function decodeId(id: string) {
  try {
    const rel = Buffer.from(id, 'base64url').toString('utf8')
    if (!rel || rel.includes('..') || rel.includes('\0')) return null
    if (!REPORT_EXT.has(extname(rel).toLowerCase())) return null
    return rel
  } catch { return null }
}

async function walk(dir: string, root: string, depth: number, out: string[], errors: ScanError[]) {
  if (depth > MAX_DEPTH) return
  let entries: Dirent[]
  try { entries = await readdir(dir, { withFileTypes: true }) }
  catch (e) { errors.push({ file: toPosix(relative(root, dir)), message: (e as Error).message }); return }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
      await walk(full, root, depth + 1, out, errors)
      continue
    }
    if (!entry.isFile()) continue
    const ext = extname(entry.name).toLowerCase()
    if (!REPORT_EXT.has(ext)) continue
    const rel = toPosix(relative(root, full))
    const inLibrary = rel.startsWith('报告库/')
    if (DOC_NOISE.test(rel)) continue
    const looksLikeReport = REPORT_HINT.test(entry.name) || REPORT_DIR.test(rel) || inLibrary
    if (!looksLikeReport) continue
    try {
      const info = await stat(full)
      if (info.size > MAX_FILE) continue
      out.push(rel)
    } catch { /* file disappeared mid-scan */ }
  }
}

function pick(data: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number') return String(value)
  }
  return undefined
}

function htmlToText(html: string) {
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ').trim()
}

function firstLine(text: string) {
  const heading = text.match(/^#\s+(.+)$/m)
  if (heading) return heading[1].trim()
  const line = text.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#') && !l.startsWith('---') && !l.startsWith('|'))
  return (line ?? '未命名报告').slice(0, 120)
}

function summarize(text: string, limit = 320) {
  const clean = text.replace(/^#+\s*.*$/gm, ' ').replace(/^\|.*$/gm, ' ').replace(/\s+/g, ' ').trim()
  return clean.slice(0, limit) + (clean.length > limit ? '…' : '')
}

function parseReport(rel: string, raw: string): ReportSummary {
  const ext = extname(rel).toLowerCase()
  let data: Record<string, unknown> = {}
  let text = raw
  if (ext === '.json' || ext === '.jsonl') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>
      text = JSON.stringify(parsed, null, 2)
    } catch { /* keep raw text */ }
  } else if (ext === '.html' || ext === '.htm') {
    text = htmlToText(raw)
  }
  const parts = rel.split('/')
  const inLibrary = parts[0] === '报告库'
  const category = inLibrary ? (parts[1] ?? '手动归档') : (parts.length > 1 ? parts[0] : '未分类')
  const project = inLibrary ? (parts[2] ?? '手动归档') : (parts.length > 2 ? parts[1] : parts[0])
  const verdict = pick(data, ['verdict', 'grade', 'risk', 'rating', 'conclusion', 'result', 'status', 'label', 'authenticity_grade'])
  const scoreValue = pick(data, ['score', 'total_score', 'authenticity_score', 'grade_score'])
  const score = scoreValue !== undefined && Number.isFinite(Number(scoreValue)) ? Number(scoreValue) : undefined
  return {
    id: encodeId(rel),
    project,
    category,
    file: rel,
    filename: basename(rel),
    format: ext.slice(1),
    size: Buffer.byteLength(raw, 'utf8'),
    mtime: '',
    title: pick(data, ['title', 'name', 'model_name']) ?? (ext === '.jsonl' ? basename(rel) : firstLine(text)),
    model: pick(data, ['model', 'claimed_model', 'requested_model', 'model_id', 'claimedModel', 'target_model']),
    endpoint: pick(data, ['base_url', 'baseUrl', 'url', 'endpoint', 'api_url', 'provider']),
    verdict,
    score,
    summary: summarize(text),
    sample: rel.startsWith('报告库/') || /示例|sample|example|fixture/i.test(rel),
  }
}

export interface ScanResult {
  root: string
  library: string
  scannedAt: string
  reports: ReportSummary[]
  errors: ScanError[]
}

export async function scanReports(): Promise<ScanResult> {
  const files: string[] = []
  const errors: ScanError[] = []
  await walk(STATION_ROOT, STATION_ROOT, 0, files, errors)
  files.sort()
  const reports: ReportSummary[] = []
  for (const rel of files) {
    try {
      const full = join(STATION_ROOT, rel)
      const raw = await readFile(full, 'utf8')
      const summary = parseReport(rel, raw)
      const info = await stat(full)
      summary.mtime = info.mtime.toISOString()
      reports.push(summary)
    } catch (e) { errors.push({ file: rel, message: (e as Error).message }) }
  }
  return { root: STATION_ROOT, library: LIBRARY_DIR, scannedAt: new Date().toISOString(), reports, errors }
}

export async function readReport(id: string): Promise<ReportDetail | null> {
  const rel = decodeId(id)
  if (!rel) return null
  const full = join(STATION_ROOT, rel)
  try {
    const raw = await readFile(full, 'utf8')
    const summary = parseReport(rel, raw)
    const info = await stat(full)
    summary.mtime = info.mtime.toISOString()
    let parsed: unknown = null
    try { parsed = JSON.parse(raw) } catch { /* markdown / text */ }
    return { ...summary, raw: raw.slice(0, MAX_FILE), parsed }
  } catch { return null }
}

export function reportHash(rel: string) { return createHash('sha1').update(rel).digest('hex').slice(0, 8) }
