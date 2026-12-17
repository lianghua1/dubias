import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Check, CircleStop, LoaderCircle, Play, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'

interface Job {
  project: string
  category: string
  status: 'pending' | 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled'
  verdict?: string
  summary?: string
  reportFile?: string
  error?: string
  durationMs?: number
}
interface BatchState {
  id: string
  status: 'idle' | 'running' | 'done' | 'cancelled'
  config: { baseUrl: string; model: string; keyFingerprint: string; mode?: string; projects: string[] }
  jobs: Job[]
  startedAt: string
  finishedAt?: string
}

const ALL_PROJECTS = [
  { id: 'dubias', group: '行为指纹', cost: '低' },
  { id: 'ModelTrace', group: '行为指纹', cost: '低' },
  { id: 'meow', group: '行为指纹', cost: '高' },
  { id: 'LLMprobe-engine', group: '混合探针', cost: '高' },
  { id: 'ccfingerprint', group: '混合探针', cost: '中' },
  { id: 'veridrop', group: '协议对账', cost: '中' },
  { id: 'casbin-gateway', group: '协议对账', cost: '低' },
  { id: 'api-relay-audit', group: '链路审计', cost: '中' },
  { id: 'julius', group: '链路审计·适配', cost: '低' },
  { id: 'stealthprint', group: '其它', cost: '中' },
  { id: 'relaycheck', group: '其它', cost: '中' },
  { id: 'model-provenance-kit', group: '其它·适配', cost: '低' },
  { id: 'llm-relay-assessment', group: '其它·适配', cost: '无' },
]
const DEFAULT_SELECTION = ['dubias', 'ModelTrace', 'veridrop', 'casbin-gateway', 'ccfingerprint', 'relaycheck']

function statusIcon(status: Job['status']) {
  if (status === 'running') return <LoaderCircle className="size-3.5 animate-spin text-primary" />
  if (status === 'ok') return <Check className="size-3.5 text-emerald-500" />
  if (status === 'failed') return <AlertTriangle className="size-3.5 text-destructive" />
  if (status === 'cancelled') return <CircleStop className="size-3.5 text-muted-foreground" />
  return <span className="size-3.5 rounded-full border border-muted-foreground/40" />
}

