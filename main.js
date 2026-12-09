const { Plugin, CodeblockPostProcessor, openInputBox, fs, Notice } = window[Symbol.for("typora-plugin-core@v2")];
const ISOLATED_MARKER = '# typora-runner: isolated';
const isIsolated = code => code.split(/\r?\n/, 1)[0].trim() === ISOLATED_MARKER;

const workerSource = `
let python;
self.onmessage = async ({data}) => {
  let unavailableInput = false;
  try {
    if (!python) {
      postMessage({type:'status', text:'Loading Python…'});
      importScripts('https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.js');
      python = await loadPyodide({indexURL:'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'});
      const stdoutDecoder = new TextDecoder();
      const stderrDecoder = new TextDecoder();
      python.setStdout({isatty:true, write: bytes => { postMessage({type:'output', text:stdoutDecoder.decode(bytes, {stream:true})}); return bytes.length; }});
      python.setStderr({isatty:true, write: bytes => { postMessage({type:'output', text:stderrDecoder.decode(bytes, {stream:true})}); return bytes.length; }});
    }
    python.setStdin({stdin: () => {
      const random = new Uint8Array(16); crypto.getRandomValues(random);
      const token = Array.from(random, b => b.toString(16).padStart(2, '0')).join('');
      postMessage({type:'input', token});
      try {
        const request = new XMLHttpRequest();
        request.open('GET', 'http://127.0.0.1:49738/input/' + token, false);
        request.send();
        if (request.status !== 200) throw new Error('Input bridge unavailable');
        return request.responseText;
      } catch (_) { unavailableInput = true; throw new Error('Input bridge unavailable'); }
    }, isatty:true});
    postMessage({type:'status', text:'Running…'});
    await python.loadPackagesFromImports(data.code);
    await python.runPythonAsync(data.code);
    postMessage({type:'done'});
  } catch (error) { postMessage({type:'error', text:unavailableInput ? 'Could not reach the local input helper. Check that the Python input helper is running.' : String(error)}); }
};`;

