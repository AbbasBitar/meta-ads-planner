import { validateCampaign } from './intake.js';
import {
  boostPerformance,
  findBoost,
  loadTracker,
  pageHistorySummary,
  saveBoostPostMortem,
  saveTracker,
  scheduleStatus,
} from './tracker.js';

function readBrief(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  data.minAge = Number(data.minAge);
  data.maxAge = Number(data.maxAge);
  data.budget = Number(data.budget);
  data.duration = Number(data.duration);
  return data;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function getLocalPageHistory(brief) {
  try {
    const state = loadTracker(window.localStorage);
    return pageHistorySummary(state, { pageUrl: brief.pageUrl, pageName: brief.pageName });
  } catch {
    return null;
  }
}

function renderAiPlan(container, data, pageHistory) {
  container.replaceChildren();
  const { plan, metrics, topology } = data;

  const historyNote = pageHistory?.totalBoosts
    ? ` · Learned from ${pageHistory.totalBoosts} past boost${pageHistory.totalBoosts === 1 ? '' : 's'} for ${pageHistory.pageName}`
    : '';
  const meta = el('p', 'ai-meta', `Daily budget: $${Number(metrics.dailyBudget).toFixed(2)}/day · Models: ${topology.mainEngine}, ${topology.advancedStrategy}, ${topology.quickSuggestions}${historyNote}`);
  container.append(meta);

  const grid = el('div', 'ai-card-grid');

  // Card 1: Audience & Interests
  const audienceCard = el('article', 'ai-subcard');
  audienceCard.append(el('h3', '', 'Who will be interested & Meta interests'));
  if (plan.pageAnalysis) audienceCard.append(el('p', 'ai-copy', plan.pageAnalysis));
  if (plan.audiencePersonas?.length) {
    const list = el('ul', 'ai-list');
    for (const p of plan.audiencePersonas) {
      const li = el('li');
      li.append(el('strong', '', `${p.segment}: `), document.createTextNode(p.whyInterested));
      list.append(li);
    }
    audienceCard.append(list);
  }
  if (plan.targetingMode) audienceCard.append(el('p', 'ai-note', `Targeting approach: ${plan.targetingMode}`));
  if (plan.interests?.length) {
    audienceCard.append(el('p', 'ai-note', 'Primary search terms (1–2 words for Instagram Boost):'));
    const chips = el('div', 'interest-chips');
    for (const interest of plan.interests) {
      const chip = el('button', 'interest-chip', interest);
      chip.type = 'button';
      chip.title = 'Click to copy interest';
      chip.addEventListener('click', async () => {
        try {
          await navigator.clipboard?.writeText(interest);
          chip.classList.add('is-copied');
          setTimeout(() => chip.classList.remove('is-copied'), 1200);
        } catch { /* ignore clipboard failure */ }
      });
      chips.append(chip);
    }
    audienceCard.append(chips);
  }
  if (plan.fallbackInterests?.length) {
    audienceCard.append(el('p', 'ai-note', 'Broader backup terms (if primary terms are not listed):'));
    const backupChips = el('div', 'interest-chips');
    for (const interest of plan.fallbackInterests) {
      const chip = el('button', 'interest-chip', interest);
      chip.type = 'button';
      chip.title = 'Click to copy backup interest';
      chip.addEventListener('click', async () => {
        try {
          await navigator.clipboard?.writeText(interest);
          chip.classList.add('is-copied');
          setTimeout(() => chip.classList.remove('is-copied'), 1200);
        } catch { /* ignore clipboard failure */ }
      });
      backupChips.append(chip);
    }
    audienceCard.append(backupChips);
  }
  if (plan.interests?.length || plan.fallbackInterests?.length) {
    audienceCard.append(el('p', 'ai-note', 'Click any chip to copy. If fewer than 2 appear in Instagram Boost, leave Interests blank (Broad) so location + creative filter the audience.'));
  }
  grid.append(audienceCard);

  // Card 2: Timing & Setup
  const timingCard = el('article', 'ai-subcard');
  timingCard.append(el('h3', '', 'Best boost timing & peak hours'));
  if (plan.recommendedDays) timingCard.append(el('p', 'ai-copy', `Best days: ${plan.recommendedDays}`));
  if (plan.peakHours) timingCard.append(el('p', 'ai-copy', `Peak hours: ${plan.peakHours}`));
  if (plan.timingRationale) timingCard.append(el('p', 'ai-note', plan.timingRationale));
  if (plan.objectiveAndDestination) timingCard.append(el('p', 'ai-copy', `Recommended setup: ${plan.objectiveAndDestination}`));
  if (plan.cta) timingCard.append(el('p', 'ai-note', `Suggested CTA button: ${plan.cta}`));
  grid.append(timingCard);

  // Card 3: Captions & Hooks
  const captionsCard = el('article', 'ai-subcard');
  captionsCard.append(el('h3', '', 'Quick captions & hooks'));
  if (plan.captions?.length) {
    for (const c of plan.captions) {
      const box = el('div', 'caption-item');
      box.append(el('strong', '', `${c.angle}: ${c.hook}`));
      box.append(el('p', 'ai-copy', c.body));
      const copyBtn = el('button', 'button button-secondary caption-copy', 'Copy caption');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard?.writeText(`${c.hook}\n\n${c.body}`);
          copyBtn.textContent = 'Copied';
          setTimeout(() => { copyBtn.textContent = 'Copy caption'; }, 1200);
        } catch { /* ignore */ }
      });
      box.append(copyBtn);
      captionsCard.append(box);
    }
  }
  grid.append(captionsCard);

  // Card 4: Daily Steps
  const stepsCard = el('article', 'ai-subcard');
  stepsCard.append(el('h3', '', 'Day-by-day step plan'));
  if (plan.dailySteps?.length) {
    const list = el('ul', 'ai-list');
    for (const step of plan.dailySteps) {
      const li = el('li');
      li.append(el('strong', '', `${step.dayRange}: `), document.createTextNode(step.action));
      list.append(li);
    }
    stepsCard.append(list);
  }
  grid.append(stepsCard);

  container.append(grid);
}

