// Clip Cutter by Jerome Torres. Server: no npm dependencies. Needs ffmpeg/ffprobe on PATH and Python with yt-dlp.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = process.env.PORT || 5173;
const WORK = path.join(__dirname, 'work');
const venvPy = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const PY = process.env.PYTHON || (fs.existsSync(path.join(__dirname, venvPy)) ? path.join(__dirname, venvPy) : (process.platform === 'win32' ? 'python' : 'python3'));
fs.mkdirSync(WORK, { recursive: true });

const jobs = {};
const dir = id => path.join(WORK, String(id).replace(/[^\w-]/g, ''));
const metaFile = id => path.join(dir(id), 'meta.json');
const readMeta = id => { try { return JSON.parse(fs.readFileSync(metaFile(id))); } catch { return {}; } };
const writeMeta = (id, m) => fs.writeFileSync(metaFile(id), JSON.stringify({ ...readMeta(id), ...m }));

const procs = {};
function killAll(id) {
  for (const p of procs[id] || []) {
    try { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/T', '/F']); else process.kill(-p.pid, 'SIGKILL'); }
    catch { try { p.kill('SIGKILL'); } catch {} }
  }
}
function run(cmd, args, opts = {}, onLine, id) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { ...opts, detached: process.platform !== 'win32' }); let tail = '';
    if (id) (procs[id] = procs[id] || new Set()).add(p);
    const feed = d => { const s = d.toString(); tail = (tail + s).slice(-2000); if (onLine) s.split(/[\r\n]+/).forEach(l => l && onLine(l)); };
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    p.on('error', e => rej(new Error(`Can't run "${cmd}": ${e.message}`)));
    p.on('close', c => { if (id && procs[id]) procs[id].delete(p); c ? rej(new Error(tail.trim().split('\n').slice(-3).join(' '))) : res(); });
  });
}
const ff = (args, cwd, id) => run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { cwd }, undefined, id);
const chk = id => { if (jobs[id].cancel) throw new Error('Cancelled'); };
function fail(id, e) {
  const j = jobs[id];
  if (j.cancel) { j.state = 'cancelled'; setTimeout(() => { try { fs.rmSync(dir(id), { recursive: true, force: true }); } catch {} }, 800); }
  else { j.state = 'error'; j.error = e.message; }
}
async function probe(f) { let o = ''; await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], {}, l => o += l); return parseFloat(o); }

function newJob() {
  const id = crypto.randomBytes(4).toString('hex');
  fs.mkdirSync(dir(id), { recursive: true });
  jobs[id] = { state: 'working', stage: 'Starting', progress: 0 };
  return id;
}

