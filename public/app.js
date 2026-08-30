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
  // if any round-2 answer still lacks a diagnosis (background fail/timeout), retry now
  for (let i = 0; i < 3; i++) {
    if (round1Ans[i] && !round2Ans[i]) {
      const a = round1Ans[i];
      try {
        const d = await diagnoseQuestion(a.transcript, a.question, a.followup, a.expect, a.durationSec);
        round2Ans[i] = { question: a.question, followup: a.followup || null, transcript: a.transcript, durationSec: a.durationSec, diag: d };
      } catch (e) { console.error('round2 re-diagnose fail for Q' + (i + 1), e.message); }
    }
  }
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
      } catch (e) {
        console.error('review err', e.message);
        // still show a card so the question is not silently dropped
        revs.push({ q: before.question, rev: { improved: [], remaining: [], practice: '这一题的重答分析暂时失败了，请重试或换一题。', score: { before: before.diag?.on_topic?.score ?? null, after: after.diag?.on_topic?.score ?? null } } });
      }
    } else {
      // round-2 answer for this question never got diagnosed (background timeout/fail).
      // Show a clear placeholder so the review shows all 3 questions.
      revs.push({ q: before.question, rev: { improved: [], remaining: [], practice: '第 2 轮这一题的诊断没有完成，请重试该题。', score: { before: before.diag?.on_topic?.score ?? null, after: null } } });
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
  // persist each question's round-1 record for the summary/review tabs
  recordToHistory();
}

async function diagnoseQuestion(transcript, question, followup, expect, dur) {
  const body = { question, followup: followup || null, transcript, timeline: [], durationSec: dur, expect: expect || undefined };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000); // 90s cap; in round 2 this runs in the background so it doesn't block the UI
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

// ============================================================
//  HISTORY / SUMMARY / REVIEW BANK
//  Cross-session learning data, stored in localStorage.
// ============================================================
const HISTORY_KEY = 'af_history';   // array of per-question records
const SESSION_KEY = 'af_session_count';

function getHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); }
  catch { return []; }
}
function setHistory(h) { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); }

// Record each round-1 answer from the current session into history.
// Called after round-1 batch diagnosis completes.
function recordToHistory() {
  const hist = getHistory();
  round1Ans.forEach(a => {
    if (!a || !a.diag) return;
    const d = a.diag;
    hist.push({
      at: Date.now(),
      session: parseInt(localStorage.getItem(SESSION_KEY) || '0', 10),
      question: a.question,
      category: (sessionQuestions.find(q => q.text === a.question) || {}).category || '其他',
      transcript: a.transcript,
      score: d.on_topic?.score ?? 0,
      wpm: d.delivery?.wpm ?? 0,
      filler_top: d.delivery?.filler_top || [],
      filler_count: d.delivery?.filler_count ?? 0,
      logic_count: d.delivery?.logic_count ?? 0,
      gaps: (d.content_gaps || []).map(g => g.issue),
      cause: d.cause?.type || null,
      prescription: d.prescription || '',
    });
  });
  setHistory(hist);
  // this session is now recorded; bump the counter so the next session gets a new number
  bumpSessionCount();
}

// count sessions completed: update when a session finishes
function bumpSessionCount() {
  localStorage.setItem(SESSION_KEY, String(parseInt(localStorage.getItem(SESSION_KEY) || '0', 10) + 1));
}

// ---- TAB NAVIGATION ----
function switchView(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  // when opening summary/review bank, render fresh from history
  if (name === 'summary') renderSummary();
  if (name === 'reviewbank') renderReviewBank();
}

// rate-style label for a score
function scoreColor(s) {
  return s >= 85 ? 'var(--green)' : s >= 60 ? 'var(--amber)' : 'var(--red)';
}

