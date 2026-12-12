import { el } from '../utils/dom.js';
import * as store from '../store.js';
import { dbGet, dbPut, dbDelete, dbAll } from '../db.js';
import { uuid } from '../utils/id.js';
import { toastSuccess, toastError } from '../ui/toast.js';
import { confirmBox } from '../ui/confirm.js';

const AUDIO_INDEX_KEY = 'kg_audio_index';

function getAudioIndex() {
  try { return JSON.parse(localStorage.getItem(AUDIO_INDEX_KEY) || '[]'); }
  catch { return []; }
}
function setAudioIndex(list) { localStorage.setItem(AUDIO_INDEX_KEY, JSON.stringify(list)); }

// 同一归属下录音名唯一：重名自动加（1）（2）…
function audioScopeKey(a) { return a.pointId || a.chapterId || '__none__'; }
function uniqueAudioName(name, scope, excludeId) {
  const base = String(name || '录音').trim() || '录音';
  const used = new Set(getAudioIndex().filter(a => a.id !== excludeId && audioScopeKey(a) === scope).map(a => a.name));
  if (!used.has(base)) return base;
  let i = 1;
  while (used.has(`${base}（${i}）`)) i++;
  return `${base}（${i}）`;
}
// 重名时弹窗确认：确认→用自动名，取消→返回 null
async function resolveAudioName(name, scope, excludeId) {
  const base = String(name || '录音').trim() || '录音';
  const finalName = uniqueAudioName(name, scope, excludeId);
  if (finalName === base) return base;
  const ok = await confirmBox({
    title: '名称重复',
    message: `已存在同名录音「${base}」，是否自动命名为「${finalName}」？`,
    confirmText: '使用此名称', cancelText: '取消'
  });
  return ok ? finalName : null;
}

export function getAudiosForPoint(pointId) {
  return getAudioIndex().filter(a => a.pointId === pointId);
}
export function getAudiosForChapter(chapterId) {
  return getAudioIndex().filter(a => a.chapterId === chapterId);
}

// ============ 录音器 ============
export function createRecorder({ onTick, onWave, onStop }) {
  let mediaRecorder = null;
  let stream = null;
  let chunks = [];
  let audioContext = null;
  let analyser = null;
  let rafId = null;
  let stopped = false;
  let currentAudioId = null;
  let startTime = 0;
  let pausedMs = 0;
  let pausedAt = 0;
  let isPaused = false;

  function pickMime() {
    const opts = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (const t of opts) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) return t;
    }
    return '';
  }

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toastError('无法使用麦克风：请通过 HTTPS 或 localhost 打开，并使用支持录音的浏览器');
      return false;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      toastError('麦克风权限被拒绝：' + e.message);
      return false;
    }
    const mimeType = pickMime();
    if (!mimeType) { toastError('浏览器不支持录音格式'); return false; }
    stopped = false;

    // 平板/iOS：AudioContext 创建后常处于 suspended，需在用户手势里 resume，
    // 否则波形分析拿不到数据；整段容错，波形失败也不影响录音本体。
    const AC = window.AudioContext || window.webkitAudioContext;
    audioContext = AC ? new AC() : null;
    if (audioContext && audioContext.state === 'suspended') {
      try { audioContext.resume(); } catch (e) { }
    }
    if (audioContext) {
      try {
        const source = audioContext.createMediaStreamSource(stream);
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        function loop() {
          if (stopped) return;
          analyser.getByteTimeDomainData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            const v = (dataArray[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / dataArray.length);
          onWave && onWave(rms);
          rafId = requestAnimationFrame(loop);
        }
        loop();
      } catch (e) { analyser = null; }
    }

    currentAudioId = uuid();
    chunks = [];
    try { mediaRecorder = new MediaRecorder(stream, { mimeType }); }
    catch (e) { mediaRecorder = new MediaRecorder(stream); } // 部分平板 WebView 不接受 options
    mediaRecorder.ondataavailable = async (e) => {
      if (e.data.size === 0) return;
      chunks.push(e.data);
      try {
        await dbPut('audio_chunks', {
          id: `${currentAudioId}_${Date.now()}`,
          audioId: currentAudioId,
          seq: chunks.length,
          blob: e.data,
          startMs: (chunks.length - 1) * 5000,
          endMs: chunks.length * 5000,
        });
      } catch { }
    };
    mediaRecorder.start(5000);
    startTime = performance.now();
    pausedMs = 0;
    isPaused = false;

    function tick() {
      if (stopped || isPaused) return;
      const elapsed = pausedMs + (performance.now() - startTime);
      onTick && onTick(elapsed);
      rafId = requestAnimationFrame(tick);
    }
    tick();
    return true;
  }

  function pause() {
    if (!mediaRecorder || mediaRecorder.state !== 'recording') return;
    mediaRecorder.pause();
    isPaused = true;
    pausedAt = performance.now();
  }
  function resume() {
    if (!mediaRecorder || mediaRecorder.state !== 'paused') return;
    mediaRecorder.resume();
    pausedMs += performance.now() - pausedAt;
    isPaused = false;
  }

  async function stop() {
    if (!mediaRecorder) return null;
    const mimeType = mediaRecorder.mimeType;
    return new Promise((resolve) => {
      mediaRecorder.onstop = async () => {
        stopped = true;
        cancelAnimationFrame(rafId);
        try { stream.getTracks().forEach(t => t.stop()); } catch { }
        try { audioContext?.close(); } catch { }
        const blob = new Blob(chunks, { type: mimeType });
        const durationMs = pausedMs + (performance.now() - startTime);
        await dbPut('audios', {
          id: currentAudioId,
          blob,
          mimeType,
          durationMs,
          createdAt: new Date().toISOString(),
        });
        const allChunks = await dbAll('audio_chunks');
        for (const c of allChunks) {
          if (c.audioId === currentAudioId) await dbDelete('audio_chunks', c.id);
        }
        onStop && onStop();
        resolve({ id: currentAudioId, blob, mimeType, durationMs });
      };
      mediaRecorder.stop();
      mediaRecorder = null;
    });
  }

  return { start, pause, resume, stop };
}

