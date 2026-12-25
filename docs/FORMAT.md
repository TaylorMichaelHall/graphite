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
3. `crypto_kdf`, context `graphite`, derives subkeys: 1 for encryption, 2 for object names, 3 to authenticate `vault.json`.

A `.gph` file is `"GPH1"`, a kind byte (1 object, 2 device, 3 gzipped object), a 24-byte nonce, then XChaCha20-Poly1305 ciphertext. The associated data is `GPH1/<kind>/<name>`, where the name is the object or device ID. An object's name is the keyed BLAKE2b-256 hash of its content, before any compression. Objects are gzipped when that makes them smaller.

Device files are gzipped JSON, currently `version` 2. `files` is a list of `[path, entry]`; an entry has `v` (version vector), `b` (object, or null if deleted), `t` (time), `d` (device), `s` (size) and `h` (earlier versions). A deletion that was really a rename has `m` (the new path). An entry deleted from the trash has `p` (version vector): devices drop every version it includes from `h`, along with its object.

So that a small change doesn't mean sending the whole list, a device file over 32 KB moves everything it lists into an _index_: an object holding JSON with all of `files`. From then on the device file names it in `index`, and its own `files` has only the entries that changed since, which replace the index's. When those pass 32 KB, a new index takes over. In a small vault `index` is null and the device file has everything.

The copy of the device file on disk also has `gc` (unused objects in the bucket, and since when) and `peers` (the index each other device used last, kept so it isn't downloaded again). Neither is uploaded.

Version 1, written by Graphite 0.2.1 and earlier, has no `index` and always lists everything. Graphite still reads it, and writes version 2 at the next change. Those earlier versions can't read version 2 or gzipped objects, and ask to be updated.

Preferences are ordinary files in the vault: `.graphite/settings.json`, `.graphite/workspace.json` (the note you were in, open folders) and `.graphite/sync.json` (S3 details).

## Sync

Each device writes only its own device file, and objects never change, so no two devices write the same thing. Conditional writes aren't needed.

1. Read the other device files that changed, and download the objects they mention, starting with a new index.
2. Merge. Version vectors show whether one version includes the other. If not, notes get a three-way merge by line and then by word; where both sides changed the same words, both are kept. An edit beats a deletion. Pictures keep both copies.
3. Upload new objects, including a new index, then this device's file. Other devices see all of the changes or none.

The one shared file, `vault.json`, changes only with the password. The highest revision wins, and only if it proves knowledge of the master key.

Objects no device has mentioned for 14 days are deleted from the bucket.
