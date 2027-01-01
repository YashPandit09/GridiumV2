# Case study: holding a doubtful meter report without cutting the power

**Problem.** In a simulated 15-household market, a meter can report energy it could not have produced.
Settling on that report moves money for energy that may not exist. Disconnecting the household punishes
it for what may be a faulty sensor.

**Design.** Physical truth and reported readings are stored separately. Rules compare each report with
identity, freshness and rated capacity. A failed check can hold that household's settlement while its
demand is still served, and release needs a new signed reading and reconciliation.

**Measured outcome.** Over 80 disputed fixture cases, monitoring alone settled 25 Wh wrongly per case and
enforcement settled none. Enforcement also held 10 valid trades, all from a faulty battery sensor.
([results](../experiments/results/v2/results.md))

**A negative result.** The trained DDPG fee controller left more energy unmet than a fixed fee in all four
environments, while a simple rule did better than both.

**Limitation.** The data and fixtures are synthetic and deterministic, and this comparison ran offline
rather than through the live gateway. It shows that the policy behaves as written, not how often real
meters fail.

**Team.** Created by the Live-Ai team: Shaunak Rane, Yash Pandit and Sanket Deka.

**Commit evidence.** The repository records the following examples under Git author names.
They establish code changes. Each contributor still needs to confirm any personal claims.

- YashPandit09 implemented [interval uniqueness for proof settlement](https://github.com/YashPandit09/GridiumV2/commit/04e9314)
  and [ordered ledger postings and recovery](https://github.com/YashPandit09/GridiumV2/commit/53660aa).
- sanket implemented [incident and settlement work](https://github.com/YashPandit09/GridiumV2/commit/940e59d)
  and [surveillance and paired experiments](https://github.com/YashPandit09/GridiumV2/commit/9bbb962).

[Watch the incident and read the transcript](demo.md#recorded-walkthrough).
