import { calculateBudget, validateCampaign } from '../src/intake.js';
import {
  AI_TOPOLOGY,
  calculateAdMetrics,
  selectModelForTask,
} from '../src/topology.js';

const MAX_BODY_BYTES = 32_768;
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const FALLBACK_MODELS = Object.freeze(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-pro']);

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export function checkCloudflareAccess(request, env) {
  const allowedEmail = String(env.ALLOWED_ACCESS_EMAIL ?? '').trim().toLowerCase();
  if (!allowedEmail) return null;
  const email = String(request.headers.get('cf-access-authenticated-user-email') ?? '').trim().toLowerCase();
  const jwt = String(request.headers.get('cf-access-jwt-assertion') ?? '').trim();
  if (!jwt || !email || email !== allowedEmail) {
    return jsonResponse({ error: 'Unauthorized. Cloudflare Access verification is required.' }, 401);
  }
  return null;
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw Object.assign(new Error('Request body is too large.'), { status: 413 });
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw Object.assign(new Error('Request body is too large.'), { status: 413 });
  }
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 });
  }
}

async function callGeminiJson({ apiKey, model, systemInstruction, prompt, fetchImpl = fetch }) {
  const candidates = [model, ...FALLBACK_MODELS.filter(m => m !== model)];
  let lastError = null;

  for (const candidateModel of candidates) {
    const url = `${GEMINI_BASE_URL}/${encodeURIComponent(candidateModel)}:generateContent`;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.4,
        },
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      lastError = Object.assign(
        new Error(`Gemini request failed for ${candidateModel} (${response.status}).`),
        { status: response.status === 429 ? 429 : 502, detail: errText.slice(0, 300) },
      );
      if (response.status === 429 || response.status === 404 || response.status === 400) {
        console.warn(JSON.stringify({ event: 'gemini_model_fallback', from: candidateModel, status: response.status }));
        continue;
      }
      throw lastError;
    }

    const data = await response.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    try {
      const parsed = JSON.parse(rawText);
      parsed.__usedModel = candidateModel;
      return parsed;
    } catch {
      lastError = Object.assign(new Error(`Gemini returned non-JSON output for ${candidateModel}.`), { status: 502 });
    }
  }

  throw lastError ?? Object.assign(new Error(`Gemini request failed for ${model}.`), { status: 502 });
}

function formatHistoryContext(pageHistory) {
  if (!pageHistory || !pageHistory.totalBoosts) return '';
  const t = pageHistory.totals || {};
  const lines = [
    '',
    'CUSTOMER HISTORICAL PERFORMANCE (use this to beat previous results):',
    `- Past boosts tracked: ${pageHistory.totalBoosts} (${pageHistory.completedBoosts ?? 0} completed)`,
    `- Historical totals: $${Number(t.spend ?? 0).toFixed(2)} spend, ${t.results ?? 0} results`,
    `- Historical averages: CPA ${t.avgCpa !== null && t.avgCpa !== undefined ? `$${t.avgCpa}` : 'N/A'}, CPC ${t.avgCpc !== null && t.avgCpc !== undefined ? `$${t.avgCpc}` : 'N/A'}, CPM ${t.avgCpm !== null && t.avgCpm !== undefined ? `$${t.avgCpm}` : 'N/A'}, ROAS ${t.avgRoas !== null && t.avgRoas !== undefined ? `${t.avgRoas}x` : 'N/A'}`,
  ];
  if (pageHistory.best) lines.push(`- Best past boost: "${pageHistory.best.purpose}" (${pageHistory.best.results} results at $${pageHistory.best.cpa} CPA)`);
  if (pageHistory.worst && pageHistory.worst.purpose !== pageHistory.best?.purpose) {
    lines.push(`- Weakest past boost: "${pageHistory.worst.purpose}" ($${pageHistory.worst.cpa} CPA)`);
  }
  const lessons = (pageHistory.recentBoosts || [])
    .filter(b => b.postMortem)
    .slice(0, 3)
    .map(b => `  * ${b.purpose}: Verdict="${b.postMortem.verdict}" | Next="${b.postMortem.nextBoostStrategy}"`);
  if (lessons.length) {
    lines.push('- Saved post-boost lessons:', ...lessons);
  }
  return lines.join('\n');
}

