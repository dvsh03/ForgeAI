const { Agent, Issue, Routine } = require('../models');
const { allocateIssueKey } = require('../utils/issueKey');
const { enqueueWakeup } = require('./wakeupQueue');

const CRON_SCHEDULER_INTERVAL_MS = 30 * 1000;

let cronTimer = null;

function parseFieldValue(token, min, max) {
  const num = Number(token);
  if (!Number.isInteger(num)) return null;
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
      const start = parseFieldValue(bounds[0], min, max);
      const end = parseFieldValue(bounds[1], min, max);
      if (start === null || end === null || start > end) return false;
      continue;
    }

    if (parseFieldValue(rangePart, min, max) === null) {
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
  const checkMatches = (targetVal) => {
    const parts = field.split(',');
    for (const part of parts) {
      const [rangePart, stepRaw] = part.split('/');
      const step = stepRaw !== undefined ? Number(stepRaw) : 1;

      if (rangePart === '*') {
        if ((targetVal - min) % step === 0) return true;
        continue;
      }

      if (rangePart.includes('-')) {
        const [startRaw, endRaw] = rangePart.split('-');
        const start = parseFieldValue(startRaw, min, max);
        const end = parseFieldValue(endRaw, min, max);
        if (start !== null && end !== null && targetVal >= start && targetVal <= end) {
          if ((targetVal - start) % step === 0) return true;
        }
        continue;
      }

      const exact = parseFieldValue(rangePart, min, max);
      if (exact !== null && targetVal === exact) return true;
    }
    return false;
  };

  if (checkMatches(value)) return true;
  if (isDayOfWeek && value === 0 && checkMatches(7)) return true;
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
 * Creates a ticket from a Routine definition and queues a wakeup for its assigned agent.
 */
async function triggerRoutineExecution(routine, { now = new Date(), triggerType = 'schedule', skipClaimUpdate = false } = {}) {
  const agent = await Agent.findOne({ _id: routine.agentId, companyId: routine.companyId });
  if (!agent || ['paused', 'terminated', 'budget_stopped'].includes(agent.status)) {
    throw new Error(`Assigned agent is unavailable (${agent?.status || 'missing'})`);
  }

  const keyInfo = await allocateIssueKey(routine.companyId);
  const issue = await Issue.create({
    companyId: routine.companyId,
    issueNumber: keyInfo.issueNumber,
    issueKey: keyInfo.issueKey,
    title: `[Routine] ${routine.name}`,
    description: routine.promptTemplate,
    priority: routine.priority || 'medium',
    status: 'todo',
    assigneeAgentId: agent._id,
    projectId: routine.projectId || null,
    goalId: routine.goalId || null,
  });

  const updateSet = { lastIssueId: issue._id };
  if (!skipClaimUpdate) updateSet.lastRunAt = now;

  const updatedRoutine = await Routine.findByIdAndUpdate(
    routine._id,
    { $set: updateSet },
    { new: true }
  );

  const wakeupResult = await enqueueWakeup({
    companyId: routine.companyId,
    agentId: agent._id,
    triggerType,
    targetIssueId: issue._id,
    payload: {
      issueId: issue._id,
      routineId: routine._id,
      routineName: routine.name,
    },
  });

  return { routine: updatedRoutine || routine, issue, wakeup: wakeupResult.wakeup };
}

/**
 * Evaluates all idle agents with autoHeartbeatEnabled=true and enabled Routines,
 * enqueuing matching 'cron' / 'schedule' wakeups once per minute.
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

    try {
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
    } catch (wakeErr) {
      console.warn(`[CronScheduler] Agent ${claimed._id} wakeup enqueue failed: ${wakeErr.message}`);
    }
  }

  const routines = await Routine.find({ enabled: true });
  for (const routine of routines) {
    if (!matchesCronExpression(routine.cronExpression, now)) continue;

    const claimedRoutine = await Routine.findOneAndUpdate(
      {
        _id: routine._id,
        enabled: true,
        $or: [{ lastRunAt: null }, { lastRunAt: { $lt: minuteStart } }],
      },
      { $set: { lastRunAt: minuteStart } },
      { new: true }
    );
    if (!claimedRoutine) continue;

    try {
      await triggerRoutineExecution(claimedRoutine, {
        now: minuteStart,
        triggerType: 'schedule',
        skipClaimUpdate: true,
      });
      enqueuedCount += 1;
    } catch {
      // Agent unavailable during scheduled window
    }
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
  triggerRoutineExecution,
  startCronScheduler,
  stopCronScheduler,
};
