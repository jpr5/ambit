# Syncing mail and calendar

Ambit learns who you are in touch with from your mail and calendar: Gmail and Google Calendar, or
Microsoft 365 and Outlook.com. It keeps **headers and events
only**: who wrote to whom, when, with what subject, and who came to which meeting. It never stores a
message body or an attachment.

There are two ways to connect, and you can use both.

## The easy way: through Claude's connectors

If you use Ambit from Claude and have Claude's **Gmail**, **Google Calendar** or **Microsoft 365**
connector switched on, there is nothing to set up. Ask Claude to catch Ambit up from your mail and
calendar (in Claude Desktop, the **Catch up from my mail and calendar** prompt does it). Claude reads
through its own connector and hands Ambit only who wrote to whom, when, and the subject, and who came
to which meeting. Ambit applies the same rules as its own sync (below), and `mail_coverage` tells
Claude what is already read and what to read next, a month at a time, until three months are covered.

To stay current, ask again now and then, or set up a scheduled task in Claude to do it daily.

What to know:

- **Claude reads the mail.** The connector can read whole messages; Ambit asks Claude to pass only
  the sender, recipients, date and subject, and stores nothing else, but the reading happens in
  Claude, as with anything you ask Claude to look at.
- **It runs while Claude works**, in a chat or a scheduled task, and uses your Claude plan's usage.
  Claude writes out every header it hands Ambit, so this way goes back three months, not a year:
  on a real mailbox, two weeks of sent mail took about 20 connector calls. For a year of history,
  use Ambit's own sync, below.
- Ambit registers no app and holds no sign-in token for this.

## From a Google Takeout export

No app and no sign-in: download your mail and calendar from Google and import the folder.

1. At takeout.google.com, **Deselect all**, then tick **Mail** and **Calendar**, and create the
   export as a .zip. Google emails a link when it is ready, sometimes hours later.
2. Unzip it, and run `ambit import ~/Downloads/Takeout` (the folder that holds `Mail` and
   `Calendar`).

Ambit reads only the headers in the mbox, never a body, and takes the last year of mail and the
next 60 days of meetings, by the rules below. Every occurrence of a repeating meeting counts, less
skipped and cancelled ones. Calendars you were not on (a teammate's shared calendar, holidays) are
left out. Your address comes from the primary calendar's file name or the mail itself; `--account`
names it otherwise. Importing a newer export later adds only what is new. The export holds your
whole mailbox, so delete it once it is imported.

## Ambit's own sync

Ambit can also read your mail and calendar itself, in the background, from your computer straight
to Google or Microsoft: headers only, enforced by the permission it asks for, a whole year in
minutes, and nothing through Claude. For now this needs your own Google or Microsoft app, below; a
one-click version is planned.

Everything it learns goes into your Ambit database on your computer. The sign-in token stays in
your operating system's keychain (Keychain on macOS, Credential Manager on Windows, the Secret
Service on Linux), never in the database.

### Connecting Google

Ambit signs in with **your own** Google OAuth client, so your data never goes through anyone
else's Google project. Setting one up takes about five minutes:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (any name).
2. Under **APIs & Services → Library**, enable the **Gmail API** and the **Google Calendar API**.
3. Under **Google Auth Platform → Audience**, pick a user type:
   - **Internal**, if your account is on Google Workspace. This is the best choice when it's
     available: no warning screen, and the sign-in doesn't expire.
   - **External** for a personal Gmail account. Add yourself under **Test users**. While the app's
     publishing status is **Testing**, Google ends the sign-in after 7 days, and `ambit sync` will
     tell you to connect again. To avoid that, press **Publish app**. Google then shows an
     "unverified app" warning when you sign in, which you can continue past for your own account.
4. Under **Google Auth Platform → Clients**, create a client of type **Desktop app** and download
   its JSON file.
5. Run:

   ```sh
   ambit connect google --client-file ~/Downloads/client_secret_….json
   ```

   Your browser opens Google's consent page. Afterwards it comes back to Ambit on `127.0.0.1` for a
   moment, and the first sync starts. You can also set `AMBIT_GOOGLE_CLIENT_ID` and
   `AMBIT_GOOGLE_CLIENT_SECRET` instead of passing the file.

The scopes Ambit asks for are `openid email` (to know which account signed in),
`gmail.metadata` and `calendar.readonly`. The sign-in uses the loopback flow with PKCE that Google
documents for desktop apps.

### Connecting Microsoft 365 or Outlook.com

Ambit signs in with **your own** Microsoft Entra app, as a public client with PKCE: there is no
secret to keep. Registering one takes about five minutes:

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), open **App registrations →
   New registration**. For **Supported account types**, pick your organization only for a work
   account, or "any organizational directory and personal Microsoft accounts" to include Outlook.com.
2. Under **Redirect URI**, choose **Public client/native (mobile & desktop)** and enter
   `http://localhost`. Microsoft ignores the port on a localhost redirect, so Ambit can use any.
3. Under **API permissions**, add Microsoft Graph **delegated** permissions: `User.Read`,
   `Mail.ReadBasic`, `Calendars.Read` and `offline_access`. None needs an administrator's consent,
   though some organizations require approval for every new app.