// ============ 元数据 ============
// 返回最终保存的名字；用户取消查重弹窗时返回 null（不写入元数据）
export async function saveAudioMeta({ id, pointId, chapterId, name, mimeType, durationMs }) {
  const scope = pointId || chapterId || '__none__';
  const finalName = await resolveAudioName(name, scope, id);
  if (finalName === null) return null;
  const list = getAudioIndex();
  list.push({ id, pointId, chapterId, name: finalName, mimeType, durationMs, createdAt: new Date().toISOString() });
  setAudioIndex(list);
  if (pointId) {
    const p = store.getPoint(pointId);
    if (p) {
      const ids = p.audioIds || [];
      if (!ids.includes(id)) store.updatePoint(pointId, { audioIds: [...ids, id] });
    }
  }
  return finalName;
}
export function removeAudio(id, pointId) {
  const list = getAudioIndex().filter(a => a.id !== id);
  setAudioIndex(list);
  if (pointId) {
    const p = store.getPoint(pointId);
    if (p) store.updatePoint(pointId, { audioIds: (p.audioIds || []).filter(x => x !== id) });
  }
  dbDelete('audios', id).catch(() => { });
}

// ============ 录音弹窗 ============
export function audioRecorderModal({ pointId, chapterId, name }) {
  return new Promise(async (resolve) => {
    let recording = false;
    let paused = false;

    const timeLabel = el('div', { style: { fontSize: '32px', fontWeight: '600', textAlign: 'center', margin: '16px 0' }, text: '00:00' });
    const waveCanvas = el('canvas', { width: 300, height: 60, style: { display: 'block', margin: '0 auto 16px', background: '#f5f5f5', borderRadius: '8px' } });
    const wctx = waveCanvas.getContext && waveCanvas.getContext('2d');
    function drawWave(rms) {
      if (!wctx) return;
      wctx.fillStyle = '#f5f5f5'; wctx.fillRect(0, 0, 300, 60);
      wctx.fillStyle = '#8ECAE6';
      const w = Math.min(300, rms * 800);
      wctx.fillRect(150 - w / 2, 10, w, 40);
    }

    const recorder = createRecorder({
      onTick: (ms) => { timeLabel.textContent = formatMs(ms); },
      onWave: drawWave,
      onStop: () => { },
    });

    const btnRecord = el('button', {
      class: 'btn btn-primary', text: '🎙 开始录音', onClick: async () => {
        if (!recording) {
          const ok = await recorder.start();
          if (!ok) return;
          recording = true;
          btnRecord.textContent = '⏸ 暂停';
          btnStop.classList.remove('hidden');
        } else {
          if (paused) { recorder.resume(); paused = false; btnRecord.textContent = '⏸ 暂停'; }
          else { recorder.pause(); paused = true; btnRecord.textContent = '▶ 继续'; }
        }
      }
    });

    const btnStop = el('button', {
      class: 'btn btn-danger hidden', text: '⏹ 停止并保存', onClick: async () => {
        const result = await recorder.stop();
        if (result) {
          await dbPut('audios', {
            id: result.id, pointId, chapterId,
            blob: result.blob, mimeType: result.mimeType, durationMs: result.durationMs,
            createdAt: new Date().toISOString(),
          });
          const savedName = await saveAudioMeta({ id: result.id, pointId, chapterId, name: name || '录音', mimeType: result.mimeType, durationMs: result.durationMs });
          if (savedName === null) { // 用户取消查重弹窗 → 丢弃这次录音
            dbDelete('audios', result.id).catch(() => { });
            toastError('已取消保存');
            mask.remove();
            resolve(false);
            return;
          }
          toastSuccess('已保存录音');
          mask.remove();
          resolve(true);
        }
      }
    });

    const btnCancel = el('button', {
      class: 'btn btn-ghost', text: '取消', onClick: async () => {
        if (recording) { try { await recorder.stop(); } catch { } }
        mask.remove();
        resolve(false);
      }
    });

    const mask = el('div', { class: 'confirm-mask' }, [
      el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '400px' } }, [
        el('h3', { text: '🎙 录音' }),
        timeLabel,
        waveCanvas,
        el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '12px' } }, [btnRecord, btnStop]),
        el('div', { style: { marginTop: '12px', textAlign: 'center' } }, [btnCancel]),
      ]),
    ]);
    document.body.appendChild(mask);
  });
}

