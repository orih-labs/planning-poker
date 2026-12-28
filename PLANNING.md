# Planning & Tracking Guide

This guide defines how work in `orih-labs/planning-poker` is planned, prioritized, scheduled and tracked. It is written for humans and agents working on the repository. It follows the GitHub-native model: **Issues are the work, Milestones are releases, Projects are the planning view, and Pull Requests are the delivery record.**

If this guide and the live GitHub configuration disagree, GitHub is the system of record for fields, options and membership; fix this guide in the same change that fixes the configuration.

## 1. Sources of truth

| Fact                                                       | Source of truth                              | Not the source of truth             |
| ---------------------------------------------------------- | -------------------------------------------- | ----------------------------------- |
| What must be built, why, and its acceptance criteria       | Open GitHub Issue                            | Chat, Kanban card, project card     |
| Release scope and exit criteria                            | GitHub Milestone (one per release/outcome)   | Milestone description in this file  |
| Priority, size, target date and workflow state of an issue | GitHub Project item fields                   | Issue labels, PR title, comments    |
| Issue type (Bug / Feature / Task)                          | GitHub Issue Type                            | Labels or title prefixes            |
| Code, behavior and operational truth                       | `main` branch and `docs/` / `requirements.md` | Any planning artifact              |
| Execution queue, assignment and handoffs                   | Hermes Kanban for the active team            | GitHub Project Status               |

**One writer per field.** Agents update GitHub for issue, milestone, PR and project fields. Hermes Kanban owns the execution queue and assignment; it mirrors the linked issue/PR state but never replaces the issue as the specification. Never create a second backlog in a document, chat or Kanban card without an issue.

Every non-trivial change starts as an Issue, unless it is a trivial docs/typo fix. A PR that resolves an issue must contain a closing keyword: `Closes #123`.

## 2. Project schema

One project per product, named `planning-poker`, owned by `orih-labs` and linked to this repository. It is the planning and roadmap view; it does not replace Issues.

### Fields

Use only the fields below. Keep built-in fields where they exist; do not add duplicate fields for the same fact.

| Field                  | Type                     | Required values / rule                                                                                                         |
| ---------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| **Status**             | Built-in single select   | `Todo`, `In Progress`, `In Review`, `Blocked`, `Done`                                                                          |
| **Priority**           | Single select            | `P0`, `P1`, `P2`, `P3`                                                                                                         |
| **Size**               | Single select            | `XS`, `S`, `M`, `L`, `XL`                                                                                                      |
| **Target date**        | Date                     | `YYYY-MM-DD`; only for a date the team has committed to. Leave empty otherwise.                                                |
| Assignees              | Built-in                 | One owner while `In Progress` or `In Review`. Multiple reviewers are allowed on a PR.                                         |
| Labels                 | Built-in                 | Optional area/topic labels (for example `area:client`). Do not use labels as status or priority.                               |
| Milestone              | Built-in                 | The release milestone this issue is committed to, or empty. Maximum one milestone per issue.                                   |
| Linked pull requests   | Built-in                 | Pull requests whose body contains `Closes #<issue>`; the project must reflect that link.                                       |
| Repository             | Built-in                 | Always `orih-labs/planning-poker`.                                                                                             |

**Issue Type** is required on every issue: `Bug`, `Feature` or `Task`. If the token or CLI cannot set it, set it in the GitHub UI before moving the issue to `Todo`. Existing `bug` and `enhancement` labels are legacy and may remain; do not rely on them as the type.

### Status definitions and transitions

| Status        | Meaning                                                              | Set when                                                         | Exit condition                                      |
| ------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------- |
| `Todo`        | Accepted and ready to be picked up; includes refined backlog work    | Issue meets Definition of Ready                                 | Work starts                                         |
| `In Progress` | An owner is working on it; no PR is open yet                         | Branch created and work started                                  | PR opens or work is blocked                         |
| `In Review`   | A PR is open and awaiting review, CI or QA                           | PR opened with `Closes #<issue>`                                 | PR merged/closed, or work returns to `In Progress`  |
| `Blocked`     | Cannot progress without a decision, dependency, access or input      | Comment on the issue stating the blocker and who owns it         | Blocker is removed; return to `In Progress`         |
| `Done`        | Issue is closed because the change is merged and verified            | Built-in workflow on issue close; also on PR merge               | Terminal; reopened issues return to `Todo`          |

