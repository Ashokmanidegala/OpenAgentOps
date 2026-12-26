import { useEffect, useState } from 'react'
import { approveRun, bundleFileName, bundleUrl, fetchStatus, startRun } from './api'

type UiStatus = 'idle' | 'running' | 'awaiting approval' | 'done' | 'failed' | 'error'

const READY_LOG =
  'Ready. Runs execute through the repo→production workflow with policy checks and a human approval gate.'

export default function App() {
  const [source, setSource] = useState('')
  const [openPr, setOpenPr] = useState(false)
  const [deployAws, setDeployAws] = useState(false)
  const [status, setStatus] = useState<UiStatus>('idle')
  const [logText, setLogText] = useState(READY_LOG)
  const [result, setResult] = useState<unknown>(null)
  const [runId, setRunId] = useState<string | null>(null)
  const [polling, setPolling] = useState(false)
  const [busy, setBusy] = useState(false)

  const awaitingApproval = status === 'awaiting approval'
  const bundleName = status === 'done' ? bundleFileName(result) : null

  // Poll run status every 3s while a run is active (same cadence as legacy UI).
  useEffect(() => {
    if (!runId || !polling) return
    let cancelled = false
    const tick = async () => {
      try {
        const data = await fetchStatus(runId)
        if (cancelled) return
        if (data.state === 'suspended') {
          setStatus('awaiting approval')
          setLogText(`Approval required:\n${JSON.stringify(data.suspendPayload, null, 2)}`)
          setPolling(false)
          setBusy(false)
        } else if (data.state === 'done') {
          setResult(data.result ?? null)
          setStatus('done')
          setLogText('Run complete. Result delivered below.')
          setPolling(false)
          setBusy(false)
        } else if (data.state === 'failed') {
          setStatus('failed')
          setLogText(`Workflow failed: ${data.error ?? 'unknown error'}`)
          setPolling(false)
          setBusy(false)
        } else {
          setStatus('running')
        }
      } catch (error) {
        if (cancelled) return
        setStatus('error')
        setLogText(`Error: ${error instanceof Error ? error.message : String(error)}`)
        setPolling(false)
        setBusy(false)
      }
    }
    void tick()
    const timer = setInterval(tick, 3000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [runId, polling])

  async function handleStart() {
    const trimmed = source.trim()
    if (!trimmed) {
      setLogText('Please enter a repo URL or folder path.')
      return
    }
    setBusy(true)
    setResult(null)
    setStatus('running')
    setLogText(
      `Starting workflow for: ${trimmed}\nIntake → analyze → plan → policy…`,
    )
    try {
      const started = await startRun({ source: trimmed, openPr, deployAws })
      setRunId(started.runId)
      setPolling(true)
    } catch (error) {
      setStatus('error')
      setLogText(`Error: ${error instanceof Error ? error.message : String(error)}`)
      setBusy(false)
    }
  }

  async function handleDecision(approved: boolean) {
    if (!runId) return
    setBusy(true)
    setStatus(approved ? 'running' : 'running')
    setLogText(
      approved
        ? 'Approved. Transform → build → smoke → harden → bundle… (Docker builds can take a few minutes; status polls every 3s)'
        : 'Rejecting…',
    )
    try {
      await approveRun(runId, approved)
      setPolling(true)
    } catch (error) {
      setStatus('error')
      setLogText(`Error: ${error instanceof Error ? error.message : String(error)}`)
      setBusy(false)
    }
  }

  return (
    <main className="page">
      <header className="hero">
        <h1>OpenAgentOps</h1>
        <p className="sub">
          Paste a GitHub repo URL (or a local folder path) — agents analyze it, generate
          production files, build + scan the image, and deliver a production bundle.
        </p>
      </header>

      <section className="card" aria-label="Start a productionize run">
        <label className="field-label" htmlFor="source">
          GitHub repository URL or local folder path
        </label>
        <input
          id="source"
          type="text"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !busy) void handleStart()
          }}
          placeholder="https://github.com/user/repo  or  C:\path\to\project"
          autoComplete="off"
          spellCheck={false}
        />
        <div className="row">
          <label className="check">
            <input
              type="checkbox"
              checked={openPr}
              onChange={(e) => setOpenPr(e.target.checked)}
            />{' '}
            Open GitHub PR
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={deployAws}
              onChange={(e) => setDeployAws(e.target.checked)}
            />{' '}
            Deploy to AWS EC2
          </label>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void handleStart()}
          >
            {busy ? 'Working…' : 'Start productionize'}
          </button>
        </div>
        <p className="hint">
          Pipeline: intake → analyze → plan → policy → <strong>your approval</strong> →
          transform → build → smoke test → harden (CVE/secrets) → bundle → PR/deploy
        </p>
      </section>

      <section className="card" aria-label="Run status">
        <div className="row status-row">
          <span className={`badge badge-${status.replaceAll(' ', '-')}`} aria-live="polite">
            {status}
          </span>
          {awaitingApproval && (
            <span className="approve-actions">
              <button
                type="button"
                className="btn ok"
                disabled={busy}
                onClick={() => void handleDecision(true)}
              >
                Approve
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={busy}
                onClick={() => void handleDecision(false)}
              >
                Reject
              </button>
            </span>
          )}
          {bundleName && (
            <a className="download" href={bundleUrl(bundleName)} download>
              Download production bundle (.tar.gz)
            </a>
          )}
        </div>
        <pre className="log" aria-live="polite">
          {logText}
        </pre>
        {status === 'done' && result != null && (
          <details className="result-details" open>
            <summary>Workflow result</summary>
            <pre className="log result">{JSON.stringify(result, null, 2)}</pre>
          </details>
        )}
      </section>
    </main>
  )
}