export function BatchPanel({ onFinished }: { onFinished?: () => void }) {
  const [open, setOpen] = useState(false)
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('')
  const [claimed, setClaimed] = useState('')
  const [protocol, setProtocol] = useState('auto')
  const [mode, setMode] = useState('standard')
  const [selected, setSelected] = useState<string[]>(DEFAULT_SELECTION)
  const [state, setState] = useState<BatchState | null>(null)
  const [starting, setStarting] = useState(false)

  const poll = useCallback(async () => {
    try {
      const res = await fetch('/api/batch/status')
      if (res.ok) setState(await res.json())
    } catch { /* ignore transient */ }
  }, [])

  useEffect(() => {
    if (!open) return
    void poll()
    const timer = setInterval(() => void poll(), 1500)
    return () => clearInterval(timer)
  }, [open, poll])

  const [prevStatus, setPrevStatus] = useState('')
  useEffect(() => {
    if ((state?.status === 'done' || state?.status === 'cancelled') && prevStatus !== state.status) {
      onFinished?.()
    }
    if (state?.status) setPrevStatus(state.status)
  }, [state?.status, prevStatus, onFinished])

  const running = state?.status === 'running'
  const done = state?.finishedAt ? new Date(state.finishedAt).toLocaleString('zh-CN') : ''

  function toggle(id: string) {
    setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  async function start() {
    setStarting(true)
    try {
      const res = await fetch('/api/batch/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl, apiKey, model, claimedModel: claimed || model, protocol, mode, projects: selected,
        }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `启动失败 (${res.status})`)
      setState(body)
      toast.success(`已启动 ${selected.length} 个项目的串行检测`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally { setStarting(false) }
  }

  async function cancel() {
    await fetch('/api/batch/cancel', { method: 'POST' })
    toast.message('已请求停止，当前项目会在本轮请求后终止')
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={
        <Button>
          <ShieldCheck data-icon="inline-start" />
          一键全检
        </Button>
      } />
      <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>一键全检</DialogTitle>
          <DialogDescription>
            填一组 Base URL / Key / 模型，串行调用所选项目。Key 只经本地进程传递，不写入报告。
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className="text-meta text-muted-foreground">Base URL</span>
            <Input value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://relay.example.com/v1" disabled={running} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-meta text-muted-foreground">API Key</span>
            <Input type="password" autoComplete="off" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="sk-..." disabled={running} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-meta text-muted-foreground">请求模型 ID</span>
            <Input value={model} onChange={e => setModel(e.target.value)} placeholder="claude-sonnet-4-5" disabled={running} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-meta text-muted-foreground">申报模型（可选）</span>
            <Input value={claimed} onChange={e => setClaimed(e.target.value)} placeholder="默认同请求模型" disabled={running} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-meta text-muted-foreground">协议</span>
              <select value={protocol} onChange={e => setProtocol(e.target.value)} disabled={running} className="h-9 rounded-md border border-border bg-background px-2 text-body">
                <option value="auto">自动</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-meta text-muted-foreground">强度</span>
              <select value={mode} onChange={e => setMode(e.target.value)} disabled={running} className="h-9 rounded-md border border-border bg-background px-2 text-body">
                <option value="quick">快速（省钱）</option><option value="standard">标准</option><option value="full">完整</option>
              </select>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-body font-semibold">选择项目（{selected.length}/{ALL_PROJECTS.length}）</span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" disabled={running} onClick={() => setSelected(ALL_PROJECTS.map(p => p.id))}>全选</Button>
            <Button variant="ghost" size="sm" disabled={running} onClick={() => setSelected([])}>清空</Button>
          </div>
        </div>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {ALL_PROJECTS.map(p => (
            <button type="button" key={p.id} disabled={running} onClick={() => toggle(p.id)}
              className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-meta transition-colors disabled:opacity-60 ${selected.includes(p.id) ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50'}`}>
              <span className={`flex size-3.5 items-center justify-center rounded-sm border ${selected.includes(p.id) ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/50'}`}>
                {selected.includes(p.id) && <Check className="size-3" />}
              </span>
              <span className="flex-1 truncate">{p.id}</span>
              <Badge variant="outline">{p.group}</Badge>
              <span className="text-muted-foreground">{p.cost}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {running ? (
            <Button variant="destructive" onClick={() => void cancel()}><CircleStop data-icon="inline-start" />停止</Button>
          ) : (
            <Button onClick={() => void start()} disabled={starting || !baseUrl || !apiKey || !model || selected.length === 0}>
              <Play data-icon="inline-start" />{starting ? '启动中…' : '开始全检'}
            </Button>
          )}
          {state && state.status !== 'idle' && (
            <Badge variant={state.status === 'done' ? 'default' : 'secondary'}>
              {state.status === 'running' ? '运行中' : state.status === 'done' ? '已完成' : '已停止'}
            </Badge>
          )}
          {done && <span className="text-meta text-muted-foreground">完成于 {done}</span>}
        </div>

        {state && state.jobs.length > 0 && (
          <div className="flex flex-col gap-1 rounded-lg border border-border bg-muted/30 p-3">
            {state.jobs.map(j => (
              <div key={j.project} className="flex items-start gap-2 py-1 text-meta">
                {statusIcon(j.status)}
                <span className="w-44 shrink-0 truncate font-medium">{j.project}</span>
                <span className="flex-1 text-muted-foreground">
                  {j.error ?? j.summary ?? j.verdict ?? (j.status === 'pending' ? '等待中' : '')}
                </span>
                {j.durationMs !== undefined && <span className="text-muted-foreground">{(j.durationMs / 1000).toFixed(1)}s</span>}
              </div>
            ))}
          </div>
        )}

        <p className="text-meta text-muted-foreground">
          适配说明：julius 用同一 Key 带 Authorization 头探基础设施；model-provenance-kit 改为拉模型目录；
          llm-relay-assessment 生成汇总报告。三者都不是模型掺假判定，报告里已标注。
        </p>
      </DialogContent>
    </Dialog>
  )
}