Do not move an issue to `Done` manually while its PR is still open. The built-in project workflows must close the loop: **auto-add issues/PRs from the repository**, **item closed → Done**, **PR merged → Done**, **item reopened → Todo**. Verify these workflows in the project settings when onboarding a repository.

### Priority

| Priority | Use for                                                                              |
| -------- | ------------------------------------------------------------------------------------ |
| `P0`     | Security/data-loss regression, broken core flow, or blocking all work                |
| `P1`     | Committed for the current milestone; must ship to meet its exit criteria             |
| `P2`     | Planned work; scheduled after `P1` items or in the next milestone                    |
| `P3`     | Nice-to-have, cleanup or candidate for closing; may stay unscheduled                 |

Bug reports use the repository's `S1`–`S4` criticality: map `S1 → P0`, `S2 → P1`, `S3 → P2`, `S4 → P3`.

**Precedence:** a committed milestone wins over the `S1`–`S4` mapping. An issue assigned to the current milestone is `P1` even when its criticality maps lower (`S3`/`S4`); keep the milestone commitment and note the disagreement in a comment rather than lowering the priority. The opposite also holds: removing the milestone makes the criticality mapping apply again.

### Size

`XS` = under 1 hour, no behavior change; `S` = about half a day, one area; `M` = 1–2 days, multiple files and tests; `L` = 3–5 days, needs a short design note; `XL` = more than 5 days, must be split before starting. Size is for intake and planning, not an estimate of record. Story points from a planning-poker session are optional; add an `Estimate` number field only if the team decides to track them, never as a duplicate of `Size`.

## 3. Milestones

A milestone is a **release or a clearly bounded outcome**, not a sprint and not a backlog container. Milestone titles follow the release version produced by release-please:

```text
vMAJOR.MINOR.PATCH — Theme
```

Examples: `v1.2.1 — Hardening & accessibility`, `v2.0.0 — Client replatform`.

Rules:

1. Every open milestone description states **Scope**, **Exit criteria** and **Out of scope**.
2. Create a milestone only when its scope is committed; do not create an empty "future" or "backlog" milestone.
3. Assign an issue to at most one milestone, and only when it is intended to ship in that release. If scope changes, remove the milestone and comment why.
4. Discard a milestone only after its exit criteria are met and the release exists. Never reuse a closed milestone.
5. Set a due date only for an externally committed date; otherwise leave it empty. A target date on an individual issue is separate from the milestone due date.
6. Use the project's Roadmap view to group by milestone and show `Target date`; do not create separate roadmap documents.

Query current milestones:

```bash
gh api repos/orih-labs/planning-poker/milestones --paginate \
  --jq '.[] | {number, title, state, open_issues, closed_issues, due_on}'
```

Assign or remove a milestone:

```bash
gh issue edit 123 -R orih-labs/planning-poker --milestone "v1.2.1 — Hardening & accessibility"
```

To clear a milestone, use the GitHub UI or REST (`PATCH /repos/{owner}/{repo}/issues/{number}` with `"milestone": null`); `gh issue edit --milestone ""` is not a reliable removal in older `gh` versions.

## 4. Issue contract

Every issue must carry enough information for another agent or human to start without asking questions.

**Required body sections** (bugs use `.github/ISSUE_TEMPLATE/bug_report.yml`, which already covers these):

```markdown
## Context
What is wrong or needed, for whom, and why now. Link related issues/PRs/docs.

## Expected outcome
Observable behavior or capability when the work is done.

## Acceptance criteria
- [ ] Testable statement 1
- [ ] Testable statement 2

## Scope and non-goals
In scope: ... / Out of scope: ...

## Verification
Commands, tests, screenshots, frames or manual steps that prove the criteria.

## Dependencies and risks
Blocking issues, external decisions, rollout or compatibility risks.
```

**Definition of Ready** before moving to `Todo`:

- Issue Type set (`Bug`, `Feature` or `Task`); clear title and body contract above.
- Acceptance criteria are testable and scope boundaries are explicit.
- Priority and Size set in the project.
- Milestone set if and only if the issue is committed to a release.
- Dependencies are linked (GitHub issue dependencies or an explicit "Blocked by #N" comment).

**Definition of Done**:

