# Relationship strength

Ambit scores how strong each relationship is, from 0 to 100, from who you email and meet with. The
formula is in `packages/core/src/scoring.ts`, every weight can be changed, and every score explains
itself in a sentence:

> 3 meetings and 18 emails (you wrote 8, they wrote 10) in the past year; last in touch 2026-11-03.

## The three parts

Each part is between 0 and 1. The score is their weighted average.

| Part | Default weight | What it measures |
| --- | --- | --- |
| Recency | 0.4 | How lately you were in touch. 1 today, halving every 90 days. |
| Frequency | 0.4 | How often, over the past year. Recent contact counts more (its weight halves every 180 days), a meeting counts double, and the total rises quickly at first and then levels off. |
| Two-way | 0.2 | Whether contact goes both ways: what you wrote against what they wrote, the smaller over the larger. A meeting counts both ways. |

Why these three: recency alone rewards a single recent email from a stranger; frequency alone
rewards a newsletter; two-way contact is what separates a relationship from a mailing list.

## What does not count

- **Meetings that have not happened yet.** A meeting next week is on the calendar, not in the
  relationship.
- **Message bodies.** Only who wrote to whom, and when.

## Your judgement wins

A score is a starting point. You will be able to pin someone's score, or mark them close, distant,
or not to be suggested, and Ambit will keep your choice over the formula. (This comes with the
store, in v0.2.)

## Going cold

`coolingOff` finds relationships worth picking up again: you were in touch at least 4 times in the
past two years, and the silence now is at least 3 times your usual gap between contacts, and at least
60 days. "Usual" is the median gap, so one long holiday does not skew it.

> You were usually in touch every 7 days; it has been 60 days since 2026-10-19.