4. Copy the **Application (client) ID** from the app's overview, and run:

   ```sh
   ambit connect microsoft --client-id <application id>
   # a work account limited to one organization:
   ambit connect microsoft --client-id <application id> --tenant <tenant id or domain>
   ```

`Mail.ReadBasic` reads mail without its body, preview or attachments. It gives no raw headers
either, so with Microsoft, lists and bulk mail are recognised by their sender (`noreply@` and the
like) rather than by `List-Unsubscribe` as with Gmail.

The first sync reads your calendar, then a year of sent items, then a year of the inbox. After that,
Microsoft Graph's delta query brings only what is new in each folder. If the delta has expired,
Ambit reads the year again, and nothing is counted twice.

`ambit disconnect` deletes the sign-in from your keychain. Microsoft has no call for an app to give
back its own access, so to take it back as well, remove the app at
[myaccount.microsoft.com](https://myaccount.microsoft.com) (Apps and services).

### One mailbox, counted once

Ambit's own sync takes over from anything read earlier for the same account, so no message counts
twice.

- **A Takeout export of the year** becomes the sync's own mail, since Gmail gives a message the same id
  in both, and the sync reads only what is newer. That matters: Google lets an app read about 300
  messages a minute for one person, so a year of a busy mailbox takes hours without it. An export that
  starts late is not taken for the whole year. Export all your mail, not a few labels.
- **Anything else**, such as what Claude's connectors read, is dropped when the first full sync
  finishes. The people it added stay.

When Google says to slow down, Ambit waits and carries on. A sync that is stopped picks up where it
left off. After that, an export or a catch-up through Claude
for the account is refused.

## What counts (both ways)

The rules live in `packages/core/src/mail.ts` and are the same everywhere Ambit runs.

- **Mail you sent** counts for each person in To and Cc. It can add them to your network: if you
  wrote to them, you know them.
- **Mail you received** counts only for its sender. It never adds anyone new, so strangers,
  newsletters and cold pitches stay out.
- **Skipped:** mailing lists (`List-Id`, `List-Unsubscribe`), bulk mail (`Precedence`), automatic
  replies (`Auto-Submitted`), addresses like `noreply@` and `notifications@`, Gmail's Promotions,
  Social, Updates and Forums tabs, spam, trash and drafts, and mail to more than 15 people.
- **Shared mailboxes are not people.** A team's or a desk's address, such as `privacy@`, `ops@`,
  `support@`, `info@` or `billing@`, is left out of mail and meetings, so copying your team's alias
  doesn't make it a relationship. Someone who writes from one (a founder on `info@`) isn't picked
  up that way; add them as a contact.
- **Requests about someone's own data don't make them a contact.** When you answer someone who asked
  to have their account deleted, their data erased or marketing mail stopped, your reply doesn't add
  them. Ambit tells from the subject ("Account deletion request", "[privacy] ...") or from a
  `privacy@`, `dpo@` or `unsubscribe@` address among the recipients. Someone already in your network
  stays, and the mail counts. The subjects are recognised in English.
- **Rooms, everyone lists and note-taking bots are not people**, even when a calendar lists them as
  ordinary guests: `boston-1@`, `all@`, `notetaker@`.
- **Meetings** count for everyone who came, and can add them. Rooms, people who declined,
  cancelled and all-day events, meetings you declined, and meetings of more than 15 people are left
  out. Meetings in the next three months become each person's "next meeting".

## How Ambit's own sync runs

The first sync reads your calendar, then a year of **sent** mail, then all mail. Your own mail goes
first so that a reply is matched to the person your mail added. It saves its place after every
page, so you can stop it and run `ambit sync` again to carry on.

Later syncs read only what is new, through Gmail's history. Google keeps that history for about a
week. If you haven't synced for longer, Ambit reads the year again; nothing is counted twice. Upcoming
meetings are read fresh each time, since they move and get cancelled.

While `ambit mcp` runs, it syncs every connected account in the background every 30 minutes.
`--no-sync` turns that off.

## Seeing and undoing it

- `ambit connections` shows each account and how its last sync went.
- `ambit person <name>` shows the relationship score, what it rests on, and the next meeting.
- `ambit top` lists your strongest relationships; `ambit reconnect` lists people who have gone
  quiet.
- `ambit pin <person> <0-100>` fixes a score; `ambit closeness <person> never` stops someone being
  suggested.
- `ambit disconnect <account>` signs out and tells Google to forget Ambit's access. `--forget` also
  deletes every interaction the account brought in. People it added stay, with anything else you
  know about them.
- `ambit remove <id>` removes a person and everything about them, for good. Later syncs and imports
  don't add them again: Ambit keeps a one-way fingerprint of their email addresses and LinkedIn
  profile, not the addresses. Their address and full name are
  also taken out of the subjects of mail with other people; notes you wrote about someone else are
  left as they are. `--backups` removes them from the daily backups too. `ambit let-back
  <email>` lifts it. Someone with only a name or a phone number can't be recognised, so importing
  them again adds them.
- `ambit requests` lists people who are here only because they asked to be deleted or unsubscribed,
  from before Ambit left such mail out. They are never offered for looking up on the web.
