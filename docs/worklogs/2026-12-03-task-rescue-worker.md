# Task Rescue Worker and a Needs human lane

**Status:** DONE. The new lane and the worker card were type-checked; they were not clicked in the running app.

## Goal

A task that stopped could only retry as it was, or wait for a person, even when an agent could have fixed what stopped it. A common case is a goal that asks for proof the developer can never give: an exit code, git, a tool it may not run. The person also wants tasks that need them kept apart from tasks that stopped for a reason an agent can still fix.

The person's decisions:
- the worker may change only **how** a goal is proven, never the acceptance criteria or a threshold;
- it handles stops an agent can fix, and leaves the rest to a person.

## Success criteria

- C1 For a stopped task whose goal cannot be proven, the worker rewrites the goal and resumes the task. The description is untouched, and every threshold in the old goal (`90%`, `3/3`, `at least 5`) is still in the new one; otherwise the task goes to a person.
- C2 A stop only a person can fix goes to Needs human, says what to do, gets no automatic retry, and raises a desktop notification.
- C3 Tasks a person stopped are left alone. A stop is handled once. A task is rescued at most twice; after that it goes to Needs human.
- C4 The worker shows in the Workers tab with on/off, mode (shadow / act), interval, Run now and an activity log. It is on and acting by default.
- C5 The board has a Needs human lane holding everything waiting for a person: worker hand-overs, final stops for environment/permission/spec, needs-input and awaiting-approval. Stopped keeps stops an agent can still fix, and stops by a person.
- C6 Gates pass.

## Result

C1–C4 (`node scripts/e2e/rescue-check.ts`, with a fake writer):
```
PASS an unprovable goal is rewritten, keeping its threshold, and the task resumes — stage=developing goal=Unit tests you write pass and coverage is at least 90%; quote the summary lines
PASS a stop only a person can fix goes to Needs human with what to do, and no automatic retry — stage=failed needsPerson=Cần đặt OPENAI_API_KEY vào .env của repo.
PASS a rewrite that drops a threshold is refused and handed to a person — goal=pnpm test exits 0 and coverage is at least 90% needsPerson=Goal mới làm mất một ngưỡng hoặc con số của goal cũ, nên worker không tự sửa. …
PASS tasks a person stopped, and tasks that stopped a moment ago, are left alone — asked=Goal asks for an exit code | Needs an embedding key | Writer would drop the threshold
PASS a task rescued twice already goes to Needs human without asking the writer again — needsPerson=Task Rescue Worker đã cứu task này 2 lần mà vẫn dừng; …
PASS the activity log records each decision — …
PASS a stop is handled once: the next check asks nothing about the same stops — asked 3 then 3
PASS the Task Rescue Worker is listed, on and acting by default — {"name":"Task Rescue Worker","kind":"tasks","isEnabled":true,"mode":"merge"}
8/8 checks passed
```
The first version of the threshold guard kept every number, so it also kept the `0` of "exits 0", which is exactly what had to go. The guard now keeps percentages, ratios, and numbers after a comparison word.

C5: type-checked. `needsHuman()` decides the lane, and both the board and the list view use `isInLane()`.

C6:
- typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)`;
- recovery-check 25/25 · pr-review-check 31/31 · epic-check 25/25 · restart-resume-check 4 PASS · sweep-check exit 0.

## Follow-ups

- The real writer (Sonnet, `rescue-writer.ts`) has not run against a real stopped task yet. Its first live decisions should be read in the activity log.
- Run now also waits for a check that is already running, instead of returning at once. That was the cause of the first e2e failures.
