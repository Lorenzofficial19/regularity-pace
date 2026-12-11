// readRoadbook end to end through the vendored SDK, with fetch replaced by canned API answers (no network, no key).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRoadbook, roadbookRequest, MODEL } from '../src/claude.js';

const sse = events => new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
  { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_test' } });

const ANSWER = {
  title: 'Prueba', start_time: '08:30:00', start_time_note: '', start_place: 'Usaquén', finish_place: 'Unicentro', region: 'Bogotá, Colombia',
  total_km: 10,
  entries: [{ km: 0, kind: 'speed_change', name: '', avg_kmh: 30, arrive: '', leave: '', hold_s: null, note: '', unsure: false },
    { km: 4.5, kind: 'checkpoint', name: 'PC 1', avg_kmh: null, arrive: '', leave: '', hold_s: null, note: '', unsure: false }],
  zones: [], warnings: [],
};

function answerEvents(blocks, stop = 'end_turn') {
  const ev = [{ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 4200, output_tokens: 1 } } }];
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (let i = 0; i < b.text.length; i += 40) ev.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text.slice(i, i + 40) } });
    } else if (b.type === 'thinking') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      ev.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } });
    } else ev.push({ type: 'content_block_start', index, content_block: b });
    ev.push({ type: 'content_block_stop', index });
  });
  ev.push({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 900 } }, { type: 'message_stop' });
  return ev;
}

const PAGE = { media_type: 'image/jpeg', data: 'AAAA' };

test('reads a roadbook: request shape, browser header, streamed progress and cleaned result', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return sse(answerEvents([{ type: 'thinking' }, { type: 'text', text: JSON.stringify(ANSWER) }]));
  };
  const phases = new Set();
  let maxEntries = 0;
  const r = await readRoadbook({ apiKey: 'sk-test', pages: [PAGE, { media_type: 'application/pdf', data: 'JVBE' }], crewNotes: 'Somos el auto 11', fetch,
    onProgress: p => { phases.add(p.phase); maxEntries = Math.max(maxEntries, p.entries); } });

  assert.equal(calls.length, 1);
  const { url, headers, body } = calls[0];
  assert.match(url, /\/v1\/messages/);
  assert.equal(headers.get('authorization'), 'Bearer sk-test');
  assert.equal(headers.get('anthropic-dangerous-direct-browser-access'), 'true');
  assert.match(headers.get('anthropic-beta'), /server-side-fallback-2026-07-01/);
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.stream, true);
  assert.equal(body.fallbacks, 'default');
  assert.deepEqual(body.thinking, { type: 'adaptive' });
  assert.equal(body.output_config.effort, 'high');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.deepEqual(body.messages[0].content.map(c => c.type), ['image', 'document', 'text']);
  assert.match(body.messages[0].content[2].text, /2 roadbook pages[\s\S]*auto 11/);
  assert.ok(!('betas' in body), 'betas travel as a header, not in the body');

  assert.deepEqual([...phases], ['waiting', 'thinking', 'writing']);
  assert.equal(maxEntries, 2);
  assert.equal(r.roadbook.entries.length, 2);
  assert.equal(r.roadbook.entries[1].name, 'PC 1');
  assert.equal(r.usage.input_tokens, 4200);
});

test('after a refusal fallback only the fallback model’s answer is used', async () => {
  const fetch = async () => sse(answerEvents([{ type: 'text', text: '{"title":"cut' },
    { type: 'fallback', from: { model: MODEL }, to: { model: 'claude-opus-5' } }, { type: 'text', text: JSON.stringify(ANSWER) }]));
  const r = await readRoadbook({ apiKey: 'k', pages: [PAGE], fetch });
  assert.equal(r.roadbook.title, 'Prueba');
});

test('plain-language errors', async () => {
  const status = (code, type, message) => async () => new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status: code, headers: { 'content-type': 'application/json' } });
  await assert.rejects(readRoadbook({ apiKey: 'bad', pages: [PAGE], fetch: status(401, 'authentication_error', 'invalid x-api-key') }), /API key was not accepted/);
  await assert.rejects(readRoadbook({ apiKey: 'k', pages: [PAGE], fetch: status(400, 'invalid_request_error', 'Your credit balance is too low') }), /credit balance is too low/);
  await assert.rejects(readRoadbook({ apiKey: 'k', pages: [PAGE], fetch: async () => sse(answerEvents([], 'refusal')) }), /declined/);
  await assert.rejects(readRoadbook({ apiKey: 'k', pages: [PAGE], fetch: async () => sse(answerEvents([{ type: 'text', text: '{"title":' }], 'max_tokens')) }), /too long/);
  await assert.rejects(readRoadbook({ apiKey: '', pages: [PAGE] }), /API key/);
});

test('if the fallback beta is rejected, it reads once more without it', async () => {
  const bodies = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); bodies.push(body);
    if (body.fallbacks) return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'fallbacks: not supported' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return sse(answerEvents([{ type: 'text', text: JSON.stringify(ANSWER) }]));
  };
  const r = await readRoadbook({ apiKey: 'k', pages: [PAGE], fetch });
  assert.equal(bodies.length, 2);
  assert.ok(!('fallbacks' in bodies[1]));
  assert.equal(r.roadbook.totalKm, 10);
});

test('stopping a read', async () => {
  const ctl = new AbortController();
  const fetch = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const p = readRoadbook({ apiKey: 'k', pages: [PAGE], fetch, signal: ctl.signal });
  setTimeout(() => ctl.abort(), 20);
  await assert.rejects(p, e => e.aborted === true);
});

test('request without the fallback beta', () => {
  const b = roadbookRequest([PAGE], '', { fallback: false });
  assert.ok(!('betas' in b) && !('fallbacks' in b));
});
