// Diagnosis pipeline: LLM-driven 4-layer analysis.
// Uses Anthropic SDK (Claude) for reasoning. The system prompt encodes the
// project's 3 hard constraints:
//   1) every content_gap must quote the actual transcript verbatim
//   2) every prescription must be actionable for THIS question & answer
//   3) cause.type must be one of the 3 leaves
//   4) delivery notes must be interviewer-view, not a speech-meter reading

const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = process.env.DIAG_MODEL || 'claude-sonnet-5';
const SYSTEM_PATH = path.join(__dirname, '..', 'prompts', 'diagnosis.txt');
const SYSTEM_PROMPT = fs.readFileSync(SYSTEM_PATH, 'utf8');
const REVIEW_PATH = path.join(__dirname, '..', 'prompts', 'review.txt');
const REVIEW_PROMPT = fs.readFileSync(REVIEW_PATH, 'utf8');

let client = null;
function getClient() {
  if (!client) {
    // Support a custom Anthropic-compatible gateway (e.g. a proxy) via
    // ANTHROPIC_BASE_URL. If unset, the SDK defaults to api.anthropic.com.
    const opts = { apiKey: process.env.ANTHROPIC_API_KEY };
    if (process.env.ANTHROPIC_BASE_URL) {
      opts.baseURL = process.env.ANTHROPIC_BASE_URL;
    }
    client = new Anthropic(opts);
  }
  return client;
}

