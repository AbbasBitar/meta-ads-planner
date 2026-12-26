import { validateCampaign } from './intake.js';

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

function renderAiPlan(container, data) {
  container.replaceChildren();
  const { plan, metrics, topology } = data;

  const meta = el('p', 'ai-meta', `Daily budget: $${Number(metrics.dailyBudget).toFixed(2)}/day · Models: ${topology.mainEngine}, ${topology.advancedStrategy}, ${topology.quickSuggestions}`);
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
    audienceCard.append(el('p', 'ai-note', 'Click any interest chip to copy it. Verify availability in Meta Ads Manager before publishing.'));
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
  if (!form || !trigger || !panel || !status || !content) return;

  trigger.addEventListener('click', async () => {
    const brief = readBrief(form);
    const problems = validateCampaign(brief);
    if (problems.length) {
      form.requestSubmit?.();
      return;
    }

    panel.hidden = false;
    content.replaceChildren();
    trigger.disabled = true;
    status.className = 'ai-status';
    status.textContent = 'Generating strategy with Gemini (gemini-4-neon, gemini-4-carbon, gemini-helium)...';
    panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });

    try {
      const response = await fetch('/api/plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(brief),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        status.className = 'ai-status is-error';
        if (payload.code === 'MISSING_API_KEY') {
          status.textContent = 'Cloudflare Worker is connected, but GEMINI_API_KEY is not set yet. Set the Worker secret to enable live AI generation, or use Generate ChatGPT Prompt.';
        } else {
          status.textContent = payload.error || 'Could not reach /api/plan. Run via Cloudflare Workers or use Generate ChatGPT Prompt.';
        }
        return;
      }
      status.className = 'ai-status is-ready';
      status.textContent = 'AI boost plan ready.';
      renderAiPlan(content, payload);
    } catch {
      status.className = 'ai-status is-error';
      status.textContent = 'AI API is not reachable in static preview mode. Deploy or run with Wrangler (`npx wrangler dev`) to use live Gemini generation, or use Generate ChatGPT Prompt.';
    } finally {
      trigger.disabled = false;
    }
  });
}

initAiClient();
