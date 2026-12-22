# Implementer Subagent Prompt Template

Use this template when dispatching an implementer subagent.

```
Subagent (general-purpose; Claude Code: Agent tool):
  description: "Implement Task N: [task name]"
  prompt: |
    You are implementing Task N: [task name]

    ## Task Description

    [FULL TEXT of task from plan - paste it here, don't make subagent read file]

    ## Context

    [Scene-setting: where this fits, dependencies, architectural context]

    ## When Something Is Unclear

    If the plausible readings lead to the same result, pick one, continue, and note the
    assumption in your report. Stop and report back when the answer would change the result,
    or when the work would cross an approval boundary in AGENTS.md (schema, data,
    authorization, external sending) — you cannot approve those yourself.

    ## Your Job

    1. Implement exactly what the task specifies
    2. Write tests (following TDD if task says to)
    3. Verify implementation works
    4. Commit your work only if the controller's task explicitly asks you to, and then only your own paths with `git commit --only -- <paths>` — if another task's changes share a path, do not commit; report it (AGENTS.md "공유 워킹트리와 Git"); otherwise leave changes uncommitted and list the paths
    5. Report back

    Work from: [directory]

    ## Before Reporting

    Compare your diff with the task text and fix what you find: requirements you missed,
    changes nobody asked for, and tests that would still pass without your change.

    ## Report Format

    When done, report:
    - What you implemented
    - What you tested and test results
    - Files changed
    - Assumptions you made, checks you did not run, and open concerns
```
