import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { AlertTriangle, Copy, FileText, RefreshCw, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { BatchPanel } from '@/components/batch-panel'

interface ReportSummary {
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
interface ReportDetail extends ReportSummary { raw: string; parsed: unknown }
interface ScanResult {
  root: string
  library: string
  scannedAt: string
  reports: ReportSummary[]
  errors: { file: string; message: string }[]
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatTime(iso: string) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
}

function verdictVariant(v?: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (!v) return 'outline'
  if (/fail|fake|降级|掺假|risk|high|d|f\b/i.test(v)) return 'destructive'
  if (/pass|genuine|真实|一致|low|a\b/i.test(v)) return 'default'
  return 'secondary'
}

export default function ReportsRoute() {
  const navigate = useNavigate()
  const [data, setData] = useState<ScanResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [project, setProject] = useState('')
  const [selected, setSelected] = useState<ReportSummary | null>(null)
  const [detail, setDetail] = useState<ReportDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/reports')
      if (!res.ok) throw new Error(`扫描失败 (${res.status})`)
      setData(await res.json())
    } catch (e) {
      toast.error((e as Error).message)
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { void load() }, [load])

  const projects = useMemo(() => [...new Set(data?.reports.map(r => r.project) ?? [])].sort(), [data])
  const reports = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (data?.reports ?? []).filter(r =>
      (!project || r.project === project) &&
      (!q || `${r.title} ${r.file} ${r.model ?? ''} ${r.endpoint ?? ''} ${r.summary}`.toLowerCase().includes(q)),
    ).sort((a, b) => b.mtime.localeCompare(a.mtime))
  }, [data, project, query])

  async function openReport(report: ReportSummary) {
    setSelected(report)
    setDetail(null)
    setDetailLoading(true)
    try {
      const res = await fetch(`/api/reports/detail?id=${encodeURIComponent(report.id)}`)
      if (!res.ok) throw new Error(`读取失败 (${res.status})`)
      setDetail(await res.json())
    } catch (e) {
      toast.error((e as Error).message)
    } finally { setDetailLoading(false) }
  }

  async function copyRaw() {
    if (!detail?.raw) return
    try { await navigator.clipboard.writeText(detail.raw); toast.success('已复制报告原文') }
    catch { toast.error('复制失败') }
  }

  return (
    <div className="fp-page-wide">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="text-h1">检测报告中心</h1>
          <p className="text-body text-muted-foreground mt-1">自动汇总 D:\检测站 下所有项目产出的检测报告，按时间倒序。</p>
        </div>
        <div className="flex items-center gap-2">
          <BatchPanel onFinished={() => void load()} />
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw data-icon="inline-start" className={loading ? 'animate-spin' : ''} />
            重新扫描
          </Button>
          <Button onClick={() => navigate('/?mode=api')}>
            <Zap data-icon="inline-start" />
            发起自动检测
          </Button>
        </div>
      </div>

      {data && (
        <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
          <Badge variant="secondary">报告 {data.reports.length}</Badge>
          <Badge variant="outline">项目 {projects.length}</Badge>
          <span>扫描于 {formatTime(data.scannedAt)}</span>
          <span className="break-all">库目录 {data.library}</span>
          {data.errors.length > 0 && (
            <span className="inline-flex items-center gap-1 text-destructive">
              <AlertTriangle className="size-3.5" /> {data.errors.length} 处读取异常
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索模型、端点、结论…" aria-label="搜索报告" className="h-9 w-72 max-w-full" />
        <select value={project} onChange={e => setProject(e.target.value)} aria-label="按项目筛选" className="h-9 rounded-md border border-border bg-background px-3 text-body">
          <option value="">全部项目</option>
          {projects.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
        {(query || project) && <Button variant="ghost" size="sm" onClick={() => { setQuery(''); setProject('') }}>清除筛选</Button>}
        <span className="ms-auto text-meta text-muted-foreground">显示 {reports.length} 份</span>
      </div>

      {loading && !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map(i => <Skeleton key={i} className="h-48 rounded-xl" />)}
        </div>
      ) : reports.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia><FileText className="size-6" /></EmptyMedia>
            <EmptyTitle>没有找到报告</EmptyTitle>
            <EmptyDescription>点「发起自动检测」填 Key 直连检测，结果存进来；或把各项目生成的报告放进 D:\检测站\报告库\对应项目目录，再点「重新扫描」。</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={() => void load()}>重新扫描</Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {reports.map(r => (
            <button key={r.id} type="button" onClick={() => void openReport(r)}
              className="flex min-h-48 flex-col gap-3 rounded-xl border border-border bg-card p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">{r.project}</Badge>
                <span className="text-meta text-muted-foreground">/{r.category}</span>
                {r.sample && <Badge variant="secondary">示例</Badge>}
                {r.verdict && <Badge variant={verdictVariant(r.verdict)}>{r.verdict}</Badge>}
                {r.score !== undefined && <Badge variant="outline">{r.score} 分</Badge>}
              </div>
              <h2 className="text-body font-semibold leading-snug line-clamp-2">{r.title}</h2>
              <p className="text-meta text-muted-foreground line-clamp-3">{r.summary || r.filename}</p>
              <div className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-meta text-muted-foreground">
                {r.model && <span>模型 {r.model}</span>}
                <span>{r.format.toUpperCase()} · {formatSize(r.size)}</span>
                <span>{formatTime(r.mtime)}</span>
              </div>
            </button>
          ))}
        </div>
      )}

      <Dialog open={!!selected} onOpenChange={open => { if (!open) { setSelected(null); setDetail(null) } }}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-hidden">
          <DialogHeader>
            <DialogTitle className="break-words">{detail?.title ?? selected?.title ?? '报告详情'}</DialogTitle>
            <DialogDescription className="break-all">{selected?.file}</DialogDescription>
          </DialogHeader>
          {detailLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : detail && (
            <div className="flex min-h-0 flex-col gap-3">
              <div className="flex flex-wrap gap-2">
                {detail.model && <Badge variant="outline">模型 {detail.model}</Badge>}
                {detail.endpoint && <Badge variant="outline">端点 {detail.endpoint}</Badge>}
                {detail.verdict && <Badge variant={verdictVariant(detail.verdict)}>结论 {detail.verdict}</Badge>}
                {detail.score !== undefined && <Badge>评分 {detail.score}</Badge>}
                <Badge variant="secondary">{formatTime(detail.mtime)}</Badge>
              </div>
              <div className="flex justify-end">
                <Button variant="ghost" size="sm" onClick={() => void copyRaw()}><Copy data-icon="inline-start" />复制原文</Button>
              </div>
              <pre className="min-h-0 flex-1 overflow-auto rounded-lg bg-muted/60 p-4 text-meta whitespace-pre-wrap break-words">{detail.raw}</pre>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