// ---- Import: always end with a browser-safe, fast-start H.264/AAC preview.mp4 ----
async function normalize(d, src, id) {
  let info = ''; await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type', '-of', 'csv=p=0', path.join(d, src)], {}, l => info += l + '\n');
  const st = info.split('\n').filter(Boolean).map(l => l.split(','));
  const codec = t => (st.find(a => a.includes(t)) || []).find(x => x !== t);
  const ok = src.endsWith('.mp4') && codec('video') === 'h264' && (!codec('audio') || codec('audio') === 'aac');
  await ff(ok ? ['-i', src, '-c', 'copy', '-movflags', '+faststart', 'preview_n.mp4']
    : ['-i', src, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', 'preview_n.mp4'], d, id);
  for (const f of fs.readdirSync(d)) if (/^preview\.(mp4|mkv|webm|mov)$/.test(f)) fs.unlinkSync(path.join(d, f));
  fs.renameSync(path.join(d, 'preview_n.mp4'), path.join(d, 'preview.mp4'));
}
async function finish(id) {
  writeMeta(id, { id, duration: await probe(path.join(dir(id), 'preview.mp4')) });
  jobs[id].state = 'ready';
}
async function importUrl(id, url) {
  const d = dir(id), j = jobs[id];
  try {
    j.stage = 'Downloading light 360p copy';
    await run(PY, ['-m', 'yt_dlp', '--no-playlist', '--newline', '--write-info-json',
      '-f', 'bv*[height<=360][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=360]+ba/b[height<=360]/worst',
      '--merge-output-format', 'mp4', '-o', path.join(d, 'preview.%(ext)s'), url], {},
      l => { const m = l.match(/\[download\]\s+([\d.]+)%/); if (m) j.progress = m[1] / 100; }, id);
    let title = 'Video'; try { title = JSON.parse(fs.readFileSync(path.join(d, 'preview.info.json'))).title; } catch {}
    const src = fs.readdirSync(d).find(f => /^preview\.(mp4|mkv|webm|mov)$/.test(f));
    if (!src) throw new Error('The download finished but no video file was found.');
    j.stage = 'Preparing smooth playback'; j.progress = 0;
    chk(id); await normalize(d, src, id); chk(id); writeMeta(id, { title, url }); await finish(id);
  } catch (e) { fail(id, e); }
}
async function importFile(id, src, name) {
  const d = dir(id), j = jobs[id];
  try {
    j.stage = 'Making light 360p copy';
    await ff(['-i', src, '-vf', 'scale=-2:360,fps=30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-g', '30',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', path.join(d, 'preview.mp4')], undefined, id); chk(id);
    writeMeta(id, { title: name, source: src }); await finish(id);
  } catch (e) { fail(id, e); }
}

// ---- Waveform peaks ----
async function peaks(id) {
  const f = path.join(dir(id), 'peaks.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f));
  const N = 1200, per = Math.max(1, Math.ceil((readMeta(id).duration || 1) * 4000 / N)), pk = new Array(N).fill(0);
  let n = 0, carry = null;
  await new Promise((res, rej) => {
    const p = spawn('ffmpeg', ['-v', 'error', '-i', path.join(dir(id), 'preview.mp4'), '-vn', '-ac', '1', '-ar', '4000', '-f', 's16le', '-']);
    p.stdout.on('data', b => {
      if (carry) { b = Buffer.concat([carry, b]); carry = null; }
      const len = b.length & ~1; if (len < b.length) carry = b.subarray(len);
      for (let i = 0; i < len; i += 2) { const a = Math.abs(b.readInt16LE(i)), k = Math.min(N - 1, (n / per) | 0); if (a > pk[k]) pk[k] = a; n++; }
    });
    p.on('error', rej); p.on('close', res);
  });
  const m = Math.max(...pk, 1), out = pk.map(x => +(x / m).toFixed(3));
  fs.writeFileSync(f, JSON.stringify(out)); return out;
}

// ---- Export: each part has its own layout (single crop or dual crops) ----
const even = n => Math.round(n / 2) * 2;
const nm = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : d));
const box = b => { const o = { x: nm(b && b.x, 0, 0, 1), y: nm(b && b.y, 0, 0, 1), w: nm(b && b.w, 1, .02, 1), h: nm(b && b.h, 1, .02, 1) }; o.x = Math.min(o.x, 1 - o.w); o.y = Math.min(o.y, 1 - o.h); return o; };
const crop = b => `crop=floor(iw*${b.w.toFixed(5)}/2)*2:floor(ih*${b.h.toFixed(5)}/2)*2:floor(iw*${b.x.toFixed(5)}):floor(ih*${b.y.toFixed(5)})`;
function filt(L, W, H, port) {
  if (!L || !L.single) return { vf: `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30` };
  if (L.mode !== 'dual') return { vf: `${crop(box(L.single))},scale=${W}:${H}:flags=lanczos,setsar=1,fps=30` };
  const sp = nm(L.split, .5, .2, .8), a = crop(box(L.a)), b = crop(box(L.b));
  if (port) { const h1 = even(H * sp), h2 = H - h1;
    return { fc: `[0:v]split=2[a][b];[a]${a},scale=${W}:${h1}:flags=lanczos[ta];[b]${b},scale=${W}:${h2}:flags=lanczos[tb];[ta][tb]vstack=inputs=2,setsar=1,fps=30[v]` }; }
  const w1 = even(W * sp), w2 = W - w1;
  return { fc: `[0:v]split=2[a][b];[a]${a},scale=${w1}:${H}:flags=lanczos[ta];[b]${b},scale=${w2}:${H}:flags=lanczos[tb];[ta][tb]hstack=inputs=2,setsar=1,fps=30[v]` };
}

async function doExport(id, o) {
  const d = dir(id), meta = readMeta(id), x = jobs[id].export = { state: 'working', stage: 'Starting', progress: 0 };
  try {
    const q = [720, 1080, 1440, 2160].includes(+o.quality) ? +o.quality : 1080, port = o.aspect !== '16:9';
    const [W, H] = port ? [q, even(q * 16 / 9)] : [even(q * 16 / 9), q];
    const parts = (o.parts || []).map((p, i) => ({ s: +p.start, e: +p.end, n: Math.max(1, parseInt(p.n) || i + 1), L: p.layout }))
      .filter(p => p.e - p.s > 0.1);
    if (!parts.length) throw new Error('Select at least one part.');
    const cap = port ? Math.max(1440, q) : Math.max(1080, q);
    const enc = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2'];
    for (let i = 0; i < parts.length; i++) {
      if (x.cancel) throw new Error('Cancelled');
      const p = parts[i], dur = p.e - p.s; x.stage = `Rendering part ${p.n} (${i + 1} of ${parts.length})`; x.progress = i / parts.length;
      let input = ['-ss', String(p.s), '-i', meta.source || 'preview.mp4'];
      if (!meta.source) { // link project: fetch just this part in full quality, fall back to the light copy
        try {
          for (const f of fs.readdirSync(d)) if (f.startsWith(`full${i}.`)) fs.unlinkSync(path.join(d, f));
          await run(PY, ['-m', 'yt_dlp', '--no-playlist', '--download-sections', `*${p.s}-${p.e}`, '--force-keyframes-at-cuts',
            '-f', `bv*[height<=${cap}]+ba/b[height<=${cap}]/b`, '--merge-output-format', 'mp4', '-o', path.join(d, `full${i}.%(ext)s`), meta.url], {}, null, id);
          input = ['-i', `full${i}.mp4`];
        } catch (e) { if (x.cancel) throw e; x.warn = 'Full quality download failed for a part, so the light copy was used.'; }
      }
      const { vf, fc } = filt(p.L, W, H, port);
      await ff([...input, '-t', String(dur), ...(fc ? ['-filter_complex', fc, '-map', '[v]', '-map', '0:a?'] : ['-vf', vf]), ...enc, `part${i}.mp4`], d, id);
    }
    const ts = Date.now(), files = [];
    if (o.mode === 'separate' || parts.length === 1) {
      parts.forEach((p, i) => { const f = `part${p.n}_${ts}.mp4`; fs.renameSync(path.join(d, `part${i}.mp4`), path.join(d, f)); files.push({ file: f, label: `Part ${p.n}` }); });
    } else {
      x.stage = 'Joining parts'; x.progress = 0.95;
      fs.writeFileSync(path.join(d, 'concat.txt'), parts.map((_, i) => `file 'part${i}.mp4'`).join('\n'));
      const f = `cut_${ts}.mp4`; await ff(['-f', 'concat', '-safe', '0', '-i', 'concat.txt', '-c', 'copy', f], d, id); files.push({ file: f, label: 'Combined video' });
    }
    x.state = 'done'; x.files = files; x.progress = 1;
  } catch (e) { if (x.cancel) x.state = 'cancelled'; else { x.state = 'error'; x.error = e.message; } }
}

// ---- HTTP ----
const TYPES = { '.mp4': 'video/mp4', '.json': 'application/json', '.html': 'text/html; charset=utf-8' };
function serve(req, res, file, name) {
  fs.stat(file, (e, st) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    let s = 0, en = st.size - 1, code = 200; const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (r) { if (r[1]) s = +r[1]; if (r[2]) en = Math.min(+r[2], st.size - 1); code = 206; }
    const h = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': en - s + 1 };
    if (code === 206) h['Content-Range'] = `bytes ${s}-${en}/${st.size}`;
    if (name) h['Content-Disposition'] = `attachment; filename="${name}"`;
    res.writeHead(code, h); const rs = fs.createReadStream(file, { start: s, end: en }); res.on('close', () => rs.destroy()); rs.pipe(res);
  });
}
const body = req => new Promise(r => { let b = ''; req.on('data', d => b += d); req.on('end', () => { try { r(JSON.parse(b)); } catch { r({}); } }); });
const send = (res, o, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
function dirSize(d) { let n = 0; try { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); n += f.isDirectory() ? dirSize(p) : fs.statSync(p).size; } } catch {} return n; }
const ready = id => fs.existsSync(path.join(dir(id), 'preview.mp4')) && readMeta(id).duration;

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname; let m;
  if (req.method === 'GET' && p === '/') return serve(req, res, path.join(__dirname, 'index.html'));
  if (req.method === 'POST' && p === '/api/import') {
    const { url } = await body(req); if (!/^https?:\/\//.test(url || '')) return send(res, { error: 'Paste a full http(s) link.' }, 400);
    const id = newJob(); importUrl(id, url); return send(res, { id });
  }
  if (req.method === 'POST' && p === '/api/upload') {
    const id = newJob(), name = (u.searchParams.get('name') || 'video.mp4'), ext = path.extname(name).replace(/[^\w.]/g, '') || '.mp4';
    const src = path.join(dir(id), 'source' + ext), w = fs.createWriteStream(src);
    req.on('close', () => { if (!req.complete) { w.destroy(); delete jobs[id]; try { fs.rmSync(dir(id), { recursive: true, force: true }); } catch {} } });
    req.pipe(w); w.on('finish', () => { importFile(id, src, name); send(res, { id }); }); return;
  }
  if (req.method === 'GET' && p === '/api/projects') {
    const list = fs.readdirSync(WORK).filter(ready).map(id => ({ ...readMeta(id), id, t: fs.statSync(metaFile(id)).mtimeMs }))
      .sort((a, b) => b.t - a.t).slice(0, 50).map(({ id, title, duration }) => ({ id, title, duration, size: dirSize(dir(id)) }));
    return send(res, list);
  }
  if (req.method === 'GET' && (m = p.match(/^\/api\/peaks\/(\w+)$/))) {
    try { return send(res, await peaks(m[1])); } catch (e) { return send(res, []); }
  }
  if (req.method === 'GET' && (m = p.match(/^\/api\/jobs\/(\w+)$/))) {
    const id = m[1]; let j = jobs[id];
    if (!j && ready(id)) j = jobs[id] = { state: 'ready' };
    if (!j) return send(res, { error: 'Unknown project' }, 404);
    return send(res, { ...j, meta: j.state === 'ready' ? readMeta(id) : undefined });
  }
  if (m = p.match(/^\/api\/state\/(\w+)$/)) { // editor state (parts, crops, settings) saved with the project
    const id = m[1], f = path.join(dir(id), 'state.json');
    if (!fs.existsSync(dir(id))) return send(res, { error: 'Unknown project' }, 404);
    if (req.method === 'GET') { try { return send(res, JSON.parse(fs.readFileSync(f))); } catch { return send(res, {}); } }
    if (req.method === 'POST') {
      const o = await body(req), txt = JSON.stringify(o);
      if (txt.length > 2e6) return send(res, { error: 'Too large' }, 413);
      try { fs.writeFileSync(f + '.tmp', txt); fs.renameSync(f + '.tmp', f); } catch (e) { return send(res, { error: e.message }, 500); }
      return send(res, { ok: true });
    }
  }
  if (req.method === 'POST' && (m = p.match(/^\/api\/delete\/(\w+)$/))) {
    const id = m[1], j = jobs[id];
    if (j && j.state === 'working') { j.cancel = true; killAll(id); }
    if (j && j.export && j.export.state === 'working') { j.export.cancel = true; killAll(id); }
    if (j) await new Promise(r => setTimeout(r, 500));
    try { fs.rmSync(dir(id), { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); }
    catch (e) { return send(res, { error: 'Some files are still in use. Close other tabs that are playing it and try again.' }, 500); }
    delete jobs[id]; delete procs[id]; return send(res, { ok: true });
  }
  if (req.method === 'POST' && (m = p.match(/^\/api\/cancel\/(\w+)$/))) {
    const j = jobs[m[1]], { what } = await body(req); if (!j) return send(res, { ok: false }, 404);
    if (what === 'export' && j.export && j.export.state === 'working') { j.export.cancel = true; killAll(m[1]); }
    else if (j.state === 'working') { j.cancel = true; killAll(m[1]); }
    return send(res, { ok: true });
  }
  if (req.method === 'POST' && (m = p.match(/^\/api\/export\/(\w+)$/))) {
    if (!jobs[m[1]]) return send(res, { error: 'Unknown project' }, 404);
    doExport(m[1], await body(req)); return send(res, { ok: true });
  }
  if (req.method === 'GET' && (m = p.match(/^\/files\/(\w+)\/([\w.-]+)$/))) {
    const dl = u.searchParams.has('dl') ? m[2] : null; return serve(req, res, path.join(dir(m[1]), m[2]), dl);
  }
  res.writeHead(404); res.end('Not found');
}).listen(PORT, () => console.log(`Clip Cutter by Jerome Torres is running at http://localhost:${PORT}`));
