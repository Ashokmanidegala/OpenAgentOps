import { useEffect, useState } from 'react'
import {
  approveRun,
  bundleFileName,
  bundleUrl,
  dockerImageRef,
  fetchJenkinsfile,
  fetchStatus,
  startRun,
  type AuditEvent,
  type DeployTarget,
  type RunMeta,
} from './api'
import { PipelineStepper } from './components/PipelineStepper'

type UiStatus = 'idle' | 'running' | 'awaiting approval' | 'done' | 'failed' | 'error'

const DEPLOY_OPTIONS: Array<{ value: DeployTarget; label: string; note: string }> = [
  { value: 'ec2', label: 'EC2', note: 'SSH + Docker Compose' },
  { value: 'local-cloudflare', label: 'Local + Cloudflare', note: 'Tunnel to localhost:4111' },
  { value: 'both', label: 'Both', note: 'EC2 and Cloudflare' },
  { value: 'none', label: 'Bundle only', note: 'No deployment' },
]

export default function App() {
  const [source, setSource] = useState('')
  const [deployTarget, setDeployTarget] = useState<DeployTarget>('ec2')
  const [dockerHubUser, setDockerHubUser] = useState('')
  const [openPr, setOpenPr] = useState(false)

  const [status, setStatus] = useState<UiStatus>('idle')
  const [runId, setRunId] = useState<string | null>(null)
  const [meta, setMeta] = useState<RunMeta>({})
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [result, setResult] = useState<unknown>(null)
  const [logText, setLogText] = useState(
    'Ready. Give a GitHub URL or local folder; the 8 agents will plan, review, scan, package and deliver a Jenkins pipeline.',
  )
  const [jenkinsfile, setJenkinsfile] = useState<string | null>(null)
  const [polling, setPolling] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activeTab, setActiveTab] = useState<'log' | 'jenkins' | 'json'>('log')

  const bundleName = status === 'done' ? bundleFileName(result) : null
  const imageRef = dockerImageRef(meta.source || source, meta.dockerHubUser || dockerHubUser)

  useEffect(() => {
    if (!runId || !polling) return
    let cancelled = false
    const tick = async () => {
      try {
        const data = await fetchStatus(runId)
        if (cancelled) return
        if (data.meta) setMeta(data.meta)
        if (data.events) setEvents(data.events)
        if (data.state === 'suspended') {
          setStatus('awaiting approval')
          setLogText(`Approval required:\n${JSON.stringify(data.suspendPayload, null, 2)}`)
          setPolling(false)
          setBusy(false)
        } else if (data.state === 'done') {
          setResult(data.result ?? null)
          setStatus('done')
          setLogText('Run complete. Jenkinsfile, bundle and result are ready below.')
          setPolling(false)
          setBusy(false)
          const jf = await fetchJenkinsfile(runId)
          if (!cancelled) setJenkinsfile(jf)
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
      setLogText('Please enter a GitHub repository URL or a local folder path.')
      return
    }
    setBusy(true)
    setResult(null)
    setJenkinsfile(null)
    setEvents([])
    setMeta({ source: trimmed, deployTarget, dockerHubUser })
    setActiveTab('log')
    setStatus('running')
    setLogText(`Starting pipeline for: ${trimmed}\nSupervisor → Repository Analysis → …`)
    try {
      const started = await startRun({ source: trimmed, deployTarget, dockerHubUser, openPr })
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
    setStatus('running')
    setLogText(
      approved
        ? 'Approved. Transform → Jenkinsfile → Docker build → Trivy scan → bundle → deploy…'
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
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">OA</span>
          <div>
            <h1>OpenAgentOps</h1>
            <p>Repository → Jenkins CI/CD → Docker Hub → EC2 / Cloudflare</p>
          </div>
        </div>
        <span className={`pill pill-${status.replaceAll(' ', '-')}`} aria-live="polite">
          {status}
        </span>
      </header>

      <div className="grid">
        <section className="panel" aria-label="Pipeline configuration">
          <div className="panel-head">
            <h2>New pipeline run</h2>
            <span className="tag">8 agents</span>
          </div>

          <label className="field" htmlFor="source">
            GitHub repository URL or local folder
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
          </label>

          <fieldset className="field">
            <legend>Deploy target</legend>
            <div className="segmented" role="radiogroup" aria-label="Deploy target">
              {DEPLOY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={deployTarget === opt.value}
                  className={deployTarget === opt.value ? 'seg active' : 'seg'}
                  onClick={() => setDeployTarget(opt.value)}
                >
                  <span>{opt.label}</span>
                  <small>{opt.note}</small>
                </button>
              ))}
            </div>
          </fieldset>

          <label className="field" htmlFor="dockerHubUser">
            Docker Hub user / namespace
            <input
              id="dockerHubUser"
              type="text"
              value={dockerHubUser}
              onChange={(e) => setDockerHubUser(e.target.value)}
              placeholder="your-dockerhub-user"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <label className="check">
            <input type="checkbox" checked={openPr} onChange={(e) => setOpenPr(e.target.checked)} />
            Open a pull request with generated files
          </label>

          <button
            type="button"
            className="btn primary full"
            disabled={busy}
            onClick={() => void handleStart()}
          >
            {busy ? 'Running…' : 'Start pipeline'}
          </button>

          <div className="artifact-box">
            <div className="artifact-label">Target Docker image</div>
            <code className="artifact-value">{imageRef}</code>
            <div className="artifact-note">Generated Jenkinsfile pushes this image to Docker Hub.</div>
          </div>
        </section>

        <section className="panel" aria-label="Agent pipeline progress">
          <div className="panel-head">
            <h2>Agent pipeline</h2>
            {bundleName && (
              <a className="btn-link" href={bundleUrl(bundleName)} download>
                Download bundle ↓
              </a>
            )}
          </div>

          {status === 'awaiting approval' && (
            <div className="approval">
              <div>
                <strong>Human approval required</strong>
                <p>Review the plan before files are generated, built or deployed.</p>
              </div>
              <div className="approval-actions">
                <button type="button" className="btn ok" disabled={busy} onClick={() => void handleDecision(true)}>
                  Approve
                </button>
                <button type="button" className="btn danger" disabled={busy} onClick={() => void handleDecision(false)}>
                  Reject
                </button>
              </div>
            </div>
          )}

          <PipelineStepper events={events} runState={status} deployTarget={meta.deployTarget} />

          <div className="tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'log'}
              className={activeTab === 'log' ? 'tab active' : 'tab'}
              onClick={() => setActiveTab('log')}
            >
              Run log
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'jenkins'}
              className={activeTab === 'jenkins' ? 'tab active' : 'tab'}
              onClick={() => setActiveTab('jenkins')}
            >
              Jenkinsfile
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'json'}
              className={activeTab === 'json' ? 'tab active' : 'tab'}
              onClick={() => setActiveTab('json')}
            >
              Result JSON
            </button>
          </div>

          {activeTab === 'log' && <pre className="code" aria-live="polite">{logText}</pre>}
          {activeTab === 'jenkins' && (
            <pre className="code">
              {jenkinsfile ?? '// No Jenkinsfile yet — generated once a run passes the approval gate.'}
            </pre>
          )}
          {activeTab === 'json' && (
            <pre className="code">
              {result != null ? JSON.stringify(result, null, 2) : '// No result yet.'}
            </pre>
          )}
        </section>
      </div>
    </div>
  )
}
