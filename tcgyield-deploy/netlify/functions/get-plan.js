// ════════════════════════════════════════════════════════════
// TCGYIELD — Get Plan
// ════════════════════════════════════════════════════════════
// Looks up the real, server-verified plan for a given email, written
// there by ls-webhook.js whenever Lemon Squeezy confirms a payment.
// This is what the frontend trusts instead of a client-side flag.
//
// NOTE (known limitation, fine for an MVP): this endpoint takes a bare
// email with no auth check, so anyone who knows an email can see that
// email's plan tier. Acceptable for a first launch since nothing more
// sensitive than "are you on Pro/Elite/Platinum" is exposed, but if you
// add real sessions later, swap this to check a session token instead.
// ════════════════════════════════════════════════════════════

const { connectLambda, getStore } = require('@netlify/blobs');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Content-Type': 'application/json',
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: CORS, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  const email = (event.queryStringParameters?.email || '').toLowerCase().trim();
  if (!email) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'email query param required' }) };
  }

  connectLambda(event);
  const store = getStore('subscriptions');

  let record = null;
  try {
    record = await store.get(email, { type: 'json' });
  } catch {
    record = null; // key not found — treat as free
  }

  if (!record) {
    return { statusCode: 200, headers: CORS, body: JSON.stringify({ plan: 'free' }) };
  }

  return {
    statusCode: 200,
    headers: CORS,
    body: JSON.stringify({
      plan: record.plan || 'free',
      planType: record.planType || null,
      renewsAt: record.renewsAt || null,
      cancelAtPeriodEnd: !!record.cancelAtPeriodEnd,
      cancelsAt: record.cancelsAt || null,
    }),
  };
};
[[plugins]]
  package = "@netlify/plugin-functions-install-core"
