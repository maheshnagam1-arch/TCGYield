// ════════════════════════════════════════════════════════════
// TCGYIELD — Lemon Squeezy Webhook Handler
// ════════════════════════════════════════════════════════════
// Receives order_created / subscription_* events from Lemon Squeezy,
// verifies the request really came from them, and stores the
// resulting plan for that customer's email in Netlify Blobs.
//
// SETUP (do this in your Lemon Squeezy dashboard, Settings → Webhooks):
//   1. Callback URL: https://YOUR-SITE.netlify.app/.netlify/functions/ls-webhook
//   2. Signing secret: generate any random string, paste it into the
//      LEMONSQUEEZY_WEBHOOK_SECRET environment variable in Netlify
//      (Site settings → Environment variables) — must match exactly.
//   3. Events to send: order_created, subscription_created,
//      subscription_updated, subscription_cancelled, subscription_expired
//
// Fill in VARIANT_PLAN_MAP below once you've created your products/variants.
// ════════════════════════════════════════════════════════════

const crypto = require('node:crypto');
const { connectLambda, getStore } = require('@netlify/blobs');

// ── Map each Lemon Squeezy variant ID to a TCGYield plan tier ──
// Find variant IDs in Lemon Squeezy: Products → click a product → each
// billing option (Monthly/Quarterly/Yearly/Lifetime) is a "variant" with
// its own numeric ID, visible in the URL when you click into it, or via
// the "Share" panel's checkout link (the number after /checkout/buy/).
const VARIANT_PLAN_MAP = {
  // 'REPLACE_WITH_REAL_VARIANT_ID': 'pro',
  // 'REPLACE_WITH_REAL_VARIANT_ID': 'elite',
  // 'REPLACE_WITH_REAL_VARIANT_ID': 'platinum',
};

// Subscription statuses that should grant access right now
const ACTIVE_STATUSES = new Set(['on_trial', 'active', 'past_due']);

function verifySignature(rawBody, signatureHeader, secret) {
  if (!signatureHeader || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signatureHeader, 'hex');
  if (a.length !== b.length) return false; // timingSafeEqual throws on length mismatch
  return crypto.timingSafeEqual(a, b);
}

function planForVariant(variantId) {
  return VARIANT_PLAN_MAP[String(variantId)] || null;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method not allowed' };
  }

  const secret = process.env.LEMONSQUEEZY_WEBHOOK_SECRET;
  if (!secret) {
    console.error('[ls-webhook] LEMONSQUEEZY_WEBHOOK_SECRET is not set');
    return { statusCode: 500, body: 'Webhook secret not configured' };
  }

  // Reconstruct the exact raw body bytes Lemon Squeezy signed
  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;

  const signature = event.headers['x-signature'] || event.headers['X-Signature'];
  if (!verifySignature(rawBody, signature, secret)) {
    console.warn('[ls-webhook] Signature verification failed — rejecting');
    return { statusCode: 401, body: 'Invalid signature' };
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { statusCode: 400, body: 'Invalid JSON' };
  }

  const eventName = payload?.meta?.event_name;
  const customData = payload?.meta?.custom_data || {};
  const attrs = payload?.data?.attributes || {};

  // Prefer the email we explicitly passed through checkout (custom_data),
  // since it's guaranteed to match the TCGYield account; fall back to
  // whatever email the customer typed at checkout otherwise.
  const email = (customData.app_email || attrs.user_email || '').toLowerCase().trim();

  if (!email) {
    console.warn('[ls-webhook] No email on payload, event:', eventName);
    return { statusCode: 200, body: 'No email to process' }; // ack so LS doesn't retry forever
  }

  connectLambda(event);
  const store = getStore('subscriptions');
  const existing = (await store.get(email, { type: 'json' }).catch(() => null)) || {};

  let record = { ...existing, email, lastEvent: eventName, updatedAt: new Date().toISOString() };

  switch (eventName) {
    case 'order_created': {
      // One-time purchase (e.g. a "Lifetime" variant) — paid orders grant access permanently
      if (attrs.status === 'paid') {
        const plan = planForVariant(attrs.first_order_item?.variant_id);
        if (plan) {
          record = { ...record, plan, planType: 'lifetime', lsOrderId: payload.data.id, cancelAtPeriodEnd: false };
        } else {
          console.warn('[ls-webhook] order_created: unmapped variant_id', attrs.first_order_item?.variant_id);
        }
      }
      break;
    }

    case 'subscription_created':
    case 'subscription_updated':
    case 'subscription_payment_success': {
      const plan = planForVariant(attrs.variant_id);
      if (!plan) {
        console.warn('[ls-webhook] subscription event: unmapped variant_id', attrs.variant_id);
        break;
      }
      if (ACTIVE_STATUSES.has(attrs.status)) {
        record = {
          ...record,
          plan,
          planType: 'subscription',
          lsSubscriptionId: payload.data.id,
          renewsAt: attrs.renews_at || null,
          // status flips to 'cancelled' immediately on cancel request, but access
          // continues until ends_at — don't revoke here, just note it for display
          cancelAtPeriodEnd: !!attrs.cancelled,
          cancelsAt: attrs.cancelled ? attrs.ends_at : null,
        };
      }
      break;
    }

    case 'subscription_cancelled': {
      // Customer cancelled but their paid period hasn't ended yet — keep their
      // current plan active, just flag it as ending. subscription_expired (below)
      // is what actually revokes access once the period is over.
      record = { ...record, cancelAtPeriodEnd: true, cancelsAt: attrs.ends_at || null };
      break;
    }

    case 'subscription_expired':
    case 'subscription_paused': {
      record = { ...record, plan: 'free', planType: null, cancelAtPeriodEnd: false, cancelsAt: null };
      break;
    }

    default:
      console.log('[ls-webhook] Unhandled event type:', eventName);
  }

  try {
    await store.setJSON(email, record);
  } catch (err) {
    console.error('[ls-webhook] Failed to write to Blobs:', err.message);
    return { statusCode: 500, body: 'Storage write failed' };
  }

  return { statusCode: 200, body: 'OK' };
};
