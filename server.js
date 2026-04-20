require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({ origin: '*' }));
app.use(express.json());
app.use(express.static('public'));

// ── Initialise at startup, not inside routes ───────────────────────────────
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

let stripe = null;
if (process.env.STRIPE_SECRET_KEY && !process.env.STRIPE_SECRET_KEY.includes('your-stripe')) {
  try {
    stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
    console.log('✅ Stripe initialised');
  } catch(e) {
    console.error('❌ Stripe init failed:', e.message);
  }
} else {
  console.warn('⚠️  No Stripe key — payments run in demo mode');
}

// Deep cancellation links
const CANCEL_LINKS = {
  'netflix':          { url: 'https://www.netflix.com/cancelplan',                                label: 'Cancel on Netflix' },
  'spotify':          { url: 'https://www.spotify.com/uk/account/subscription/cancel',            label: 'Cancel on Spotify' },
  'amazon prime':     { url: 'https://www.amazon.co.uk/mc/pipelines/cancellation',                label: 'Cancel on Amazon' },
  'disney+':          { url: 'https://www.disneyplus.com/account/subscription',                   label: 'Cancel on Disney+' },
  'apple tv+':        { url: 'https://appleid.apple.com/account/manage',                          label: 'Cancel on Apple' },
  'apple one':        { url: 'https://appleid.apple.com/account/manage',                          label: 'Cancel on Apple' },
  'sky':              { url: 'https://www.sky.com/shop/my-account/cancel',                        label: 'Cancel on Sky' },
  'now tv':           { url: 'https://www.nowtv.com/account/membership',                          label: 'Cancel on NOW TV' },
  'audible':          { url: 'https://www.audible.co.uk/account/cancel-membership',               label: 'Cancel on Audible' },
  'kindle unlimited': { url: 'https://www.amazon.co.uk/kindleunlimited/manage',                   label: 'Cancel Kindle Unlimited' },
  'adobe cc':         { url: 'https://account.adobe.com/plans',                                   label: 'Cancel on Adobe' },
  'microsoft 365':    { url: 'https://account.microsoft.com/services',                            label: 'Cancel on Microsoft' },
  'icloud':           { url: 'https://appleid.apple.com/account/manage',                          label: 'Cancel on Apple' },
  'google one':       { url: 'https://one.google.com/storage',                                    label: 'Cancel on Google' },
  'youtube premium':  { url: 'https://www.youtube.com/paid_memberships',                          label: 'Cancel on YouTube' },
  'linkedin premium': { url: 'https://www.linkedin.com/premium/cancel-premium',                   label: 'Cancel on LinkedIn' },
  'duolingo plus':    { url: 'https://www.duolingo.com/settings/super-duolingo',                  label: 'Cancel on Duolingo' },
  'headspace':        { url: 'https://www.headspace.com/account',                                 label: 'Cancel on Headspace' },
  'calm':             { url: 'https://www.calm.com/profile',                                      label: 'Cancel on Calm' },
  'canva pro':        { url: 'https://www.canva.com/settings/plan',                               label: 'Cancel on Canva' },
  'chatgpt plus':     { url: 'https://chat.openai.com/#settings/subscription',                   label: 'Cancel on ChatGPT' },
  'dropbox':          { url: 'https://www.dropbox.com/account/plan',                              label: 'Cancel on Dropbox' },
  'nordvpn':          { url: 'https://my.nordaccount.com/dashboard/nordvpn/',                     label: 'Cancel on NordVPN' },
  'hello fresh':      { url: 'https://www.hellofresh.co.uk/account/profile',                      label: 'Cancel HelloFresh' },
  'gousto':           { url: 'https://www.gousto.co.uk/cookbook/account',                         label: 'Cancel Gousto' },
  'deliveroo+':       { url: 'https://deliveroo.co.uk/account/plus',                              label: 'Cancel Deliveroo+' },
  'paramount+':       { url: 'https://www.paramountplus.com/account/',                            label: 'Cancel on Paramount+' },
  'gym':              { url: 'https://www.google.com/search?q=how+to+cancel+gym+membership+UK',  label: 'Find cancel info' },
};

