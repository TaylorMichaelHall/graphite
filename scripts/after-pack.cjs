const { chmod, rename, writeFile } = require('node:fs/promises')
const path = require('node:path')
const { FuseVersion, FuseV1Options } = require('@electron/fuses')

exports.default = async (context) => {
  // Nobody should be able to run other code as Graphite through Node's switches.
  await context.packager.addElectronFuses(context, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  })
  if (context.electronPlatformName !== 'linux') return
  // Start through a launcher that stops crashes from saving memory to disk.
  const exe = path.join(context.appOutDir, context.packager.executableName)
  await rename(exe, exe + '-bin')
  await writeFile(exe, '#!/bin/sh\nulimit -c 0\nexec "$(dirname "$(readlink -f "$0")")/graphite-bin" "$@"\n')
  await chmod(exe, 0o755)
}
