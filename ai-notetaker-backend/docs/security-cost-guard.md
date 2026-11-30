# Cost guard: durable caps, a spend ledger, safer Pro verification

What this change adds, how each part is switched on, what it does to users in each mode, and how to roll it back. Everything defaults to
**report** (decisions are counted and logged, nothing is refused) or **off**, so merging it changes nothing for users until a flag is flipped.

## Parts

| Part | Where | Default | Flag |
|---|---|---|---|
| Durable per-identity and per-address daily caps on the paid and LLM features (podcast, infographic, meeting bot, AI generations, Learn, Create, Compete, formatting, uploads, suggestions), a per-feature and a global dollar booking, a monthly hours cap for the meeting bot, a smaller quota for anonymous sign-ins, a per-address cap on sign-up | `src/services/costGuard.js`, `src/middleware/freeTierLimits.js`, `src/routes/auth.js` | report | `COST_GUARD_MODE=off\|report\|enforce` |
| Kill switch for every action that spends money | same | off | `COST_KILL_SWITCH=1` (applies in every mode) |
| Ledger of our own model spend (tokens, cache tokens, dollars per feature per day), read by the daily breaker | `costGuard.js` (`recordSpend`), `src/utils/llmUsage.js` (`onRecord`) | written, breaker still on the old source | `LLM_LEDGER_MODE=off\|report\|enforce` |
| Account ceiling for the breaker | `evaluateLlmBudget` | unset (no change) | `ACCOUNT_DAILY_BUDGET_USD`, `ACCOUNT_OTHER_PRODUCTS_USD` |
| Pro verification: preview of who enforcement would refuse, a transition mode, admin counts | `subscriptionTrust.js`, `routes/subscriptions.js`, `routes/admin.js` | unchanged (`log` in `fly.toml`) | `SUBSCRIPTION_VERIFY_MODE=log\|auto\|enforce` |
| Prompt caching | `src/utils/promptCache.js`, `aiService.js` | off | `PROMPT_CACHE=off\|chat\|all` |
| Results kept by content hash (summary) | `src/services/resultCache.js` | report (stores, never serves) | `RESULT_CACHE=off\|report\|on` |
| Bounds on what a request can make us send to the model | `promptCache.js`, `aiService.js` | on (only affects pathological requests) | `CHAT_HISTORY_MAX_MESSAGES` (40), `CHAT_HISTORY_MAX_CHARS` (8000), `AI_MAX_CONTENT_CHARS` (unchanged 350000) |
| Spend visibility | `GET /api/admin/cost`, `GET /api/admin/subscription-trust` (read-only, admin allowlist) | on | |

Database objects: `scripts/cost-guard-2026-11-30.sql` (rollback `...-ROLLBACK.sql`), NOT applied. Verified on a throwaway Postgres 16: applies
twice, 60 parallel `cost_take` calls against a limit of 20 admit exactly 20, anon cannot execute, grants check returns no rows, rollback runs.

## Rules

1. **Identity is server-verified.** Counters key on `req.userId` (set by the auth middleware from the token), never on a field the client sends.
   Anonymous sign-ins (`is_anonymous` in the Supabase user) get `COST_ANON_AI_PER_DAY` (15) AI generations a day instead of 300.
2. **Counters are durable and atomic.** One RPC (`cost_take`) books the identity count, the address count and the dollar bookings together, all or nothing, under row locks.
   Memory is used only in tests (`node --test`).
