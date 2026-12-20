# Matching people across sources

The same person turns up in a LinkedIn export, two address books and a year of mail. Ambit decides
which records are one person in `packages/core/src/resolve.ts`, as a pure function: it reads what is
already known and returns a plan, and the store carries the plan out.

## The rules

Strongest first. The first rule that decides, wins.

1. **A shared email address or LinkedIn profile is the same person.** Addresses are compared
   lower-cased; LinkedIn profiles are compared as `https://www.linkedin.com/in/<handle>`, whatever
   country subdomain, query string or trailing slash they were written with.
   When a record is the first to name someone known only by an address, rule 3 is asked then, so a
   bare `sam@acme.com` finds the Sam Rivera at Acme you already had as soon as his name arrives.
2. **When one record carries identifiers of two people already known apart, they are one person.**
   They are merged into the one holding more of the record's identifiers, and the identifier that
   tied them is kept as the reason.
3. **The same name at the same company is the same person**, when exactly one known person fits.
   Names are compared without accents, case, punctuation, titles (Dr, Mr) or suffixes (Jr, PhD).
   Companies are compared without legal suffixes (Inc, Ltd, GmbH), and a work email's domain counts
   as a company (`acme` from `sam@acme.co.uk`). Spaces don't count, because a domain runs the words
   together (`acmerobotics.com` is Acme Robotics). Personal mail providers such as Gmail never do.
4. **The same name and the same phone number is the same person**, when exactly one fits.
5. **Otherwise, a new person.** When two or more known people fit rule 3 or 4 equally, Ambit makes a
   new person rather than guess, and names the lookalikes so you can merge by hand.

Two things never match on their own:

- **A name.** There are many Chris Lees.
- **A phone number.** Offices, front desks and families share them.

## Why conservative

A missed match leaves two entries you can merge in one click. A wrong match mixes two people's
histories, briefs you with the wrong context, and costs trust that is hard to win back. So every rule
needs two independent signals, or one identifier that belongs to exactly one person.

## Every merge can be undone

The plan carries the reason for every match and merge. The store, which is being built next, keeps
it with each merge, and each identifier, role and fact remembers the person it was first recorded
for, so a split puts everything back where it came from.