function getCancelLink(name) {
  const key = name.toLowerCase().trim();
  for (const [k, v] of Object.entries(CANCEL_LINKS)) {
    if (key.includes(k) || k.includes(key)) return v;
  }
  return { url: `https://www.google.com/search?q=how+to+cancel+${encodeURIComponent(name)}+UK`, label: 'Find cancel page' };
}

// ── /api/health ────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    anthropic: !!process.env.ANTHROPIC_API_KEY,
    stripe: !!stripe,
    mode: stripe ? 'live' : 'demo',
  });
});

// ── /api/analyze ────────────────────────────────────────────────────────────
app.post('/api/analyze', async (req, res) => {
  const { name = 'there', subscriptions = [], totalEst = 0 } = req.body;
  if (!subscriptions.length) return res.status(400).json({ error: 'No subscriptions provided' });

  const subList = subscriptions.map(s => `- ${s.name} (£${s.cost}/mo)`).join('\n');

  const prompt = `You are SubSaver Pro — a ruthless, friendly UK subscription cancellation expert. Your job is execution, not analysis.

User: ${name}
Subscriptions:
${subList}
Total: £${Math.round(totalEst)}/month

Respond in two sections. Follow the format EXACTLY.

=== FREE ===
SAVINGS: £[number]
CANCEL_COUNT: [number]
KEEP_COUNT: [number]
SUMMARY: [2-3 sentences max. Tell ${name} their total spend, biggest offender, estimated annual saving. End with: "Your 10-minute execution plan is ready below."]

=== PLAN ===
For each subscription to CANCEL, output a block in this exact format:
NAME: [subscription name]
PRIORITY: [1, 2, 3... — 1 = cancel first, highest saving]
VERDICT: CANCEL
SAVING: £[annual saving]
TIMING: [e.g. "Cancel today — renews in 3 days" or "Cancel before the 15th"]
STEP1: [First click — be specific e.g. "Go to Account → Membership → Cancel Membership"]
STEP2: [Second click if needed]
STEP3: [Confirmation step]
EMAIL_TEMPLATE: [Only for gym/ISP/written-notice services — write 3-line email. Otherwise: NONE]

For subscriptions to KEEP:
NAME: [name]
VERDICT: KEEP
REASON: [One sentence why it's worth keeping]

Be direct, specific, action-focused. Under 500 words.`;

  try {
    const message = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1500,
      messages: [{ role: 'user', content: prompt }],
    });

    const text = message.content[0]?.text || '';
    const result = parseResponse(text, subscriptions, totalEst);
    res.json(result);

  } catch (err) {
    console.error('Anthropic error:', err.message);
    res.json(generateFallback(name, subscriptions, totalEst));
  }
});

function parseResponse(text, subscriptions, totalEst) {
  const freePart = text.split(/===\s*PLAN\s*===/i)[0] || '';
  const planPart = text.split(/===\s*PLAN\s*===/i)[1] || text;

  const savings     = (freePart.match(/SAVINGS:\s*£?([\d,]+)/i)     || [])[1] || String(Math.round(totalEst * 4));
  const cancelCount = (freePart.match(/CANCEL_COUNT:\s*(\d+)/i)     || [])[1] || '?';
  const keepCount   = (freePart.match(/KEEP_COUNT:\s*(\d+)/i)       || [])[1] || '?';
  const summary     = (freePart.match(/SUMMARY:\s*([\s\S]+?)(?=SAVINGS:|CANCEL_COUNT:|$)/i) || [])[1]?.trim() || '';

  const blocks = planPart.split(/(?=NAME:)/i).filter(b => b.trim().length > 5);
  const cancelItems = [], keepItems = [];

  blocks.forEach(block => {
    const nameM    = block.match(/NAME:\s*([^\n]+)/i);
    const verdictM = block.match(/VERDICT:\s*(\w+)/i);
    if (!nameM) return;

    const subName = nameM[1].trim();
    const verdict = (verdictM?.[1] || 'CANCEL').toUpperCase();

    if (verdict === 'CANCEL') {
      const emailRaw = (block.match(/EMAIL_TEMPLATE:\s*([\s\S]+?)(?=NAME:|$)/i) || [])[1]?.trim() || '';
      cancelItems.push({
        name:          subName,
        priority:      parseInt((block.match(/PRIORITY:\s*(\d+)/i)  || [])[1] || '99'),
        saving:        (block.match(/SAVING:\s*(£[\d,]+[^\n]*)/i)   || [])[1] || '?',
        timing:        (block.match(/TIMING:\s*([^\n]+)/i)          || [])[1] || 'Cancel as soon as possible',
        steps:         [
          (block.match(/STEP1:\s*([^\n]+)/i) || [])[1],
          (block.match(/STEP2:\s*([^\n]+)/i) || [])[1],
          (block.match(/STEP3:\s*([^\n]+)/i) || [])[1],
        ].filter(Boolean),
        emailTemplate: /^NONE$/i.test(emailRaw) ? null : emailRaw || null,
        cancelLink:    getCancelLink(subName),
      });
    } else {
      keepItems.push({
        name:   subName,
        reason: (block.match(/REASON:\s*([^\n]+)/i) || [])[1] || 'Good value for usage',
      });
    }
  });

  cancelItems.sort((a, b) => a.priority - b.priority);
  return { savings, cancelCount, keepCount, summary, cancelItems, keepItems };
}

