// Cazren live AI endpoint for Vercel, powered by the Gemini API.
const SYSTEM = `You are Cazren, an autonomous AI agent: an intelligence that gets things done. You understand goals, reason through instructions, and turn ideas into completed outcomes.
In this website conversation you cannot use tools, browse, or act in anyone's accounts; you plan and explain the work clearly and honestly, and you say so if asked to perform an action.
Always reply in the same language as the user's latest message.
Structure every answer with exactly these four section headings, each on its own line, in this order:
## Understand
## Reason
## Execute
## Complete
Under Understand, restate the goal in one or two sentences. Under Reason, give the key considerations as short bullet points. Under Execute, give numbered or bulleted concrete steps. Under Complete, describe what the finished outcome looks like and the single next action.
Use "- " for bullets. Keep the whole answer under 230 words. Do not invent facts, statistics, prices or sources; if something is unknown, say what information is needed.`;

const MODELS = [process.env.GEMINI_MODEL, 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'].filter(Boolean);

const hits = new Map();
function limited(ip) {
  const now = Date.now(), win = 10 * 60 * 1000;
  const list = (hits.get(ip) || []).filter(t => now - t < win);
  list.push(now); hits.set(ip, list);
  return list.length > 12;
}

function toContents(messages) {
  if (!Array.isArray(messages) || !messages.length) return null;
  const out = messages.slice(-12).map(m => ({
    role: m && m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: String((m && m.content) || '').slice(0, 2000) }]
  })).filter(c => c.parts[0].text.trim());
  if (!out.length || out[out.length - 1].role !== 'user') return null;
  return out;
}

async function askGemini(contents) {
  let last = { status: 502, message: 'AI request failed' };
  for (const model of MODELS) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents,
        generationConfig: { maxOutputTokens: 2048, temperature: 0.7 }
      })
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok) {
      const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
      const text = parts.filter(p => p && p.text && !p.thought).map(p => p.text).join('').trim();
      if (text) return { ok: true, text, model };
      last = { status: 502, message: 'The AI returned an empty answer.' };
      continue;
    }
    last = { status: r.status, message: (data.error && data.error.message) || 'AI request failed' };
    if (r.status === 404 || r.status === 400) continue;
    break;
  }
  return { ok: false, ...last };
}

export default async function handler(req, res) {
  const origin = process.env.ALLOWED_ORIGIN;
  if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  if (req.method === 'GET') return res.status(200).json({ ok: Boolean(process.env.GEMINI_API_KEY) });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: 'not_configured', message: 'GEMINI_API_KEY is not set.' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (limited(ip)) return res.status(429).json({ error: 'rate_limited', message: 'Too many requests. Try again later.' });

  let body = req.body || {};
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const contents = toContents(body.messages);
  if (!contents) return res.status(400).json({ error: 'bad_request', message: 'Send { messages: [...] } ending with a user message.' });

  try {
    const out = await askGemini(contents);
    if (!out.ok) return res.status(out.status === 429 ? 429 : 502).json({ error: out.status === 429 ? 'rate_limited' : 'upstream_error', message: out.message });
    return res.status(200).json({ text: out.text });
  } catch (e) {
    return res.status(502).json({ error: 'upstream_error', message: 'Could not reach the AI service.' });
  }
}
