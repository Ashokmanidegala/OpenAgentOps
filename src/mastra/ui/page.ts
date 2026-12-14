/** Single-page UI for the repo → production pipeline, served at /ui. */
export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>OpenAgentOps — Repo → Production</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #0b1220; color: #e6edf7; }
  main { max-width: 860px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 26px; margin: 0 0 6px; }
  .sub { color: #93a5bd; margin: 0 0 24px; }
  .card { background: #111c30; border: 1px solid #22314d; border-radius: 14px; padding: 20px; margin-bottom: 18px; }
  label { display: block; font-size: 13px; color: #93a5bd; margin-bottom: 6px; }
  input[type="text"] { width: 100%; padding: 11px 12px; border-radius: 9px; border: 1px solid #2b3d5c; background: #0d1626; color: #e6edf7; font-size: 15px; }
  .row { display: flex; gap: 18px; flex-wrap: wrap; align-items: center; margin-top: 14px; }
  .check { display: inline-flex; gap: 7px; align-items: center; font-size: 14px; color: #c9d6e8; cursor: pointer; }
  button { border: 0; border-radius: 9px; padding: 11px 18px; font-size: 15px; font-weight: 600; cursor: pointer; }
  .primary { background: #2f81f7; color: #fff; }
  .ok { background: #238636; color: #fff; }
  .danger { background: #b62324; color: #fff; }
  button:disabled { opacity: .45; cursor: wait; }
  #log { white-space: pre-wrap; font-family: ui-monospace, Consolas, monospace; font-size: 13px; background: #0a111f; border: 1px solid #22314d; border-radius: 10px; padding: 14px; min-height: 90px; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: #1f6feb33; color: #79b8ff; border: 1px solid #1f6feb66; }
  a.dl { color: #79b8ff; font-weight: 600; }
  .hidden { display: none; }
  .steps { color: #93a5bd; font-size: 13px; margin-top: 10px; }
</style>
</head>
<body>
<main>
  <h1>OpenAgentOps</h1>
  <p class="sub">Paste a GitHub repo URL (or a local folder path) — agents analyze it, generate production files, build + scan the image, and deliver a production bundle.</p>

  <div class="card">
    <label for="source">GitHub repository URL or local folder path</label>
    <input id="source" type="text" placeholder="https://github.com/user/repo  or  C:\\path\\to\\project" />
    <div class="row">
      <label class="check"><input id="openPr" type="checkbox" /> Open GitHub PR</label>
      <label class="check"><input id="deployAws" type="checkbox" /> Deploy to AWS EC2</label>
      <button id="start" class="primary">Start productionize</button>
    </div>
    <p class="steps">Pipeline: intake → analyze → plan → policy → <b>your approval</b> → transform → build → smoke test → harden (CVE/secrets) → bundle → PR/deploy</p>
  </div>

  <div class="card">
    <div class="row" style="margin:0 0 12px">
      <span id="statusBadge" class="badge">idle</span>
      <span id="approveBox" class="hidden">
        <button id="approve" class="ok">Approve</button>
        <button id="reject" class="danger">Reject</button>
      </span>
      <a id="bundleLink" class="dl hidden" href="#" download>Download production bundle (.tar.gz)</a>
    </div>
    <div id="log">Ready. Runs execute through the repo→production workflow with policy checks and a human approval gate.</div>
  </div>
</main>
<script>
  var runId = null;
  var logEl = document.getElementById('log');
  var badge = document.getElementById('statusBadge');
  var startBtn = document.getElementById('start');
  var approveBox = document.getElementById('approveBox');
  var bundleLink = document.getElementById('bundleLink');

  function setStatus(text) { badge.textContent = text; }
  function log(text) { logEl.textContent = text; }
  function busy(isBusy) { startBtn.disabled = isBusy; }

  function showResult(data) {
    var result = data.result || data;
    log(JSON.stringify(result, null, 2));
    setStatus(String(result.status || data.status || 'done'));
    if (result.bundle) {
      var name = String(result.bundle).split(/[\\\\/]/).pop();
      bundleLink.href = '/ui/api/bundles/' + encodeURIComponent(name);
      bundleLink.classList.remove('hidden');
    }
  }

  async function poll(id) {
    for (;;) {
      await new Promise(function (r) { setTimeout(r, 3000); });
      var res = await fetch('/ui/api/status?runId=' + encodeURIComponent(id));
      var data = await res.json();
      if (!res.ok) { log('Error: ' + (data.error || res.status)); setStatus('error'); busy(false); return; }
      if (data.state === 'suspended') {
        setStatus('awaiting approval');
        log('Approval required:\\n' + JSON.stringify(data.suspendPayload, null, 2));
        approveBox.classList.remove('hidden');
        busy(false);
        return;
      }
      if (data.state === 'done') { showResult({ result: data.result }); busy(false); return; }
      if (data.state === 'failed') { log('Workflow failed: ' + (data.error || 'unknown')); setStatus('failed'); busy(false); return; }
      setStatus('running');
    }
  }

  startBtn.addEventListener('click', async function () {
    var source = document.getElementById('source').value.trim();
    if (!source) { log('Please enter a repo URL or folder path.'); return; }
    busy(true); approveBox.classList.add('hidden'); bundleLink.classList.add('hidden');
    setStatus('running');
    log('Starting workflow for: ' + source + '\\nIntake → analyze → plan → policy…');
    try {
      var res = await fetch('/ui/api/run', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: source,
          openPr: document.getElementById('openPr').checked,
          deployAws: document.getElementById('deployAws').checked
        })
      });
      var data = await res.json();
      if (!res.ok) { log('Error: ' + (data.error || res.status)); setStatus('error'); busy(false); return; }
      runId = data.runId;
      poll(runId);
    } catch (e) {
      log('Error: ' + e.message); setStatus('error'); busy(false);
    }
  });

  async function decide(approved) {
    if (!runId) return;
    busy(true); approveBox.classList.add('hidden');
    setStatus(approved ? 'building' : 'rejecting');
    log(approved ? 'Approved. Transform → build → smoke → harden → bundle… (Docker builds can take a few minutes; status polls every 3s)' : 'Rejecting…');
    try {
      var res = await fetch('/ui/api/approve', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId: runId, approved: approved })
      });
      var data = await res.json();
      if (!res.ok) { log('Error: ' + (data.error || res.status)); setStatus('error'); busy(false); return; }
      poll(runId);
    } catch (e) {
      log('Error: ' + e.message); setStatus('error'); busy(false);
    }
  }

  document.getElementById('approve').addEventListener('click', function () { decide(true); });
  document.getElementById('reject').addEventListener('click', function () { decide(false); });
</script>
</body>
</html>`
