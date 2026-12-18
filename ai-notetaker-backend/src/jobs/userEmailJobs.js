/**
 * Trigger for one-off emails to existing app users (services/userEmailCampaign.js).
 *
 *   POST /api/admin/user-email/send-batch      Authorization: Bearer <CRON_SECRET_TOKEN>
 *   body { campaign, limit?, dryRun?, testTo? }
 *     dryRun: true   report what a run would do; sends nothing, changes nothing
 *     testTo: "a@b"  send the campaign's message to that one address; does not touch the queue
 *
 * There is no in-process schedule on purpose: the node-cron schedule in creatorPayoutJobs.js does not run in production
 * (node-cron is not a dependency and ENABLE_CRON_JOBS is not set), so this endpoint is the only trigger. Call it once a
 * day from outside; runAllEnabled() is what such a caller would use to cover every enabled campaign.
 *
 * A run stops taking new rows after RUN_BUDGET_MS so the answer arrives before the proxy gives up on the request; when
 * the answer says stopped: "time_budget", call again to continue.
 */
const { logger } = require('../utils/logger');
const { cronAuth } = require('../middleware/cronAuth');
const userEmailCampaign = require('../services/userEmailCampaign');

const RUN_BUDGET_MS = 40_000;

// Which step failed, never the error text: an unexpected error's message could quote an address.
const failedStep = (error) => error?.dbStep || error?.constructor?.name || 'Error';

/** One batch for every campaign named in USER_EMAIL_CAMPAIGNS (nothing when it is unset). */
async function runAllEnabled({ service = userEmailCampaign, env = process.env } = {}) {
  const results = [];
  for (const campaign of userEmailCampaign.enabledCampaigns(env)) {
    try { results.push(await service.sendBatch({ campaign, deadlineMs: RUN_BUDGET_MS })); }
    catch (error) { logger.error('User email batch failed', { campaign, step: failedStep(error) }); results.push({ campaign, stopped: 'error' }); }
  }
  return results;
}

function createUserEmailJobRoutes({ service = userEmailCampaign } = {}) {
  const express = require('express');
  const router = express.Router();

  router.post('/send-batch', cronAuth, async (req, res) => {
    const body = req.body || {};
    const campaign = typeof body.campaign === 'string' ? body.campaign.trim() : '';
    if (!campaign) return res.status(400).json({ success: false, error: 'campaign is required' });
    // Only a real boolean true is a dry run and only a real boolean false (or nothing) is a real run: a string such as
    // "false" is refused instead of being guessed at.
    if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') return res.status(400).json({ success: false, error: 'dryRun must be true or false' });
    if (body.limit !== undefined && !(Number.isInteger(body.limit) && body.limit >= 1)) return res.status(400).json({ success: false, error: 'limit must be a whole number, 1 or more' });
    try {
      if (body.testTo !== undefined) {
        const data = await service.sendTest({ campaign, to: body.testTo });
        return res.status(data.ok ? 200 : 409).json({ success: !!data.ok, data });
      }
      const data = await service.sendBatch({ campaign, limit: body.limit, dryRun: body.dryRun === true, deadlineMs: RUN_BUDGET_MS });
      return res.json({ success: true, data });
    } catch (error) {
      logger.error('Job endpoint: user email batch failed', { campaign, step: failedStep(error) });
      return res.status(500).json({ success: false, error: 'User email batch failed' });
    }
  });

  return router;
}

module.exports = { createUserEmailJobRoutes, runAllEnabled, RUN_BUDGET_MS };