function buildBriefSummary(brief, budget) {
  const followers = brief.followerCount !== undefined && String(brief.followerCount).trim() !== ''
    ? `${Number(brief.followerCount).toLocaleString('en-US')} followers`
    : 'Not provided';
  return [
    `Creation method: ${brief.creationMethod || 'Instagram Boost'}`,
    `Goal: ${brief.adGoal || 'More messages'}`,
    `Page name: ${brief.pageName}`,
    `Post URL to boost: ${brief.pageUrl}`,
    `Current followers: ${followers}`,
    `Business description: ${brief.businessDescription}`,
    `Products/services: ${brief.products}`,
    `Target locations: ${brief.locations}`,
    `Age/Gender: ${brief.minAge}-${brief.maxAge}, ${brief.gender}`,
    `Ordering channel: ${brief.orderingChannel}`,
    `Deterministic budget: $${budget.total.toFixed(2)} total / ${budget.duration} days ($${budget.daily.toFixed(2)}/day)`,
  ].join('\n') + formatHistoryContext(brief.pageHistory);
}

export async function handlePlanRequest(request, env, fetchImpl = fetch) {
  const body = await readJsonBody(request);
  const problems = validateCampaign(body);
  if (problems.length) {
    return jsonResponse({ error: 'Invalid campaign brief.', problems }, 400);
  }

  const budget = calculateBudget(body);
  const deterministicMetrics = calculateAdMetrics({
    totalBudget: budget.total,
    durationDays: budget.duration,
  });

  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      {
        error: 'GEMINI_API_KEY secret is not configured on this Worker yet.',
        code: 'MISSING_API_KEY',
        metrics: deterministicMetrics,
        topology: AI_TOPOLOGY,
      },
      503,
    );
  }

  const briefText = buildBriefSummary(body, budget);
  const mainModel = selectModelForTask('main');
  const strategyModel = selectModelForTask('strategy');
  const captionsModel = selectModelForTask('captions');

  console.log(JSON.stringify({
    event: 'plan_generation_start',
    models: { mainModel, strategyModel, captionsModel },
    durationDays: budget.duration,
  }));

  let coreResult, strategyResult, captionsResult;
  try {
    [coreResult, strategyResult, captionsResult] = await Promise.all([
      callGeminiJson({
        apiKey: env.GEMINI_API_KEY,
        model: mainModel,
        fetchImpl,
        systemInstruction: 'You are a Meta Ads specialist. Return strict JSON only. Do not guarantee sales or invent verified Meta interests.',
        prompt: `${briefText}\n\nReturn JSON with keys:\n- "pageAnalysis": string (2-3 sentences evaluating the page status based on follower count and offer)\n- "audiencePersonas": array of 3 objects { "segment": string, "whyInterested": string }\n- "dailySteps": array of 3 objects { "dayRange": string, "action": string } (e.g. Day 1, Days 2-3, Days 4+)`,
      }),
      callGeminiJson({
        apiKey: env.GEMINI_API_KEY,
        model: strategyModel,
        fetchImpl,
        systemInstruction: [
          'You are a senior Meta Ads strategist. Return strict JSON only.',
          'CRITICAL INTEREST RULES FOR INSTAGRAM BOOST & META ADS:',
          '- Instagram Boost only recognizes broad, canonical 1-to-2-word Meta taxonomy keywords (e.g., "Marriage", "Wedding", "Family", "Coffee", "Bakery", "Cosmetics", "Fitness", "Real estate", "Travel", "Community", "Lebanese cuisine", "Middle Eastern cuisine").',
          '- NEVER invent long descriptive phrases (like "Private matchmaking services" or "Local artisan bread lovers") — those do NOT exist in Instagram Boost search.',
          '- NEVER suggest religion, race, political, or sensitive-attribute interests (Meta removed them).',
          '- Provide 5–6 ultra-standard 1–2 word keywords in "interests", plus 3–4 broader 1-word fallback categories in "fallbackInterests" in case Instagram Boost hides narrower terms.',
        ].join(' '),
        prompt: `${briefText}\n\nReturn JSON with keys:\n- "targetingMode": string ("Broad" or "Interest-based" with 1-sentence reason)\n- "interests": array of 5 to 6 standard 1-to-2-word Meta taxonomy keywords most likely to exist in Instagram Boost search\n- "fallbackInterests": array of 3 to 4 broader 1-word parent category keywords (e.g. "Family", "Community", "Shopping", "Food") to use if primary terms are missing\n- "recommendedDays": string (best days of the week to run the boost)\n- "peakHours": string (best local hours in the target location)\n- "timingRationale": string (1-2 sentences explaining why)\n- "objectiveAndDestination": string (exact recommended objective and destination matching the ordering channel)`,
      }),
      callGeminiJson({
        apiKey: env.GEMINI_API_KEY,
        model: captionsModel,
        fetchImpl,
        systemInstruction: 'You are a conversion copywriter for Instagram/Facebook ads. Return strict JSON only.',
        prompt: `${briefText}\n\nReturn JSON with keys:\n- "cta": string (recommended Meta CTA button)\n- "captions": array of 3 objects { "angle": string, "hook": string, "body": string }`,
      }),
    ]);
  } catch (err) {
    if (err?.status !== 429) throw err;
    // Retry as a single combined call to respect low-RPM API keys
    const combined = await callGeminiJson({
      apiKey: env.GEMINI_API_KEY,
      model: FALLBACK_MODELS[0],
      fetchImpl,
      systemInstruction: 'You are a senior Meta Ads specialist. Return strict JSON only. Never guarantee sales. For "interests", use ONLY standard 1-to-2-word canonical Meta taxonomy keywords that exist in Instagram Boost (never long phrases, never religion/sensitive terms), plus 3-4 broader 1-word "fallbackInterests".',
      prompt: `${briefText}\n\nReturn JSON with keys:\n- "pageAnalysis": string\n- "audiencePersonas": array of 3 { "segment": string, "whyInterested": string }\n- "dailySteps": array of 3 { "dayRange": string, "action": string }\n- "targetingMode": string\n- "interests": array of 5 to 6 standard 1-to-2-word Meta keywords\n- "fallbackInterests": array of 3 to 4 broader 1-word fallback keywords\n- "recommendedDays": string\n- "peakHours": string\n- "timingRationale": string\n- "objectiveAndDestination": string\n- "cta": string\n- "captions": array of 3 { "angle": string, "hook": string, "body": string }`,
    });
    coreResult = combined;
    strategyResult = combined;
    captionsResult = combined;
  }

  return jsonResponse({
    ok: true,
    topology: {
      mainEngine: coreResult.__usedModel || mainModel,
      advancedStrategy: strategyResult.__usedModel || strategyModel,
      quickSuggestions: captionsResult.__usedModel || captionsModel,
    },
    metrics: {
      totalBudget: Number(budget.total.toFixed(2)),
      durationDays: budget.duration,
      dailyBudget: deterministicMetrics.dailyBudget,
    },
    plan: {
      pageAnalysis: coreResult.pageAnalysis ?? '',
      audiencePersonas: Array.isArray(coreResult.audiencePersonas) ? coreResult.audiencePersonas : [],
      dailySteps: Array.isArray(coreResult.dailySteps) ? coreResult.dailySteps : [],
      targetingMode: strategyResult.targetingMode ?? '',
      interests: Array.isArray(strategyResult.interests) ? strategyResult.interests : [],
      fallbackInterests: Array.isArray(strategyResult.fallbackInterests) ? strategyResult.fallbackInterests : [],
      recommendedDays: strategyResult.recommendedDays ?? '',
      peakHours: strategyResult.peakHours ?? '',
      timingRationale: strategyResult.timingRationale ?? '',
      objectiveAndDestination: strategyResult.objectiveAndDestination ?? '',
      cta: captionsResult.cta ?? '',
      captions: Array.isArray(captionsResult.captions) ? captionsResult.captions : [],
    },
  });
}

