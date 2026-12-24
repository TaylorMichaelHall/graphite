# Contributing

You need Node 24 or later.

    npm install
    npm start              # run from source
    npm run format         # fix formatting and lint
    npm run dist           # build release/Graphite-<version>-x86_64.AppImage

## Where things are

| Folder         |                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------- |
| `src/core`     | Encryption, storage, merging, sync, import and export. No Electron, so it's all testable in Node. |
| `src/main`     | Electron's main process. Holds the keys and does all file and network access.                     |
| `src/renderer` | The window: React, with CodeMirror for the editor. It has no file or network access.              |
| `src/shared`   | Types and rules both sides use. `api.ts` is everything the window can ask for.                    |

## Rules that keep notes safe

- Never write note text, names or keys to disk unencrypted, including in logs, caches and temporary files. Exports are the only exception.
- Never overwrite or drop a version of a note that isn't in another version's history. When unsure, keep both.
- Changes to what's stored need a matching change to [docs/FORMAT.md](docs/FORMAT.md) and must still open older vaults.

## Tests

    npm run lint
    npm test               # storage, sync and merging, including simulated devices on a bad network
    npm run test:e2e       # drives the real app and checks nothing readable is written
    npm run test:app       # checks the built AppImage

The archive tests need `7z`. The app test includes sync if you give it an S3 server:

    docker run -d -p 127.0.0.1:18333:8333 -v "$PWD/tests/s3.json:/etc/s3.json:ro,Z" chrislusf/seaweedfs:4.59 server -s3 -s3.config=/etc/s3.json -dir=/data
    S3_ENDPOINT=http://127.0.0.1:18333 npm run test:e2e

## Releasing

Write what changed under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) as you go, in words that make sense to someone who only uses the app. It becomes the release notes.

Then, from an up-to-date `main`:

    npm version patch      # or minor; names that section after the new version, commits and tags it
    git push --follow-tags

The tag starts the [release workflow](.github/workflows/release.yml), which runs every check, builds the app and publishes it. To try the builds without publishing, run that workflow by hand on `main`.
