---
name: af-review-diff
description: Review a code change (a diff, branch, worktree, commit range, or PR) the way Anthropic's Claude Code team does it — hunt for real bugs against the change's stated intent, independently verify every finding before keeping it, drop style and cleanup noise, tag each survivor Important / Nit / Pre-existing with file:line evidence and a concrete failure scenario, and open with a count. Posts findings, never approvals. Use when asked to review code, review a diff or PR, check a change before merge, act as the reviewer step of an agent workflow, or re-review after fixes — "review code", "review PR", "review diff", "soát code", "kiểm tra thay đổi" — even if the user does not name a method.
---

# Review a diff: find real bugs, verify, rank

The goal of review is to stop real problems from shipping while spending as little human time as possible. Noise works against that goal. Every false or trivial finding costs a round of fixing and re-review, and when an agent is the author it fixes everything you say, so noise turns directly into more commits and more rounds. Report fewer, truer findings.

You post **findings**. Approving a change is a human decision. Never write that a change is approved or safe to merge.

## 1. Establish intent before reading the diff

Without the stated intent you cannot review a diff, only proofread it. Look for the intent in this order:
1. The requirement or plan file you were given.
2. The PR description.
3. The task prompt.
4. The commit messages.

If you find none, say so in the summary and limit yourself to defects that are wrong under any intent: crashes, data loss, security problems.

Then load the repo's own rules: `CLAUDE.md`, and `REVIEW.md` if it exists. `REVIEW.md` may say what failure looks like in this repo, which paths to skip, and how many nits to allow. It overrides the defaults below.

Get the diff against its real base, for example `git diff <base>...HEAD` or the worktree compared with its base commit, and note which lines are new.

**A large diff is reviewed in slices, not read top to bottom.** When it changes more than about 15 files or 500 lines (not counting lockfiles, generated files and snapshots):
1. Write one line per file saying what the change does there, and mark the files that are mechanical (renames, generated code, moved code) apart from the files that hold the real change.
2. Run the lenses in section 2 on the real-change files first, one group of related files at a time, together with the tests that cover them.
3. In the summary, say that the change was large, list the files you only skimmed, and say whether it should have been split. Do not let size alone block it.

## 2. Hunt

Read the diff together with the surrounding code it touches, not the diff alone. Many bugs only show up at a call site, in a caller's assumption, or in a contract. Work through each lens:

- **Intent:** does the change actually do what it says, completely? For a bug fix, does it fix the root cause or only the symptom that was reported?
- **Breakage:** callers, other implementations of an interface, persisted data, public API shape, config, migrations, concurrency and ordering, error paths, and the empty, null and boundary inputs.
- **Security:** injection, authorization checked server-side, secrets in code or logs, unsafe file or shell paths built from input.
- **Repo rules:** clear violations of rules written in `CLAUDE.md` or `REVIEW.md`. Rules you made up do not count.
- **Docs that now lie:** comments, `CLAUDE.md` lines, or API docs that this change has made false.

If you can start subagents (the Agent tool), run one hunter per lens in parallel. Give each one only the intent, the diff, and the repo path, not your own opinions. Otherwise, go through the lenses one after another yourself.

Write down every candidate with a file and line. At this stage, write it down whether or not you are sure.

## 3. Verify every candidate

A candidate becomes a finding only once it has survived an attempt to disprove it. For each candidate:
- Open the code at the cited line. Do not judge it from a symbol's name. Read the actual definition or caller.
- Write down a concrete **failure scenario**: a specific input or state, and the wrong output, crash or corruption it produces. If you cannot write one, drop the candidate.
- Check whether something already handles it, such as a guard upstream, a type that makes it impossible, or a test that covers it.

If you can start subagents, give each candidate to three fresh verifiers that see only the candidate and the code. Keep it only if at least two of them independently confirm it. Otherwise, do a separate skeptical pass yourself after the hunt, and argue against each finding as if you were its author.

## 4. Filter and tag

Drop findings that are only about style, formatting, naming taste, logging or diagnostics, refactoring ideas, or "could be cleaner". If the linter or formatter would catch it, it is not your job.

Tag each finding that survives:
- **Important:** a bug or risk that this change introduces or makes worse. These block the change.
- **Nit:** real, but minor. Report at most 3, or whatever cap `REVIEW.md` sets.
- **Pre-existing:** a real bug in code the change did not introduce, found because the change touched that area. Tag it so it is not mistaken for the author's fault. It does not block the change.

When one root cause appears in several places, report it **once as a class** and list every instance. Then the author fixes all of them in one round instead of one per round.

On a re-review, report only what is new or still unfixed. Do not repeat findings that were already addressed. If this is the third or later round and Important findings remain, say plainly that the approach may need rethinking rather than another patch.

## 5. Report

Open with a count. If there is nothing to fix, say that plainly, without padding. Order the findings by severity. Use this format and write it in the language of the request:

```markdown
# Review: <change title>
**<N> Important · <N> Nit · <N> Pre-existing**   ← or: **No issues found. Nothing to fix.**
Intent reviewed against: <file / PR / prompt>
Risk: low | medium | high — <one line: what this change could break and how widely>

## Important
### 1. <one-line statement of the defect>
`path/to/file.ts:42`
- Failure scenario: <concrete input/state → wrong result>
- Fix: <the smallest change that removes it>

## Nit
...

## Pre-existing
...

Verdict: blocking | clear
```

The last line must be exactly `Verdict: blocking` when there is at least one Important finding, and `Verdict: clear` otherwise. Automated workflows read that line to decide whether a human has to step in, so keep it on its own line with no other text.

How to judge risk: changes to docs, copy, or additive code behind a flag are **low**. Ordinary product logic is **medium**, and so are caching, updaters, prompts, and config. Auth, payments, data migrations, CI, and release paths are **high**. Risk is a property of the change, not of how confident you are in it.
