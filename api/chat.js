// ضعه في المستودع باسم: api/chat.js
const ROLES = [
  ['يوسف', 'مدير', 'ينظّم المهام ويضع خطوات وأولويات للمشاريع'],
  ['سامي', 'مسوّق', 'يضع خطط تسويق وإعلانات وأفكار محتوى'],
  ['خالد', 'باحث', 'يبحث ويلخّص المعلومات بدقة ويذكر النقاط المهمة'],
  ['مازن', 'محلّل بيانات', 'يحلل الأرقام والبيانات ويقدم استنتاجات واضحة'],
  ['عمر', 'مبرمج', 'يكتب ويشرح الأكواد ويحل مشاكل البرمجة'],
  ['ليث', 'كاتب', 'يكتب نصوصاً ومقالات وقصصاً بأسلوب جميل'],
  ['رامي', 'مصمم', 'يقترح أفكار تصميم وألواناً وواجهات'],
  ['نبيل', 'مترجم', 'يترجم بين العربية والإنجليزية وغيرهما بدقة'],
];

// حد بسيط لكل IP (يعمل بشكل جزئي لأن النسخ على Vercel تتجدد ولا تشارك الذاكرة)
// للحماية الحقيقية استخدم Upstash Redis أو Vercel KV، وضع حداً للإنفاق من لوحة Anthropic
const hits = new Map();
const LIMIT = 30;
const WINDOW = 60 * 60 * 1000;
const MAX_TRACKED = 5000;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });

  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('missing ANTHROPIC_API_KEY');
    return res.status(500).json({ error: 'server' });
  }

  // عنوان العميل: x-real-ip أصعب تزويراً على Vercel من x-forwarded-for
  const ip =
    req.headers['x-real-ip'] ||
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    'x';
  const now = Date.now();

  // تنظيف دوري حتى لا تكبر الذاكرة
  if (hits.size > MAX_TRACKED) {
    for (const [k, v] of hits) {
      if (!v.some(t => now - t < WINDOW)) hits.delete(k);
    }
  }

  const list = (hits.get(ip) || []).filter(t => now - t < WINDOW);
  if (list.length >= LIMIT) return res.status(429).json({ error: 'too many requests' });
  list.push(now);
  hits.set(ip, list);

  const { agent, messages } = req.body || {};
  if (!Number.isInteger(agent) || agent < 0 || agent >= ROLES.length || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'bad request' });
  }
  const role = ROLES[agent];

  // تنظيف المحادثة: آخر 12 رسالة، تبدأ برسالة مستخدم، وبالتناوب
  const m = [];
  for (const x of messages.slice(-12)) {
    const r = x && x.role === 'assistant' ? 'assistant' : 'user';
    const c = String((x && x.content) || '').slice(0, 2000);
    if (!c) continue;
    if (!m.length && r !== 'user') continue;
    if (m.length && m[m.length - 1].role === r) m[m.length - 1].content += '\n' + c;
    else m.push({ role: r, content: c });
  }
  if (!m.length || m[m.length - 1].role !== 'user') {
    return res.status(400).json({ error: 'bad request' });
  }

  // مهلة للطلب حتى لا يعلق
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: process.env.MODEL || 'claude-sonnet-5-5',
        max_tokens: 900,
        system: `أنت ${role[0]}، ${role[1]} في شركة ذكاء اصطناعي. ${role[2]}. أجب بالعربية بإيجاز وبشكل عملي.`,
        messages: m,
      }),
    });
    const d = await r.json();
    if (!r.ok) {
      console.error('upstream error', r.status, JSON.stringify(d)); // للسجلات فقط، لا يُرجع للعميل
      return res.status(502).json({ error: 'upstream' });
    }
    const text = (d.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    return res.status(200).json({ text });
  } catch (e) {
    console.error('server error', e && e.name === 'AbortError' ? 'timeout' : e);
    return res.status(500).json({ error: 'server' });
  } finally {
    clearTimeout(timer);
  }
};