function formatMs(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

// ============ 录音列表（批量管理 / 动态播放 / 详情 / 改名） ============
let activePlayer = null;
function stopActivePlayer() {
  if (!activePlayer) return;
  try { activePlayer.stop(); } catch (e) { }
  activePlayer = null;
}

// 元数据操作：改名 / 复制 / 移动
// 返回最终名字；查重弹窗被取消时返回 null（不改名）
export async function renameAudio(id, newName) {
  const list = getAudioIndex();
  const item = list.find(a => a.id === id);
  if (!item) return null;
  const finalName = await resolveAudioName(newName, audioScopeKey(item), id);
  if (finalName === null) return null;
  item.name = finalName;
  setAudioIndex(list);
  return finalName;
}
export async function copyAudioToPoint(audioId, targetPointId) {
  const meta = getAudioIndex().find(a => a.id === audioId);
  if (!meta) throw new Error('录音元数据不存在');
  const audio = await dbGet('audios', audioId);
  if (!audio || !audio.blob) throw new Error('音频数据不存在');
  const newId = uuid();
  await dbPut('audios', {
    id: newId, blob: audio.blob, mimeType: meta.mimeType || audio.mimeType,
    durationMs: meta.durationMs, createdAt: new Date().toISOString(), pointId: targetPointId
  });
  // saveAudioMeta 内部统一查重弹窗；取消则丢弃刚复制的 blob
  const savedName = await saveAudioMeta({ id: newId, pointId: targetPointId, name: meta.name, mimeType: meta.mimeType, durationMs: meta.durationMs });
  if (savedName === null) { dbDelete('audios', newId).catch(() => { }); return null; }
  return newId;
}
export function moveAudioToPoint(audioId, targetPointId) {
  const list = getAudioIndex();
  const item = list.find(a => a.id === audioId);
  if (!item) throw new Error('录音元数据不存在');
  const oldPointId = item.pointId;
  item.pointId = targetPointId;
  item.chapterId = undefined;
  setAudioIndex(list);
  if (oldPointId) {
    const op = store.getPoint(oldPointId);
    if (op) store.updatePoint(oldPointId, { audioIds: (op.audioIds || []).filter(x => x !== audioId) });
  }
  const tp = store.getPoint(targetPointId);
  if (tp) {
    const ids = tp.audioIds || [];
    if (!ids.includes(audioId)) store.updatePoint(targetPointId, { audioIds: [...ids, audioId] });
  }
  dbGet('audios', audioId).then(a => { if (a) dbPut('audios', { ...a, pointId: targetPointId }).catch(() => { }); }).catch(() => { });
  return oldPointId;
}

// 详情/选择器的显示辅助
function formatBytes(n) {
  if (!n && n !== 0) return '未知';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}
function pointLabel(p, max = 24) {
  const txt = String(p.content || '未命名卡片').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return txt.length > max ? txt.slice(0, max) + '…' : txt;
}
function pointFolderName(p) {
  const t = store.getTask(p.taskId || p.chapterId);
  if (t && !t.deletedAt) return '📁 ' + (t.name || '未命名');
  return '📄 散落卡片';
}
function mimeLabel(m) {
  if (!m) return '未知';
  if (/webm/i.test(m)) return 'WebM' + (/opus/i.test(m) ? ' (Opus)' : '');
  if (/mp4/i.test(m)) return 'MP4 / AAC';
  if (/ogg/i.test(m)) return 'Ogg';
  if (/wav/i.test(m)) return 'WAV';
  return m;
}

// 卡片选择器：复制/移动的目标
function showPointPicker({ title, excludePointId, onConfirm }) {
  const points = store.getPoints().filter(p => p.id !== excludePointId);
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '440px', padding: '14px' } });
  box.appendChild(el('div', { style: { fontWeight: '700', marginBottom: '8px' }, text: title }));
  const search = el('input', {
    type: 'search', placeholder: '搜索卡片内容…',
    style: { width: '100%', boxSizing: 'border-box', padding: '8px', marginBottom: '8px', border: '1px solid rgba(0,0,0,.12)', borderRadius: '6px', outline: 'none' }
  });
  box.appendChild(search);
  let selectedId = null;
  const listWrap = el('div', { style: { maxHeight: '50vh', overflowY: 'auto', border: '1px solid rgba(0,0,0,.1)', borderRadius: '6px' } });
  const render = (kw = '') => {
    listWrap.innerHTML = '';
    const q = kw.trim().toLowerCase();
    const shown = points.filter(p => !q || pointLabel(p, 999).toLowerCase().includes(q));
    if (!shown.length) { listWrap.appendChild(el('div', { style: { padding: '12px', color: 'var(--text-2)', fontSize: '12px' }, text: '没有匹配的卡片' })); return; }
    shown.forEach(p => {
      listWrap.appendChild(el('div', {
        style: { padding: '6px 8px', cursor: 'pointer', borderBottom: '1px solid rgba(0,0,0,.05)', background: selectedId === p.id ? 'rgba(142,202,230,.2)' : 'transparent' },
        onClick: () => { selectedId = p.id; render(search.value); }
      }, [
        el('div', { style: { fontSize: '13px', fontWeight: '600' }, text: '💡 ' + pointLabel(p) }),
        el('div', { style: { fontSize: '11px', color: 'var(--text-2)' }, text: pointFolderName(p) })
      ]));
    });
  };
  render();
  search.addEventListener('input', e => render(e.target.value));
  box.appendChild(listWrap);
  box.appendChild(el('div', { style: { textAlign: 'right', marginTop: '10px' } }, [
    el('button', { class: 'btn btn-sm btn-ghost', text: '取消', onClick: () => mask.remove() }),
    el('button', {
      class: 'btn btn-sm btn-primary', text: '确认', onClick: () => {
        if (!selectedId) return toastError('请先选择目标卡片');
        mask.remove(); onConfirm(selectedId);
      }
    })
  ]));
  mask.appendChild(box);
  mask.addEventListener('click', e => { if (e.target === mask) mask.remove(); });
  document.body.appendChild(mask);
  setTimeout(() => search.focus(), 60);
}

