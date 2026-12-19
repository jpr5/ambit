# Syncing mail and calendar

Ambit learns who you are in touch with from your mail and calendar. It reads **headers and events
only**: who wrote to whom, when, with what subject, and who came to which meeting. It never reads a
message body or an attachment, and Google's permission for it (`gmail.metadata`) doesn't allow
that anyway.

Everything it learns goes into your Ambit database on your computer. The sign-in token stays in
your operating system's keychain (Keychain on macOS, Credential Manager on Windows, the Secret
Service on Linux), never in the database.

## Connecting Google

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

## What counts

The rules live in `packages/core/src/mail.ts` and are the same everywhere Ambit runs.

- **Mail you sent** counts for each person in To and Cc. It can add them to your network: if you
  wrote to them, you know them.
- **Mail you received** counts only for its sender. It never adds anyone new, so strangers,
  newsletters and cold pitches stay out.
- **Skipped:** mailing lists (`List-Id`, `List-Unsubscribe`), bulk mail (`Precedence`), automatic
  replies (`Auto-Submitted`), addresses like `noreply@` and `notifications@`, Gmail's Promotions,
  Social, Updates and Forums tabs, spam, trash and drafts, and mail to more than 15 people.
- **Meetings** count for everyone who came, and can add them. Rooms, people who declined,
  cancelled and all-day events, meetings you declined, and meetings of more than 15 people are left
  out. Meetings in the next two weeks become each person's "next meeting".

## How a sync runs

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
