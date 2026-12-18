'use strict';
/**
 * The win-back offer (services/winbackOffer.js).
 *
 *   GET  /api/offers/winback          { success, eligible, offerTag: 'winback14', arm: 'offer'|'holdout', reason }
 *   POST /api/offers/winback/events   { event: offer_shown|offer_clicked|offer_accepted|offer_dismissed|purchase_failed, props? } -> 204
 *
 * The app shows Google Play's offer tagged offerTag only when eligible is true.
 */
const express = require('express');
const { authenticate } = require('../middleware/auth');
const { CLIENT_EVENTS, recordClientEvent, winbackEligibility } = require('../services/winbackOffer');

const router = express.Router();
const HOUR_MS = 3_600_000;
const PER_HOUR = 60;
const hits = new Map(); // key -> { n, until }: small per-account hourly limit, in memory
function take(key, now = Date.now()) {
  const h = hits.get(key);
  if (!h || h.until <= now) { hits.set(key, { n: 1, until: now + HOUR_MS }); if (hits.size > 10_000) hits.clear(); return true; }
  if (h.n >= PER_HOUR) return false;
  h.n += 1;
  return true;
}

router.use(authenticate);

router.get('/winback', async (req, res, next) => {
  try {
    if (!take(`get:${req.userId}`)) return res.status(429).json({ success: false, error: 'Too many requests. Try again later.' });
    res.json({ success: true, ...(await winbackEligibility(req.userId)) });
  } catch (e) { next(e); }
});

router.post('/winback/events', async (req, res, next) => {
  try {
    const { event, props } = req.body || {};
    if (typeof event !== 'string' || !CLIENT_EVENTS.includes(event)) return res.status(400).json({ success: false, error: 'Unknown event' });
    if (take(`event:${req.userId}`)) {
      const meta = props && typeof props === 'object' && !Array.isArray(props) && JSON.stringify(props).length <= 2000 ? props : {};
      await recordClientEvent(req.userId, event, meta);
    }
    res.status(204).end();
  } catch (e) { next(e); }
});

module.exports = router;