3. **Layers.** Per identity per UTC day; per address per UTC day (identity cap x `COST_ADDRESS_FACTOR`, default 4); a booked-price ceiling per feature
   (`COST_<FEATURE>_USD_CAP`, e.g. podcast 10, infographic 10, meeting bot 15) and for everything (`COST_GLOBAL_USD_CAP`, default 60, below the breaker's hard 75);
   the breaker on metered spend; the kill switch. The existing rolling-24 h per-user caps stay as they were and run after the durable layer.
4. **The address** is `Fly-Client-IP` when `FLY_APP_NAME` is set (Fly overwrites it), IPv6 per /64 (`src/utils/clientIp.js`). `X-Forwarded-For` is not used:
   the app runs with `trust proxy` on, so that header and `req.ip` are written by the caller.
5. **Fail closed for what spends money, fail open for the free core.** In `enforce`, a podcast, infographic, meeting bot, AI generation, Learn, Create, Compete,
   formatting, upload or suggestion request is refused with 503 `BUDGET_UNAVAILABLE` (Retry-After 60) when the store cannot be asked. Text-to-speech, recording,
   transcription, notes and sign-up never wait on it. In `report` nothing is refused.
6. **Report first.** Would-be refusals are persisted as counted reports (`cost_guard_would_refuse`, by feature and reason) and in `GET /api/admin/cost`.
7. **Visibility.** `GET /api/admin/cost?prefix=usd:` (or `id:podcast:` / `ip:podcast:`) lists today's counters; the ledger rows give spend per feature.
   SQL for the same:

```sql
-- spend by feature today (own ledger)
select kind, calls, micro/1e6 as usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens from llm_spend_daily where day = current_date order by micro desc;
-- heaviest identities today for a feature
select key, n from cost_counters where day = current_date and key like 'id:podcast:%' order by n desc limit 20;
-- addresses with the most sign-ups / paid calls today (hashed labels)
select key, n from cost_counters where day = current_date and key like 'ip:%' order by n desc limit 20;
-- who enforcement would refuse (log mode): claims that grant access without a store check
select platform, status, count(*) filter (where (metadata->>'verified') is distinct from 'true') as held_on_trust,
       count(*) filter (where (metadata->>'would_refuse') = 'true') as would_refuse from subscriptions group by 1, 2 order by 1, 2;
```

## Pro verification (the safe transition)

On main, `SUBSCRIPTION_VERIFY_MODE` is `log` in `fly.toml` (so a client's claim is accepted) and the Play key (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`) is not among the app's
secrets, so the server cannot ask Google yet. Enforcing before the key exists would hold every real purchase as `pending`.

1. Deploy this change with `log` unchanged. Each new unproven claim now carries `metadata.would_refuse` on its row; `GET /api/admin/subscription-trust` shows, per platform and status,
   `heldOnTrust` (rows that give Pro today without a store check) and `wouldRefuse`.
2. Add the Play service-account secret (owner), and confirm from the admin counts that current Android versions send the purchase token (`wouldRefuse` stays near 0 for real buyers).
3. Set `SUBSCRIPTION_VERIFY_MODE=auto` (replace the `fly.toml` line): enforcement for Android starts only once the key is present; before that Android stays in log mode and each claim is counted
   (`Subscription enforcement waiting for the Play key`). 4. When the counts are clean, `enforce` (or remove the setting: enforce is the default).
Rows that already grant access are never taken away by enforcement (a repeat is accepted unchanged); they converge to verified or expired the next time their app syncs with a token.
Rollback: `SUBSCRIPTION_VERIFY_MODE=log`.

## Rollout order

1. Apply `scripts/cost-guard-2026-11-30.sql` (additive). 2. Deploy from main with defaults; watch 24 h: `GET /api/admin/cost`, `cost_guard_would_refuse` reports, `store_down` count.
3. `LLM_CALLS_CACHE_COLUMNS=1` (the migration added the columns). 4. `LLM_LEDGER_MODE=enforce` once the ledger total tracks the dashboards (the breaker then reads one row set per day;
   unknown spend refuses paid LLM calls). 5. `COST_GUARD_MODE=enforce` once `would_refuse` is about 0 for real users and the address label differs between callers.
6. Pro verification steps above. 7. Optional: `PROMPT_CACHE=chat`, `RESULT_CACHE=on` (see below), `ACCOUNT_DAILY_BUDGET_USD`.

## Rollback

Every control is an environment value: `COST_GUARD_MODE=report` (or `off`), `LLM_LEDGER_MODE=report`, `SUBSCRIPTION_VERIFY_MODE=log`, `PROMPT_CACHE=off`, `RESULT_CACHE=off`.
The SQL can stay unused or be removed with the ROLLBACK file after setting the modes to report. Full rollback: `flyctl releases` and deploy the previous image.

## Account-wide spend

The provider's account spend is not readable through its API for this organisation, so ScribeAI cannot see other products' spend. What it can do: keep its own ledger
(`llm_spend_daily`, product `scribeai`) and honour an account ceiling the owner states: `ACCOUNT_DAILY_BUDGET_USD` minus `ACCOUNT_OTHER_PRODUCTS_USD` (a standing estimate)
lowers this product's hard level. Other products that write to the same table with their own `product` value would give a combined read.

## Prompt caching and result cache: what was measured

No model call was made. Unit estimate from `estimateSavings` (Sonnet 4.6, $3 in, $15 out, write 1.25x, read 0.1x), an 8,100-token note (the average input of live calls, 418 calls since 2026-10-11) and
a 300-token answer: a 5-turn chat costs $0.144 uncached and $0.063 cached (-57%; -67% on the input part); three summaries of the same note in 5 minutes $0.086 and $0.049 (-44%);
a one-shot call costs $0.0288 uncached and $0.0349 cached (+21%: the write premium is never paid back), so only the chat is cached under `PROMPT_CACHE=chat`. Breakeven reuse probability is about 28%. `PROMPT_CACHE=all` also reorders the summary prompt (note first) so short / medium /
long and regenerations share the prefix: that is the one change that could alter wording and it is not checked against model output. Report mode of the result cache counts how often
an identical summary is requested again before `on` is used.
