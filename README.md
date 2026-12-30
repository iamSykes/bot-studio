# Bot Studio

Watch your bots, their game tests, and the work that needs your approval. Everything stays on your PC.

## Install

Run `Bot-Studio-Setup.exe`. It installs for your Windows user only and adds a desktop shortcut. Windows may warn that the publisher is unknown, because the installer is not signed.

Live view and recording need ffmpeg: `winget install Gyan.FFmpeg`

## Connect a project

Open **Settings**, then **Connect a folder**. Bot Studio adds a `.studio/` folder to the project, which keeps itself out of Git. Disconnecting never deletes anything.

Claude Code sessions appear by themselves when **Settings > Claude Code** is on. It adds hooks to your Claude Code settings and keeps your other ones. A session shows up in a project once it works in that folder, changes a file there, or has read from it three times. Only Claude's own step names and file names are written down, never your messages or commands. Theater reads the newest thing Claude wrote straight from the chat and does not save it. A backup of the settings file is kept in `%APPDATA%\Bot Studio\data`.

Other bots appear once they report. Give them this rule, for example in the project's `CLAUDE.md`, `CLAUDE.local.md` or `AGENTS.md`:

> Report your work to Bot Studio. Read .studio/BOT_PROTOCOL.md and use the .studio/studio.mjs commands in it.

## Views

| Key | View | Shows |
|---|---|---|
| 1 | Overview | Every bot as a track on a timeline, then pictures, activity and commits |
| 2 | Theater | Every open game window, the newest animation and model, every test result and every Claude chat at once. Click one for its project's recordings and what testers found |
| 3 | Review | Before and after pictures, playblasts and questions waiting for you |
| 4 | Files | Two files, pictures or uncommitted changes side by side |

**Split** keeps the live projects beside any view. Esc closes the log and Settings.

Theater finds windows by itself and shows all of them. A game or Blender window belongs to a project when it was started from that project's folder or one of its git worktrees. With four or more live windows, each new one gets half the frames, so the PC stays quick. Roblox Studio and Blender do not always say which file is open, so then the window goes to your only project of that kind. A project without a window counts as live for 10 minutes after a file changes, and shows its newest picture. Other windows are never shown.

Tests appear by themselves when a Claude chat runs a test program such as `npm test`, `gradlew test` or `pytest`, in the front or in the background. Tests that run inside another program, such as Roblox Studio, appear when a bot reports them with the `test` command in [BOT_PROTOCOL.md](BOT_PROTOCOL.md). When a game window was recorded during a failed test, click the test to watch that moment. The newest animations come from the `screenshots` folders of a project and from `.studio/playblasts`.

Chats get a tile each, also when they work outside your connected projects: their title, step, latest actions and the newest thing Claude wrote. They stay for 10 minutes after they finish.

If a live window is black, choose another method next to it. **Window** follows one window, even behind others. **Screen area** records that part of the screen, with anything on top of it. **Classic** works with old versions of ffmpeg.

## Updates

The app checks GitHub a few seconds after it starts and every 4 hours, downloads a new version, and shows **Restart to update**. The repository is private, so it uses the GitHub CLI signed in to an account that can see it (`gh auth login`).

To publish a new version, commit your changes, then:

```
npm run release -- "What changed"
```

It raises the version, runs the tests, builds the installer and publishes it.

## Settings file

`%APPDATA%\Bot Studio\studio.config.json`. Changes apply at once, except the port and remote access, which need a restart.

| Setting | Meaning |
|---|---|
| `watchdogSeconds` | Warn when a run takes longer (300). Can also be set per project |
| `staleAfterSeconds` | Show "No signal" after this much silence (600) |
| `autoRecord` | Record QA and exploit runs while the game window is open |
| `maxClipSeconds` | Longest clip (1800) |
| `ffmpegPath` | Full path to ffmpeg.exe, if it is not on PATH |
| `artifacts` | Per project: files shown in Files |
| `screenshots` | Per project: picture folders (`shots`, `screenshots`) |

## Account

The first start asks for a username and password, on the PC itself. After that every device has to sign in before it sees anything, and stays signed in for 90 days. Change the password or sign out in Settings. A new password signs all other devices out.

The account is only on your PC, in `data/account.json`, without the password itself. Forgot it? Quit Bot Studio, delete that file and open it again. This also means that someone who can use your Windows account can reset it.

## From your phone

Works from anywhere, for devices signed in to your own Tailscale account and nobody else.

1. On the PC, turn on Settings > Phone and sign in to Tailscale once. No administrator rights are needed, and no port is opened.
2. On the phone, install Tailscale from the Play Store and sign in with the same account.
3. Install `Bot-Studio.apk` and enter the address from Settings. Any browser on the phone works too.

### On a Fire TV

The same `Bot-Studio.apk` opens straight into Theater on a Fire TV with Fire OS 7 or newer. Arrows move between tiles, OK fills the screen with one, and Back returns. Tailscale has to be installed on the stick too, signed in with the same account. It does not work on Vega OS or on Fire OS 5 and 6. Any browser can open the same view by adding `/?tv` to the address.

`phone-link/` holds the program behind the switch. It appears in Tailscale as a device named `bot-studio` that offers only this dashboard. The PC has to be on, with Bot Studio running. Settings can only be changed on the PC.

Without that program, `"ALLOW_LAN_BIND": true` in the settings file lets devices connect directly, after signing in: Tailscale devices, or with `"remoteAccess": "lan"` your home network too.

## Work on it

Needs Node.js 22.18 or newer. `npm install`, then:

| Command | Does |
|---|---|
| `npm run demo` | Sample bots at http://localhost:4790 |
| `npm run dev` | The app in a browser, reloading as you edit |
| `npm test`, `npm run typecheck` | Checks |
| `npm run phone-link` | Builds `release/phone-link.exe`. Needs Go |
| `npm run android` | Builds `release/Bot-Studio.apk`. Needs the Android SDK. The signing key is in `~/.bot-studio`: keep it, updates need it |
| `npm run package` | Builds `release/Bot-Studio-Setup.exe` |

Any design change follows [docs/DESIGN_PROMPT.md](docs/DESIGN_PROMPT.md).
