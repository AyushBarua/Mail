# Setting up Mail

Mail is a desktop mail app. You read your mail in it, and every mail you send is wrapped in your own brand kit:
your colours, pictures, signature, links and small print, added for you each time.

## 1. Install

Run `Mail-Setup-<version>.exe` (from the Releases page on GitHub) and follow the steps. It makes a Mail shortcut on the desktop and in the Start menu.
Windows may warn that the app is from an unknown publisher, because the installer is not signed. Choose
"More info", then "Run anyway".

## 2. Add your mail account

1. Open Mail. The first screen asks for your account.
2. Type your name as people should see it, and your email address.
3. Pick your provider:
   - **Spacemail**: the server settings are filled in.
   - **Gmail**: use an app password, not your normal password. Make one in your Google account under Security,
     2-Step Verification, App passwords.
   - **Other**: open "Server settings" and enter your provider's IMAP (incoming) and SMTP (outgoing) servers.
4. Type the password and press **Test connection**. Both lines should say "connected".
5. Press **Save account**.

The password is encrypted with Windows' protected storage and never leaves this computer except to log in to your
own mail server.

## 3. Make your brand kit

Settings, Brand kits, **New brand kit**. Give it a name and the name to show in the mail, then:

- **Colours**: the page around the mail, the writing area, the headline, the signature and the small print. The
  sample mail on the right changes as you pick.
- **Pictures** (after the first save): a background for the writing area, a soft mark behind the opening, the top
  edge of the signature, a texture along the bottom of the signature, and your wordmark or logo. All are optional;
  without them the mail uses soft colour fades.
- **Where the pictures are online** (optional): if your pictures are on a website, put the folder address here and
  mails link to them. Without it, the pictures travel inside each mail.
- **Links**: shown in the signature and again in the small print, for example your website and LinkedIn.
- **Small print**: notes under the mail. `{year}` becomes the current year, for example `© {year} Your Name`.

Then go to Settings, Accounts, **Edit**, and pick the kit under "Brand kit for mails from this account".

A kit can be shared: **Export** saves the folder (brand.json and the pictures), and **Import a kit folder** brings
one in. The upload secret below is never put in the folder.

## 4. Browser copies (optional)

A browser copy is the same mail as a web page at a private address. Its link goes in the small print, for anyone
whose mail program shows the mail badly. Mail uploads it to your own Cloudflare R2 storage when you press Send.

1. In Cloudflare, make an R2 bucket that is served on a web address (a custom domain on the bucket).
2. Under R2, Manage API tokens, make a token with Object Read and Write for that bucket. Note the access key id,
   the secret access key and your account id.
3. In the brand kit, under Browser copies: tick "Make a browser copy of every mail", and fill in the public address
   (for example `https://media.example.com/mail/`), the account id, the bucket, the folder (`mail/`), the access key
   id and the secret.
4. Save, then press **Test the upload**.

If an upload fails when you press Send, Mail stops and asks whether to send without the copy.

## 5. Writing

- **Write** opens a new mail. **Reply**, **Reply all** and **Forward** are above every conversation.
- **Letter** is for replies and short mails. **Poster** adds a big headline, and `### Title` lines split the mail
  into cards.
- Templates (Settings, Templates) are starting points. Anything in `[square brackets]` must be replaced before the
  mail can be sent.
- **Send a test to myself** sends it only to your own address, marked [TEST].
- **Send** shows the recipients and asks once more before anything goes out. A copy is kept in your Sent folder.

## 6. Reading

- Pictures from the internet are hidden until you press **Show pictures**, so senders cannot tell when you open
  their mail.
- **Archive** and **Trash** move mail; nothing is deleted outright. In Trash and Archive, **Move to Inbox** brings it
  back.
- Mail checks for new mail every minute while it is open.

## Updates

Mail looks for a new version on GitHub a few seconds after it opens and every six hours after that. A new version
downloads quietly; when it is ready a small bar says "Mail <version> is ready. Restart to update." Restart now
installs it at once. Later hides the bar, and the update installs the next time Mail is closed. The check and the download go only to GitHub,
and they send nothing about you or your mail.

## Where things are kept

Everything is in `%APPDATA%\mail`: accounts.json (with encrypted passwords), brands\ (one folder per kit),
templates.json, kit-secrets.json (encrypted) and sent-log.json.