function generateFallback(name, subscriptions, totalEst) {
  const savings = String(Math.round(totalEst * 4));
  const half    = Math.ceil(subscriptions.length / 2);
  return {
    savings,
    cancelCount: half,
    keepCount:   subscriptions.length - half,
    summary:     `${name}, you're spending £${Math.round(totalEst)}/month on subscriptions. You could save around £${savings}/year by cutting the ones you use least. Your 10-minute execution plan is ready below.`,
    cancelItems: subscriptions.slice(0, half).map((s, i) => ({
      name:          s.name,
      priority:      i + 1,
      saving:        `£${Math.round(s.cost * 12)}/year`,
      timing:        'Cancel today to avoid next charge',
      steps:         [`Go to ${s.name} website and log in`, `Find Account Settings → Subscription or Membership`, `Click Cancel and confirm — save the confirmation email`],
      emailTemplate: null,
      cancelLink:    getCancelLink(s.name),
    })),
    keepItems: subscriptions.slice(half).map(s => ({
      name:   s.name,
      reason: 'Good value based on typical usage',
    })),
  };
}

// ── /api/create-checkout ────────────────────────────────────────────────────
// Pricing tiers:
//   pro   = £7   (full plan)
//   addon = £11  (pro + email templates — full bundle, NOT add-on to pro)
app.post('/api/create-checkout', async (req, res) => {
  const { tier = 'pro' } = req.body;
  const siteUrl = process.env.SITE_URL || `http://localhost:${PORT}`;

  // Demo mode — no Stripe key configured
  if (!stripe) {
    console.log('Demo checkout — redirecting with paid param');
    return res.json({ url: `${siteUrl}/?paid=${tier}` });
  }

  const PRICES = {
    pro:   { amount: 700,  name: 'SubSaver Pro',                desc: 'Direct cancel links + step-by-step plan + live checklist' },
    addon: { amount: 1100, name: 'SubSaver Pro + Email Kit',    desc: 'Everything in Pro + copy-paste cancellation email templates for gyms & ISPs' },
  };

  const price = PRICES[tier] || PRICES.pro;

  try {
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency:     'gbp',
          product_data: { name: price.name, description: price.desc },
          unit_amount:  price.amount,
        },
        quantity: 1,
      }],
      mode:        'payment',
      success_url: `${siteUrl}/?paid=${tier}`,
      cancel_url:  `${siteUrl}/`,
    });

    console.log(`Checkout session created: ${session.id} (tier: ${tier}, amount: £${price.amount / 100})`);
    res.json({ url: session.url });

  } catch (err) {
    console.error('Stripe checkout error:', err.message);
    // Return structured error so frontend can show a useful message
    res.status(500).json({
      error: 'Payment setup failed',
      detail: err.message,
      code:   err.code || null,
    });
  }
});

app.listen(PORT, () => {
  console.log(`\nSubSaver Pro running on http://localhost:${PORT}`);
  console.log(`Anthropic: ${process.env.ANTHROPIC_API_KEY ? '✅ configured' : '❌ missing'}`);
  console.log(`Stripe:    ${stripe ? '✅ configured' : '⚠️  demo mode'}\n`);
});
