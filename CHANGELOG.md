# Changelog

What changed in each version, for people who use Graphite. The top section becomes the notes of the next release.

## Unreleased

- Open Statistics beside Lock to browse a year of journal activity and see which entries mentioned a note each month.
- Explore note connections, find unlinked notes and discover notes that share references.

- Press Ctrl+Shift+J (⌘Shift+J on Mac) to capture a timestamped thought in today’s note without switching tabs.
- Open Tasks to jump to unfinished tasks or check them off across notes.
- Choose New note from template in the command palette to create and reuse notes from Templates/.
- Save a search with its folder and date filters and reopen it from the sidebar.
- Press F11 for distraction-free writing. The command palette also offers typewriter scrolling.

- Pin notes and keep favorites in two collapsible lists above Files.
- Press Ctrl+P to find a command. Ctrl+O still opens notes.
- Compare two versions of a note in Earlier versions. Added and removed lines are highlighted.
- Browse automatic backups in Settings → Vault to recover a file without overwriting your work. Restore a whole vault from the lock screen into a new folder with sync off.
- Open Timeline next to Today’s note to read daily entries together or browse a particular month.

## 0.4.1 (2026-12-29)

- Graphite warns you when a new password would be easy to guess, and says why: for a new vault, when you change your password, and for an encrypted archive. You can still use it. The check happens on your computer.
- Click “On this day” under a daily note to fold it up, and again to bring it back. It stays the way you left it, in every daily note.
- Settings has a close button in the corner that's always in view. Before, the only one was at the bottom, after scrolling.

## 0.4.0 (2026-12-28)

Coming from 0.3.0, nothing needs converting, and you can update your devices one at a time. The fix for lines appearing twice works fully once they all have this version.

**New**

- **Automatic backups.** Choose a folder in Settings → Vault → Backups, ideally on another drive, and Graphite copies the vault there once a day while it's unlocked, still encrypted. It keeps the last 7 days and 6 months, and tells you if it hasn't managed for a week. A backup is an ordinary vault folder that opens with the password it had then: copy it somewhere else and choose “Open a folder” on the lock screen. Notes you delete forever stay in older backups until those are cleared out.
- **Play sound and video, and read PDFs,** without saving an unencrypted copy first. `![[recording.m4a]]` and `![[film.mp4]]` show a player in the note, which keeps playing while you write or look at another tab, and the vault doesn't lock while it plays. Click a PDF to read it, zoom, and copy its text.
- **On this day.** Under each daily note, see what you wrote on the same date in earlier years. Click one to open it. You can turn this off in Settings → Daily notes.
- **Replace the encryption key**, for a lost computer or a leaked password. Tick “Also replace the encryption key” when you change your password in Settings → Vault, and nothing you write afterwards can be read with the old one. What you wrote before stays readable to whoever has the old key. Your other devices need the new password before they sync again, and have to run 0.3.0 or later.
- **Copy a code block** with the button that appears in its corner when you point at it.
- **Code blocks close themselves.** Typing three backticks adds the closing ones on the line below. In a quote or list, Enter now keeps the code in there with it.
- **Unused media.** Settings → Vault → Unused media lists the pictures, recordings, videos and PDFs that no note uses, so you can look at them and move them to the trash.
- **Hear about new versions.** Graphite asks once whether you want this. If you say yes, it asks GitHub once a day whether there's a newer version, and shows a line in the sidebar that links to it. It sends nothing about you or your notes, though GitHub sees your IP address, and it never downloads anything itself. Change it in Settings → Vault → Updates.

**Better**

- Renaming or moving a picture or note also updates links written as `![text](path)` and `[text](path)`. Before, only `[[links]]` were updated.

**Fixed**

- Selected text now looks selected in code blocks, inline code, highlights and properties. Before, it was selected but you couldn't see it.
- A line could appear twice, in its older and newer form, when two devices synced the same note at the same moment and one of them kept writing.
- Adding a picture with the same name as one in another folder could show the wrong picture in a note. The new one now gets a number.

## 0.3.0 (2026-12-25)

- **Update Graphite on all your devices together.** This version stores vaults in a new, smaller way that 0.2.1 and earlier can't read. A device you haven't updated keeps its notes and still sends its changes, but shows a sync error and gets nothing new until you update it. Your vault is converted by itself.
- Syncing a large vault sends far less. A small change used to send the list of every note and its history along with it. Now only what changed in that list is sent.
- Notes are compressed before they're encrypted, so new versions take less space on disk and in your bucket.
- Exact file sizes are hidden. Someone who can see your bucket learns only roughly how big each new file is.
- Prepared for replacing a vault's encryption key, for a lost computer or a leaked password. There's no button for it yet, but once there is, it won't need another update like this one.
- A file from a newer version of Graphite now asks you to update, instead of being called damaged.
- An encrypted backup made while a note is being saved is always complete.
- Fixed a rare case where losing the connection during the first sync could make Graphite count files another device still needs as unused.

## 0.2.1 (2026-12-24)

- Weak wifi no longer causes flashes of "Sync problem". Graphite gives connections more time and quietly tries again, and only mentions it, without alarm, once it's been offline for a minute.
- Setting up from S3 carries on after a dropped connection instead of starting over, and shows how far along it is.
- Fewer requests to your bucket: opening notes no longer syncs by itself, checks are rarer while you're away from the app, and the sidebar no longer says "Syncing…" just to look for changes.
- Changes upload at least once a minute during steady writing. Before, they waited for a pause.
- Large files on slow connections get the time they need to upload and download.

## 0.2.0 (2026-12-24)

**New**

- **Tabs.** Ctrl+click or middle-click a note, link, day or search result to open it in a new tab. Each tab keeps its place, undo history and folds, and your tabs are there again when you unlock.
- **Outline.** A panel beside the note lists its headings and follows along as you write or scroll (Ctrl+Shift+O).
- **Folding.** Fold headings and list items with the arrows beside them. What's folded is remembered.
- **Embedded notes.** `![[Note]]` on a line of its own shows that note right there, and `![[Note#Heading]]` just that part. Links also suggest a note's headings once you type `#`.
- **Callouts**, as in Obsidian: `> [!tip] Title`, or `[!tip]-` for one that starts closed.
- **Footnotes**, both `[^1]` and `^[inline]`. Click one to jump to its text and back.
- **Tags.** A list of every tag, nested tags such as `#work/ideas`, tags in a note's properties, and suggestions while you type. Searching for `#work` finds exactly that tag and the ones under it.
- **Better search.** "Quotes" find an exact phrase, accents don't matter, and you can limit results to a folder or dates.

**Changed**

- Embedded notes, callouts and footnotes are kept when you export to web pages, PDF or Word.
- Code blocks keep their colors when you export to web pages, PDF or Word.
- Code blocks also understand short names such as `py`, `rs` and `golang`, and `text` stays plain.
- Ctrl+click on a link now opens it in a new tab. A plain click still opens it in the same one.

## 0.1.3 (2026-12-24)

- Fixed the window sometimes staying hidden on GNOME.

## 0.1.2 (2026-12-24)

- Settings shows which version you have.
- AppImage managers such as Gear Lever can find updates, now that the project is public.

## 0.1.1 (2026-12-24)

- **A new file list.** Pick several files, drag them into folders, sort by name or date, and use the keyboard. It stays fast with thousands of notes.
- **Trash.** Deleted notes are kept until you empty it.
- **Month picker.** Click the month's name in the calendar to jump to any month of any year.
- The calendar finds daily notes filed in subfolders, such as one per year.

## 0.1.0 (2026-12-24)

- The first release: an encrypted markdown journal that syncs through S3.
