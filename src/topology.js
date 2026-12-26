/**
 * AI model topology and deterministic ad metrics calculations.
 */

export const AI_TOPOLOGY = Object.freeze({
  mainEngine: 'gemini-4-neon',
  advancedStrategy: 'gemini-4-carbon',
  quickSuggestions: 'gemini-helium',
});

const TASK_MODEL_MAP = Object.freeze({
  main: AI_TOPOLOGY.mainEngine,
  strategy: AI_TOPOLOGY.advancedStrategy,
  captions: AI_TOPOLOGY.quickSuggestions,
  suggestions: AI_TOPOLOGY.quickSuggestions,
});

/**
 * Select the configured Gemini model for a given ads planner task.
 * @param {'main'|'strategy'|'captions'|'suggestions'} taskType
 * @returns {string}
 */
export function selectModelForTask(taskType) {
  return TASK_MODEL_MAP[taskType] ?? AI_TOPOLOGY.mainEngine;
}

function roundTo(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Calculate daily budget from total budget and campaign duration in days.
 * @param {number} totalBudget
 * @param {number} durationDays
 * @returns {number}
 */
export function calculateDailyBudget(totalBudget, durationDays) {
  if (!Number.isFinite(totalBudget) || !Number.isFinite(durationDays) || totalBudget < 0 || durationDays <= 0) {
    return 0;
  }
  return roundTo(totalBudget / durationDays, 2);
}

/**
 * Calculate Cost Per Click (CPC = spend / clicks).
 * @param {number} spend
 * @param {number} clicks
 * @returns {number|null}
 */
export function calculateCPC(spend, clicks) {
  if (!Number.isFinite(spend) || !Number.isFinite(clicks) || spend < 0 || clicks <= 0) {
    return null;
  }
  return roundTo(spend / clicks, 2);
}

/**
 * Calculate Cost Per Mille / 1,000 impressions (CPM = (spend / impressions) * 1000).
 * @param {number} spend
 * @param {number} impressions
 * @returns {number|null}
 */
export function calculateCPM(spend, impressions) {
  if (!Number.isFinite(spend) || !Number.isFinite(impressions) || spend < 0 || impressions <= 0) {
    return null;
  }
  return roundTo((spend / impressions) * 1000, 2);
}

/**
 * Calculate Return on Ad Spend (ROAS = revenue / spend).
 * @param {number} revenue
 * @param {number} spend
 * @returns {number|null}
 */
export function calculateROAS(revenue, spend) {
  if (!Number.isFinite(revenue) || !Number.isFinite(spend) || revenue < 0 || spend <= 0) {
    return null;
  }
  return roundTo(revenue / spend, 2);
}

/**
 * Compute all deterministic ad metrics in one call.
 * @param {{ totalBudget?: number, durationDays?: number, spend?: number, clicks?: number, impressions?: number, revenue?: number }} input
 */
export function calculateAdMetrics(input = {}) {
  const {
    totalBudget = 0,
    durationDays = 0,
    spend = 0,
    clicks = 0,
    impressions = 0,
    revenue = 0,
  } = input;

  return {
    dailyBudget: calculateDailyBudget(totalBudget, durationDays),
    cpc: calculateCPC(spend, clicks),
    cpm: calculateCPM(spend, impressions),
    roas: calculateROAS(revenue, spend),
  };
}