// 详情弹窗
async function showAudioDetail(a) {
  const audio = await dbGet('audios', a.id);
  const size = audio && audio.blob ? formatBytes(audio.blob.size) : '未知';
  const p = a.pointId ? store.getPoint(a.pointId) : null;
  const fmt = (v) => { try { return v ? new Date(v).toLocaleString() : '未知'; } catch (e) { return '未知'; } };
  const rows = [
    ['名称', a.name || '录音'], ['时长', formatMs(a.durationMs)],
    ['类型', mimeLabel(a.mimeType || (audio && audio.mimeType))], ['大小', size],
    ['创建时间', fmt(a.createdAt)], ['所属卡片', p ? pointLabel(p, 40) : '无归属'],
    ['录音 ID', a.id]
  ];
  const mask = el('div', { class: 'confirm-mask', style: { zIndex: 999999 } });
  const box = el('div', { class: 'confirm-box confirm-box--compact', style: { maxWidth: '420px' } }, [
    el('h3', { text: '🎙 录音详情', style: { marginTop: 0 } }),
    el('div', {}, rows.map(([k, v]) => el('div', {
      style: { display: 'flex', gap: '8px', padding: '4px 0', borderBottom: '1px solid rgba(0,0,0,.05)', fontSize: '13px' }
    }, [
      el('span', { text: k + '：', style: { color: 'var(--text-2)', minWidth: '72px', flexShrink: '0' } }),
      el('span', { text: String(v), style: { wordBreak: 'break-all' } })
    ]))),
    el('div', { style: { textAlign: 'right', marginTop: '12px' } }, [
      el('button', { class: 'btn btn-sm btn-ghost', text: '关闭', onClick: () => mask.remove() })
    ])
  ]);
  mask.appendChild(box);
  mask.addEventListener('click', e => { if (e.target === mask) mask.remove(); });
  document.body.appendChild(mask);
}

