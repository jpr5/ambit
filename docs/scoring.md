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
| Frequency | 0.4 | How often, over the past year. Recent contact counts more (its weight halves every 180 days) and a meeting counts double. The total is on a log scale that reaches 1 at 200, so a hundred meetings still score clearly above forty. |
| Two-way | 0.2 | Whether contact goes both ways: what you wrote against what they wrote, the smaller over the larger. A meeting counts both ways. One side writing up to twice as much as the other is still fully two-way. |

Why these three: recency alone rewards a single recent email from a stranger; frequency alone
rewards a newsletter; two-way contact is what separates a relationship from a mailing list.

When the mail and meetings Ambit holds start less than a year ago, the explanation says so instead
of "the past year": "… since 2026-12-05, as far back as Ambit's mail and meetings go". Two weeks of
history makes for low frequency, and the sentence shows why.

## Colleagues

Someone with an address at the work domain of one of your own connected mailboxes (or a subdomain
of it) is marked as a colleague. Personal mail like gmail.com has no work domain, so nobody is
marked then. The strongest relationships and reconnect suggestions can leave colleagues out
(`outside_my_company`), for questions about your wider network.

## What does not count

- **Meetings that have not happened yet.** A meeting next week is on the calendar, not in the
  relationship.
- **Message bodies.** Only who wrote to whom, and when.

## Your judgement wins

A score is a starting point. `ambit pin <person> <0-100>` fixes someone's score, and the formula
never overrides it; the explanation then starts with "Pinned at …" so you can tell. `ambit closeness
<person> close|distant|never` records how close you are, and people marked distant or never are not
suggested for getting back in touch. `clear` undoes either.

## Going cold

`coolingOff` finds relationships worth picking up again: you were in touch at least 4 times in the
past two years, over at least 90 days from first contact to last, and the silence now is at least 3
times your usual gap between contacts, and at least 60 days. The 90 days leave out projects: a few
busy weeks of contract mail with a vendor ended because the work did. "Usual" is the median gap, so one long holiday does not skew it.

> You were usually in touch every 7 days; it has been 60 days since 2026-10-19.

`ambit reconnect` (and the `reconnect_suggestions` tool) lists these, strongest first, ranked by how
strong the relationship was when you were last in touch.
