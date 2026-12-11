// Reads roadbook pages with Claude, straight from the phone, using the crew's own API key.
// The Anthropic SDK is vendored (vendor/anthropic-sdk) and only loaded the first time it is needed.
import { ROADBOOK_SCHEMA, ROADBOOK_PROMPT, roadbookUserText, answerText, cleanRoadbook } from './roadbook.js';

export const MODEL = 'claude-opus-5-5';
let sdk;
const loadSdk = async () => (sdk ||= (await import('../vendor/anthropic-sdk/sdk.mjs')).default);

/** Request for one read. pages = [{ media_type: 'image/jpeg' | 'application/pdf' | …, data: base64 }]. */
export function roadbookRequest(pages, crewNotes, { fallback = true } = {}) {
  return {
    model: MODEL,
    max_tokens: 64000,
    thinking: { type: 'adaptive' },
    // high effort: a misread average or km costs penalties, and a read happens once per stage
    output_config: { effort: 'high', format: { type: 'json_schema', schema: ROADBOOK_SCHEMA } },
    // if a safety classifier declines the request, the API retries it on a fallback model in the same call
    ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    system: ROADBOOK_PROMPT,
    messages: [{
      role: 'user',
      content: [
        ...pages.map(p => p.media_type === 'application/pdf'
          ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.data } }
          : { type: 'image', source: { type: 'base64', media_type: p.media_type, data: p.data } }),
        { type: 'text', text: roadbookUserText(pages.length, crewNotes) },
      ],
    }],
  };
}

/** Plain-language error for the crew. */
function friendly(e, A) {
  const detail = e?.error?.error?.message || e?.message || String(e);
  const out = m => Object.assign(new Error(m), { cause: e });
  if (e instanceof A.APIUserAbortError) return Object.assign(out('Stopped'), { aborted: true });
  if (e instanceof A.AuthenticationError) return out('The Claude API key was not accepted. Check it in Settings.');
  if (e instanceof A.PermissionDeniedError) return out(`This API key can't use ${MODEL}: ${detail}`);
  if (e instanceof A.RateLimitError) return out('Too many requests for this API key right now. Wait a minute and try again.');
  if (e instanceof A.BadRequestError) return out(`Claude refused the request: ${detail}`);
  if (e instanceof A.InternalServerError || e?.status === 529) return out('Claude is busy or having trouble. Try again in a minute.');
  if (e instanceof A.APIConnectionError) return out('Could not reach Claude. Check the internet connection and try again.');
  return out(detail);
}

/**
 * Send the pages, stream the answer and return the cleaned roadbook.
 * onProgress({ phase: 'waiting' | 'thinking' | 'writing', entries }) is called as the answer streams in.
 */
export async function readRoadbook({ apiKey, pages, crewNotes = '', signal, onProgress, fetch } = {}) {
  if (!apiKey) throw new Error('Add your Claude API key first');
  if (!pages?.length) throw new Error('Add at least one photo or PDF');
  const A = await loadSdk();
  const client = new A({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2, ...(fetch ? { fetch } : {}) });
  const run = async opts => {
    let chars = '', phase = 'waiting';
    onProgress?.({ phase, entries: 0 });
    const stream = client.beta.messages.stream(roadbookRequest(pages, crewNotes, opts), { signal });
    stream.on('streamEvent', ev => {
      if (ev.type === 'content_block_start') {
        if (ev.content_block.type === 'thinking') phase = 'thinking';
        else if (ev.content_block.type === 'fallback') chars = ''; // the declined attempt's partial is dropped
        else if (ev.content_block.type === 'text') phase = 'writing';
      } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') chars += ev.delta.text;
      else return;
      onProgress?.({ phase, entries: (chars.match(/"kind"\s*:/g) || []).length });
    });
    return stream.finalMessage();
  };
  let msg;
  try {
    try { msg = await run(); } catch (e) {
      // the fallback option is a beta: if this account or model rejects it, read once without it
      if (e instanceof A.BadRequestError && /fallback/i.test(e?.error?.error?.message || e.message)) msg = await run({ fallback: false });
      else throw e;
    }
  } catch (e) { throw friendly(e, A); }
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined to read these pages. Try clear photos of the roadbook pages only.');
  if (msg.stop_reason === 'max_tokens') throw new Error('The roadbook was too long to read in one go. Send fewer pages at a time.');
  let raw;
  try { raw = JSON.parse(answerText(msg.content)); } catch { throw new Error('Claude’s answer could not be read. Try again.'); }
  return { roadbook: cleanRoadbook(raw), usage: msg.usage, model: msg.model };
}
