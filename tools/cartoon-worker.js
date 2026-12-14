// UMKA cartoon helper: a tiny Cloudflare Worker between the game and Google Gemini.
// It keeps the Gemini key secret (stored in Cloudflare as GEMINI_KEY) and stores nothing:
// the photo goes to Gemini, the drawing comes back to the phone, and that's it.
const ALLOWED_ORIGINS = ['https://vartankazaryan.github.io'];
const MODEL = 'gemini-nano-banana-3';
const PER_IP_PER_HOUR = 20; // simple brake against abuse (best effort)

const PROMPT =
  'Turn this photo into a cute, friendly 3D cartoon character portrait, like a hero of a modern animated family movie: ' +
  'slightly bigger expressive eyes, soft smooth shading, bright cheerful colours. ' +
  'Keep the same face shape, hair style and hair colour, skin tone, eye colour, glasses (if any) and expression, ' +
  'so the person is clearly recognisable. Head and shoulders only, centred, looking at the camera, ' +
  'plain soft pastel background, no text, no logos.';

const hits = new Map();

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const ok = ALLOWED_ORIGINS.includes(origin);
    const cors = {
      'Access-Control-Allow-Origin': ok ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    const out = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method === 'GET') return out({ ok: true, service: 'umka-cartoon' });
    if (req.method !== 'POST' || !ok) return out({ error: 'forbidden' }, 403);
    if (!env.GEMINI_KEY) return out({ error: 'no_key' }, 500);

    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    const hour = Math.floor(Date.now() / 3600000);
    const h = hits.get(ip);
    const n = h && h.hour === hour ? h.n + 1 : 1;
    hits.set(ip, { hour, n });
    if (n > PER_IP_PER_HOUR) return out({ error: 'too_many' }, 429);

    let body;
    try { body = await req.json(); } catch (e) { return out({ error: 'bad_json' }, 400); }
    const image = String(body.image || '');
    if (!/^[A-Za-z0-9+/=]+$/.test(image) || image.length > 1500000) return out({ error: 'bad_image' }, 400);

    const r = await fetch('https://generativelanguage.googleapis.com/v1/models/' + MODEL + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: 'image/jpeg', data: image } }] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1', imageSize: '1K' } },
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return out({ error: 'gemini', status: r.status, message: (j.error && j.error.message) || '' }, 502);
    const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    const pic = parts.filter(p => !p.thought && (p.inlineData || p.inline_data)).pop();
    if (!pic) return out({ error: 'no_image', reason: (j.candidates && j.candidates[0] && j.candidates[0].finishReason) || '' }, 422);
    const d = pic.inlineData || pic.inline_data;
    return out({ image: d.data, mime: d.mimeType || d.mime_type || 'image/png' });
  },
};