export default class PythonNotebookRunner extends Plugin {
  onload() {
    this.jobs = new Map();
    this.shared = null;
    this.sharedJob = null;
    this.batchId = 0;
    const style = document.createElement('style');
    style.textContent = `
      .md-fences button[title="Switch to isolated mode"],
      .md-fences button[title="Switch to shared mode"] {
        display:inline-flex; align-items:center; gap:6px; padding:3px 7px;
        border:0; border-radius:6px; background:transparent; color:inherit;
        font:500 11px/1.2 system-ui,sans-serif; cursor:pointer;
      }
      .md-fences button[title="Switch to isolated mode"]::before,
      .md-fences button[title="Switch to shared mode"]::before {
        content:""; display:inline-block; width:25px; height:14px; border-radius:10px;
        background:radial-gradient(circle at 7px 7px, white 5px, transparent 5.5px), #969da8;
      }
      .md-fences button[title="Switch to shared mode"]::before {
        background:radial-gradient(circle at 18px 7px, white 5px, transparent 5.5px), #4d7fdf;
      }
      .md-fences button[title="Run Python block"], .md-fences button[title="Stop Python block"] {
        border:0; border-radius:6px; padding:3px 7px; cursor:pointer;
        color:#4d7fdf; background:transparent;
      }
      .md-fences button[title^="Switch to"]:hover,
      .md-fences button[title$="Python block"]:hover { background:rgba(110,130,160,.14); }
      .python-notebook-output { border-top:1px solid rgba(128,128,128,.22); margin-top:10px; padding:9px 12px 6px; white-space:normal; user-select:text; }
      .python-notebook-status { font:600 10px/1.3 system-ui,sans-serif; letter-spacing:.05em; text-transform:uppercase; opacity:.55; margin-bottom:5px; }
      .python-notebook-text { white-space:pre-wrap; overflow:auto; max-height:260px; margin:0; padding:0; background:transparent; font-size:.9em; }
      .python-notebook-output[data-error="true"] .python-notebook-status { color:#c44545; opacity:1; }
      .python-notebook-input { display:flex; gap:6px; margin-top:8px; }
      .python-notebook-input input { flex:1; min-width:0; padding:6px 8px; border:1px solid #8888; border-radius:5px; color:inherit; background:transparent; font:inherit; }
      .python-notebook-input button { border:0; border-radius:5px; padding:6px 10px; background:#4d7fdf; color:white; cursor:pointer; }
      .python-notebook-toolbar { position:fixed; bottom:12px; right:16px; z-index:9000; display:flex; gap:4px; padding:5px; border:1px solid rgba(128,128,128,.3); border-radius:9px; background:var(--bg-color,#fff); box-shadow:0 2px 12px #0002; }
      .python-notebook-toolbar[hidden] { display:none; }
      .python-notebook-toolbar button { border:0; border-radius:5px; padding:5px 8px; background:transparent; color:var(--text-color,inherit); font:12px system-ui; cursor:pointer; }
      .python-notebook-toolbar button:hover { background:rgba(110,130,160,.14); }
    `;
    document.head.appendChild(style);
    this.register(() => style.remove());
    this.url = URL.createObjectURL(new Blob([workerSource], {type: "text/javascript"}));
    this.processor = CodeblockPostProcessor.from({
      lang: ["python", "py", "python3"],
      button: { text: "▶", title: "Run Python block", onclick: (event, context) => this.run(event, context) }
    });
    this.registerMarkdownPostProcessor(this.processor);
    const modeProcessor = CodeblockPostProcessor.from({
      lang: ["python", "py", "python3"],
      button: { text: "Isolated", title: "Switch to isolated mode", onclick: (event, {codeblock}) => {
        event.preventDefault(); event.stopPropagation();
        if (this.jobs.has(codeblock)) return;
        const cm = window.editor.fences.getCm(codeblock.getAttribute('cid'));
        if (!cm) return;
        const isolated = !isIsolated(cm.getValue());
        if (isolated) cm.replaceRange(ISOLATED_MARKER + '\n', {line:0, ch:0}, {line:0, ch:0}, '+input');
        else cm.replaceRange('', {line:0, ch:0}, {line:1, ch:0}, '+input');
        const button = event.target.closest('button') || event.currentTarget;
        button.textContent = 'Isolated';
        button.title = isolated ? 'Switch to shared mode' : 'Switch to isolated mode';
        button.setAttribute('aria-pressed', String(isolated));
      }}
    });
    const processMode = modeProcessor.process.bind(modeProcessor);
    modeProcessor.process = (block, context) => {
      processMode(block, context);
      const button = block.querySelector('[title="Switch to isolated mode"], [title="Switch to shared mode"]');
      if (!button) return;
      const isolated = isIsolated(modeProcessor.getValueOfCodeblock(block));
      button.title = isolated ? 'Switch to shared mode' : 'Switch to isolated mode';
      button.setAttribute('aria-pressed', String(isolated));
    };
    this.registerMarkdownPostProcessor(modeProcessor);
    this.registerMarkdownPostProcessor(CodeblockPostProcessor.from({
      lang: ["python", "py", "python3"],
      button: { text: "×", title: "Clear cell output", onclick: (event, {codeblock}) => {
        event.preventDefault(); event.stopPropagation();
        if (!this.jobs.has(codeblock)) codeblock.querySelector('.python-notebook-output')?.remove();
      }}
    }));
    const toolbar = document.createElement('div');
    toolbar.className = 'python-notebook-toolbar';
    toolbar.contentEditable = 'false';
    const addControl = (label, title, action) => {
      const button = document.createElement('button');
      button.textContent = label; button.title = title; button.type = 'button';
      button.addEventListener('click', action); toolbar.append(button);
    };
    addControl('Run all', 'Run shared Python cells from top to bottom', () => this.runAll());
    addControl('Restart & run', 'Reset the shared session, then run shared cells from top to bottom', () => { this.resetSession(); this.runAll(); });
    addControl('Reset session', 'Clear the shared Python session', () => this.resetSession());
    addControl('Clear outputs', 'Clear all completed Python outputs', () => {
      document.querySelectorAll('.python-notebook-output').forEach(panel => {
        if (!this.jobs.has(panel.closest('pre.md-fences'))) panel.remove();
      });
    });
    addControl('Import .ipynb', 'Import a Jupyter notebook into an empty note', () => this.importNotebook());
    document.body.append(toolbar);
    const visibility = () => { toolbar.hidden = false; };
    const observer = new MutationObserver(visibility);
    observer.observe(document.body, {childList:true, subtree:true}); visibility();
    this.register(() => { observer.disconnect(); toolbar.remove(); });
    const watched = new WeakSet();
    let numberingScheduled = false;
    const updateNumbers = () => {
      numberingScheduled = false;
      let next = 1;
      for (const block of document.querySelectorAll('#write pre.md-fences[lang="python"], #write pre.md-fences[lang="py"], #write pre.md-fences[lang="python3"]')) {
        const cm = window.editor?.fences?.getCm(block.getAttribute('cid'));
        if (!cm) continue;
        if (!watched.has(cm)) {
          watched.add(cm);
          cm.on('change', scheduleNumbers);
          this.register(() => cm.off('change', scheduleNumbers));
        }
        const isolated = isIsolated(cm.getValue());
        const first = isolated ? 1 : next;
        if (!cm.getOption('lineNumbers')) cm.setOption('lineNumbers', true);
        if (cm.getOption('firstLineNumber') !== first) cm.setOption('firstLineNumber', first);
        if (!isolated) next += cm.lineCount();
      }
    };
    const scheduleNumbers = () => {
      if (!numberingScheduled) { numberingScheduled = true; requestAnimationFrame(updateNumbers); }
    };
    const numberObserver = new MutationObserver(scheduleNumbers);
    numberObserver.observe(document.body, {childList:true, subtree:true});
    scheduleNumbers();
    this.register(() => numberObserver.disconnect());
    const shortcut = event => {
      if (event.key !== 'Enter' || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target.closest?.('.python-notebook-input')) return;
      const node = window.getSelection()?.anchorNode || document.activeElement;
      const element = node instanceof Element ? node : node?.parentElement;
      const block = element?.closest('pre.md-fences');
      if (!block || !['python', 'py', 'python3'].includes((block.getAttribute('lang') || '').toLowerCase())) return;
      const button = block.querySelector('[title="Run Python block"], [title="Stop Python block"]');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      button.click();
    };
    document.addEventListener('keydown', shortcut, true);
    this.register(() => document.removeEventListener('keydown', shortcut, true));
    this.register(() => {
      for (const job of this.jobs.values()) job.worker.terminate();
      this.shared?.terminate();
      this.jobs.clear();
      URL.revokeObjectURL(this.url);
      document.querySelectorAll('.python-notebook-output').forEach(el => el.remove());
    });
  }

