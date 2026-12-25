---
name: af-debugging
description: 'Find the root cause of a bug, a failing test, a broken build or behaviour nobody expected, and fix it there: reproduce it, gather evidence at each layer, test one hypothesis at a time, write the failing test, then fix. Use before proposing any fix, above all when the cause looks obvious, when an earlier fix did not hold, or when time is short.'
---

# Debugging

A fix without a known cause is a guess. It may hide the symptom, leave the cause in place, and cost the next person twice. So: **no fix before you can say what is wrong, where, and why it gives exactly this symptom.**

With nobody around to answer, write down what you cannot find out, and go on with what the evidence supports.

## 1. Reproduce

- Read the whole error: message, stack, file and line, and the first error, not the last one.
- Get one command, test or request that shows the problem, as small as you can make it. Note the input, what came out, and what should have.
- If it comes and goes, run it many times and look for what differs: order, timing, shared state, data, environment. Measure how often it fails, so that you can later tell a fix from luck.
- If you cannot reproduce it at all, add output where it would show, and say in your report that the cause is not proven.

## 2. Gather evidence at each layer

- See what changed lately: code, dependencies, config, data.
- Follow the wrong value backwards. Where is it first wrong? Who passed it in? Keep going until you reach the place where good input becomes bad output.
- When several parts are involved (screen, API, service, database, build steps), print what enters and what leaves each one, once. The first border where it goes wrong is where to look.
- Find something similar that works in the same code, and list every difference, also the ones that "cannot matter".
- Check what you assume: the file you edit is the one that runs, the config is loaded, the version is the one you read about.

## 3. One hypothesis at a time

Write it as one sentence: "**X** is the cause, because **Y**; if so, **Z** will show it."

- Test it with the smallest check that could prove it wrong. Change one thing only.
- Wrong? Undo that change, note what it ruled out, and form the next hypothesis from what you now know. Never pile a second change on a first that did not work.
- Right? Make sure it explains the whole symptom. A cause that explains half of it is not the cause, or not the only one.

## 4. Failing test, then fix

1. Write a test that fails because of this cause, in the repository's own test setup. See it fail, with the symptom you expect.
2. Fix the cause where it is, not where it hurts. A check added at the caller while the shared function stays wrong leaves every other caller broken.
3. Make one fix. No tidying, no "while I am here".
4. Run the test again, the first reproduction, and the tests of the other callers of what you changed.
5. Take out the output you added for the search.

Is the cause outside your reach, such as another service, a missing permission or a machine? Then make the code fail clearly at that border, if that is within the task, and report the evidence.

## 5. When fixes keep failing

After three fixes that did not hold, the picture is wrong, not the detail. Do not try a fourth of the same kind.

- Go back to step 1 with everything you ruled out, and question what you took for granted.
- Look at the design: does each fix bring up a new problem somewhere else? Is state shared that should not be? Is one part doing the job of two? Then the structure is the cause.
- If the change this needs fits the task, make it. If it is larger, keep the best safe state, and report the cause, the evidence and the change you propose.

## Signs you are guessing

| You think | Do this instead |
|---|---|
| "It is probably X, I will change it and see" | Write the hypothesis and the check first |
| "A retry or a longer wait will do" | Find what you are waiting for, and wait for that |
| "I will catch the error here" | Find out who makes the bad value |
| "The test must be wrong" | Prove it from the behaviour the task asks for |
| "It works now, I do not know why" | You are not finished: find the change that did it |

## Report

- **Symptom** and how to reproduce it.
- **Cause**: file and line, and why it gives this symptom.
- **Evidence** that proves it, with the real output.
- **Fix**, and the test that failed before and passes now.
- **Ruled out**, and what is still not certain.
