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
| Look up everyone I met in the last 3 months | `people_to_look_up`, `read_page`, `save_research` | `ambit lookups --met 3` |
| What's new with Maya? | `check_pages` | |
| Maya and Dev worked together | `link_people` | `ambit link <id> <id> worked together` |
| Show me what's waiting for review | `review_findings` or `review_to_draw` (in the chat), `open_in_browser` | `ambit open` |
| Import this contacts file | `import_contacts` | `ambit import <file>` |

Four prompts put them together: **Look up the people in my network**, **Prepare me for my next meeting**, **Who should I see on my trip?**
and **Who do I know at this event?**

## Who does the looking up

Your AI client does the searching, and decides what is worth keeping. Ambit goes on the web only when
your client asks it to read a page, with `read_page` or `check_pages`: one public https page at a
time, signed in to nothing, never an address on your own network, and never LinkedIn, X, Facebook or
Instagram. Your client can allow those two tools once, rather than ask you about every website. The
site sees a visit from your computer, as if you had opened the page.

Your client hands Ambit what it found one sentence at a time with the page it came from and, when the page says, the date. Ambit keeps it on the person's page as
_captured_, waiting for you to confirm or remove. Something you removed is not saved again.

It keeps four kinds of finding: news, a company they are tied to beside their job, where they are, and
a change of role.

The same goes for distances, places to meet, and drafting or sending a note: those are your client's
own tools.

## Reviewing in the chat

`review_findings` shows Ambit's own view in the chat, in clients that support MCP Apps: each click
is saved at once. Claude does not show a local server's view in chats that run in the cloud. There,
and in any client that can draw but not show views, `review_to_draw` gives your client the next few
people to draw itself, and `save_review` saves what you picked. **Not now** decides nothing: that
person moves to the end until something new is found about them. In your browser, `ambit open`
always works.

Either way you decide. Ambit's own view holds a ticket your client's model never sees. With a drawn
review, Ambit relies on your client to pass on only what you chose, and your client can ask you before
it saves.

## Together with your mail

Ambit adds to what your AI client can already do; it doesn't replace it. Ambit knows who and when,
from headers only, and never what was said. Your client, if it can read your mail, knows what was
said, but not who your whole network is. So when Ambit names someone, it also names the latest
messages with them, by their ids, and asks your client to read those before it answers: what was
agreed, what is still open, and whether that person is still the one to ask.

Your client reads them through its own mail connector, with your permission. Nothing of what they
say goes into Ambit.

## Filling in your whole network

Ask your client to look up a group: people you met in the last few months or will meet in the next
few, everyone you emailed in the last year, a company, a tag, or everyone. `people_to_look_up` hands
it a batch at a time, whoever you meet soonest first and then your closest. Each person looked up is
noted, even when nothing certain was found, so asking again carries on where it stopped.

The prompt has a method. Each person is searched for alone, by name and employer; several names in one
search finds nobody. Two things must match before anything is saved. From there it follows the links
the person publishes themselves, and stops after five searches and pages. It never works out who is
behind a nameless account, and does not save from sites that sell contact details.

People's own pages (a site, blog, newsletter, code or talks) are kept with them. When they come up
again, `check_pages` reads those first and gives back only what changed, which costs far less than
searching. A page that is not theirs can be removed on the person's page; it is not added again.

Expect gaps. People who write, speak, invest or practise law are usually easy to find. Support, sales
and operations staff often have nothing public beyond LinkedIn.

Someone comes up again after 90 days, or however long you say. To keep your network fresh, schedule
the prompt in your client, such as every weekday: each run does one batch and stops. In Claude, look
under scheduled tasks. Looking people up uses your client's own allowance.

Only public, professional life is saved: a city and never an address, a role, companies, news. The
prompt tells the client to leave out health, family, religion, politics and money, not to search for
anyone's email address or phone number, and not to copy LinkedIn's pages.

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
