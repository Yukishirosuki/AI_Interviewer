// AI 面试官 · 表达版 — WeChat-chat interview (no follow-up)
// Flow: intro -> round1 chat (interviewer speaks, countdown, auto-record,
//        silence-5s auto-stop) -> batch diagnosis (round 1, 4-layer) ->
//        round2 chat (prompt card per Q; background diagnosis, ask next immediately)
//        -> round2 review (improvement / remaining / practice).

const $ = (s) => document.querySelector(s);
const API = '/api';

// ---- state ----
let questions = [];
let sessionQuestions = [];
let sessionIdx = 0;
let phase = 'round1'; // round1 | round2
let round1Ans = [];   // [{question, followup, transcript, durationSec, diag}]
let round2Ans = [];
// round2 background diagnosis promises, collected so the review waits for them
let round2DiagPromises = [];
let recording = false;
let asrProvider = 'webspeech';

// Web Speech
let recognition = null;
let speechResults = [];
let speechStarted = 0;

// Web Audio for silence detection
let audioCtx = null;
let analyser = null;
let micStream = null;
let lastVoiceTime = 0;
let countdownTimer = null;

// live transcript bubble
let liveBubbleEl = null;
let silenceCheckActive = false;
let finishing = false;

const SILENCE_MS = 5000;
const COUNTDOWN_S = 3;

// ---- boot ----
async function boot() {
  const cfg = await (await fetch(API + '/config')).json();
  asrProvider = cfg.asrProvider || 'webspeech';
  $('#asr-badge').textContent = 'ASR: ' + asrProvider;
  const resp = await (await fetch(API + '/questions')).json();
  questions = resp.questions;
  showScreen('intro');
}

function showScreen(name) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  const el = $('#screen-' + name);
  if (el) el.classList.add('active');
}

// ---- start session: pick 3 questions (rotate across the bank) ----
function startSession() {
  const sessionNum = parseInt(localStorage.getItem('af_session_count') || '0', 10);
  const startIdx = (sessionNum * 3) % questions.length;
  sessionQuestions = [];
  for (let i = 0; i < 3; i++) sessionQuestions.push(questions[(startIdx + i) % questions.length]);
  sessionIdx = 0;
  phase = 'round1';
  round1Ans = [];
  round2Ans = [];
  round2DiagPromises = [];
  $('#session-badge').textContent = '第 ' + (sessionNum + 1) + ' 场';
  openChat('chat');
}

function openChat(which) {
  const body = which === 'chat' ? $('#chat-body') : $('#chat-body2');
  body.innerHTML = '';
  showScreen(which);
  if (phase === 'round2') askCurrentQuestionR2(which);
  else askCurrentQuestion(which);
}

// ---- messaging ----
function addMsg(body, who, html, extra = {}) {
  const row = document.createElement('div');
  row.className = 'msg-row ' + (who === 'me' ? 'me' : 'ai');
  row.innerHTML = `${who === 'ai' ? '<div class="msg-avatar">面</div>' : ''}<div class="msg-bubble"><div class="msg-text">${html}</div>${extra.foot ? `<div class="msg-foot">${extra.foot}</div>` : ''}</div>`;
  body.appendChild(row);
  body.scrollTop = body.scrollHeight;
  return row;
}

function setStatus(which, text) {
  const sel = which === 'chat' ? '#screen-chat .chat-status' : '#screen-round2 .chat-status';
  const el = document.querySelector(sel);
  if (el) el.textContent = text;
}

