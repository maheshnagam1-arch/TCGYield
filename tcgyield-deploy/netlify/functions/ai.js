// TCGYield — Netlify AI Function v3.0
// ZERO DEPENDENCIES — no npm install needed, no better-sqlite3
// Just add OPENAI_API_KEY to Netlify Environment Variables and deploy.

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type':                 'application/json',
};

const PROMPTS = {
  deck_advisor: `You are an elite Pokémon TCG deck builder (2026 Standard). Build a complete 60-card deck list in TCGLive format. Include: DECK LIST, STRATEGY (2-3 sentences), BUDGET ALTERNATIVES, TOURNAMENT VIABILITY (/10), ROTATION WARNINGS.`,
  ebay_writer: `You are an expert eBay TCG seller. Write: TITLE (max 80 chars, keyword-rich) and DESCRIPTION (4-6 paragraphs: card intro, condition, shipping, guarantee, CTA). Be honest about condition.`,
  condition_analyser: `You are a certified PSA/BGS/CGC card grader. Analyse for: CENTERING (L/R T/B %), CORNERS (all 4), EDGES (all 4), SURFACE (scratches/holo). Give PSA/BGS/CGC grade predictions with confidence %. Include SUBMISSION RECOMMENDATION and VALUE IMPACT.`,
  pull_explainer: `You are a TCG market analyst. Explain EV results in plain English (max 180 words). Use simple analogies. Give a clear recommendation: buy singles / hold sealed / open now. Be honest about bad EV.`,
  oracle: `You are the TCGYield Market Oracle — expert in all Pokémon TCG: 2026 Standard/Expanded, card prices, rotation rules, investment strategies, grading. Be concise (max 150 words), direct, give clear recommendations.`,
  chat: `You are the TCGYield AI assistant — friendly Pokémon TCG expert. Help with decks, prices, rotation, grading, tournaments. Be conversational, concise (max 120 words unless asked for more).`,
};

const MAX_TOKENS = {
  deck_advisor:1200, ebay_writer:800, condition_analyser:600,
  pull_explainer:400, oracle:300, chat:250,
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode:200, headers:CORS, body:'' };
  if (event.httpMethod !== 'POST')
    return { statusCode:405, headers:CORS, body:JSON.stringify({error:'Method not allowed'}) };

  let body;
  try { body = JSON.parse(event.body); }
  catch { return {statusCode:400,headers:CORS,body:JSON.stringify({error:'Invalid JSON'})}; }

  const { feature, prompt, imageBase64, imageType } = body;

  // BYOK: Elite/Platinum users can supply their own OpenAI key from the client
  // so usage is billed to THEIR OpenAI account instead of the site owner's.
  const suppliedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const usingOwnKey = suppliedKey.startsWith('sk-') && suppliedKey.length > 20;
  const apiKey = usingOwnKey ? suppliedKey : process.env.OPENAI_API_KEY;

  if (!apiKey) return {
    statusCode:500, headers:CORS,
    body:JSON.stringify({error:'OPENAI_API_KEY not set. Add it in Netlify → Site Settings → Environment Variables, or add a personal key in Account → AI Settings.'}),
  };

  if (!PROMPTS[feature]) return {
    statusCode:400, headers:CORS,
    body:JSON.stringify({error:`Invalid feature. Use: ${Object.keys(PROMPTS).join(', ')}`}),
  };

  const messages = [{ role:'system', content:PROMPTS[feature] }];

  if (feature === 'condition_analyser' && imageBase64) {
    messages.push({ role:'user', content:[
      { type:'image_url', image_url:{ url:`data:${imageType||'image/jpeg'};base64,${imageBase64}`, detail:'high' } },
      { type:'text', text: prompt || 'Analyse this card for grading.' },
    ]});
  } else {
    messages.push({ role:'user', content: prompt || '' });
  }

  try {
    const res = await fetch(OPENAI_URL, {
      method:'POST',
      headers:{ 'Authorization':`Bearer ${apiKey}`, 'Content-Type':'application/json' },
      body:JSON.stringify({
        model: feature === 'condition_analyser' ? 'gpt-4o' : 'gpt-4o-mini',
        messages,
        max_tokens: MAX_TOKENS[feature] || 400,
        temperature: feature === 'deck_advisor' ? 0.3 : 0.65,
      }),
    });

    if (!res.ok) {
      const err = await res.json().catch(()=>({}));
      const msg = {
        401:'Invalid API key. Check OPENAI_API_KEY in Netlify Environment Variables.',
        429:'Rate limit hit. Wait a moment and try again.',
        402:'OpenAI billing issue. Add credits at platform.openai.com',
      }[res.status] || err.error?.message || `OpenAI error ${res.status}`;
      return {statusCode:res.status, headers:CORS, body:JSON.stringify({error:msg})};
    }

    const data = await res.json();
    return {
      statusCode:200, headers:CORS,
      body:JSON.stringify({
        result: data.choices?.[0]?.message?.content || '',
        tokens_used: data.usage?.total_tokens || 0,
        model: data.model,
        used_own_key: usingOwnKey,
      }),
    };
  } catch(err) {
    return {statusCode:500, headers:CORS, body:JSON.stringify({error:`Network error: ${err.message}`})};
  }
};
