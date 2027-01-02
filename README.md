<img src="assets/icon.svg" width="64" height="64" alt="">

# Graphite

**A markdown journal that's fully encrypted and syncs itself through S3.**

Point it at a bucket and your notes stay in step on every device. There's no Syncthing to keep running, no sync server to host and no Graphite account. Everything is encrypted before it reaches your disk or the bucket, so your storage provider only ever holds data it can't read.

![A daily note in Graphite, with the calendar and file list beside it](docs/screenshot.png)

> [!WARNING]
> Graphite is alpha software and hasn't been independently audited. Keep a backup of anything you can't lose: **Settings → Vault → Backups** makes one every day, and **Export → Encrypted archive** makes one that opens without Graphite.

## Encrypted sync, built in

- **Your own storage.** Enter a bucket and its keys in **Settings → Sync**. It uses the standard S3 API, and has been used with Backblaze B2 and SeaweedFS. Amazon S3, Cloudflare R2, MinIO and others should work too. On another device, enter the same bucket and your vault password. If the bucket keeps old versions of files, as B2 does by default, set it to keep only the latest so it doesn't grow with every sync.
- **Encrypted everywhere.** Notes, titles, folders, pictures, settings and even the S3 keys are encrypted on disk, not just in the bucket.
- **Edit on several devices at once, even offline.** Changes to the same note are merged. Where two devices changed the same words, both versions are kept.
- **All or nothing.** Other devices see a finished sync or none of it, never half.