// ---- TTS ----
async function speakText(text) {
  const r = await fetch(API + '/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  const d = await r.json();
  if (d.error) { console.warn('tts err', d.error); return; }
  const audio = new Audio(d.audioUrl || 'data:audio/mp3;base64,' + d.audio);
  try { await audio.play(); await new Promise(res => { audio.onended = res; }); }
  catch (e) { console.warn('audio play blocked', e.message); }
}

// ---- ask current question (NO follow-up) ----
async function askCurrentQuestion(which) {
  const q = sessionQuestions[sessionIdx];
  const body = which === 'chat' ? $('#chat-body') : $('#chat-body2');
  setStatus(which, '正在发问…');
  addMsg(body, 'ai', `${q.text}`);
  await speakText(q.text);
  startCountdown(which);
}

function startCountdown(which) {
  const timerBox = which === 'chat' ? $('#chat-timer') : $('#chat-timer2');
  const label = which === 'chat' ? $('#timer-label') : $('#timer-label2');
  const hint = which === 'chat' ? $('#timer-hint') : $('#timer-hint2');
  timerBox.hidden = false;
  let n = COUNTDOWN_S;
  label.textContent = n;
  hint.textContent = '请思考，倒计时后开始录音';
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    n--;
    if (n > 0) label.textContent = n;
    else {
      clearInterval(countdownTimer);
      timerBox.hidden = true;
      startAutoRecord(which);
    }
  }, 1000);
}

// ---- auto-record with silence detection ----
async function startAutoRecord(which) {
  const statusEl = which === 'chat' ? $('#rec-status') : $('#rec-status2');
  statusEl.textContent = '录音中…（停止说话 ' + (SILENCE_MS / 1000) + ' 秒自动结束）';
  silenceCheckActive = false;
  recording = true;
  liveBubbleEl = null;
  speechResults = [];
  speechStarted = Date.now();
  startWebSpeech(which);

  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    audioCtx.createMediaStreamSource(micStream).connect(analyser);
    lastVoiceTime = Date.now();
    silenceCheckActive = true;
    const buf = new Uint8Array(analyser.frequencyBinCount);
    const check = () => {
      if (!recording || !silenceCheckActive) return;
      analyser.getByteTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i] - 128); if (v > peak) peak = v; }
      if (peak > 12) lastVoiceTime = Date.now();
      else if (Date.now() - lastVoiceTime > SILENCE_MS) { silenceCheckActive = false; finishRecording(which); return; }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  } catch (e) {
    console.error('mic err', e);
    statusEl.textContent = '无法访问麦克风';
  }
}

function startWebSpeech(which) {
  if (!('webkitSpeechRecognition' in window) && !('SpeechRecognition' in window)) return;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  recognition = new SR();
  recognition.lang = 'zh-CN';
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.onresult = (ev) => {
    if (!recording) return; // drop late results after we stopped
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) {
        const txt = r[0].transcript;
        const last = speechResults[speechResults.length - 1];
        if (last && last.text === txt) continue;
        const t = (Date.now() - speechStarted) / 1000;
        speechResults.push({ text: txt, t0: Math.max(0, t - txt.length / 4) });
        updateLiveTranscript(which);
      }
    }
  };
  recognition.onerror = (e) => console.warn('speech err', e.error);
  try { recognition.start(); } catch {}
}

function updateLiveTranscript(which) {
  const body = which === 'chat' ? $('#chat-body') : $('#chat-body2');
  const txt = speechResults.map(r => r.text).join('');
  if (!liveBubbleEl) {
    const row = addMsg(body, 'me', txt, { foot: '' });
    liveBubbleEl = row.querySelector('.msg-text');
  } else {
    liveBubbleEl.textContent = txt;
  }
  body.scrollTop = body.scrollHeight;
}

function stopWebSpeech() {
  if (recognition) {
    recognition.onresult = null;   // ignore any late results
    recognition.onerror = null;
    try { recognition.stop(); } catch {}
    recognition = null;
  }
}