export async function handleDailyTipRequest(request, env, fetchImpl = fetch) {
  const body = await readJsonBody(request);
  const metrics = calculateAdMetrics({
    totalBudget: Number(body.budget ?? 0),
    durationDays: Number(body.durationDays ?? 0),
    spend: Number(body.spend ?? 0),
    clicks: Number(body.clicks ?? 0),
    impressions: Number(body.impressions ?? 0),
    revenue: Number(body.revenue ?? 0),
  });
  const results = Number(body.results ?? 0);
  const cpa = results > 0 && Number(body.spend ?? 0) >= 0
    ? Math.round((Number(body.spend) / results) * 100) / 100
    : null;

  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      {
        error: 'GEMINI_API_KEY secret is not configured on this Worker yet.',
        code: 'MISSING_API_KEY',
        metrics: { ...metrics, cpa },
      },
      503,
    );
  }

  const model = selectModelForTask('suggestions');
  const tip = await callGeminiJson({
    apiKey: env.GEMINI_API_KEY,
    model,
    fetchImpl,
    systemInstruction: 'You are a Meta Ads optimization assistant. Return strict JSON with keys "decision" ("Keep"|"Watch"|"Pause") and "tip" (one concrete sentence).',
    prompt: `Boost purpose: ${body.purpose || 'Campaign boost'}\nDay ${body.currentDay || 1} of ${body.durationDays || 1}\nSpend: $${Number(body.spend ?? 0).toFixed(2)}\nResults: ${results}\nCPA: ${cpa !== null ? `$${cpa}` : 'N/A'}\nTarget CPA: ${body.targetCpa ? `$${body.targetCpa}` : 'Not set'}\nCPC: ${metrics.cpc !== null ? `$${metrics.cpc}` : 'N/A'}\nCPM: ${metrics.cpm !== null ? `$${metrics.cpm}` : 'N/A'}\nROAS: ${metrics.roas !== null ? `${metrics.roas}x` : 'N/A'}`,
  });

  return jsonResponse({
    ok: true,
    model,
    metrics: { ...metrics, cpa },
    decision: tip.decision ?? 'Watch',
    tip: tip.tip ?? '',
  });
}

