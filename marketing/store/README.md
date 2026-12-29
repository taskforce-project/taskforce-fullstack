# TaskForce on the Microsoft Store

## On release day: the fields that change

The version without online accounts changes these fields, in Partner Center:

- **Store listings**, English and French (`listing.en.md`, `listing.fr.md`):
  - **Description**: the opening sentence, the "Hand over" and "Show" lines, the license line (without its link), and
    the first line of "Good to know".
  - **What's new in this version**: the whole text. The Store served 1.2.3 until this version, so the text says what
    changed since 1.2.3, not only since the last desktop release.
  - **Product features**: three new lines (the approval of the pull request, the record, the read-only connections).
  - **Short description**: it opens with the same sentence as the description.
- **Submission options**: **Notes for certification** (below): the app has no sign-in.

Properties, pricing, age ratings and the keywords stay as they are.

The four screenshots date from October 2026 and no longer show the app as it is: a sidebar that is gone (Command,
Signals, My Queue, Operations, Intelligence), the "Ask AI" button, and an account's email at the bottom of each
screen, where the app now has no account. They are to capture again, with their captions:

- `1-dashboard.png`: the same sidebar and account, and a usage card whose reset date, 11/1/2026, has passed.
- `2-board.png`: the same sidebar and account, and a demo card titled "Login broken in production".
- `3-delegate.png`, `4-brain-note.png`: the same sidebar and account.
- Nothing shows what this version adds: a mission's steps, the card that pushes and opens the pull request, the
  verification page of a mission, the choice of changes when connecting a tool.

The Microsoft Store version of the desktop app, next to the installer of the website. Microsoft signs the package when
it publishes it: neither SmartScreen nor Smart App Control stops it, which the unsigned installer cannot promise. The
installer of the website stays, with its own updates.

| File | What it is |
| --- | --- |
| `listing.en.md`, `listing.fr.md` | The Store listing, field by field, in English (from the package) and in French |
| `screenshots/` | Real captures of the desktop interface, 2880 x 1800 (the captures of the launch email) |

## The package

- **Identity** (Partner Center, Product identity of the "TaskForce" product): `TaskForceProject.TaskForce`, publisher
  `CN=FCE16416-99B3-4A3B-B8BD-9B0C3D4A1EB9`, publisher display name `TaskForce Project`, Store ID `9PFC2ML6X5SF`.
  It is written in `desktop/electron-builder.yml` (`appx`); Packages refuses a package whose identity differs.
- **Built by** the `Desktop - Release` workflow, Windows job: the `store-package` artifact of the run,
  `TaskForce-<version>-store.appx`. A push to the desktop branch builds it too, without publishing anything. Locally:
  `npm run dist:store` in `desktop`, with the resources assembled (see `desktop/README.md`).
- **Not signed**: the Store signs it. It is never published on GitHub, where nobody could install it.
- **In this version** the Store installs the updates (the app does not look for them), the data goes in the package's
  folder, which Windows deletes on uninstall, and the Settings say so (`desktop/README.md`).
- **Inside the package**, a program of the package may start another one only directly, never through `cmd.exe`, and
  the package's folder is read-only. Version 1.2.2 broke on both at first start ("initdb failed: Access is denied");
  1.2.3 starts the database without `cmd.exe` and writes nothing next to the interface (`desktop/README.md`).
- **Before submitting a version**, check it inside the installed package of the previous one: the program of the
  package runs in its context with `Invoke-CommandInDesktopPackage -PackageFamilyName
  TaskForceProject.TaskForce_9bkwj5xgjqyyy -AppId TaskForce -Command cmd.exe -Args "/c <script>"`, a debugging command
  of Windows; a script there can start `app\TaskForce.exe` in Node mode (`ELECTRON_RUN_AS_NODE=1`) on the new code.

## Partner Center, section by section

The product is reserved as "TaskForce" (MSIX or PWA app). Each section of the submission:

**Pricing and availability**
- Markets: all. Visibility: public audience, available and discoverable in the Store.
- Schedule: as soon as possible. Pricing: free, no trial.

**Properties**
- Category: Productivity.
- Privacy policy URL: `https://taskforce-project.fr/legal/privacy` (it covers the desktop app: local data, no
  telemetry, no account).
- Website: `https://taskforce-project.fr`. Support contact info: `contact@taskforce-project.fr`.
- Product declarations: untick "Windows can include this app's data in automatic backups to OneDrive" (the local
  database is large and changes all the time). Leave the others unticked except installing on another drive.
- System requirements: memory 8 GB minimum (the website's figure), 16 GB recommended for a local AI model; 64-bit.

**Age ratings** (IARC questionnaire, answered by the publisher). The facts it asks about:
- No violence, sexual content, drugs, gambling or crude humor; no purchases; no location sharing.
- No exchange between users inside the app: one person per app, and the chat was removed from the product.
- Links open in the default browser; the app has no browser of its own.
- Generative AI: yes. The assistant writes text with the model the person picks (Ollama on the computer, or their own
  API key), and Claude Code, if installed, works on the tasks handed to it.

**Packages**
- Upload `TaskForce-<version>-store.appx`. Device family: Windows 10/11 Desktop only.

**Store listings**
- Lengths allowed by Partner Center: description 10,000 characters, plain text and no URL (Microsoft's guidance);
  what's new 1,500; up to 20 product features of 200 each; screenshot captions 200; short description 1,000 (only the
  first 270 always show); up to 7 keywords of 40 characters, 21 words in all; copyright 200; additional license terms
  10,000; developed by 255.
- English (United States), from the package: `listing.en.md`.
- French (France), with "Add/remove languages": `listing.fr.md`.
- Screenshots: the four files of `screenshots/`, in order, with their captions.
- Both at once: Export listings, then
  `node marketing/store/fill-listings.mjs <exported .csv> <folder>` fills the export from the two listings and copies
  the screenshots next to it; Import listings, Upload folder, and pick that folder. The Field, ID and Type columns stay
  as exported, as Partner Center requires.

**Submission options**
- Publishing: as soon as it passes certification, or by hand.
- Notes for certification. The app has no online account and no sign-in, so the reviewer needs no test account:

> TaskForce is a desktop app (Electron). It runs its own database (PostgreSQL), API (Java) and interface (Node.js)
> inside the package, on 127.0.0.1 only. There is no account and no sign-in: type a name on the first screen and
> select "Get started". The first start prepares the local database and takes a moment. runFullTrust: the app is a
> packaged Win32 desktop app that starts its bundled runtimes as child processes. Updates come from the Store; this
> version does not update itself.

## After certification

Published on 21 October 2026, rated Everyone (IARC), and recommended on the website's download page for Windows.

- The Store page: `https://apps.microsoft.com/detail/9PFC2ML6X5SF`, or
  `ms-windows-store://pdp/?productid=9PFC2ML6X5SF` to open it in the Store app.
- Each new desktop version goes through a new submission; the Store then updates the installed apps by itself:
  1. Raise the version in `desktop/package.json` (the Store refuses a package that is not newer), then run
     `Desktop - Release`; it publishes the installer of the website and keeps the Store package of the same run.
  2. Take the `store-package` artifact of the run (`gh run download <run> -n store-package`).
  3. In Partner Center: Start update, then Packages: remove the old package and upload the new one; Store listings:
     "What's new in this version" in both languages (Export listings, edit, Import listings, or by hand).
  4. Submit for certification: a few hours to three business days, then the Store offers the update.