function finishRecording(which) {
  if (!recording || finishing) return;
  finishing = true;
  recording = false;       // set BEFORE reading transcript so late onresult is dropped
  silenceCheckActive = false;
  stopWebSpeech();
  const statusEl = which === 'chat' ? $('#rec-status') : $('#rec-status2');
  statusEl.textContent = '已记录';
  if (micStream) { micStream.getTracks().forEach(t => t.stop()); micStream = null; }
  if (audioCtx) { try { audioCtx.close(); } catch {} audioCtx = null; }
  clearInterval(countdownTimer);

  const transcript = getTranscript();
  if (!transcript.trim()) {
    addMsg(which === 'chat' ? $('#chat-body') : $('#chat-body2'), 'ai', '<span class="muted">没有听到有效语音，请重新作答。</span>');
    finishing = false;
    askCurrentQuestion(which);
    return;
  }
  onAnswerRecorded(which, transcript);
  setTimeout(() => { finishing = false; }, 300);
}

function getTranscript() {
  return speechResults.map(r => r.text).join('');
}
function captureDuration() {
  return (Date.now() - speechStarted) / 1000;
}

// ---- what to do with a recorded answer ----
function onAnswerRecorded(which, transcript) {
  const body = which === 'chat' ? $('#chat-body') : $('#chat-body2');
  const q = sessionQuestions[sessionIdx];
  const dur = captureDuration();
  // finalize the live bubble (reuse it; do NOT create a duplicate)
  if (liveBubbleEl) {
    liveBubbleEl.textContent = transcript;
    const row = liveBubbleEl.closest('.msg-row');
    const foot = document.createElement('div');
    foot.className = 'msg-foot';
    foot.textContent = `约 ${Math.round(dur)} 秒`;
    row.appendChild(foot);
  } else {
    addMsg(body, 'me', transcript, { foot: `约 ${Math.round(dur)} 秒` });
  }
  liveBubbleEl = null;

  if (phase === 'round1') {
    round1Ans.push({ question: q.text, followup: q.followup || null, transcript, durationSec: dur });
    nextQuestion(which);
  } else {
    // round2: start diagnosis in the BACKGROUND; ask the next question immediately,
    // so there's no long pause between answers.
    const idx = sessionIdx;
    const p = diagnoseOne(which, q, transcript, dur, idx);
    round2DiagPromises.push(p);
    nextQuestionR2(which);
  }
}

function nextQuestion(which) {
  sessionIdx++;
  if (sessionIdx < 3) askCurrentQuestion(which);
  else runBatchDiagnosis();
}

function nextQuestionR2(which) {
  sessionIdx++;
  if (sessionIdx < 3) askCurrentQuestionR2(which);
  else runRound2Review();
}

