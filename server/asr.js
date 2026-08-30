// ASR wrapper. Two paths:
//   A) DashScope realtime WebSocket (paraformer-realtime-v2) — full word timestamps.
//      Requires the ASR model service to be ACTIVATED for the key (model-studio console).
//   B) Browser Web Speech API — free, zero-key, Chrome. No per-word timestamps;
//      recreated from onresult event timing. This is the out-of-the-box default.

const WebSocket = require('ws');

function dashscopeTranscribe(pcm16kBuffer) {
  // pcm16kBuffer: Buffer of 16kHz 16-bit mono PCM
  return new Promise((resolve, reject) => {
    const url = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';
    const apiKey = process.env.DASHSCOPE_API_KEY;
    const taskId = 'task-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    const model = process.env.ASR_MODEL || 'paraformer-realtime-v2';

    const ws = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + apiKey, 'X-Api-Key': apiKey },
    });

    let sentences = [];
    let started = false;
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      try { ws.terminate(); } catch {}
      if (err) reject(err); else resolve(val);
    };

    const timeout = setTimeout(() => finish(new Error('ASR timeout')), 90000);

    ws.on('open', () => {
      ws.send(JSON.stringify({
        header: { action: 'run-task', task_id: taskId, streaming: 'duplex', task: 'asr' },
        payload: {
          task_group: 'audio', function: 'asr', model,
          input: { type: 'data', data: '' },
          parameters: {
            format: 'pcm', sample_rate: 16000,
            enable_intermediate_result: false,
            enable_punctuation_prediction: true,
            enable_inverse_text_normalization: true,
            enable_timestamp_prediction: true,
          },
        },
      }));
    });

    ws.on('message', (d) => {
      const s = d.toString();
      if (!s.startsWith('{')) return;
      const j = JSON.parse(s);
      const evt = j.header && j.header.event;
      if (evt === 'run-task-inited') {
        started = true;
        const chunk = 5120; // 320ms at 16k/16bit
        for (let i = 0; i < pcm16kBuffer.length; i += chunk) {
          ws.send(pcm16kBuffer.subarray(i, i + chunk), { binary: true });
        }
        ws.send(JSON.stringify({ header: { action: 'finish-task', task_id: taskId } }));
      } else if (evt === 'result-generated') {
        const out = (j.payload && j.payload.output) || {};
        const sents = out.sentences || [];
        for (const s of sents) sentences.push(s);
      } else if (evt === 'task-failed') {
        clearTimeout(timeout);
        finish(new Error('ASR failed: ' + (j.header.error_message || j.header.error_code)));
      } else if (evt === 'task-finished' && started) {
        clearTimeout(timeout);
        // flatten to transcript + timeline
        let transcript = '';
        const timeline = [];
        for (const s of sentences) {
          transcript += (s.text || '');
          for (const w of (s.words || [])) {
            timeline.push({ word: w.text, t0: w.begin_time, t1: w.end_time });
          }
        }
        finish(null, { transcript: transcript.trim(), timeline, provider: 'dashscope' });
      }
    });

    ws.on('error', (e) => { clearTimeout(timeout); finish(new Error('WS error: ' + e.message)); });
    ws.on('close', () => { clearTimeout(timeout); if (!settled) finish(new Error('WS closed early')); });
  });
}

// WAV (16k 16bit mono) parser for the sync endpoint alternative.
// Kept for the public-URL file-transcription path if a hosted file is used.
async function transcribeAudio(wavBuffer, meta) {
  // If a WAV header, strip it to raw PCM for the websocket if not already pcm.
  // meta: { sampleRate, channels, bits }
  const rate = meta.sampleRate || 16000;
  const channels = meta.channels || 1;
  // The websocket path expects 16k mono. If source differs, caller should
  // have re-encoded via ffmpeg to pcm_s16le 16k mono before calling.
  const pcm = stripWavHeader(wavBuffer);
  return dashscopeTranscribe(pcm);
}

function stripWavHeader(buf) {
  // WAV: 'RIFF'....'data' + 4 byte size. Find data chunk.
  if (buf.slice(0, 4).toString() === 'RIFF') {
    const dataIdx = buf.indexOf('data');
    if (dataIdx >= 0) return buf.subarray(dataIdx + 8);
  }
  return buf;
}

module.exports = { dashscopeTranscribe, transcribeAudio };