[How it works](docs/FORMAT.md), and [what it doesn't protect](#what-is-and-isnt-protected).

## Install

On Linux, download the AppImage from [Releases](https://github.com/TaylorMichaelHall/graphite/releases/latest), make it executable and run it. It tells AppImage managers such as [Gear Lever](https://github.com/mijorus/gearlever) and [AppImageUpdate](https://github.com/AppImageCommunity/AppImageUpdate) where to find new versions, so they can update it. Graphite can also tell you when there's a new version. It asks first, and never downloads anything itself: if you agree, it asks GitHub once a day which version is the latest, which shows GitHub your IP address and nothing about you or your notes. You can change this in **Settings → Vault → Updates**.

The macOS and Windows builds are unsigned and nobody has tested them yet.

To run it from source, with Node 24 or later:

    npm install
    npm start

## What else it does

- **Live preview.** Markdown syntax appears only around the cursor.
- **Links.** `[[Title]]`, `[[Title#Heading|shown text]]`, `![[picture.png]]`, completion, backlinks. Renaming a note updates links to it.
- **Embedded notes.** `![[Note]]` or `![[Note#Heading]]` on its own line shows that note, or part of it, in place.
- **Sound, video and PDFs.** `![[recording.m4a]]` and `![[film.mp4]]` play in the note. PDFs open in Graphite. They're decrypted only in memory.
- **Code blocks** are colored for over 140 languages, in exports too. Typing ` ``` ` adds the closing line, and a button in the corner copies the code.
- **Callouts, footnotes and tags** as in Obsidian: `> [!tip]`, closed ones with `[!tip]-`, `[^1]` and `^[inline]`, nested `#work/ideas`, and tags in a note's properties. Tags complete as you type (Tab picks one), and there's a list of them all.
- **Favorites and pinned notes.** Right-click a file or open Note actions to pin it or add it to Favorites. Both lists live above Files in the sidebar and follow local moves and renames.
- **Command palette.** Press Ctrl+P (⌘P on Mac), type part of an action’s name, and press Enter. Commands include formatting, tabs, settings, sync and exports.
- **Tabs.** Ctrl+click or middle-click a note, link, day or search result to open it in a new one. They're still there after you lock and unlock.
- **Outline and folding.** A panel beside the note lists its headings. Fold headings and list items with the arrows beside them; they stay folded next time.
- **Search** the text of every note. Accents don't matter, "quotes" find an exact phrase, and you can limit it to a folder or dates.
- **Daily notes** in `daily_notes/YYYY-MM-DD.md`, or a folder and date format you choose. Changing the format renames the notes you have and updates their links. The calendar shades each day by how much you wrote, and finds days you've filed in subfolders, such as one per year. Click the month's name to jump to any month of any year.
- **Quick capture.** Click Capture or press Ctrl+Shift+J while Graphite is unlocked. Type a thought and press Ctrl+Enter to append it to today’s note with the local time. Your current note stays open.
- **Tasks.** Click Tasks for unchecked Markdown boxes grouped by note. Click the text to jump to the task or tick the box to update the original note. Hidden notes and the Templates folder are skipped.
- **Templates.** Press Ctrl+P and choose **New note from template**. Create a template there or put a Markdown note in `Templates/`. Use `{{title}}`, `{{date}}` and `{{time}}` for the new note’s title, local date (YYYY-MM-DD) and time (HH:mm). Edit templates like any other note.
- **Saved searches.** Choose **Save search** after entering words or tags and any folder and date filters. Open it from the sidebar to search again or remove it. Past week, month and year move with today.
- **Distraction-free writing.** Press F11 to hide the sidebar, tabs, titles and outline. Press Esc to bring them back. To keep the line you’re typing near the middle of the window, choose **Enable typewriter scrolling** in the command palette.
- **Statistics.** Click the bar chart beside Lock or use **Journal statistics** in the command palette. Pick a year to see daily notes shaded by word count. Click a day to read it. The table below counts entries linking to each note by month. Click a count to see the dates or a title to explore its connections.
- **Note connections.** Search for a note, follow incoming and outgoing links, or find unlinked notes. Graphite also shows which notes link to the same places or appear together in another note. Each source counts once per destination, including note embeds. Statistics are calculated locally when opened and exclude hidden notes, attachments and `Templates/`.
- **Timeline.** Click Timeline beside Today’s note to read your daily notes from newest to oldest. Filter by month or click a date to open that entry.
- **On this day.** Each daily note lists what you wrote on the same date in earlier years.
- **Vaults.** Each is a folder protected by a master password. Lock with Ctrl+L, after inactivity, or on sleep.
- **History** for every note, and a **trash** that keeps deleted notes until you empty it. In Earlier versions, select a revision and compare it with the current note or another revision. The restore button brings back the revision selected on the left. Deleting forever also erases a note's earlier versions, on every device that syncs.
- **Automatic backups.** Once a day while it's unlocked, the vault is copied to a folder you choose, still encrypted. The last 7 days with a backup are kept, and one for each of 6 months. Files that didn't change are shared between backups where the drive supports that (exFAT and FAT don't). For one file, choose **Settings → Vault → Browse backups**. Graphite checks an encrypted copy in temporary storage, previews Markdown and adds a number to the restored file if the name is taken. For the whole vault, choose **Restore a backup** on the lock screen, select a dated backup folder and choose where to create a new copy. It opens with sync off. Both options need the password from the day of the backup and enough room for a full copy.
- **Unused media.** Settings → Vault lists pictures, recordings, videos and PDFs that no note uses, to look through and move to the trash.
- **Import** a folder of markdown, keeping its subfolders, pictures and note dates. From an Obsidian vault, its daily note folder, date format, template and attachment settings come too. **Export** a note, folder or vault as Markdown, web pages, PDF, Word or JSON, as an encrypted `.7z` of plain Markdown files that opens without Graphite (`7z x file.7z`), or as a backup of the vault itself.
- **A file list for thousands of notes.** Pick several with Shift or Ctrl, drag them into folders, sort by name or date, or use the keyboard.
- **Themes**, custom themes, accent colors, any installed font, and custom CSS.

| Keys                |                          |
| ------------------- | ------------------------ |
| Ctrl+T              | Today's note             |
| Ctrl+Shift+J        | Quick capture            |
| F11                 | Distraction-free writing |
| Ctrl+O              | Open or create a note    |
| Ctrl+P              | Command palette          |
| Ctrl+Shift+F        | Search every note        |
| Ctrl+N, F2          | New note, rename or move |
| Ctrl+B, I, E, K     | Bold, italic, code, link |
| Ctrl+Enter          | Make or tick a checkbox  |
| Ctrl+Tab, Ctrl+1–9  | Switch tabs              |
| Ctrl+W              | Close the tab            |
| Ctrl+Shift+T        | Reopen a closed tab      |
| Ctrl+Shift+O        | Outline                  |
| Ctrl+Shift+[, ]     | Fold, unfold             |
| Ctrl+Alt+[, ]       | Fold, unfold everything  |
| Alt+Left, Alt+Right | Back, forward            |
| Ctrl+L              | Lock                     |
| Ctrl+\\, Ctrl+,     | Sidebar, settings        |

## What is and isn't protected

Note text, names, folders, pictures, preferences and S3 keys are encrypted. Someone with your vault folder or bucket can still see how many files there are, roughly how big they are, and when they changed.

Graphite can't control everything around it:

- Text you copy goes to the system clipboard, and some clipboard managers save history to disk.
- The system may swap memory to disk. Use encrypted swap or zram (Fedora's default).
- Exports are readable by design, except the Graphite backup and the encrypted archive. The archive uses 7-Zip’s AES-256, with file names encrypted. Its password protection is weaker against guessing than the vault’s, so give it a long password of its own.
- Changing the password doesn't affect old copies of `vault.json`, which still open with the old password, and can unlock new writing too. After losing a computer or leaking the password, tick **Also replace the encryption key** when you change it, and make new S3 keys. What was written before stays readable to whoever has the old key.
- Backups keep what they had when they were made: notes you've since deleted forever, and the password and key of that time. They go as newer ones replace them, or delete them yourself.
- There is no password recovery.

The vault format is described in [docs/FORMAT.md](docs/FORMAT.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for security problems.

[MIT license](LICENSE)
