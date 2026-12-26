import { calculateBudget, validateCampaign } from '../src/intake.js';
import {
  AI_TOPOLOGY,
  calculateAdMetrics,
  selectModelForTask,
} from '../src/topology.js';

const MAX_BODY_BYTES = 32_768;
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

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
  const url = `${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent`;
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
    throw Object.assign(
      new Error(`Gemini request failed for ${model} (${response.status}).`),
      { status: 502, detail: errText.slice(0, 300) },
    );
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  try {
    return JSON.parse(rawText);
  } catch {
    throw Object.assign(new Error(`Gemini returned non-JSON output for ${model}.`), { status: 502 });
  }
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
  ].join('\n');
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

  const [coreResult, strategyResult, captionsResult] = await Promise.all([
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
      systemInstruction: 'You are a senior Meta Ads strategist. Return strict JSON only. Mark every Meta interest as a suggestion to verify in Ads Manager.',
      prompt: `${briefText}\n\nReturn JSON with keys:\n- "targetingMode": string ("Broad" or "Interest-based" with 1-sentence reason)\n- "interests": array of 5 to 8 concise interest strings to search in Meta\n- "recommendedDays": string (best days of the week to run the boost)\n- "peakHours": string (best local hours in the target location)\n- "timingRationale": string (1-2 sentences explaining why)\n- "objectiveAndDestination": string (exact recommended objective and destination matching the ordering channel)`,
    }),
    callGeminiJson({
      apiKey: env.GEMINI_API_KEY,
      model: captionsModel,
      fetchImpl,
      systemInstruction: 'You are a conversion copywriter for Instagram/Facebook ads. Return strict JSON only.',
      prompt: `${briefText}\n\nReturn JSON with keys:\n- "cta": string (recommended Meta CTA button)\n- "captions": array of 3 objects { "angle": string, "hook": string, "body": string }`,
    }),
  ]);

  return jsonResponse({
    ok: true,
    topology: {
      mainEngine: mainModel,
      advancedStrategy: strategyModel,
      quickSuggestions: captionsModel,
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

      if (url.pathname === '/api/plan') {
        if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);
        return await handlePlanRequest(request, env);
      }

      if (url.pathname === '/api/daily-tip') {
        if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);
        return await handleDailyTipRequest(request, env);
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
      console.error(JSON.stringify({ event: 'worker_error', path: url.pathname, status, message: error?.message }));
      return jsonResponse({ error: error?.message || 'Internal server error.' }, status);
    }
  },
};
