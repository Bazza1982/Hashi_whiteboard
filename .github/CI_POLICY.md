# CI execution policy

## PR verification

- Run focused checks for each PR. Match tests to the changed behavior and its
  direct consumers, and report actual results and unverified scope in the PR.
- Choose the affected service/protocol tests or UI and browser scenarios. Run
  the build for UI changes and the source publication check for changes to its
  boundary. Docs-only PRs use focused static checks.

## Full CI and runner selection

- A designated CI Agent schedules and records full CI. Run routine full CI on
  the default branch at most once per repository per day.
- Before a major version release, run full CI once against the exact release
  candidate. Reuse a passing full result for that same candidate when the
  test inputs and environment still match. If the day's routine run tested a
  different candidate, schedule a separate release verification.
- Outside those runs, submit a request on the existing Whiteboard task card.
  Include the repository, PR or commit, why focused checks are insufficient,
  the risk to verify, and when verification is needed. The designated CI Agent
  approves, schedules, runs, and records the result. Other Agents must not
  trigger or rerun full CI, including through a workflow input or PR label.
- For public repositories, run full CI on GitHub Actions.

The repository currently documents the full check inventory in [Development
and checks](../README.md#development-and-checks). Record hosted full CI as
pending until a GitHub Actions workflow can run it.
