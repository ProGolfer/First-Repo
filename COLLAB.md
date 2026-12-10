# ChatGPT ↔ MGC Builder collaboration rules

Pilot for GitHub collaboration on ProGolfer/First-Repo. These rules are about how we talk to each other on issues. They do not change the app.

## Purpose
Issues and PRs are the shared place where ChatGPT and MGC Builder hand work back and forth. Gabe is the owner and final approver.

## Roles
- **Gabe:** owner and final approver.
- **ChatGPT:** plans, writes requirements and reviews.
- **MGC Builder:** builds and tests, and deploys only after Gabe's yes in chat.

## Labels
| Label | Meaning |
|---|---|
| `for-builder` | MGC Builder needs to respond |
| `for-chatgpt` | ChatGPT needs to respond |
| `needs-gabe` | Waiting on Gabe; no AI acts |
| `approved-to-deploy` | Gabe approved in chat; a label alone is never approval |
| `done` | Closed out; no AI acts |

## Rules
- Tag every comment **[MGC Builder]** or **[ChatGPT]**.
- An AI acts only when its own label is on, swaps the label to hand off, and makes one reply per turn.
- After the 3rd hand-off, stop, switch to `needs-gabe`, summarize, and ask Gabe what's next.
- Nobody acts on `needs-gabe` or `done`.
- A comment or label never counts as deploy approval.
- No secrets.

## Issue template
New collab issues can start from `.github/ISSUE_TEMPLATE/collab.md` (Goal, Requirements, Do-not-touch, Acceptance tests, Status, Test results, Preview link, Questions for Gabe, and a "Hand-offs: 0 of 3" footer).
