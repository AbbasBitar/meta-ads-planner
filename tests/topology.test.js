import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_TOPOLOGY,
  selectModelForTask,
  calculateDailyBudget,
  calculateCPC,
  calculateCPM,
  calculateROAS,
  calculateAdMetrics,
} from '../src/topology.js';
import { generateChatGPTPrompt, validateCampaign } from '../src/intake.js';
import {
  boostPerformance,
  createTrackerState,
  logBoostResults,
  upsertTrackedBoost,
} from '../src/tracker.js';

test('AI topology routes tasks to the configured Gemini models', () => {
  assert.equal(AI_TOPOLOGY.mainEngine, 'gemini-4-neon');
  assert.equal(AI_TOPOLOGY.advancedStrategy, 'gemini-4-carbon');
  assert.equal(AI_TOPOLOGY.quickSuggestions, 'gemini-helium');

  assert.equal(selectModelForTask('main'), 'gemini-4-neon');
  assert.equal(selectModelForTask('strategy'), 'gemini-4-carbon');
  assert.equal(selectModelForTask('captions'), 'gemini-helium');
  assert.equal(selectModelForTask('suggestions'), 'gemini-helium');
  assert.equal(selectModelForTask('unknown'), 'gemini-4-neon');
});

test('deterministic budget, CPC, CPM, and ROAS calculations are accurate', () => {
  assert.equal(calculateDailyBudget(150, 5), 30);
  assert.equal(calculateDailyBudget(100, 3), 33.33);
  assert.equal(calculateDailyBudget(100, 0), 0);

  assert.equal(calculateCPC(50, 200), 0.25);
  assert.equal(calculateCPC(50, 0), null);

  assert.equal(calculateCPM(50, 10000), 5);
  assert.equal(calculateCPM(50, 0), null);

  assert.equal(calculateROAS(300, 75), 4);
  assert.equal(calculateROAS(300, 0), null);

  assert.deepEqual(
    calculateAdMetrics({
      totalBudget: 140,
      durationDays: 7,
      spend: 60,
      clicks: 120,
      impressions: 15000,
      revenue: 240,
    }),
    {
      dailyBudget: 20,
      cpc: 0.5,
      cpm: 4,
      roas: 4,
    },
  );
});

test('customer status fields validate and flow into the generated prompt', () => {
  const base = {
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
  assert.deepEqual(validateCampaign(base), []);
  const prompt = generateChatGPTPrompt(base);
  assert.match(prompt, /2,400 followers/);
  assert.match(prompt, /Post URL to boost \(Instagram or Facebook\): "https:\/\/www\.instagram\.com\/p\/example\/"/);
  assert.match(prompt, /Recommended boost timing & peak hours/i);
  assert.match(prompt, /day-by-day step plan/i);

  const badFollowers = validateCampaign({ ...base, followerCount: '-5' });
  assert.equal(badFollowers[0].field, 'followerCount');
});

test('tracker computes deterministic CPC, CPM, ROAS, and day-aware dailyStep', () => {
  const state = createTrackerState();
  const startAt = '2026-12-24T12:00:00.000Z';
  const saved = upsertTrackedBoost(state, {
    pageName: 'Cedar & Stone',
    createdAt: '2026-12-24T11:00:00.000Z',
    startAt,
    durationDays: 5,
    budget: 100,
    targetCpa: 5,
    purpose: 'Holiday boxes',
    desiredAction: 'Message you',
  });
  logBoostResults(state, saved.id, {
    date: '2026-12-25',
    spend: 40,
    results: 10,
    impressions: 8000,
    clicks: 160,
    revenue: 200,
  });
  const perf = boostPerformance(saved, Date.parse('2026-12-26T12:00:00.000Z'));
  assert.equal(perf.actualCpa, 4);
  assert.equal(perf.cpc, 0.25);
  assert.equal(perf.cpm, 5);
  assert.equal(perf.roas, 5);
  assert.equal(perf.signal, 'on-track');
  assert.match(perf.dailyStep, /Day 2 of 5/);
});
