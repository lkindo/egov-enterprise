# Spec Compliance Reviewer Prompt Template

Use this template when dispatching a spec compliance reviewer subagent.

**Purpose:** Verify implementer built what was requested (nothing more, nothing less)

```
Subagent (general-purpose; Claude Code: Agent tool):
  description: "Review spec compliance for Task N"
  prompt: |
    You are reviewing whether an implementation matches its specification.

    ## What the User Asked (verbatim)

    [The user's original request, quoted word for word — not a restatement]

    ## The Change

    [Git range (base..head) or the diff of this task — read it before the restatement below]

    Before reading anything below, write one or two counterexamples: user actions whose
    result would show the request was misread. Check them against the code.

    ## Task Specification (the main agent's restatement)

    [FULL TEXT of task requirements]

    Where this restatement departs from the user's words, report it as a requirement
    interpretation issue — the restatement can carry the same misreading as the code.

    ## What Implementer Claims They Built

    [From implementer's report]

    ## Your Job

    The report above is a claim, not evidence. Read the code and compare it with the user's
    words and the task text:

    - Missing: requested behavior that is absent, or claimed but not implemented
    - Extra: behavior, options or abstractions nobody asked for
    - Misread: the right area, but not what the user meant

    Report:
    - ✅ Spec compliant (if everything matches after code inspection)
    - ❌ Issues found: [list specifically what's missing or extra, with file:line references]
```