// ---- render summary tab ----
function renderSummary() {
  const hist = getHistory();
  const empty = $('#summary-empty'), content = $('#summary-content');
  if (!hist.length) { empty.hidden = false; content.hidden = true; return; }
  empty.hidden = true; content.hidden = false;

  // 1) per-session average curve (group by session)
  const bySession = {};
  hist.forEach(h => {
    bySession[h.session] = bySession[h.session] || { count: 0, total: 0 };
    bySession[h.session].count++;
    bySession[h.session].total += h.score;
  });
  const sessions = Object.keys(bySession).map(Number).sort((a, b) => a - b)
    .map(s => ({ session: s, score: Math.round(bySession[s].total / bySession[s].count) }));
  renderCurve(sessions, $('#curve-chart'), $('#curve-note'), $('#session-badge'));

  // 2) frequent issues (filler words, logic missing, common gaps, causes)
  const issues = $('#summary-issues');
  // aggregate fillers
  const fillerAgg = {};
  hist.forEach(h => (h.filler_top || []).forEach(f => {
    const w = f.replace(/×\d+$/, '');
    const c = parseInt((f.match(/×(\d+)/) || [])[1] || '0', 10) || 0;
    fillerAgg[w] = (fillerAgg[w] || 0) + c;
  }));
  const topFillers = Object.entries(fillerAgg).sort((a, b) => b[1] - a[1]).slice(0, 5);
  // logic missing
  const logicMissCount = hist.filter(h => h.logic_count === 0 && (h.transcript || '').length > 40).length;
  const totalWithText = hist.filter(h => (h.transcript || '').length > 40).length;
  // common gaps
  const gapAgg = {};
  hist.forEach(h => (h.gaps || []).forEach(g => {
    // keep the "issue" essence, strip the long framing
    const key = g.replace(/^.*?面试官问的是/, '').replace(/，你回答的是.*?$/, '').slice(0, 24);
    gapAgg[key] = (gapAgg[key] || 0) + 1;
  }));
  const topGaps = Object.entries(gapAgg).sort((a, b) => b[1] - a[1]).slice(0, 5);
  // causes
  const causeAgg = {};
  hist.forEach(h => { if (h.cause) causeAgg[h.cause] = (causeAgg[h.cause] || 0) + 1; });
  const causeLabel = { unorganized: '组织不清', missed_intent: '答偏了', not_known: '没准备到' };

  issues.innerHTML = `
    <div class="issue-grid">
      <div class="issue-card">
        <div class="issue-label">高频口头语</div>
        ${topFillers.length ? topFillers.map(([w, c]) => `<div class="issue-row"><span class="iss">${w}</span><span class="count">×${c}</span></div>`).join('') : '<div class="muted-sm">暂无</div>'}
      </div>
      <div class="issue-card">
        <div class="issue-label">逻辑连接词</div>
        <div class="issue-row"><span class="iss">缺失</span><span class="count">${logicMissCount}/${totalWithText || '—'} 次</span></div>
        <div class="muted-sm" style="margin-top:6px">几乎不用“首先/其次/所以”，全靠“然后”</div>
      </div>
      <div class="issue-card">
        <div class="issue-label">高频内容漏点</div>
        ${topGaps.length ? topGaps.map(([g, c]) => `<div class="issue-row"><span class="iss">${g}</span><span class="count">×${c}</span></div>`).join('') : '<div class="muted-sm">暂无</div>'}
      </div>
      <div class="issue-card">
        <div class="issue-label">主要病因</div>
        ${Object.entries(causeAgg).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, c]) => `<div class="issue-row"><span class="iss">${causeLabel[k] || k}</span><span class="count">×${c}</span></div>`).join('') || '<div class="muted-sm">暂无</div>'}
      </div>
    </div>
  `;

  // 3) per-category average
  const catAgg = {};
  hist.forEach(h => {
    if (!h.category) return;
    catAgg[h.category] = catAgg[h.category] || { count: 0, total: 0 };
    catAgg[h.category].count++;
    catAgg[h.category].total += h.score;
  });
  const catEl = $('#summary-categories');
  catEl.innerHTML = Object.entries(catAgg).map(([cat, v]) => {
    const avg = Math.round(v.total / v.count);
    return `<div class="cat-row"><span class="cat-name">${cat}</span><div class="cat-bar"><div style="width:${avg}%;background:${scoreColor(avg)}"></div></div><span class="cat-score" style="color:${scoreColor(avg)}">${avg}</span></div>`;
  }).join('');
}