async function runRound2Review() {
  // wait for all background round2 diagnoses to land so every Q is present
  await Promise.all(round2DiagPromises).catch(() => {});
  showScreen('review');
  $('#rev-loading').hidden = false;
  $('#review').hidden = true;
  const revs = [];
  for (let i = 0; i < 3; i++) {
    const before = round1Ans[i];
    const after = round2Ans[i];
    if (after) {
      try {
        const rev = await (await fetch(API + '/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: before.question, followup: before.followup, before: before.diag, after: after.diag }) })).json();
        revs.push({ q: before.question, rev });
      } catch (e) { console.error('review err', e.message); }
    }
  }
  $('#rev-loading').hidden = true;
  $('#review').hidden = false;
  const list = $('#review-list');
  list.innerHTML = '';
  revs.forEach((item, i) => {
    const r = item.rev;
    const delta = (r.score?.after ?? 0) - (r.score?.before ?? 0);
    const dirColor = delta > 0 ? 'var(--green)' : delta < 0 ? 'var(--red)' : 'var(--muted)';
    const card = document.createElement('div');
    card.className = 'diag-card';
    card.innerHTML = `
      <div class="diag-head">
        <div class="diag-num">Q${i + 1}</div>
        <div class="diag-q"><b>${item.q}</b></div>
        <div class="diag-score" style="color:${dirColor}">${r.score?.after ?? '—'}<span class="diag-score-label">扣题 ${delta > 0 ? '+' + delta : delta}</span></div>
      </div>
      <div class="diag-block">
        <div class="dm-lab">📈 相较第一轮的提升</div>
        ${(r.improved || []).map(x => `<div class="gap-item" style="border-left-color:var(--green)"><div>${x}</div></div>`).join('') || '<div class="muted-sm">——</div>'}
      </div>
      <div class="diag-block">
        <div class="dm-lab">⚠️ 仍存在的不足</div>
        ${(r.remaining || []).map(x => `<div class="gap-item"><div>${x}</div></div>`).join('') || '<div class="muted-sm">——</div>'}
      </div>
      <div class="diag-block prescription">
        <div class="dm-lab">🎯 今天下去练什么</div>
        <div class="presc-text">${r.practice || ''}</div>
      </div>
    `;
    list.appendChild(card);
  });
}

async function diagnoseOne(which, q, transcript, dur, idx) {
  try {
    const d = await diagnoseQuestion(transcript, q.text, q.followup || null, q.expect || null, dur);
    round2Ans[idx] = { question: q.text, followup: q.followup || null, transcript, durationSec: dur, diag: d };
  } catch (e) {
    console.error('round2 diag err', e.message);
  }
}

// ---- batch diagnosis (round 1) ----
async function runBatchDiagnosis() {
  showScreen('diagnosis');
  $('#loading').hidden = false;
  $('#analysis').hidden = true;
  // guard: if a question produces no transcript, fill a placeholder so the
  // batch still completes instead of hanging the whole screen.
  const results = await Promise.all(
    round1Ans.map(a => {
      if (!a.transcript || !a.transcript.trim()) {
        return { on_topic: { score: 0 }, content_gaps: [], prescription: '', delivery: {} };
      }
      return diagnoseQuestion(a.transcript, a.question, a.followup, a.expect, a.durationSec)
        .catch(err => {
          console.error('batch diag fail for', a.question, err.message);
          return { on_topic: { score: 0, summary: '这一题的诊断失败，请重试。' }, content_gaps: [], prescription: '', delivery: {} };
        });
    })
  );
  results.forEach((d, i) => { round1Ans[i].diag = d; });
  $('#loading').hidden = true;
  $('#analysis').hidden = false;
  const cont = $('#diag-list');
  cont.innerHTML = '';
  round1Ans.forEach((a, i) => cont.appendChild(renderDiagCard(a, i)));
}

async function diagnoseQuestion(transcript, question, followup, expect, dur) {
  const body = { question, followup: followup || null, transcript, timeline: [], durationSec: dur, expect: expect || undefined };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000); // 45s cap so the UI never hangs
  try {
    const resp = await fetch(API + '/diagnose', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    const data = await resp.json();
    if (data.error) throw new Error(data.error);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// ---- render round-1 diag card ----
function renderDiagCard(a, idx) {
  const d = a.diag || {};
  const ot = d.on_topic;
  const barColor = ot && ot.score != null ? (ot.score >= 85 ? 'var(--green)' : ot.score >= 60 ? 'var(--amber)' : 'var(--red)') : 'var(--muted)';
  const del = d.delivery || {};
  const gaps = (d.content_gaps || []).filter(g => g && g.issue);
  const cause = d.cause;
  const causeLabel = cause ? ({ unorganized: '组织不清', missed_intent: '答偏了', not_known: '没准备到' }[cause.type] || cause.type) : '';
  const card = document.createElement('div');
  card.className = 'diag-card';
  card.innerHTML = `
    <div class="diag-head">
      <div class="diag-num">Q${idx + 1}</div>
      <div class="diag-q"><b>${a.question}</b></div>
      <div class="diag-score" style="color:${barColor}">${ot && ot.score != null ? ot.score : '—'}<span class="diag-score-label">扣题</span></div>
    </div>
    ${ot && ot.summary ? `<div class="diag-summary">${ot.summary}</div>` : ''}
    <details class="raw-transcript"><summary>查看原始转写</summary>
      <div class="raw-transcript-text">${a.transcript}</div>
      ${del.filler_top && del.filler_top.length ? `<div class="asr-note">ASR 标注：口头语 ${del.filler_top.join('、')}；语速约 ${del.wpm || '—'} 字/分；${del.pause_count ? '长停顿 ' + del.pause_count + ' 次' : '无超 2 秒停顿'}。</div>` : ''}
    </details>
    <div class="diag-block">
      <div class="dm-lab">📊 表达指标</div>
      <div class="diag-metrics">
        ${del.filler_top && del.filler_top.length ? `<div class="chip">口头语 ${del.filler_top.join('、')}</div>` : ''}
        ${del.wpm ? `<div class="chip">语速 ${del.wpm} 字/分</div>` : ''}
        ${del.pause_count ? `<div class="chip">停顿 ${del.pause_count} 次</div>` : ''}
        ${del.logic_count === 0 && del.chars > 40 ? `<div class="chip warn">几乎无逻辑连接词</div>` : ''}
      </div>
      ${del.notes ? `<div class="diag-note">${del.notes}</div>` : ''}
    </div>
    <div class="diag-block">
      <div class="dm-lab">🎯 内容漏点</div>
      ${gaps.length ? gaps.map(g => `<div class="gap-item ${g.severity === 'low' ? 'low' : ''}"><div><strong>${g.issue}</strong><span class="sev ${g.severity === 'low' ? 'low' : ''}">${g.severity || ''}</span></div>${g.quote ? `<div class="gap-quote">“${g.quote}”</div>` : ''}</div>`).join('') : '<div class="muted-sm">未发现明显漏点</div>'}
    </div>
    <div class="diag-block">
      <div class="dm-lab">🔍 病因判断</div>
      ${cause ? `<span class="cause-type">${causeLabel}</span> ${cause.interviewer_view || ''}` : ''}
    </div>
    <div class="diag-block prescription">
      <div class="dm-lab">💊 今晚就练这一条</div>
      <div class="presc-text">${d.prescription || ''}</div>
    </div>
  `;
  return card;
}

// ---- ROUND 2: prompt card (simplified), ask next immediately ----
function askCurrentQuestionR2(which) {
  const q = sessionQuestions[sessionIdx];
  const prior = round1Ans[sessionIdx];
  const body = $('#chat-body2');
  const d = prior.diag || {};
  const del = d.delivery || {};
  setStatus('round2', '第 2 轮 · 带提示重答');
  addMsg(body, 'ai', `${q.text}`);

  const items = [];
  const gaps = (d.content_gaps || []).filter(g => g && g.issue);
  if (del.logic_count === 0 && del.chars > 40) items.push('别再用“然后”串联，改用“首先/其次/最后”');
  const topGaps = gaps.slice(0, 2);
  if (topGaps.length) items.push('补上：' + topGaps.map(g => g.issue.replace(/^.*?面试官问的是/, '').replace(/^.*?答到点的部分只有/, '')).join('；'));
  if (d.checklist && d.checklist.length) items.push('至少给出一个数字：' + (d.checklist.filter(c => /数字|量|率|时间|秒|QPS|用户/.test(c))[0] || d.checklist[0]));
  if (del.filler_top && del.filler_top.length) items.push('去掉口头语：' + del.filler_top.join('、'));
  const final = items.slice(0, 5);

  addMsg(body, 'ai', `
    <div class="prompt-card">
      <div class="prompt-card-title">💡 这次记住：</div>
      <ul>${final.length ? final.map(i => `<li>${i}</li>`).join('') : '<li>按上一轮建议的结构重新答一遍</li>'}</ul>
    </div>
  `);

  speakText(q.text).then(() => startCountdown('round2'));
}

// ---- events ----
document.addEventListener('DOMContentLoaded', boot);
$('#btn-start').onclick = () => startSession();
$('#btn-go-round2').onclick = () => { phase = 'round2'; sessionIdx = 0; openChat('round2'); };
$('#btn-replay').onclick = () => startSession();
