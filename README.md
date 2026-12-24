<img src="assets/icon.svg" width="64" height="64" alt="">

# Graphite

An encrypted markdown journal for Linux, macOS and Windows. You write plain markdown and see it formatted as you type. Everything that reaches the disk or S3 is encrypted.

![A daily note in Graphite, with the calendar and file list beside it](docs/screenshot.png)

> [!WARNING]
> Graphite is alpha software and hasn't been independently audited. Keep a backup of anything you can't lose: **Settings → Vault → Export → Encrypted archive** makes one that opens without Graphite.

## Install

On Linux, download the AppImage from [Releases](https://github.com/TaylorMichaelHall/graphite/releases/latest), make it executable and run it. It tells AppImage managers such as [Gear Lever](https://github.com/mijorus/gearlever) and [AppImageUpdate](https://github.com/AppImageCommunity/AppImageUpdate) where to find new versions, so they can update it. Graphite itself never checks for updates.

The macOS and Windows builds are unsigned and nobody has tested them yet.

To run it from source, with Node 24 or later:

    npm install
    npm start

## What it does

- **Live preview.** Markdown syntax appears only around the cursor.
- **Links.** `[[Title]]`, `[[Title#Heading|shown text]]`, `![[picture.png]]`, completion, backlinks. Renaming a note updates links to it.
- **Daily notes** in `daily_notes/YYYY-MM-DD.md`, or a folder and date format you choose. Changing the format renames the notes you have and updates their links. The calendar shades each day by how much you wrote.
- **Vaults.** Each is a folder protected by a master password. Lock with Ctrl+L, after inactivity, or on sleep.
- **Sync** through any S3-compatible storage. Devices can edit at the same time, even offline.
- **History and undelete** for every note.
- **Import** a folder of markdown, keeping its subfolders, pictures and note dates. From an Obsidian vault, its daily note folder, date format, template and attachment settings come too. **Export** a note, folder or vault as Markdown, web pages, PDF, Word or JSON, as an encrypted `.7z` of plain Markdown files that opens without Graphite (`7z x file.7z`), or as a backup of the vault itself.
- **Themes**, custom themes, accent colors, any installed font, and custom CSS.

| Keys                |                          |
| ------------------- | ------------------------ |
| Ctrl+T              | Today's note             |
| Ctrl+O              | Open or create a note    |
| Ctrl+Shift+F        | Search every note        |
| Ctrl+N, F2          | New note, rename or move |
| Ctrl+B, I, E, K     | Bold, italic, code, link |
| Ctrl+Enter          | Make or tick a checkbox  |
| Alt+Left, Alt+Right | Back, forward            |
| Ctrl+L              | Lock                     |
| Ctrl+\\, Ctrl+,     | Sidebar, settings        |

## What is and isn't protected

Note text, names, folders, pictures, preferences and S3 keys are encrypted. Someone with your vault folder or bucket can still see how many files there are, their sizes, and when they changed.

Graphite can't control everything around it:

- Text you copy goes to the system clipboard, and some clipboard managers save history to disk.
- The system may swap memory to disk. Use encrypted swap or zram (Fedora's default).
- Exports are readable by design, except the Graphite backup and the encrypted archive. The archive uses 7-Zip’s AES-256, with file names encrypted. Its password protection is weaker against guessing than the vault’s, so give it a long password of its own.
- Changing the password doesn't affect old copies of `vault.json`, which still open with the old password.
- There is no password recovery.

The vault format is described in [docs/FORMAT.md](docs/FORMAT.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for security problems.

[MIT license](LICENSE)