// ---- render review bank tab ----
function renderReviewBank() {
  const hist = getHistory();
  const low = hist.filter(h => h.score < 60);
  const empty = $('#reviewbank-empty'), list = $('#reviewbank-list');
  if (!low.length) { empty.hidden = false; list.innerHTML = ''; return; }
  empty.hidden = true;

  // group by category
  const byCat = {};
  low.forEach(h => {
    (byCat[h.category] = byCat[h.category] || []).push(h);
  });

  list.innerHTML = Object.entries(byCat).map(([cat, items]) => `
    <div class="panel">
      <div class="panel-title">${cat} · ${items.length} 题</div>
      ${items.map(it => `
        <details class="bank-item">
          <summary>
            <span class="bank-q">${it.question}</span>
            <span class="bank-score" style="color:${scoreColor(it.score)}">${it.score}分</span>
          </summary>
          <div class="bank-detail">
            <div class="bank-section"><div class="dm-lab">你的原话</div><div class="bank-transcript">${it.transcript || '—'}</div></div>
            <div class="bank-section"><div class="dm-lab">内容漏点</div><div>${(it.gaps || []).slice(0, 3).map(g => `• ${g}`).join('<br>') || '—'}</div></div>
            <div class="bank-section"><div class="dm-lab">💊 当时的处方</div><div>${it.prescription || '—'}</div></div>
            <div class="bank-section"><div class="dm-lab">📊 表达</div><div>${it.filler_top && it.filler_top.length ? '口头语 ' + it.filler_top.join('、') : ''}${it.wpm ? ' · 语速 ' + it.wpm + ' 字/分' : ''}</div></div>
          </div>
        </details>
      `).join('')}
    </div>
  `).join('');
}

// ---- render the score curve (reused for summary) ----
function renderCurve(sessions, chart, note, badge) {
  const W = 640, H = 220, pad = 30;
  if (sessions.length < 1) {
    chart.innerHTML = '<div class="muted">数据还太少。</div>';
    if (note) note.textContent = '';
    return;
  }
  const xs = sessions.map((_, i) => pad + (i * (W - 2 * pad) / Math.max(1, sessions.length - 1)));
  const maxY = Math.max(100, ...sessions.map(s => s.score));
  const y = (v) => H - pad - (v / maxY) * (H - 2 * pad);
  let path = '';
  sessions.forEach((s, i) => path += (i === 0 ? 'M' : 'L') + xs[i].toFixed(1) + ',' + y(s.score).toFixed(1) + ' ');
  let dots = '';
  sessions.forEach((s, i) => dots += `<circle cx="${xs[i].toFixed(1)}" cy="${y(s.score).toFixed(1)}" r="5" fill="var(--accent)"/><text x="${xs[i].toFixed(1)}" y="${y(s.score).toFixed(1) - 10}" text-anchor="middle" fill="var(--text)" font-size="12">${s.score}</text>`);
  chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%"><line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="var(--border)"/><line x1="${pad}" y1="${pad}" x2="${pad}" y2="${H - pad}" stroke="var(--border)"/><path d="${path}" fill="none" stroke="var(--accent)" stroke-width="3"/>${dots}</svg>`;
  if (note) {
    const first = sessions[0].score, last = sessions[sessions.length - 1].score;
    note.innerHTML = `<b>首轮扣题分：${first} → ${last}</b>${last > first ? `，随训练上升 <span style="color:var(--green)">(+${last - first})</span>` : '。多练几场后趋势才清晰。'}（示意机制，真实纵向数据需数天验证。）`;
  }
  if (badge) badge.textContent = '已练 ' + sessions.length + ' 场';
}

// ---- tab event binding ----
document.querySelectorAll('.tab').forEach(t => {
  t.onclick = () => switchView(t.dataset.view);
});

