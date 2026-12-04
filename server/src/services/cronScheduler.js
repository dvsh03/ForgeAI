const { Agent } = require('../models');
const { enqueueWakeup } = require('./wakeupQueue');

const CRON_SCHEDULER_INTERVAL_MS = 30 * 1000;

let cronTimer = null;

function parseFieldValue(token, min, max, isDayOfWeek = false) {
  const num = Number(token);
  if (!Number.isInteger(num)) return null;
  if (isDayOfWeek && num === 7) return 0;
  if (num < min || num > max) return null;
  return num;
}

function isValidCronSegment(segment, min, max, isDayOfWeek = false) {
  if (!segment) return false;
  const parts = segment.split(',');
  for (const part of parts) {
    const slashSplit = part.split('/');
    if (slashSplit.length > 2) return false;

    const rangePart = slashSplit[0];
    const stepPart = slashSplit[1];
    if (stepPart !== undefined) {
      const step = Number(stepPart);
      if (!Number.isInteger(step) || step < 1) return false;
    }

    if (rangePart === '*') continue;

    if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) return false;
      const start = parseFieldValue(bounds[0], min, max, isDayOfWeek);
      const end = parseFieldValue(bounds[1], min, max, isDayOfWeek);
      if (start === null || end === null || start > end) return false;
      continue;
    }

    if (parseFieldValue(rangePart, min, max, isDayOfWeek) === null) {
      return false;
    }
  }
  return true;
}

/**
 * Validates a standard 5-field cron expression: minute hour dayOfMonth month dayOfWeek
 */
function isValidCronExpression(expr) {
  if (typeof expr !== 'string') return false;
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;

  const ranges = [
    [0, 59, false],
    [0, 23, false],
    [1, 31, false],
    [1, 12, false],
    [0, 7, true],
  ];

  return fields.every((field, idx) =>
    isValidCronSegment(field, ranges[idx][0], ranges[idx][1], ranges[idx][2])
  );
}

function matchesCronField(field, value, min, max, isDayOfWeek = false) {
  const parts = field.split(',');
  for (const part of parts) {
    const [rangePart, stepRaw] = part.split('/');
    const step = stepRaw !== undefined ? Number(stepRaw) : 1;

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true;
      continue;
    }

    if (rangePart.includes('-')) {
      const [startRaw, endRaw] = rangePart.split('-');
      const start = parseFieldValue(startRaw, min, max, isDayOfWeek);
      const end = parseFieldValue(endRaw, min, max, isDayOfWeek);
      if (start !== null && end !== null && value >= start && value <= end) {
        if ((value - start) % step === 0) return true;
      }
      continue;
    }

    const exact = parseFieldValue(rangePart, min, max, isDayOfWeek);
    if (exact !== null && value === exact) return true;
  }
  return false;
}

/**
 * Checks whether a 5-field cron expression matches a given Date
 */
function matchesCronExpression(expr, date = new Date()) {
  if (!isValidCronExpression(expr)) return false;
  const fields = expr.trim().split(/\s+/);

  const checks = [
    [fields[0], date.getMinutes(), 0, 59, false],
    [fields[1], date.getHours(), 0, 23, false],
    [fields[2], date.getDate(), 1, 31, false],
    [fields[3], date.getMonth() + 1, 1, 12, false],
    [fields[4], date.getDay(), 0, 7, true],
  ];

  return checks.every(([field, val, min, max, isDow]) =>
    matchesCronField(field, val, min, max, isDow)
  );
}

/**
 * Evaluates all idle agents with autoHeartbeatEnabled=true and enqueues matching 'cron' wakeups
 */
async function evaluateScheduledHeartbeats(now = new Date()) {
  const minuteStart = new Date(now);
  minuteStart.setSeconds(0, 0);

  const candidates = await Agent.find({
    autoHeartbeatEnabled: true,
    heartbeatCron: { $nin: ['', null] },
    status: 'idle',
  });

  let enqueuedCount = 0;
  for (const agent of candidates) {
    if (!matchesCronExpression(agent.heartbeatCron, now)) continue;

    const claimed = await Agent.findOneAndUpdate(
      {
        _id: agent._id,
        status: 'idle',
        $or: [{ lastScheduledAt: null }, { lastScheduledAt: { $lt: minuteStart } }],
      },
      { $set: { lastScheduledAt: minuteStart } },
      { new: true }
    );
    if (!claimed) continue;

    await enqueueWakeup({
      companyId: claimed.companyId,
      agentId: claimed._id,
      triggerType: 'cron',
      payload: {
        scheduledCron: claimed.heartbeatCron,
        scheduledMinute: minuteStart.toISOString(),
      },
    });
    enqueuedCount += 1;
  }

  return enqueuedCount;
}

function startCronScheduler(intervalMs = CRON_SCHEDULER_INTERVAL_MS) {
  if (cronTimer) return;
  console.log('[CronScheduler] Starting scheduled agent heartbeat service...');
  evaluateScheduledHeartbeats().catch((err) => {
    console.error(`[CronScheduler] Initial check error: ${err.message}`);
  });
  cronTimer = setInterval(() => {
    evaluateScheduledHeartbeats().catch((err) => {
      console.error(`[CronScheduler] Poll error: ${err.message}`);
    });
  }, intervalMs);
}

function stopCronScheduler() {
  if (cronTimer) {
    clearInterval(cronTimer);
    cronTimer = null;
    console.log('[CronScheduler] Stopped scheduled agent heartbeat service.');
  }
}

module.exports = {
  CRON_SCHEDULER_INTERVAL_MS,
  isValidCronExpression,
  matchesCronExpression,
  evaluateScheduledHeartbeats,
  startCronScheduler,
  stopCronScheduler,
};
