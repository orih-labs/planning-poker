# Review Learnings

Reusable engineering rules distilled from CodeRabbit and OpenCodeReview reviews.
Read automatically by OpenCode CLI (via `opencode.jsonc`) and kept in sync with `.opencodereview/rule.json`.

## Learned from PR #177 (2026-12-29)

Verified false positive from OpenCodeReview (thread on `apps/server/src/joinAdmission.ts`, restore gate):

- **[correctness]** (`apps/server/**`) Validate deployment assumptions against the actual architecture (single Node process, in-memory rooms and session tokens sharing one lifecycle) before reporting multi-worker, scale-out or persistence scenarios; an unsupported topology is not a reachable failure scenario. Kept in this repository — the single-process, in-memory architecture is a fact of this codebase (`.opencodereview/rule.json`).
- **[process]** (`**/*`) Check the `docs/` page that owns a behavior before reporting it as a bug; documented behavior is not a finding, and a page that contradicts the code is a documentation defect cited by path. Split after review on orih-labs/workflows#21: the strict, docs-authoritative form stays here (the `update-wiki` policy makes the pages the source of truth) and the softened, evidence-based form went to the org's global rules.
- **[process]** (`**/*`) Anchor every finding to an exact line of the current code plus a concrete, reachable failure scenario; speculative chains must state their assumptions and lower their severity. Promoted to the org's global rules (orih-labs/workflows#21).
- **[process]** (`**/*`) Missing test coverage is a suggestion for the review summary, not an inline correctness finding. Promoted to the org's global rules (orih-labs/workflows#21).

## Learned from PR #153 (2026-12-26)

- **[correctness]** (`.github/workflows/**`) For comment-triggered workflows, explicitly resolve PR refs (head/base SHA or ref) before checking out or reviewing; do not rely on implicit event refs.
- **[correctness]** (`.github/workflows/**`) When deduplicating workflow runs or comments, key the check to the current head SHA so later pushes are not skipped by stale duplicate detection.
- **[security]** (`.github/workflows/**`) Pin third-party CLI/tool versions to an exact release in workflow inputs; never allow `latest` to resolve at runtime in jobs with secrets or tokens.
- **[architecture]** (`AGENTS.md`) Update AGENTS.md whenever review workflows, commands, or automation handoffs change, documenting new commands and generated artifacts.
