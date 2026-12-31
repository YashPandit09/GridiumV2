# 001 · Use the local engine branch as the integration base

**Accepted for Phase 1.** Create independent GridiumV2 history from the local snapshot recorded in the [manifest](../baseline.md). Keep the source branch intact for recovery. Use the root commit to compare or restore files in an isolated worktree.

Public Live-Ai main at df24eb409a046d1004da9beb416dbac7d3e31123 is five commits ahead of the chosen revision. The 10-file diff adds a backend wakeup banner, client retry and fallback state, SPA redirects, deployment documentation, CPU dependency settings, gateway exception handling and a launcher restart loop.

The restart monitor looks up services outside the function where the list is defined. A dead service can therefore raise NameError. Both launchers also conflate startup with environment management. Fail visibly, stop owned children and let the operator decide when to retry. Do not import blanket exception handlers or change mock fallback, client retry or host redirects during baseline work. Use an explicit CPU install for the test environment. Revisit connection UX in Phase 2 and hosting separately.

Limit the first release to a local simulation. The inherited marketplace, settlement, proof verification and AI performance claims are experimental. An empty telemetry array and simulated events must never be interpreted as settlement evidence.
