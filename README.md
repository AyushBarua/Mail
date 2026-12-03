# Mail

A desktop mail app for Windows, built with Electron. It reads and sends mail over IMAP and SMTP or with Google
sign-in, keeps a copy on your computer, sorts the Inbox, checks senders, and can wrap what you send in your own
brand kit.

## Run it

```
npm install
npm start
```

`npm run dist` builds the Windows installer. Setting up accounts: [docs/SETUP.md](docs/SETUP.md).
Google sign-in needs your own OAuth client in `config/google-oauth.json` (not included).

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md).
