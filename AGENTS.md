# 1. Scope of Changes (Highest Priority)

Aim for small, focused commits by default so changes are easy to review. However, prioritize engineering quality over diff size, and never force a small patch when a broader solution is technically superior.

- **Go small:** Use a localized fix or addition when it solves the problem cleanly without adding technical debt.
- **Go big:** Use a rewrite, new architecture, reusable module, or meaningful cleanup when it clearly improves the long-term health of the codebase. Propose the plan and get user approval before starting a broad rewrite or refactor.

If any other section or external workflow rule conflicts with this section, this section wins.
