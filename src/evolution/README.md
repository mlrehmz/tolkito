# Behavior experiments and evaluation

A creator can test a proposed change to an agent’s instructions without changing the active role. The design separates candidate creation, observation, judgment and release.

1. Record an observation linked to a completed turn. [Candidate construction](candidate.ts) validates the proposed change against the selected baseline, including its version and prompt budget.
2. Authorize the exact plan and start a local run. The [comparison runner](../execution/experiment.ts) uses paired inputs, a fixed model and a finite generation allowance. It rejects a hosted provider and does not retrieve production history.
3. Inspect blinded pairs and record judgments. [Evaluation](evaluation.ts) controls the assignments and report. The service keeps paired outputs outside the conversation feed.
4. Review the result before promoting a candidate. [Release handling](../store/evaluation.ts) distinguishes promotion from activation and checks the current version. Restoration, quarantine and dispute are separate operations.

These experiments compare behavior on selected cases. They do not train model weights or guarantee a better script.

Run `npm run test:layer -- 09` and `npm run test:layer -- 10`. Recheck interruption, stale authorization, blind assignment, restoration and queued work when changing any version boundary. The browser journeys are [candidate setup](../../tests/09/ui.cjs) and [review and activation](../../tests/10/ui.cjs).
