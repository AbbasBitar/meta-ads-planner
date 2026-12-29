import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { handleAnalyzeBoostRequest, handleDailyTipRequest, handlePlanRequest } from '../worker/index.js';
import {
  createTrackerState,
  logBoostResults,
  pageHistorySummary,
  saveBoostPostMortem,
  upsertTrackedBoost,
  validateState,
} from '../src/tracker.js';

const validBrief = {
  creationMethod: 'Instagram Boost',
  adGoal: 'More messages',
  pageName: 'Cedar & Stone',
  pageUrl: 'https://www.instagram.com/p/example/',
  followerCount: '2400',
  businessDescription: 'Artisan bakery in Beirut',
  products: 'Sourdough and gift boxes',
  locations: 'Beirut, Lebanon',
  minAge: 22,
  maxAge: 50,
  gender: 'All',
  budget: 100,
  duration: 5,
  orderingChannel: 'Instagram Direct',
};

test('GET /api/health returns topology and key status without leaking secrets', async () => {
  const res = await worker.fetch(new Request('https://example.workers.dev/api/health'), { GEMINI_API_KEY: 'secret-123' });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.hasApiKey, true);
  assert.equal(json.topology.mainEngine, 'gemini-4-neon');
  assert.equal(json.topology.advancedStrategy, 'gemini-4-carbon');
  assert.equal(json.topology.quickSuggestions, 'gemini-helium');
  assert.equal(JSON.stringify(json).includes('secret-123'), false);
});

test('POST /api/plan validates brief and returns 503 with deterministic math when API key is missing', async () => {
  const invalidRes = await handlePlanRequest(
    new Request('https://example.workers.dev/api/plan', {
      method: 'POST',
      body: JSON.stringify({ ...validBrief, pageName: '' }),
    }),
    {},
  );
  assert.equal(invalidRes.status, 400);

  const noKeyRes = await handlePlanRequest(
    new Request('https://example.workers.dev/api/plan', {
      method: 'POST',
      body: JSON.stringify(validBrief),
    }),
    {},
  );
  assert.equal(noKeyRes.status, 503);
  const body = await noKeyRes.json();
  assert.equal(body.code, 'MISSING_API_KEY');
  assert.equal(body.metrics.dailyBudget, 20);
});

test('POST /api/plan fans out across gemini-4-neon, gemini-4-carbon, and gemini-helium', async () => {
  const calledModels = [];
  const fakeFetch = async (url) => {
    const match = /\/models\/([^:]+):generateContent/.exec(url);
    const model = decodeURIComponent(match[1]);
    calledModels.push(model);
    let payload = {};
    if (model === 'gemini-4-neon') {
      payload = {
        pageAnalysis: 'Healthy growing page with 2,400 followers.',
        audiencePersonas: [{ segment: 'Local food lovers', whyInterested: 'Fresh artisan bread.' }],
        dailySteps: [{ dayRange: 'Day 1', action: 'Launch and let Meta learn.' }],
      };
    } else if (model === 'gemini-4-carbon') {
      payload = {
        targetingMode: 'Interest-based with a focused local radius.',
        interests: ['Artisan bread', 'Specialty coffee'],
        recommendedDays: 'Thursday to Sunday',
        peakHours: '6:00 PM - 10:00 PM Beirut time',
        timingRationale: 'Evening browsing peaks ahead of weekend orders.',
        objectiveAndDestination: 'More messages -> Instagram Direct',
      };
    } else if (model === 'gemini-helium') {
      payload = {
        cta: 'Send Message',
        captions: [{ angle: 'Freshness', hook: 'Warm sourdough out of the oven', body: 'DM us to reserve your box.' }],
      };
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
    }), { status: 200 });
  };

  const res = await handlePlanRequest(
    new Request('https://example.workers.dev/api/plan', {
      method: 'POST',
      body: JSON.stringify(validBrief),
    }),
    { GEMINI_API_KEY: 'test-key' },
    fakeFetch,
  );

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.deepEqual(calledModels.sort(), ['gemini-4-carbon', 'gemini-4-neon', 'gemini-helium']);
  assert.equal(json.metrics.dailyBudget, 20);
  assert.equal(json.plan.recommendedDays, 'Thursday to Sunday');
  assert.equal(json.plan.interests.length, 2);
  assert.equal(json.plan.captions[0].hook, 'Warm sourdough out of the oven');
});

