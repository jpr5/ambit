# Using your network

What Ambit can answer beyond "who is this", and what each answer rests on. Ask your AI client in your
own words; the tool it uses is named here, with the command that does the same.

| Ask | Tool | Command |
| --- | --- | --- |
| I'm in Lisbon next week. Who should I see? | `people_in_place` | `ambit in "Lisbon, Sintra, Portugal"` |
| Who could help me hire a designer? | `search_knowledge` | `ambit find "design lead, hired designers"` |
| Who do I know that knows Sam? | `mutual_contacts` | `ambit mutual Sam` |
| Who could introduce me to Example Robotics? | `find_introductions` | `ambit intro "Example Robotics"` |
| Here is the guest list. Who do I know? | `match_guest_list` | `ambit guests list.txt` |
| What have they been up to? | `save_research` | |
| Maya and Dev worked together | `link_people` | `ambit link <id> <id> worked together` |
| Import this contacts file | `import_contacts` | `ambit import <file>` |

Three prompts put them together: **Prepare me for my next meeting**, **Who should I see on my trip?**
and **Who do I know at this event?**

## Who does the looking up

Ambit never goes on the web. Your AI client does the reading, and hands Ambit one sentence at a time
with the page it came from and, when the page says, the date. Ambit keeps it on the person's page as
_captured_, waiting for you to confirm or remove. Something you removed is not saved again.

It keeps four kinds of finding: news, a company they are tied to beside their job, where they are, and
a change of role.

The same goes for distances, places to meet, and drafting or sending a note: those are your client's
own tools.

## People in a place

Address books and mail rarely say where people live, so at first Ambit knows where almost nobody is.
It says so, and lists your strongest relationships with no location, for your client to look up. When
someone has several locations, the latest dated one counts: people move.

Places are matched word for word. "LA" does not find Atlanta, and "Los Angeles" does not find Santa
Monica, so your client passes every name the place goes by.

## Who knows whom

Two people are taken to know each other when

- you said so,
- a page showed it, or
- they were on the same meeting or the same mail from you, with at most eight people on it besides
  you. A larger crowd says nothing.

Ambit sees only what you were on too, so this is a floor: people know many more people than it can
tell. Being on one meeting is not a friendship, and each answer says what it rests on. Take back a
link on either person's page, or with `ambit unlink`.

An introducer is ranked by how close you are to them, times how well they seem to know the other
person. Someone you have never been in touch with is not suggested.

## Guest lists

An email settles who someone is. A name with the same company does too. A name alone is taken as the
one person you know by it, and marked _check_ when the list names a company you don't know them at, or
when only a nickname fits ("Joe" and "Joseph").
