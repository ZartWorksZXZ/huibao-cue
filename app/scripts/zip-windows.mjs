import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFile, rename, rm } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
const release = path.join(root, "release")
const stage = path.join(release, randomUUID() + ".zip")
const output = path.join(release, "HuibaoCue-Windows-x64-" + version + ".zip")
try {
  // Windows and macOS both ship bsdtar. Packing uses only the files already built.
  const res = spawnSync("tar", ["--format", "zip", "-cf", stage, "-C", path.join(release, "win-unpacked"), "."], {
    stdio: "inherit", env: { ...process.env, COPYFILE_DISABLE: "1" }
  })
  if (res.error || res.status !== 0) throw new Error("Could not create the Windows ZIP", { cause: res.error })
  await rename(stage, output)
  console.log(output)
} finally {
  await rm(stage, { force: true })
}