- PR merged to `main`, CI green and review feedback resolved.
- Behavior docs / `requirements.md` updated when behavior or limits changed.
- Issue closed by the PR (`Closes #N`); project Status is `Done` automatically.
- Kanban card moved to review/done according to the team process; no card stays active after merge.

## 5. Breaking down work

- **Issue Type** classifies the work: `Bug`, `Feature` or `Task`.
- Use a **parent issue + sub-issues** for an epic only when it spans several independently deliverable PRs. Maximum two levels: parent epic → sub-issues. A checklist is enough for small work.
- Use GitHub's **blocked by / blocking** issue dependencies (or explicit comments when the token cannot set them) instead of burying dependencies in prose.
- The existing architecture/replatform issue `#112` is the reference example of a parent with phased deliverables; its phase work belongs to its milestone, not to a second tracking system.
- When a planned requirement is superseded by a larger initiative, **fold it into the parent** as an explicit checklist item (keeping its testable acceptance criteria) and close the standalone issue with a comment naming the parent. Do not leave superseded issues open in the backlog.
- Do not open a "tracking issue" that duplicates the parent issue and sub-issues.
- Bot-maintained control issues (for example Renovate's `Dependency Dashboard`) are not backlog items: leave them open and out of the project — no Priority, Size or Status.

## 6. Agent workflow

The agent token must include the `project` scope. Check and, if needed, ask the human to refresh it:

```bash
gh auth status
# If project scope is missing:
gh auth refresh -s project
```

### Discover the project and field IDs

```bash
gh project list --owner orih-labs --format json --jq '.projects[] | {number, title, url}'
PROJECT_NUMBER=<number>
PROJECT_ID=$(gh project list --owner orih-labs --format json \
  --jq ".projects[] | select(.number == $PROJECT_NUMBER) | .id")
gh project field-list "$PROJECT_NUMBER" --owner orih-labs --format json
```

Field and option IDs differ per project; always resolve them from `field-list` instead of hard-coding IDs. When using GraphQL, resolve them with:

```graphql
query ($owner: String!, $number: Int!) {
  organization(login: $owner) {
    projectV2(number: $number) {
      id
      field(name: "Priority") {
        ... on ProjectV2SingleSelectField {
          id
          options { id name }
        }
      }
    }
  }
}
```

### Pick up work

```bash
gh issue view 123 -R orih-labs/planning-poker --json number,title,body,labels,milestone,assignees
gh project item-list "$PROJECT_NUMBER" --owner orih-labs --format json --limit 200
```

Use only issues that meet Definition of Ready and are in `Todo`. Assign yourself, set `Status=In Progress`, create a branch from `main` using the prefix from `CONTRIBUTING.md` (`feat/`, `fix/`, `chore/`, `docs/`, `refactor/`), and implement.

If the issue is not yet in the project:

```bash
ITEM_ID=$(gh project item-add "$PROJECT_NUMBER" --owner orih-labs \
  --url https://github.com/orih-labs/planning-poker/issues/123 \
  --format json --jq .id)
```

Set a field with `gh project item-edit`:

```bash
gh project item-edit --id "$ITEM_ID" --project-id "$PROJECT_ID" \
  --field-id <STATUS_FIELD_ID> --single-select-option-id <IN_PROGRESS_OPTION_ID>

gh project item-edit --id "$ITEM_ID" --project-id "$PROJECT_ID" \
  --field-id <PRIORITY_FIELD_ID> --single-select-option-id <P1_OPTION_ID>

gh project item-edit --id "$ITEM_ID" --project-id "$PROJECT_ID" \
  --field-id <SIZE_FIELD_ID> --single-select-option-id <M_OPTION_ID>
```

`gh project item-edit` updates one field per invocation. Field IDs and option IDs are stable; cache them for the session, not in a document. If a value is unknown, leave the field empty rather than guessing.

### Open the PR

Open a PR with a Conventional Commit title, the repository PR template filled in, and a closing keyword in the body:

```text
Closes #123
```

Then set the project item to `In Review`. A PR that fixes a bug must name the failing test and the verification evidence (screenshots for UI changes, per `AGENTS.md`).

### Blocked work

Comment on the issue with the exact blocker and owner, set `Status=Blocked`, and keep the Kanban card blocked with the same reason. Remove the blocker comment's status and return the item to `In Progress` only after the unblocking action is complete. Do not silently abandon an `In Progress` issue.

### Finish work

After the PR merges, confirm the issue is closed, the project item is `Done`, the milestone is still correct, and the release milestone's exit criteria are updated. Close the milestone only when the release exists and all exit criteria are met.

## 7. Views and automations

The project should provide these views; configure them in the project UI if the API does not expose the setting:

| View       | Layout   | Filter / grouping                                                  |
| ---------- | -------- | ------------------------------------------------------------------ |
| `Board`    | Board    | Group by `Status`; columns in order `Todo`, `In Progress`, `In Review`, `Blocked`, `Done` |
| `Roadmap`  | Roadmap  | Group by `Milestone`; date field `Target date`                    |
| `Backlog`  | Table    | `is:issue status:Todo`, sorted by `Priority` then `Size`          |
| `Delivery` | Table    | All items, sorted by `Target date`; show `Milestone` and `Status` |

Required built-in workflows: auto-add issues and pull requests from `orih-labs/planning-poker`; item closed → `Done`; pull request merged → `Done`; item reopened → `Todo`. Do not add an Actions workflow for a job a built-in workflow already does; only add automation for cross-repo or org-wide rules, and keep it idempotent and rate-limit friendly.

## 8. Market standard: what teams use and what we chose

There is no single universal standard; the workable consensus for a small team on GitHub is:

| Concern           | Common practice in the industry                                        | Choice for this repository                          | Why                                                                 |
| ----------------- | ---------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------- |
| Work items        | GitHub Issues + Projects v2; Jira/Linear when the company already uses them | GitHub-native, no mirrored tracker                  | Already on GitHub; avoids two sources of truth and sync drift        |
| Release planning  | Milestones / versions per release or outcome (GitHub, GitLab, Jira versions) | One milestone per semver release, with exit criteria | release-please already produces semver releases and changelogs       |
| Time cadence      | Iterations/cycles/sprints (GitHub Iterations, Linear Cycles, Jira Sprints) | No iterations initially; add only with a fixed cadence | A one-developer queue gains little from sprint boundaries; `Target date` and milestones cover planning |
| Roadmap           | Roadmap layout grouped by milestone/date; "Now / Next / Later" views   | Roadmap group by Milestone + `Target date`          | Keeps planning attached to release scope, not a separate slide deck  |
| Epics             | Parent issue + sub-issues + dependencies; Jira epics/stories           | Parent issue with at most two levels of sub-issues  | Native, visible in the issue and project; no separate epic tracker   |
| Field model       | Small set: Status, Priority, Size, Target date; templates like "Team planning" / "Iterative development" | Same minimal set; no duplicate Estimate            | Enough to sort and filter; fewer fields means less stale data         |
| Labels            | Issue types for type; labels for area/topic; not for status            | Issue Types (`Bug`/`Feature`/`Task`) + optional area labels | Type is a first-class field; labels stay free for filtering          |
| Automation        | Built-in project workflows, then Actions for cross-repo rules          | Built-in workflows; Actions only when unavoidable   | Less maintenance and lower API/rate-limit risk                       |
| Agent execution   | Agent queue / Kanban mirrors issue state; GitHub remains audit trail   | Hermes Kanban executes; GitHub Issues/PRs own truth | Agents can be reassigned without losing the spec or release history  |

References: GitHub Docs — [Best practices for Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/best-practices-for-projects), [About milestones](https://docs.github.com/en/issues/using-labels-and-milestones-to-track-work/about-milestones), [Adding sub-issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues), [About iterations](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iterations).

## 9. Onboarding another repository

To apply the same model to another `orih-labs` repository, copy this file, replace `planning-poker` with the repository name, and create the project with:

```bash
gh project create --owner orih-labs --title "<repo>"
gh project link <number> --owner orih-labs --repo orih-labs/<repo>
gh project field-create <number> --owner orih-labs --name Priority \
  --data-type SINGLE_SELECT --single-select-options "P0,P1,P2,P3"
gh project field-create <number> --owner orih-labs --name Size \
  --data-type SINGLE_SELECT --single-select-options "XS,S,M,L,XL"
gh project field-create <number> --owner orih-labs --name "Target date" --data-type DATE
```

Then, in the project UI or via the Projects v2 GraphQL API, add `In Review` and `Blocked` to the built-in `Status` field, create the views above, enable the built-in workflows, and set the project README to link to this guide. Keep the project description short and link `PLANNING.md` in the repository.