export async function handleAnalyzeBoostRequest(request, env, fetchImpl = fetch) {
  const body = await readJsonBody(request);
  const boost = body?.boost;
  if (!boost || typeof boost !== 'object') {
    return jsonResponse({ error: 'Boost details are required for post-boost analysis.' }, 400);
  }

  const spend = Number(boost.spend ?? 0);
  const results = Number(boost.results ?? 0);
  const budget = Number(boost.budget ?? 0);
  const durationDays = Number(boost.durationDays ?? 0);
  const metrics = calculateAdMetrics({
    totalBudget: budget,
    durationDays,
    spend,
    clicks: Number(boost.clicks ?? 0),
    impressions: Number(boost.impressions ?? 0),
    revenue: Number(boost.revenue ?? 0),
  });
  const cpa = results > 0 && spend >= 0 ? Math.round((spend / results) * 100) / 100 : null;
  const budgetUtilizationPct = budget > 0 ? Math.round((spend / budget) * 100) : 0;

  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      {
        error: 'GEMINI_API_KEY secret is not configured on this Worker yet.',
        code: 'MISSING_API_KEY',
        metrics: { ...metrics, cpa, budgetUtilizationPct },
      },
      503,
    );
  }

  const strategyModel = selectModelForTask('strategy');
  const hooksModel = selectModelForTask('captions');

  const boostReport = [
    `Page name: ${boost.pageName || 'Customer page'}`,
    `Boost purpose: ${boost.purpose || 'Campaign boost'}`,
    `Desired action: ${boost.desiredAction || 'Not specified'}`,
    `Status: ${boost.status || 'Completed'}`,
    `Planned budget: $${budget.toFixed(2)} over ${durationDays} days ($${metrics.dailyBudget.toFixed(2)}/day)`,
    `Actual spend: $${spend.toFixed(2)} (${budgetUtilizationPct}% of budget)`,
    `Total results: ${results}`,
    `Actual CPA: ${cpa !== null ? `$${cpa}` : 'No results recorded'}`,
    `Target CPA: ${boost.targetCpa ? `$${boost.targetCpa}` : 'Not set'}`,
    `CPC: ${metrics.cpc !== null ? `$${metrics.cpc}` : 'N/A'}`,
    `CPM: ${metrics.cpm !== null ? `$${metrics.cpm}` : 'N/A'}`,
    `ROAS: ${metrics.roas !== null ? `${metrics.roas}x` : 'N/A'}`,
  ].join('\n') + formatHistoryContext(body.pageHistory);

  console.log(JSON.stringify({
    event: 'boost_analysis_start',
    models: { strategyModel, hooksModel },
    spend,
    results,
  }));

  const [analysis, hooks] = await Promise.all([
    callGeminiJson({
      apiKey: env.GEMINI_API_KEY,
      model: strategyModel,
      fetchImpl,
      systemInstruction: 'You are a senior Meta Ads performance analyst. Compare this boost against its target and the customer history so the next boost performs better. Return strict JSON only.',
      prompt: `${boostReport}\n\nReturn JSON with keys:\n- "performanceGrade": string ("Strong", "Solid", "Needs Improvement", or "Underperformed")\n- "verdict": string (2 concise sentences summarizing how this boost performed vs target and history)\n- "whatWorked": array of 2 to 3 short bullet strings\n- "whatToChange": array of 2 to 3 concrete adjustments for the next boost (targeting, creative, timing, or budget)\n- "nextBoostStrategy": string (2-3 sentences describing the exact improved game plan for this customer's next boost)\n- "suggestedNextTargetCpa": number or null (realistic USD target CPA for the next boost based on actual results)`,
    }),
    callGeminiJson({
      apiKey: env.GEMINI_API_KEY,
      model: hooksModel,
      fetchImpl,
      systemInstruction: 'You are a Meta Ads creative strategist. Return strict JSON only.',
      prompt: `${boostReport}\n\nReturn JSON with key:\n- "nextHooks": array of 3 short, fresh creative hook ideas to test in this customer's next boost`,
    }),
  ]);

  return jsonResponse({
    ok: true,
    models: { strategy: strategyModel, hooks: hooksModel },
    metrics: { ...metrics, cpa, budgetUtilizationPct },
    postMortem: {
      analyzedAt: new Date().toISOString(),
      performanceGrade: analysis.performanceGrade ?? 'Solid',
      verdict: analysis.verdict ?? '',
      whatWorked: Array.isArray(analysis.whatWorked) ? analysis.whatWorked : [],
      whatToChange: Array.isArray(analysis.whatToChange) ? analysis.whatToChange : [],
      nextBoostStrategy: analysis.nextBoostStrategy ?? '',
      suggestedNextTargetCpa: Number.isFinite(Number(analysis.suggestedNextTargetCpa)) && Number(analysis.suggestedNextTargetCpa) > 0
        ? Math.round(Number(analysis.suggestedNextTargetCpa) * 100) / 100
        : null,
      nextHooks: Array.isArray(hooks.nextHooks) ? hooks.nextHooks : [],
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        const denied = checkCloudflareAccess(request, env);
        if (denied) return denied;
      }

      if (url.pathname === '/api/health' && request.method === 'GET') {
        return jsonResponse({
          ok: true,
          worker: 'meta-ads-planner-api',
          topology: AI_TOPOLOGY,
          hasApiKey: Boolean(env.GEMINI_API_KEY),
        });
      }

      if (url.pathname === '/api/models' && request.method === 'GET') {
        if (!env.GEMINI_API_KEY) return jsonResponse({ error: 'GEMINI_API_KEY is not set.' }, 503);
        const res = await fetch(`${GEMINI_BASE_URL}?pageSize=50`, {
          headers: { 'x-goog-api-key': env.GEMINI_API_KEY },
        });
        const data = await res.json().catch(() => ({}));
        const models = (data.models || [])
          .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
          .map(m => m.name.replace(/^models\//, ''));
        return jsonResponse({ ok: res.ok, status: res.status, models });
      }

      if (url.pathname === '/api/plan') {
        if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);
        return await handlePlanRequest(request, env);
      }

      if (url.pathname === '/api/daily-tip') {
        if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);
        return await handleDailyTipRequest(request, env);
      }

      if (url.pathname === '/api/analyze-boost') {
        if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);
        return await handleAnalyzeBoostRequest(request, env);
      }

      if (url.pathname.startsWith('/api/')) {
        return jsonResponse({ error: 'Not found.' }, 404);
      }

      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }

      return jsonResponse({ error: 'Static assets binding unavailable.' }, 404);
    } catch (error) {
      const status = error?.status ?? 500;
      console.error(JSON.stringify({ event: 'worker_error', path: url.pathname, status, message: error?.message, detail: error?.detail }));
      return jsonResponse({ error: error?.message || 'Internal server error.', detail: error?.detail }, status);
    }
  },
};
