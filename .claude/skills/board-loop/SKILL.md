---
name: board-loop
description: Run one iteration of the chipr agent loop over the GitHub task board (scripts/board.sh): pick the next task, build it with ui-builder, verify it in a real browser with ui-verifier, open a PR, move the card. Idempotent; safe to re-run after a usage-limit reset or crash. Use for /board-loop, "continue the board", or from /loop and cron.
---

# Board loop

State lives only on GitHub (issue labels, PRs) and in git worktrees, so any iteration can resume where the last one
died. Run from the main checkout `/home/shahzod/mywork/chipr`. Autonomy: branch + PR; **a human merges**. Never push to
main, never merge, never delete issues.

## One iteration

0. **Lock**: `tmp/board-loop.lock` holds one line `<issue> <role> <ISO time>` per running agent. If a line is
   younger than 3 h, and that agent has not reported back yet (no completion notification for it in this session),
   that lane is taken. If every lane is taken (or the only free lane has no task that can run), reply "busy: <lock>" and stop. Write the lock right before spawning an agent, delete it
   when the agent reports. Older than 3 h or no such agent alive (e.g. after a usage-limit stop) = stale: delete it and
   go on; step 3 resumes the work.
1. **Look**: `scripts/board.sh list`; `gh pr list --state all --search "is:pr author:@me" --limit 30`.
2. **Close finished**: an issue in `verify` whose PR merged → `scripts/board.sh done <n>`; remove its worktree
   (`git worktree remove ../chipr-wt/<n>`).
3. **Resume** before starting new work (oldest first):
   - `doing` with a PR open → spawn `ui-verifier` on it (step 5).
   - `doing` without a PR → spawn `ui-builder` again for that issue; it reuses `../chipr-wt/<n>` if present.
4. **Pick**: if a builder lane is free, `n=$(scripts/board.sh next)`. A task whose **Depends on** issues are not yet
   merged may still start: the builder branches from the dependency's PR branch and says "stacked on #m" in the PR.
   `scripts/board.sh move <n> doing "ui-builder started"`, then spawn **ui-builder** with: issue `<n>`,
   the free lane's ports and DB (table below). On `BLOCKED:` → `move <n> blocked "<reason>"`
   and pick the next task.
5. **Verify**: spawn **ui-verifier** with the PR, worktree and `VERIFY_SLOT=3`.
   - `VERDICT: PASS` → `scripts/board.sh move <n> verify "UI verified, PR #<pr> ready for review"`.
   - `VERDICT: FAIL` → spawn ui-builder again with the failures (same worktree, same branch). At most 3 build/verify
     rounds per task, then `move <n> blocked "verification keeps failing: <summary>"`.
6. **Report** one line: what moved, PR links, what is next.

Up to two builders and one verifier run at once, each with its own ports and database so they never collide:

| Lane | Ports (web/api) | DB / slot |
|---|---|---|
| builder A | 5181 / 8011 | `chipr_e2e_loop` |
| builder B | 5182 / 8012 | `chipr_e2e_loop2` |
| verifier | 5903 / 8903 | `VERIFY_SLOT=3` |

Only tasks that touch different files run in parallel (different screens); a task that depends on an unmerged one waits for a free lane. The lock file has one line per running agent.

## Stopping

All done = no issue labeled `redesign` left in `todo` or `doing`. Then: `scripts/board.sh list`, write a summary
(PRs waiting for merge, blocked tasks with reasons), send it as a push notification if available, stop `/loop`
(ScheduleWakeup stop) and delete the resume cron job (CronList → CronDelete the one whose prompt is `/board-loop`).
