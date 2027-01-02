# Vault format

A vault folder and its S3 prefix have the same layout:

| Path                   | Contents                                                                    |
| ---------------------- | --------------------------------------------------------------------------- |
| `vault.json`           | Key settings and the locked master key. The only file that isn't encrypted. |
| `devices/<device>.gph` | One device's list of files, versions and history, or what changed in it.    |
| `objects/ab/cdef….gph` | The content of one version of one file, or an index. Never changes.         |

Outside the vault, Graphite keeps `~/.config/graphite/vaults.json`: vault paths, this device's ID in each, the last uploaded revision, and the window size. Chromium's own files go in `$XDG_RUNTIME_DIR/graphite`, which is in memory. Chromium also creates an empty certificate database in `~/.local/share/pki/nssdb`.

## Encryption

The implementation is `src/core/crypto.ts`, using libsodium.

1. Argon2id (3 passes, 256 MiB) turns the NFKC-normalized password into a key.
2. That key opens `key.box` (XSalsa20-Poly1305), giving a random 32-byte master key.
3. `crypto_kdf`, context `graphite`, derives subkeys: 1 for encryption, 2 for object names, 3 to authenticate `vault.json`, 4 to lock older master keys. The first 8 bytes of subkey 5 are the key's name, which is public.

A `.gph` file is:

| Bytes | Contents                                                                 |
| ----- | ------------------------------------------------------------------------ |
| 4     | `"GPH2"`                                                                 |
| 1     | Kind: 1 object, 2 device file                                            |
| 8     | Name of the key it's encrypted with                                      |
| 24    | Nonce                                                                    |
| rest  | XChaCha20-Poly1305 ciphertext, with associated data `GPH2/<kind>/<name>` |

The name in the associated data is the object or device ID. An object's name is the keyed BLAKE2b-256 hash of its content, made with the same master key that encrypts it.

Inside is one byte for the encoding (0 as it is, 1 gzipped), the content, a byte `0x80`, and zeros up to the padded size. Objects are gzipped when that makes them smaller. The padded size is at least 256 bytes, and above that follows [Padmé](https://petsymposium.org/popets/2019/popets-2019-0056.php), which adds at most 12%. It hides a file's exact size, not its rough size.

A file with a kind, encoding or `GPH` number that Graphite doesn't know was written by a newer version, and it says so.

### Older files

`"GPH1"` files have no key name, encoding byte or padding: they're the magic, kind, nonce and ciphertext, with `GPH1/<kind>/<name>` as associated data. They always use the vault's first key. Kind 1 is an object, 2 a device file (always gzipped) and 3 a gzipped object. Files that exist are never converted, except device files.

Until a vault's key is replaced, device files are still written as `GPH1`, with zeros after the gzip data as padding. That way Graphite 0.2.1 and earlier can read enough to ask to be updated, rather than call the file damaged.

### Replacing the master key

Changing the password locks the same master key again, so an old `vault.json` and its password still open everything. Replacing the key means new writing can't be read that way. It's an option when changing the password, under Settings → Vault.

A replaced key makes `vault.json` version 2. `key.box` holds the new master key, and `older` (`nonce`, `box`) holds all the earlier ones, newest first, locked with the new key's subkey 4. The `mac` covers `older` too, and uses the new key. A vault whose key was never replaced stays at version 1.

Everything written from then on uses the new key. Files from before keep theirs, so whoever had the old key can still read those.

The new key is never locked with an old one, or whoever has the old one could follow along. So each other device needs the password once more:

1. It finds a version 2 `vault.json` in the bucket that its key can't vouch for. It saves it as `vault.next.json`, stops syncing, and asks to be locked and unlocked. Notes can still be written, and stay on the device.
2. When unlocking, the password is tried on `vault.next.json` first. If it opens, and `older` has the key that the device's own `vault.json` was made with, it takes that file's place. Otherwise the old file and password go on working, without sync.

A `vault.json` in the bucket made with an older key is out of date, whatever its revision, and is replaced.

If two devices replace the key at the same moment, one loses, and neither has the other's key. So the device doing it goes through the bucket first:

1. It syncs, and checks that the bucket's `vault.json` is still its own.
2. It uploads the new `vault.json`, waits three seconds and reads it back.
3. Only if its own is still there does it write it to disk and start using the new key. Then it sends its device file again, now with the new key, which is how the others notice.

If it's cut off after step 2 begins, it still has the old key and follows the bucket the way any other device does. Without sync, there's only the file on disk to replace. This can still go wrong if another device's upload takes longer than the wait, so replace the key from one device at a time.

## Device files

Device files are gzipped JSON, currently `version` 2. `files` is a list of `[path, entry]`; an entry has `v` (version vector), `b` (object, or null if deleted), `t` (time), `d` (device), `s` (size) and `h` (earlier versions). A deletion that was really a rename has `m` (the new path). An entry deleted from the trash has `p` (version vector): devices drop every version it includes from `h`, along with its object.

So that a small change doesn't mean sending the whole list, a device file over 32 KB moves everything it lists into an _index_: an object holding JSON with all of `files`. From then on the device file names it in `index`, and its own `files` has only the entries that changed since, which replace the index's. When those pass 32 KB, a new index takes over. In a small vault `index` is null and the device file has everything.

The copy of the device file on disk also has `gc` (unused objects in the bucket, and since when) and `peers` (the index each other device used last, kept so it isn't downloaded again). Neither is uploaded.

Version 1, written by Graphite 0.2.1 and earlier, has no `index` and always lists everything. Graphite still reads it, and writes version 2 at the next change. Those earlier versions can't read version 2, and ask to be updated.

Preferences are ordinary files in the vault: `.graphite/settings.json`, `.graphite/workspace.json` (the note you were in, open folders) and `.graphite/sync.json` (S3 details).

The optional `savedSearches` array in the workspace defaults to empty. Each entry stores the query in `q`, the folder and date bounds in `filter`, and the date preset in `when`. Relative presets are recalculated on open. Templates are Markdown notes under `Templates/`. Captures and task completions edit ordinary Markdown, and the task index exists only in memory.

## Backups

An automatic backup is a copy of the whole vault folder, with one more file, `backup.json`, that isn't encrypted: `{"format": "graphite-backup", "vault": <vault id>, "time": <milliseconds>}`. Graphite only ever clears out folders with that file and the same vault ID. Opening a backup removes the file, which makes it a vault like any other. It's never in the bucket.

Objects may be hard links shared between backups, so replace files there, and never write into them.

## Sync

Each device writes only its own device file, and objects never change, so no two devices write the same thing. Conditional writes aren't needed.

1. Read the other device files that changed, and download the objects they mention, starting with a new index.
2. Merge. Version vectors show whether one version includes the other. If not, notes get a three-way merge by line and then by word, from the last version both were built on (or, if there are several, from those merged together); where both sides changed the same words, both are kept. An edit beats a deletion. Pictures keep both copies.
3. Upload new objects, including a new index, then this device's file. Other devices see all of the changes or none.

The one shared file, `vault.json`, changes only with the password or the key. The highest revision wins, and only if it proves knowledge of the master key. A new key is [handled separately](#replacing-the-master-key).

Objects no device has mentioned for 14 days are deleted from the bucket.