// 动态播放：稳定波形柱 + 进度高亮 + 可拖动进度
function makeBars(id, n = 48) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const arr = [];
  for (let i = 0; i < n; i++) { h = (h * 1103515245 + 12345) >>> 0; arr.push(0.25 + (h % 1000) / 1000 * 0.75); }
  return arr;
}
function drawWave(canvas, bars, progress, playing) {
  const ctx = canvas.getContext && canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const n = bars.length, bw = w / n, played = Math.floor(progress * n);
  for (let i = 0; i < n; i++) {
    const bounce = playing ? 0.8 + 0.2 * Math.abs(Math.sin(Date.now() / 160 + i * 0.6)) : 1;
    const bh = Math.max(2, bars[i] * bounce * (h - 4));
    ctx.fillStyle = i <= played ? '#457B9D' : 'rgba(142,202,230,.35)';
    ctx.fillRect(i * bw + 0.5, (h - bh) / 2, Math.max(1, bw - 1), bh);
  }
}

function buildPlayer(a, playBtn, waveBar) {
  const bars = makeBars(a.id);
  const canvas = el('canvas', { width: 200, height: 24, style: { flex: '1', height: '24px', display: 'block', minWidth: '50px' } });
  const wrap = el('div', { style: { position: 'relative', flex: '1', height: '24px' } }, [canvas]);
  const prog = el('input', {
    type: 'range', min: '0', max: '1000', value: '0',
    style: { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', opacity: '0', cursor: 'pointer', margin: '0', touchAction: 'none' }
  });
  wrap.appendChild(prog);
  const timeLbl = el('div', {
    text: '0:00/' + formatMs(a.durationMs),
    style: { fontSize: '10px', color: 'var(--text-2)', minWidth: '72px', textAlign: 'right', flexShrink: '0' }
  });
  waveBar.appendChild(wrap);
  waveBar.appendChild(timeLbl);
  drawWave(canvas, bars, 0, false);

  let audioEl = null, raf = 0, opened = false;
  const dur = () => {
    const d = audioEl && audioEl.duration;
    if (d && isFinite(d) && d > 0) return d; // blob 音频在 iOS 上 duration 常为 Infinity
    return (a.durationMs / 1000) > 0 ? (a.durationMs / 1000) : 1;
  };
  const frame = () => {
    if (!audioEl) return;
    const p = Math.max(0, Math.min(1, audioEl.currentTime / dur()));
    drawWave(canvas, bars, p, !audioEl.paused);
    timeLbl.textContent = formatMs(audioEl.currentTime * 1000) + '/' + formatMs(dur() * 1000);
    prog.value = String(Math.round(p * 1000));
    raf = requestAnimationFrame(frame);
  };
  const resetBar = () => {
    cancelAnimationFrame(raf);
    drawWave(canvas, bars, 0, false);
    timeLbl.textContent = '0:00/' + formatMs(a.durationMs);
    prog.value = '0';
    playBtn.textContent = '▶';
  };

  async function toggle() {
    if (!opened) { opened = true; waveBar.style.display = 'flex'; }
    // 同一条正在播 → 暂停
    if (activePlayer && activePlayer.id === a.id && audioEl && !audioEl.paused) {
      audioEl.pause(); cancelAnimationFrame(raf);
      drawWave(canvas, bars, audioEl.currentTime / dur(), false);
      playBtn.textContent = '▶'; activePlayer = null; return;
    }
    // 切换到别的录音 → 停掉上一条
    if (activePlayer && activePlayer.id !== a.id) stopActivePlayer();
    if (!audioEl) {
      const rec = await dbGet('audios', a.id);
      if (!rec || !rec.blob) { toastError('音频不存在'); return; }
      audioEl = new Audio(URL.createObjectURL(rec.blob));
      audioEl.addEventListener('ended', () => { resetBar(); if (activePlayer && activePlayer.id === a.id) activePlayer = null; });
      audioEl.addEventListener('error', () => toastError('音频播放失败'));
    }
    try { await audioEl.play(); playBtn.textContent = '⏸'; }
    catch (e) { toastError('播放失败：' + e.message); return; }
    activePlayer = {
      id: a.id,
      stop: () => { try { audioEl.pause(); } catch (e) { } resetBar(); }
    };
    cancelAnimationFrame(raf); frame();
  }
  prog.addEventListener('input', e => {
    if (!audioEl) return;
    audioEl.currentTime = dur() * (Number(e.target.value) / 1000);
  });
  return toggle;
}

export function renderAudioList(audios, onRemove, onRecord) {
  const list = el('div', { style: { marginTop: '4px' } });
  let manageMode = false;
  const selected = new Set();
  const cbRefs = new Map();
  const currentPointId = audios.length ? audios[0].pointId : null;

  const mini = (txt, fn, color) => el('button', {
    class: 'btn btn-sm btn-ghost', text: txt,
    style: { padding: '2px 7px', height: '22px', minHeight: '22px', fontSize: '11px', flexShrink: '0', color: color || 'var(--text)' },
    onClick: fn
  });
  const recordBtn = mini('🎙 口述背诵', () => { if (typeof onRecord === 'function') onRecord(); }, 'var(--primary)');
  const manageBtn = mini('⚙️ 管理', () => { manageMode = !manageMode; if (!manageMode) selected.clear(); render(); });
  const batchBar = el('div', { style: { display: 'none', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } });
  batchBar.appendChild(mini('全选', () => setAll(true)));
  batchBar.appendChild(mini('非全选', () => setAll(false)));
  batchBar.appendChild(mini('删除', () => batchDelete(), 'var(--danger)'));
  batchBar.appendChild(mini('复制粘贴至…', () => batchCopy()));
  batchBar.appendChild(mini('移动至…', () => batchMove()));
  // 口述背诵在管理按钮前面，二者同用 mini 样式，大小一致
  const toolbar = el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', marginBottom: '4px' } }, [recordBtn, manageBtn, batchBar]);
  list.appendChild(toolbar);
  const rowsWrap = el('div');
  list.appendChild(rowsWrap);

  function setAll(on) {
    audios.forEach(a => {
      if (on) selected.add(a.id); else selected.delete(a.id);
      const cb = cbRefs.get(a.id); if (cb) cb.checked = on;
    });
  }
  function batchDelete() {
    if (!selected.size) return toastError('请先勾选录音');
    confirmBox({ title: '删除录音', message: `将永久删除选中的 ${selected.size} 条录音，无法恢复。确定继续吗？`, danger: true, confirmText: '删除' }).then(ok => {
      if (!ok) return;
      stopActivePlayer();
      selected.forEach(id => removeAudio(id, currentPointId));
      toastSuccess(`已删除 ${selected.size} 条录音`);
      onRemove && onRemove();
    });
  }
  function batchCopy() {
    if (!selected.size) return toastError('请先勾选录音');
    showPointPicker({
      title: `📄 复制 ${selected.size} 条录音粘贴至…`, excludePointId: currentPointId,
      onConfirm: async (pid) => {
        let ok = 0;
        for (const id of selected) {
          try { const r = await copyAudioToPoint(id, pid); if (r) ok++; } catch (e) { }
        }
        if (ok) toastSuccess(`已复制 ${ok} 条录音`);
        else toastError('已取消复制');
        onRemove && onRemove();
      }
    });
  }
  function batchMove() {
    if (!selected.size) return toastError('请先勾选录音');
    showPointPicker({
      title: `🚚 移动 ${selected.size} 条录音至…`, excludePointId: currentPointId,
      onConfirm: (pid) => {
        let ok = 0;
        for (const id of selected) { try { moveAudioToPoint(id, pid); ok++; } catch (e) { } }
        toastSuccess(`已移动 ${ok} 条录音`);
        onRemove && onRemove();
      }
    });
  }
  function beginRename(a, nameEl) {
    const input = el('input', {
      type: 'text', value: a.name || '录音',
      style: { flex: '1', minWidth: '0', fontSize: '12px', padding: '2px 4px', border: '1px solid var(--primary)', borderRadius: '4px', background: 'var(--bg)', color: 'var(--text)' }
    });
    nameEl.replaceWith(input);
    input.focus(); input.select();
    let done = false;
    const commit = async (save) => {
      if (done) return; done = true;
      if (save) {
        const finalName = await renameAudio(a.id, input.value);
        if (finalName) a.name = finalName; // 查重弹窗取消时保持原名
      }
      // 平板触摸：失焦常发生在点别的按钮之前，若此处 render() 重建整表会吞掉那次点击。
      // 只把输入框换回名称节点，保留其余按钮 DOM。
      if (input.isConnected) {
        nameEl.textContent = '🎙 ' + (a.name || '录音');
        input.replaceWith(nameEl);
      }
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(true); }
      else if (e.key === 'Escape') { e.preventDefault(); commit(false); }
    });
    input.addEventListener('blur', () => commit(true));
  }

  function render() {
    // 重建列表前停掉当前播放，避免旧播放条 DOM 被销毁后音频失控
    stopActivePlayer();
    manageBtn.style.display = audios.length ? '' : 'none';
    manageBtn.textContent = manageMode ? '✅ 完成管理' : '⚙️ 管理';
    batchBar.style.display = manageMode && audios.length ? 'flex' : 'none';
    rowsWrap.innerHTML = '';
    if (!audios.length) {
      rowsWrap.appendChild(el('div', { style: { fontSize: '12px', color: 'var(--text-2)', padding: '4px 0' }, text: '还没有录音' }));
      return;
    }
    audios.forEach(a => {
      const row = el('div', { style: { padding: '3px 2px', borderBottom: '1px solid rgba(0,0,0,.05)' } });
      const head = el('div', { style: { display: 'flex', alignItems: 'center', gap: '5px', minHeight: '24px' } });

      const cb = el('input', {
        type: 'checkbox', checked: selected.has(a.id),
        style: { margin: 0, cursor: 'pointer', flexShrink: '0', display: manageMode ? '' : 'none' },
        onChange: e => { if (e.target.checked) selected.add(a.id); else selected.delete(a.id); }
      });
      cbRefs.set(a.id, cb);
      head.appendChild(cb);

      const nameEl = el('span', {
        text: '🎙 ' + (a.name || '录音'), title: '点击重命名',
        style: { fontSize: '12px', cursor: 'text', flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        onClick: () => beginRename(a, nameEl)
      });
      head.appendChild(nameEl);
      head.appendChild(el('span', { text: formatMs(a.durationMs), style: { fontSize: '11px', color: 'var(--text-2)', flexShrink: '0' } }));
      head.appendChild(el('button', { class: 'btn btn-sm btn-ghost', text: 'ⓘ', title: '查看详情', style: { padding: '0 5px', height: '20px', minHeight: '20px', fontSize: '11px' }, onClick: () => showAudioDetail(a) }));

      const playBtn = el('button', { class: 'btn btn-sm btn-ghost', text: '▶', title: '播放/暂停', style: { padding: '0 6px', height: '20px', minHeight: '20px', fontSize: '11px' } });
      head.appendChild(playBtn);
      head.appendChild(el('button', {
        class: 'btn btn-sm btn-danger', text: '✕', title: '删除',
        style: { padding: '0 6px', height: '20px', minHeight: '20px', fontSize: '11px' },
        onClick: async () => {
          if (await confirmBox({ title: '删除录音', message: '删除后无法恢复', danger: true, confirmText: '删除' })) {
            stopActivePlayer(); removeAudio(a.id, a.pointId); onRemove && onRemove();
          }
        }
      }));

      const waveBar = el('div', { style: { display: 'none', alignItems: 'center', gap: '6px', padding: '2px 0 4px ' + (manageMode ? '20px' : '0') } });
      row.appendChild(head);
      row.appendChild(waveBar);
      rowsWrap.appendChild(row);
      const toggle = buildPlayer(a, playBtn, waveBar);
      playBtn.addEventListener('click', toggle);
    });
  }
  render();
  return list;
}