test('POST /api/daily-tip computes deterministic CPC, CPM, ROAS and routes to gemini-helium', async () => {
  let calledModel = '';
  const fakeFetch = async (url) => {
    calledModel = decodeURIComponent(/\/models\/([^:]+):generateContent/.exec(url)[1]);
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ decision: 'Keep', tip: 'CPA is below target; keep running.' }) }] } }],
    }), { status: 200 });
  };

  const res = await handleDailyTipRequest(
    new Request('https://example.workers.dev/api/daily-tip', {
      method: 'POST',
      body: JSON.stringify({
        purpose: 'Weekend boxes',
        budget: 100,
        durationDays: 5,
        currentDay: 2,
        spend: 40,
        results: 10,
        impressions: 8000,
        clicks: 160,
        revenue: 200,
        targetCpa: 5,
      }),
    }),
    { GEMINI_API_KEY: 'test-key' },
    fakeFetch,
  );

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(calledModel, 'gemini-helium');
  assert.equal(json.metrics.cpc, 0.25);
  assert.equal(json.metrics.cpm, 5);
  assert.equal(json.metrics.roas, 5);
  assert.equal(json.metrics.cpa, 4);
  assert.equal(json.decision, 'Keep');
});

test('Worker enforces Cloudflare Access headers on /api/* when ALLOWED_ACCESS_EMAIL is set', async () => {
  const env = { ALLOWED_ACCESS_EMAIL: 'abbasbitar68@gmail.com', GEMINI_API_KEY: 'test-key' };

  const unauth = await worker.fetch(new Request('https://ads-planner.teckhub.net/api/health'), env);
  assert.equal(unauth.status, 401);

  const wrongUser = await worker.fetch(new Request('https://ads-planner.teckhub.net/api/health', {
    headers: {
      'cf-access-authenticated-user-email': 'other@example.com',
      'cf-access-jwt-assertion': 'jwt-token',
    },
  }), env);
  assert.equal(wrongUser.status, 401);

  const ok = await worker.fetch(new Request('https://ads-planner.teckhub.net/api/health', {
    headers: {
      'cf-access-authenticated-user-email': 'abbasbitar68@gmail.com',
      'cf-access-jwt-assertion': 'jwt-token',
    },
  }), env);
  assert.equal(ok.status, 200);
});