function initAiClient() {
  const form = document.querySelector('#campaign-form');
  const trigger = document.querySelector('#generate-ai-plan');
  const panel = document.querySelector('#ai-plan-panel');
  const status = document.querySelector('#ai-plan-status');
  const content = document.querySelector('#ai-plan-content');

  if (form && trigger && panel && status && content) {
    trigger.addEventListener('click', async () => {
      const brief = readBrief(form);
      const problems = validateCampaign(brief);
      if (problems.length) {
        form.requestSubmit?.();
        return;
      }

      const pageHistory = getLocalPageHistory(brief);
      panel.hidden = false;
      content.replaceChildren();
      trigger.disabled = true;
      status.className = 'ai-status';
      status.textContent = pageHistory?.totalBoosts
        ? `Analyzing ${pageHistory.totalBoosts} past boost${pageHistory.totalBoosts === 1 ? '' : 's'} for ${pageHistory.pageName} and generating an improved strategy...`
        : 'Generating strategy with Gemini (gemini-4-neon, gemini-4-carbon, gemini-helium)...';
      panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });

      try {
        const response = await fetch('/api/plan', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...brief, pageHistory }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          status.className = 'ai-status is-error';
          if (payload.code === 'MISSING_API_KEY') {
            status.textContent = 'Cloudflare Worker is connected, but GEMINI_API_KEY is not set yet. Set the Worker secret to enable live AI generation, or use Prompt for AI.';
          } else {
            const detail = payload.detail ? ` Details: ${payload.detail}` : '';
            status.textContent = `${payload.error || 'Could not reach /api/plan.'}${detail}`;
          }
          return;
        }
        status.className = 'ai-status is-ready';
        status.textContent = pageHistory?.totalBoosts
          ? `AI boost plan ready — optimized using ${pageHistory.totalBoosts} past boost${pageHistory.totalBoosts === 1 ? '' : 's'}.`
          : 'AI boost plan ready.';
        renderAiPlan(content, payload, pageHistory);
      } catch {
        status.className = 'ai-status is-error';
        status.textContent = 'AI API is not reachable in static preview mode. Open your live site or use Prompt for AI.';
      } finally {
        trigger.disabled = false;
      }
    });
  }

  const trackerGroups = document.querySelector('#tracker-groups');
  const trackerMessage = document.querySelector('#tracker-message');
  if (trackerGroups) {
    trackerGroups.addEventListener('click', async event => {
      const btn = event.target?.closest?.('[data-analyze-boost-id]');
      if (!btn) return;
      const boostId = btn.dataset.analyzeBoostId;
      if (!boostId) return;

      const originalLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Analyzing...';

      try {
        const state = loadTracker(window.localStorage);
        const found = findBoost(state, boostId);
        if (!found) throw new Error('Selected boost no longer exists.');
        const perf = boostPerformance(found.boost);
        const pageHistory = pageHistorySummary(state, { pageUrl: found.page.pageUrl, pageName: found.page.pageName });

        const response = await fetch('/api/analyze-boost', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            boost: {
              pageName: found.page.pageName,
              purpose: found.boost.purpose || found.boost.goal || found.campaign.name,
              desiredAction: found.boost.desiredAction || '',
              status: scheduleStatus(found.boost),
              budget: found.boost.budget,
              durationDays: found.boost.durationDays,
              targetCpa: found.boost.targetCpa ?? null,
              spend: perf.spendToDate,
              results: perf.resultsToDate,
              impressions: perf.impressionsToDate,
              clicks: perf.clicksToDate,
              revenue: perf.revenueToDate,
            },
            pageHistory,
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(payload.error || 'Could not analyze boost.');
        }

        saveBoostPostMortem(state, boostId, payload.postMortem);
        saveTracker(window.localStorage, state);
        window.dispatchEvent(new Event('meta-ads:tracker-updated'));
        if (trackerMessage) {
          trackerMessage.className = 'tracker-message';
          trackerMessage.textContent = 'Post-boost analysis saved. Future AI plans for this page will automatically learn from these results.';
        }
      } catch (error) {
        if (trackerMessage) {
          trackerMessage.className = 'tracker-message tracker-message--error';
          trackerMessage.textContent = error.message || 'Could not analyze boost.';
        }
      } finally {
        btn.disabled = false;
        btn.textContent = originalLabel;
      }
    });
  }
}

initAiClient();