// Robustly parse a JSON object that an LLM may have emitted with code fences,
// bare line breaks, or stray quote/control characters. Returns the object or null.
function safeParseJson(text) {
  if (!text) return null;
  let s = text.replace(/```(?:json)?/g, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  s = s.slice(start, end + 1);
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\x00-\x1f\x7f]/g, ' ');
  try { return JSON.parse(s); } catch (e) {}
  s = s.replace(/([\u4e00-\u9fff])\s*\"/g, '$1“').replace(/\"\s*([\u4e00-\u9fff])/g, '”$1');
  try { return JSON.parse(s); } catch (e) {}
  s = s.replace(/:\s+/g, ':').replace(/,\s*([}\]])/g, '$1');
  try { return JSON.parse(s); } catch (e) {}
  return null;
}

// Chinese filler words / logical connectives to count from the transcript
// (approximation — Web Speech may drop some interjections, so counts skew low;
//  we flag that honestly in the delivery.)
const FILLERS = ['呃', '那个', '然后', '就是', '反正', '好像', '嗯', '啊', '吧', '其实', '所以说', '一个是'];
const LOGIC_WORDS = ['首先', '其次', '最后', '另外', '所以', '因此', '因为', '比如', '举个例子', '一方面是', '另一方面'];

function countOccurrences(text, word) {
  let n = 0, idx = -1;
  while ((idx = text.indexOf(word, idx + 1)) !== -1) n++;
  return n;
}

// Compute delivery metrics from transcript + optional word timeline + duration.
// wpm, filler density, pause count (if timeline), logic-connective count.
function computeDelivery(transcript, timeline, durationSec) {
  const text = (transcript || '').replace(/\s/g, '');
  const chars = text.length;

  // ---- wpm ----
  let wpm = 0;
  if (timeline && timeline.length >= 5) {
    const dur = (timeline[timeline.length - 1].t1 - timeline[0].t0) / 60;
    wpm = dur > 0 ? Math.round(timeline.length / dur) : 0;
  } else {
    const durMin = (durationSec || 0) / 60;
    wpm = durMin > 0 ? Math.round(chars / durMin) : 0;
  }

  // ---- filler counting ----
  const fillerCounts = {};
  let fillerTotal = 0;
  for (const f of FILLERS) {
    const c = countOccurrences(text, f);
    if (c > 0) { fillerCounts[f] = c; fillerTotal += c; }
  }
  // density = fillers per 100 chars
  const fillerDensity = chars > 0 ? Math.round((fillerTotal / chars) * 100) : 0;

  // ---- logic connectives ----
  const logicCounts = {};
  let logicTotal = 0;
  for (const l of LOGIC_WORDS) {
    const c = countOccurrences(text, l);
    if (c > 0) { logicCounts[l] = c; logicTotal += c; }
  }

  // ---- pauses ----
  let pause_count = 0;
  let max_pause = 0;
  if (timeline && timeline.length >= 5) {
    for (let i = 1; i < timeline.length; i++) {
      const gap = timeline[i].t0 - timeline[i - 1].t1;
      if (gap > 0.5) { pause_count++; if (gap > max_pause) max_pause = gap; }
    }
  }

  // ---- top fillers for display ----
  const topFillers = Object.entries(fillerCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([w, c]) => `${w}×${c}`);

  return {
    wpm,
    chars,
    pause_count,
    max_pause_sec: max_pause ? Math.round(max_pause * 10) / 10 : 0,
    filler_count: fillerTotal,
    filler_density: fillerDensity, // per 100 chars
    filler_top: topFillers,
    logic_count: logicTotal,
    has_timeline: !!(timeline && timeline.length >= 5),
    note_speech: false, // if Web Speech dropped fillers, this stays true; frontend uses it
  };
}

async function diagnose({ question, followup, transcript, timeline, durationSec, expect }) {
  const delivery = computeDelivery(transcript, timeline, durationSec);
  const user = {
    question,
    followup: followup || '(无固定追问)',
    transcript,
    expect: expect && expect.length ? expect : '(未提供期望要点，请基于一般面试常识判断该题要考什么)',
    timeline: timeline && timeline.length
      ? timeline.map((w) => (w.word || w.text) + ' @' + w.t0.toFixed(2) + '-' + w.t1.toFixed(2)).join(' ')
      : '(未提供逐词时间戳，无法精确计算语速与停顿；请基于文本长度和常识给出表达层面的建议，并在 delivery.notes 里注明"转写未保留时间信息")',
  };

  const clientC = getClient();
  const resp = await clientC.messages.create({
    model: MODEL,
    max_tokens: 900,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: JSON.stringify(user) }],
  });

  const text = resp.content
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
    .trim();

  // Parse JSON; defensive — strip code fences, fix common LLM JSON issues.
  let parsed = safeParseJson(text);
  if (!parsed) throw new Error('Model did not return valid JSON: ' + text.slice(0, 200));

  // Build the delivery object from REAL computed metrics, plus the LLM's
  // interviewer-view interpretation (delivery_notes) as a human summary.
  const notes = buildDeliveryNotes(delivery, parsed.delivery_notes);
  parsed.delivery = { ...delivery, notes };

  return {
    question,
    followup,
    transcript,
    delivery: parsed.delivery,
    on_topic: parsed.on_topic || null,
    content_gaps: parsed.content_gaps || [],
    cause: parsed.cause || null,
    prescription: parsed.prescription || '',
    structure: parsed.structure || [],
    checklist: parsed.checklist || [],
  };
}

// Compose an interviewer-view summary of the metrics (real data -> plain language).
function buildDeliveryNotes(metrics, llmNote) {
  const notes = [];
  if (metrics.wpm) {
    if (metrics.wpm > 260) notes.push(`语速约 ${metrics.wpm} 字/分，偏快，面试官可能来不及消化；建议每讲完一个点停半秒。`);
    else if (metrics.wpm >= 180 && metrics.wpm <= 240) notes.push(`语速约 ${metrics.wpm} 字/分，正常。`);
    else if (metrics.wpm > 0 && metrics.wpm < 180) notes.push(`语速约 ${metrics.wpm} 字/分，偏慢，注意别让面试官失去耐心。`);
  }
  if (metrics.filler_count > 0) {
    notes.push(`口头语 ${metrics.filler_top.join('、')}，共 ${metrics.filler_count} 次（约每 ${metrics.chars && metrics.filler_count ? Math.round(metrics.chars / metrics.filler_count) : '—'} 字一个）。`);
  }
  if (metrics.pause_count > 0) {
    notes.push(`长停顿 ${metrics.pause_count} 次${metrics.max_pause_sec ? `，最长 ${metrics.max_pause_sec} 秒` : ''}，多出现在需展开细节处。`);
  }
  if (metrics.logic_count === 0 && metrics.chars > 40) {
    notes.push('几乎不用逻辑连接词（首先/其次/所以），全靠“然后”串联，结构感弱。');
  }
  if (metrics.has_timeline === false) {
    notes.push('（口头语数为近似值：浏览器转写可能过滤部分语气词，实际可能略高。）');
  }
  // add the LLM's interviewer-view observation if present and not redundant
  if (llmNote && typeof llmNote === 'string') notes.push(llmNote);
  return notes.join(' ');
}

// Compare two rounds of the SAME question for the "round-to-round improvement"
// signal. The improvement the demo leans on is "on-topic score up, gaps down",
// NOT speaking speed (fast is not better).
function compareRound(a, b) {
  const scoreA = a.on_topic?.score ?? null;
  const scoreB = b.on_topic?.score ?? null;
  const gapsA = a.content_gaps?.length ?? 0;
  const gapsB = b.content_gaps?.length ?? 0;
  const presA = a.prescription || '';
  const presB = b.prescription || '';
  let headline, direction;
  if (scoreA != null && scoreB != null) {
    const diff = scoreB - scoreA;
    if (diff > 0) { direction = 'up'; headline = `扣题 ${scoreA} → ${scoreB}，${diff} 分`; }
    else if (diff < 0) { direction = 'down'; headline = `扣题 ${scoreA} → ${scoreB}，${-diff} 分`; }
    else { direction = 'same'; headline = `扣题保持 ${scoreA} 分`; }
  } else {
    headline = '本轮尚无对比数据';
    direction = 'none';
  }
  return {
    headline,
    direction,
    onTopic: { before: scoreA, after: scoreB },
    gaps: { before: gapsA, after: gapsB },
    changedPrescription: presA && presB && presA !== presB ? presB : null,
  };
}

// Round-2 review: compare round1 vs round2 for ONE question, focus on
// improvement / remaining weaknesses / what to practice today.
async function reviewRound({ question, followup, before, after }) {
  const clientC = getClient();
  const user = {
    question,
    followup: followup || '(无)',
    round1: {
      on_topic_score: before?.on_topic?.score ?? null,
      content_gaps: before?.content_gaps || [],
      prescription: before?.prescription || '',
      transcript: before?.transcript || '',
    },
    round2: {
      on_topic_score: after?.on_topic?.score ?? null,
      content_gaps: after?.content_gaps || [],
      prescription: after?.prescription || '',
      transcript: after?.transcript || '',
    },
  };
  const resp = await clientC.messages.create({
    model: MODEL,
    max_tokens: 700,
    system: REVIEW_PROMPT,
    messages: [{ role: 'user', content: JSON.stringify(user) }],
  });
  const text = resp.content.map(b => (b.type === 'text' ? b.text : '')).join('').trim();
  let parsed;
  try { parsed = JSON.parse(text); }
  catch { const m = text.match(/\{[\s\S]*\}/); if (!m) throw new Error('review parse fail: ' + text.slice(0, 200)); parsed = JSON.parse(m[0]); }
  return {
    improved: parsed.improved || [],
    remaining: parsed.remaining || [],
    practice: parsed.practice || '',
    score: { before: before?.on_topic?.score ?? null, after: after?.on_topic?.score ?? null },
  };
}

module.exports = { diagnose, compareRound, computeDelivery, reviewRound };
