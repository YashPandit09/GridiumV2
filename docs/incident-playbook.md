# Investigating a simulated incident

The lab applies the detection, response, recovery and improvement guidance in [NIST SP 800-61 Rev. 3](https://csrc.nist.gov/Projects/incident-response). Use the [protected profile](access-matrix.md) with PostgreSQL. Open /soc or choose Security operations. Refresh the snapshot before acting. An empty list provides no health assurance.

1. **Opened.** Compare the source, rule revision, UTC timestamps, expected range and observed value. A high reading can reflect calibration, delayed delivery or a faulty meter. Avoid assigning intent.
2. **Investigating.** An analyst selects supporting evidence and records alternatives, corroborating sources, disputed orders and equipment checks in the private note. Compare adjacent meters if available. An uncontained false alarm can close here.
3. **Contained.** The operator reviews the scope and records a reason, evidence and note. Review after 15 minutes. Holds continue until released. New manual gateway trades for this run and household receive a durable rejection. Existing receipts, other households, telemetry and autonomous simulation dispatch continue. An earlier fill stays settled. A rejected command ID stays rejected after release.
4. **Recovering.** Obtain a new signed measurement after containment and the latest alert. Check registration, age and capacity. Resolve pending intents and inconsistent order/fill states. Compare the latest pool tick with the last fill, or record the initial snapshot when there are no fills. A degraded feed blocks release. An operator records the verification. Check other open holds on the same node separately.
5. **Closed.** The analyst classifies the outcome and documents impact, remaining risk and follow-up. For a calibration fault, select Sensor fault. Append corrections against the evidence ID. The original decision remains visible.

## Evidence handling

The restricted database holds readings, original case entries and access records. Each entry has a UUID, sequence, UTC time, collector, source or supporting evidence, policy revision and SHA-256 of PostgreSQL JSONB text for the case ID, actor, action, details, source and revision. Database administrators remain trusted. A digest alone cannot establish independent custody.

GET /security records reviews of returned cases. POST /security/{id}/export stores a separate redacted copy with a parent case, review purpose, actor and timestamp. The auditor sees rule names, decisions, affected commands, checks and follow-up guidance. Private notes and numerical observations stay restricted. Lab identifiers remain visible. Treat the analyst screenshot as synthetic training material. Record any external transfer separately with sender, recipient, purpose, copy ID and time.

Use the [restore drill](recovery.md) with the entire database. Before resuming, compare active cases and their histories, blocked order outcomes and pending actions. Keep the gateway offline if any hold is missing.
