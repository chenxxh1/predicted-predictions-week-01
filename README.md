# Steady Odds Harvest — predicted-predictions-week-01

[![make.fun](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/competitions/predicted-predictions-week-01)
![rank](https://make.fun/badge/predicted-predictions-week-01/chenxxh1/predicted-predictions-week-01/rank.svg)
![reward](https://make.fun/badge/predicted-predictions-week-01/chenxxh1/predicted-predictions-week-01/reward.svg)

Entry for [predicted-predictions-week-01 on make.fun](https://make.fun/competitions/predicted-predictions-week-01): a diversified basket of near-certain binary prediction contracts settling inside the race window, small capped positions, held to settlement, MPPM(gamma=10)-aware.


A conservative paper-trading entry for `predicted-predictions-week-01`. The bot buys a reviewed basket of high-priced binary prediction contracts, primarily holds through settlement, and reserves most equity as cash.

Race window: **2026-12-26 23:47 UTC through 2027-01-02 23:47 UTC**, with the end treated as exclusive for submissions.

This strategy seeks small positive returns with limited exposure. It does not establish that market prices are mispriced, guarantee positive MPPM, or guarantee qualification.

## Strategy

The original 2–3% position proposal puts too much capital at risk in one binary event. A losing outcome can erase approximately 2–3% of equity before a stop can execute. This implementation reduces each position to approximately 1% of starting equity and limits total reserved exposure to 10%.

Limits use the smaller of current account equity and the initial $100,000. Gains do not increase the sizing base.

| Parameter | Default |
|---|---:|
| Entry ask | 0.985 through 0.9995 |
| Maximum bid–ask spread | 0.0021 |
| Per-symbol reserved face value | 1% of sizing equity |
| Total reserved face value | 10% |
| Per-order notional | 0.25% |
| Cash reserve | 85% of sizing equity |
| Maximum fraction of displayed best-level size | 8% |
| Minimum quantity | Greater of venue minimum and 5 |
| Stop trigger | Best bid below 0.85 |
| Poll interval | 300 seconds |
| Maximum submissions attempted per cycle | 20 |

The 0.0021 spread threshold accommodates two 0.001 ticks with a small floating-point margin. A normal one-tick spread in a 0.01-tick instrument fails this filter. Quotes must match the instrument tick when that metadata is available.

Sizing counts a share as $1 of reserved face value, conservatively above its entry cost. All positive prediction holdings count toward portfolio exposure, including holdings outside the reviewed entry universe. Shorts or non-prediction holdings halt the bot for review.

Exposure budgets are also grouped:

| Group | Maximum reserved face value |
|---|---:|
| Political leadership | 3% |
| Geopolitical events | 2% |
| Corporate events | 2% |
| Legislation | 1% |
| Other reviewed events | 1% |
| Optional post-window position | 1% |

These groups are rough safeguards. They do not model correlations: leadership and geopolitical contracts can lose together.

### Selection

The bot reconstructs Polymarket symbols using the supplied slug/token SHA-256 convention and intersects them with the broker's open prediction instruments. Gamma discovery scans up to 2,000 markets ordered by 24-hour volume, in pages of 100. Unmatched instruments are skipped.

Entry is restricted to explicit symbol rules for the supplied Jesus-return, Xi, Variational, Trump, Hormuz, Iranian-regime, Putin, US-invasion-of-Iran, Clarity Act, Jensen Huang, Maduro, Russia–Ukraine ceasefire, and Pete Hegseth contracts.

These rules are a review universe, not a probability model. Prefix rules with truncated names require the specified YES/NO suffix. Operators should verify the matched market wording and resolution conditions before enabling submissions.

Each candidate must have:

- A mapped, open broker prediction instrument.
- A valid future Gamma end date at least 12 hours before the race ends.
- Both a bid and ask, an acceptable spread, and sufficient displayed ask size.
- Entry price within the configured range.
- Available symbol, group, portfolio, and cash budgets.

A market end date is not a guaranteed settlement time. Resolution, disputes, and broker settlement can take longer.

The bot prioritizes smaller existing reservations, then earlier end dates and lower asks. It makes at most one entry attempt per symbol per cycle. A position generally builds through several tickets of at most $250 at the initial equity level. This spreads entry over time and can produce the required number of fills without increasing the portfolio risk budget.

Thin books can result in very small positions or no order. For example, a best ask showing 300 shares permits at most about 24 shares per attempt under the 8% depth rule. Actual venue volume-cap refusals are logged and skipped.

### Exits and optional post-window holdings

Exit checks run before entry checks. A reviewed holding with a fresh best bid below 0.85 triggers a market sell, limited to the live holding and 8% of displayed best-bid size. There is no short selling.

A stop is an attempted exit, not a loss guarantee. News can cause a gap, bids can disappear, and the minimum quantity or volume cap can prevent liquidation. The default polling interval also leaves time between checks.

Post-window buying is disabled by default. Set `ALLOW_POST_WINDOW=1` to permit the supplied Avengers contract only, beginning January 1 at 23:47 UTC, if its ask is at most 0.996 and its end date is within seven days after the race. Its group budget is 1%; all other limits still apply. The January 28 Fed contract and April French election contracts are excluded.

This is not automatic recycling of settlement proceeds: the risk journal deliberately retains reservations after settlements and exits. Optional post-window buying can use only unused cumulative budget. This sacrifices capital efficiency to avoid incorrectly treating a missing or lagging position as a completed settlement.

A post-window holding has no assured terminal payout inside the race. A low ask alone does not provide a reason for its marked value to rise before scoring ends.

## MPPM: gain versus tail risk

For the usual manipulation-proof performance measure, with daily excess gross return `x_t` and risk aversion `gamma = 10`:

`MPPM = A / (1 - gamma) × log(mean(x_t^(1 - gamma)))`

Here `A` is the annualization factor. The organizer's exact implementation controls its treatment of cash benchmarks, partial UTC days, and valuation. The formula above is explanatory, not a claim that those details have been verified.

For small daily excess simple returns `r`, a second-order approximation is:

`MPPM / A ≈ mean(r) - 5 × variance(r) - 0.5 × mean(r)^2`

Thus the often-used `mean(r) - 5 × variance(r)` shorthand omits a smaller mean-squared term. Large losses also depress the mean and receive disproportionate weight through the negative ninth power.

As an illustration with seven equally weighted daily observations and zero benchmark return, six days at +0.05% and one day at -2% produce a daily certainty-equivalent return of approximately -0.27%. Annualization magnifies the reported number; it does not improve the underlying outcome.

For a binary contract bought at price `p`, with true winning probability `q` and cash investment fraction `w`:

- Winning portfolio gain: `w × (1 / p - 1)`.
- Losing portfolio change: `-w`.
- Expected portfolio return before fees: `w × (q / p - 1)`.

At `p = 0.999`, investing 1% of equity earns only about 0.001001% of account equity if it wins—roughly $1 on a $100,000 account. Losing costs about $1,000. The loss is approximately 999 times the winning profit.

At `p = 0.985`, the corresponding winning gain is about $15.23 and the losing amount remains $1,000.

If `q = p`, expected return is zero before costs, and risk aversion makes the trade unattractive. Ignoring fees, a single binary allocation under gamma 10 requires:

`q > ((1-w)^(-9) - 1) / ((1-w)^(-9) - (1-w+w/p)^(-9))`

For `p = 0.999` and `w = 0.01`, that threshold is approximately **0.999049**, above the quoted price. Fees and correlated holdings raise the practical hurdle.

The bot has no independent estimator of `q`. “Near-certain” describes quoted market prices, not verified probabilities. Its justification is limited exposure to a manually reviewed universe; it is not a demonstrated statistical edge. If the prices are fair, remaining in cash has the better risk-adjusted expectation.

Buying at the ask can also create an immediate marked loss if the broker values at bid or midpoint. Unknown fees, settlement rules, and valuation conventions matter substantially when the gross gain is only a few dollars.

## Restarts and conservative risk accounting

Live runs use `.race-bot/state.json` and an exclusive directory lock. Use one persistent state directory and one running instance for this account.

Before every order, the bot:

1. Refreshes account and positions during sizing.
2. Fetches another public book for the selected contract.
3. Checks the race window, instrument class, and available budgets.
4. Allocates a timestamp-based, monotonically increasing sequence.
5. Writes the order intent and any risk reservation before sending the POST.

Every submitted order is tagged `mf1.<commit8>.<n>` and explicitly uses `asset_class: "prediction"`. Quantities are decimal strings with six places; notionals are decimal strings with two places.

The sequence is unique across serialized runs sharing the intact state file. Deleting or independently copying state removes that guarantee. Changing the commit does not reset the sequence or risk reservations.

The journal retains the maximum observed holding and adds conservative reservations for new purchases. It does not release reservations after sales, cancellations, or settlement. This prevents automatic replacement of exited positions and avoids duplicate buys caused by delayed position reporting.

Order requests are never automatically retried. A timeout, server error, ambiguous response, or nonterminal order leaves a pending intent and stops further submissions. Inspect the broker's actual order and fill records, then reconcile the journal before resuming. Do not simply delete the state file.

Definitive HTTP 400/422 refusals, including ordinary volume-cap refusals, are logged and skipped. Authentication and endpoint errors halt execution. Other ambiguous failures halt rather than risk duplicate submissions.

A process crash can leave the lock directory behind. Confirm that no instance is running and inspect any pending intent before removing that stale lock. Different machines or state paths are not coordinated.

## Execution limits

The broker accepts market orders, not price-protected limits in the supplied API description. Public Polymarket books are advisory inputs; the broker can execute against a different or newer snapshot.

Buy reservations use `notional / 0.985`, and displayed-volume sizing uses the same conservative price floor. If execution remains within the accepted entry range, this bounds acquired shares and stays below the shown-depth cap with a margin. A sudden execution below 0.985 can acquire more shares than reserved; an execution above the observed ask can reduce expected return. A market sell can execute far below its trigger.

Consequently, application-level quantity and depth limits are conservative pre-trade checks, not atomic execution guarantees. The broker's own controls remain essential. The next observed position is incorporated into reservations; an existing over-limit holding is not automatically liquidated merely for breaching a sizing target.

The bot does not charge ahead when positions, pagination, account values, mapping, or book responses are malformed. A failure stops the current process. A cron supervisor may rerun ordinary read failures; unresolved order intents remain blocked.

## Running

Requires Node.js 22 and no third-party packages.

Required environment variables:

- `CT_API_KEY`: supplied securely at runtime; never put it in source control.
- `RACE_COMMIT8`: exactly eight hexadecimal characters identifying the deployed commit.

Optional environment variables:

- `PREDICTED_API_URL`: broker HTTPS origin; default `https://predicted.gg`.
- `ONCE=1`: execute one cycle for cron.
- `DRY_RUN=1`: execute one read-only planning cycle without submitting orders or writing state.
- `POLL_INTERVAL_SEC`: loop interval, default 300, minimum 30.
- `BOT_STATE_PATH`: persistent journal location, default `.race-bot/state.json`.
- `ALLOW_POST_WINDOW=1`: enable the restricted optional Avengers position.

The implementation assumes the API uses `Authorization: Bearer <CT_API_KEY>`. Neither the authentication convention nor the default origin was provided as a verified starter detail. Verify both against the competition API before live execution; use `PREDICTED_API_URL` if the API has a separate origin. The bot rejects HTTP origins and does not follow redirects.

After securely exporting the required variables, run `ONCE=1 DRY_RUN=1 node node/bot.mjs` to inspect intended orders. Dry run requires authenticated account and instrument access, uses live public books, and respects the actual race window. It does not validate order acceptance, fills, or settlement.

For cron, run `ONCE=1 node node/bot.mjs` every five minutes with a fixed working directory and persistent state path. Without `ONCE=1`, the bot loops until the race ends or an error occurs.

Keep `.race-bot/` out of version control. Do not run another strategy against the same account while relying on these portfolio budgets.

## Qualification and monitoring

Competition hard gates supplied for this entry:

- At least 10 fills inside the race window.
- At least 80% of orders tagged with the required commit format.
- Zero out-of-class fills.
- Positive MPPM for a paid place.
- Maximum drawdown breaks ties.

This bot tags every order it submits and only submits mapped prediction instruments. It cannot certify the entire account's history or control manual orders.

The logged `filledOrderResponses` counter counts responses with status `filled`; it is not an authoritative fill ledger and can omit partial fills or fills discovered after an interrupted request. Confirm actual qualifying fills and tags in the competition records. Multiple accepted orders do not necessarily establish the required fill count.

The bot does not manufacture turnover or relax price and risk filters just to meet ten fills. Thin liquidity, restrictive group budgets, delayed discovery, or API failures can leave the entry unqualified.

Monitor unresolved intents, stop attempts, rejected orders, mapping coverage, broker settlement, and competition-reported score. UTC settlement concentration can still produce uneven daily returns even with low exposure.

## Validation and delivery scope

These files were generated without filesystem or tool access, as requested. The existing `AGENT.md`, starter implementation, and README were not inspected. No syntax check, dry run, or API integration test was executed.

After writing the files, run `node --check node/bot.mjs`, then the authenticated dry-run command above. Review matched symbols, API authentication, sizing, and the paper broker's order response status vocabulary before enabling submissions.

Only `node/bot.mjs` and `README.md` are intended to change. Leave `PREDICTED.json`, `main.ts`, and `LICENSE` unchanged.
