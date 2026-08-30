const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---- API KEY display (for demo/debug only) ----
app.get('/api/config', (req, res) => {
  // Deliberately return only booleans, never the keys themselves
  res.json({
    hasAnthropicKey: !!process.env.ANTHROPIC_API_KEY,
    hasDashscopeKey: !!process.env.DASHSCOPE_API_KEY,
    asrProvider: process.env.ASR_PROVIDER || 'webspeech',
    llmProvider: 'anthropic',
  });
});

// ---- Question bank (10 rotating) ----
const BANK = require('./questions.js');
app.get('/api/questions', (req, res) => {
  res.json({ session: req.query.session || 's1', questions: BANK });
});

// ---- TTS: interviewer speaks questions aloud (key stays server-side) ----
app.post('/api/tts', async (req, res) => {
  try {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: 'missing text' });
    const key = process.env.DASHSCOPE_API_KEY;
    if (!key) return res.status(400).json({ error: 'no dashscope key' });
    const body = JSON.stringify({ model: 'qwen-tts', input: { text, voice: 'Cherry' }, parameters: { sample_rate: 24000 } });
    const r = await fetch('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body,
    }).then(r => r.json());
    // DashScope qwen-tts returns { output: { audio: { url } } }
    if (r.output && r.output.audio && r.output.audio.url) {
      res.json({ audioUrl: r.output.audio.url });
    } else if (r.output && r.output.audio && r.output.audio.data) {
      res.json({ audio: r.output.audio.data }); // base64
    } else {
      res.status(500).json({ error: 'tts failed: ' + JSON.stringify(r).slice(0, 150) });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---- Diagnosis pipeline ----
const { diagnose, compareRound, reviewRound } = require('./diagnose.js');
app.post('/api/diagnose', async (req, res) => {
  try {
    const { question, followup, transcript, timeline, durationSec, expect } = req.body;
    if (!transcript || !question) {
      return res.status(400).json({ error: 'missing transcript or question' });
    }
    const result = await diagnose({ question, followup, transcript, timeline, durationSec, expect });
    res.json(result);
  } catch (e) {
    console.error('/api/diagnose error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Compare two rounds of the same question (for the retry improvement signal)
app.post('/api/compare', (req, res) => {
  try {
    const { first, second } = req.body;
    if (!first || !second) {
      return res.status(400).json({ error: 'missing first/second round' });
    }
    res.json(compareRound(first, second));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Round-2 review: improvement / remaining weaknesses / what to practice today
app.post('/api/review', async (req, res) => {
  try {
    const { question, followup, before, after } = req.body;
    if (!before || !after) return res.status(400).json({ error: 'missing before/after' });
    const r = await reviewRound({ question, followup, before, after });
    res.json(r);
  } catch (e) {
    console.error('/api/review error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ---- Session store (in-memory; for lightweight profile + cross-session curve) ----
const SESSIONS = {};
app.post('/api/session', (req, res) => {
  const { id, data } = req.body;
  SESSIONS[id] = data;
  res.json({ ok: true });
});
app.get('/api/session/:id', (req, res) => {
  res.json({ data: SESSIONS[req.params.id] || null });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`AI interviewer server on http://localhost:${PORT}`);
});