  async importNotebook() {
    if (window.editor.getMarkdown().trim()) {
      new Notice('Open a new, empty note before importing a notebook.');
      return;
    }
    const path = await openInputBox({title:'Import Jupyter notebook', prompt:'Paste the full path to an .ipynb file and press Enter.', placeholder:'/path/to/notebook.ipynb'});
    if (!path) return;
    try {
      if (!/\.ipynb$/i.test(path.trim())) throw new Error('Choose a file ending in .ipynb.');
        const notebook = JSON.parse(await fs.readText(path));
        if (!Array.isArray(notebook.cells) || notebook.nbformat !== 4) throw new Error('Expected a Jupyter notebook in version 4 format.');
        const text = value => Array.isArray(value) ? value.join('') : (typeof value === 'string' ? value : '');
        const fence = (body, lang = '') => {
          const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map(match => match[0].length));
          const ticks = '`'.repeat(longest + 1);
          return `${ticks}${lang}\n${body.replace(/\n$/, '')}\n${ticks}`;
        };
        const parts = [];
        for (const cell of notebook.cells) {
          const source = text(cell.source);
          if (cell.cell_type === 'markdown') parts.push(source);
          else if (cell.cell_type === 'code') {
            parts.push(fence(source, 'python'));
            for (const output of cell.outputs || []) {
              const data = output.data || {};
              const image = text(data['image/png']);
              const content = text(output.text) || text(data['text/plain']) || (output.traceback || []).join('\n');
              if (image) parts.push(`![Notebook output](data:image/png;base64,${image.replace(/\s/g, '')})`);
              else if (content) parts.push(fence(content));
              else if (Object.keys(data).length) parts.push('*Unsupported notebook output omitted.*');
            }
          } else if (cell.cell_type === 'raw') parts.push(fence(source));
        }
        if (window.editor.getMarkdown().trim()) throw new Error('The note changed while importing. Open an empty note and try again.');
        window.File.reloadContent(parts.join('\n\n') + '\n', false, true, false, true);
    } catch (error) { new Notice('Could not import notebook: ' + error.message); }
  }

  resetSession() {
    this.batchId++;
    if (this.sharedJob) {
      const job = this.sharedJob;
      job.worker.terminate(); this.jobs.delete(job.codeblock);
      if (job.inputToken) fetch('http://127.0.0.1:49738/input/' + job.inputToken, {method:'POST', body:''}).catch(() => {});
      job.panel.querySelector('.python-notebook-input')?.remove();
      job.status.textContent = 'Stopped — shared session reset';
      job.button.textContent = '▶'; job.button.title = 'Run Python block';
      job.resolve(false);
    } else this.shared?.terminate();
    this.shared = null; this.sharedJob = null;
  }

  async runAll() {
    if (this.sharedJob) return;
    const batch = ++this.batchId;
    const blocks = [...document.querySelectorAll('#write pre.md-fences[lang="python"], #write pre.md-fences[lang="py"], #write pre.md-fences[lang="python3"]')];
    for (const block of blocks) {
      if (batch !== this.batchId) return;
      const button = block.querySelector('[title="Run Python block"]');
      if (!button) continue;
      const code = this.processor.getValueOfCodeblock(block);
      if (isIsolated(code)) continue;
      const ok = await this.run({preventDefault(){}, stopPropagation(){}, target:button}, {codeblock:block, code});
      if (!ok) return;
    }
  }

  run(event, {codeblock, code}) {
    event.preventDefault();
    event.stopPropagation();
    const old = this.jobs.get(codeblock);
    if (old) {
      old.worker.terminate();
      if (old.inputToken) fetch('http://127.0.0.1:49738/input/' + old.inputToken, {method:'POST', body:''}).catch(() => {});
      old.panel.querySelector('.python-notebook-input')?.remove();
      this.jobs.delete(codeblock);
      if (!old.isolated) { this.shared = null; this.sharedJob = null; }
      old.status.textContent = old.isolated ? 'Stopped' : 'Stopped — shared session reset';
      old.button.textContent = '▶';
      old.button.title = 'Run Python block';
      old.resolve(false);
      return;
    }
    let panel = codeblock.querySelector('.python-notebook-output');
    if (!panel) {
      panel = document.createElement('div');
      panel.className = 'python-notebook-output';
      panel.contentEditable = 'false';
      const status = document.createElement('div');
      status.className = 'python-notebook-status';
      const output = document.createElement('pre');
      output.className = 'python-notebook-text';
      panel.append(status, output);
      codeblock.append(panel);
    }
    const status = panel.querySelector('.python-notebook-status');
    const output = panel.querySelector('.python-notebook-text');
    panel.dataset.error = 'false';
    const isolated = isIsolated(code);
    if (!isolated && this.sharedJob) {
      status.textContent = 'Another shared cell is running';
      return;
    }
    status.textContent = 'Starting…';
    output.textContent = '';
    const button = event.target.closest('button') || event.currentTarget;
    const worker = isolated ? new Worker(this.url) : (this.shared ||= new Worker(this.url));
    let resolve;
    const result = new Promise(done => { resolve = done; });
    const job = {worker, status, button, isolated, codeblock, resolve, panel};
    this.jobs.set(codeblock, job);
    if (!isolated) this.sharedJob = job;
    button.textContent = '■';
    button.title = 'Stop Python block';
    const finish = message => {
      status.textContent = message;
      panel.querySelector('.python-notebook-input')?.remove();
      button.textContent = '▶';
      button.title = 'Run Python block';
      if (isolated) worker.terminate(); else this.sharedJob = null;
      this.jobs.delete(codeblock);
      resolve(message === 'Finished');
    };
    worker.onmessage = ({data}) => {
      if (data.type === 'status') status.textContent = data.text;
      if (data.type === 'output') output.textContent += data.text;
      if (data.type === 'input') {
        job.inputToken = data.token;
        status.textContent = 'Waiting for input';
        const form = document.createElement('form'); form.className = 'python-notebook-input';
        const input = document.createElement('input'); input.type = 'text'; input.placeholder = 'Enter a value'; input.setAttribute('aria-label', 'Python input');
        const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = 'Submit';
        form.append(input, submit); panel.append(form); input.focus();
        form.addEventListener('submit', async event => {
          event.preventDefault(); event.stopPropagation();
          const encoded = new TextEncoder().encode(input.value);
          if (encoded.length > 32768) { status.textContent = 'Input is too long (32 KB maximum)'; return; }
          submit.disabled = true;
          try {
            const response = await fetch('http://127.0.0.1:49738/input/' + data.token, {method:'POST', body:input.value});
            if (!response.ok) throw new Error('Input helper rejected the response');
            job.inputToken = null;
            output.textContent += input.value + '\n'; form.remove(); status.textContent = 'Running…';
          } catch (_) { status.textContent = 'Could not send input to the local helper'; submit.disabled = false; }
        });
      }
      if (data.type === 'done') finish('Finished');
      if (data.type === 'error') {
        const start = data.text.indexOf('  File "<exec>"');
        output.textContent += start >= 0 ? 'Traceback (most recent call last):\n' + data.text.slice(start) : data.text;
        panel.dataset.error = 'true'; finish('Error');
      }
    };
    worker.onerror = error => { output.textContent += error.message; finish('Could not start Python'); worker.terminate(); if (!isolated) this.shared = null; };
    worker.postMessage({code});
    return result;
  }
}