test('POST /api/analyze-boost computes final metrics, routes to gemini-4-carbon & gemini-helium, and persists in pageHistorySummary', async () => {
  const state = createTrackerState();
  const boost = upsertTrackedBoost(state, {
    pageName: 'Cedar & Stone',
    createdAt: '2026-12-10T10:00:00.000Z',
    startAt: '2026-12-10T12:00:00.000Z',
    durationDays: 5,
    budget: 100,
    targetCpa: 5,
    purpose: 'Holiday gift boxes',
    desiredAction: 'Message you',
  });
  logBoostResults(state, boost.id, {
    date: '2026-12-12',
    spend: 90,
    results: 15,
    impressions: 18000,
    clicks: 300,
    revenue: 450,
  });

  const calledModels = [];
  const fakeFetch = async (url) => {
    const model = decodeURIComponent(/\/models\/([^:]+):generateContent/.exec(url)[1]);
    calledModels.push(model);
    if (model === 'gemini-4-carbon') {
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                performanceGrade: 'Strong',
                verdict: 'Delivered 15 results at $6.00 CPA with 5x ROAS.',
                whatWorked: ['Strong click-through at $0.30 CPC'],
                whatToChange: ['Tighten DM reply script to bring CPA under $5.00'],
                nextBoostStrategy: 'Re-run on Friday–Sunday evenings with a faster DM offer.',
                suggestedNextTargetCpa: 4.5,
              }),
            }],
          },
        }],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({ nextHooks: ['Fresh batch drops Friday at 6 PM'] }),
          }],
        },
      }],
    }), { status: 200 });
  };

  const historyBefore = pageHistorySummary(state, { pageName: 'Cedar & Stone' }, Date.parse('2026-12-20T12:00:00.000Z'));
  const res = await handleAnalyzeBoostRequest(
    new Request('https://ads-planner.teckhub.net/api/analyze-boost', {
      method: 'POST',
      body: JSON.stringify({
        boost: {
          pageName: 'Cedar & Stone',
          purpose: 'Holiday gift boxes',
          desiredAction: 'Message you',
          status: 'Completed',
          budget: 100,
          durationDays: 5,
          targetCpa: 5,
          spend: 90,
          results: 15,
          impressions: 18000,
          clicks: 300,
          revenue: 450,
        },
        pageHistory: historyBefore,
      }),
    }),
    { GEMINI_API_KEY: 'test-key' },
    fakeFetch,
  );

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.deepEqual(calledModels.sort(), ['gemini-4-carbon', 'gemini-helium']);
  assert.equal(json.metrics.cpa, 6);
  assert.equal(json.metrics.cpc, 0.3);
  assert.equal(json.metrics.cpm, 5);
  assert.equal(json.metrics.roas, 5);
  assert.equal(json.postMortem.performanceGrade, 'Strong');
  assert.equal(json.postMortem.suggestedNextTargetCpa, 4.5);

  saveBoostPostMortem(state, boost.id, json.postMortem);
  assert.doesNotThrow(() => validateState(state));
  const historyAfter = pageHistorySummary(state, { pageName: 'Cedar & Stone' }, Date.parse('2026-12-20T12:00:00.000Z'));
  assert.equal(historyAfter.totalBoosts, 1);
  assert.equal(historyAfter.completedBoosts, 1);
  assert.equal(historyAfter.totals.avgCpa, 6);
  assert.equal(historyAfter.recentBoosts[0].postMortem.performanceGrade, 'Strong');
});

test('POST /api/plan falls back to gemini-2.5-flash when configured topology model returns 429', async () => {
  const attempted = [];
  const fakeFetch = async (url) => {
    const model = decodeURIComponent(/\/models\/([^:]+):generateContent/.exec(url)[1]);
    attempted.push(model);
    if (model === 'gemini-4-neon' || model === 'gemini-4-carbon' || model === 'gemini-helium') {
      return new Response('{"error":{"code":429,"message":"Quota exceeded"}}', { status: 429 });
    }
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              pageAnalysis: 'Fallback succeeded.',
              audiencePersonas: [],
              dailySteps: [],
              targetingMode: 'Broad',
              interests: ['Community'],
              recommendedDays: 'Thu-Sun',
              peakHours: '6-10 PM',
              timingRationale: 'Peak local activity.',
              objectiveAndDestination: 'More profile visits',
              cta: 'Visit Instagram Profile',
              captions: [],
            }),
          }],
        },
      }],
    }), { status: 200 });
  };

  const res = await handlePlanRequest(
    new Request('https://ads-planner.teckhub.net/api/plan', {
      method: 'POST',
      body: JSON.stringify(validBrief),
    }),
    { GEMINI_API_KEY: 'test-key' },
    fakeFetch,
  );

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.topology.mainEngine, 'gemini-2.5-flash');
  assert.ok(attempted.includes('gemini-4-neon'));
  assert.ok(attempted.includes('gemini-2.5-flash'));
});
