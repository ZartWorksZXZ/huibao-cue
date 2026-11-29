import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { access, cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../vendor/", import.meta.url))
const target = process.argv[2] ?? "win-x64"
const native = {
  "win-x64": ["windows-x86_64-cpu-vulkan", "09705f54218817c065602ada8fd0f4d13b3f7fbb9d94929eeb3789c6c2b1f34a"],
  "mac-arm64": ["macos-arm64-metal", "df25679788bd7b611f43a55a967daedb365a591efed21c999125583169a98255"]
}[target]
if (!native) throw new Error("Target must be win-x64 or mac-arm64")
await mkdir(root, { recursive: true })
const stage = await mkdtemp(path.join(root, ".prepare-"))
async function matches(file, hash) {
  try { await access(file) } catch { return false }
  const h = createHash("sha256")
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest("hex") === hash
}
function run(command, args) {
  const r = spawnSync(command, args, { stdio: "inherit" })
  if (r.error || r.status !== 0) throw new Error(command + " failed", { cause: r.error })
}
async function download(url, file, hash) {
  if (await matches(file, hash)) return
  await mkdir(path.dirname(file), { recursive: true })
  const part = path.join(stage, path.basename(file) + ".part")
  run(process.platform === "win32" ? "curl.exe" : "curl", ["--disable", "--noproxy", "", "--proxy", "http://127.0.0.1:7897",
    "--connect-timeout", "12", "--speed-limit", "1", "--speed-time", "60", "--fail", "--location", "--retry", "2", "--output", part, url])
  if (!await matches(part, hash)) throw new Error("Checksum mismatch: " + url)
  await rename(part, file)
}
try {
  const model = "nemotron-3.5-asr-streaming-0.6b-Q5_K_M.gguf"
  await download("https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/main/" + model,
    path.join(root, "models", model), "86429e8c4f7fdcf9b3312269ad1ca6669478ba7805331c4aea7a2e33e9910d65")
  const archive = path.join(root, "downloads", "native-" + target + ".tgz")
  await download("https://github.com/handy-computer/transcribe.cpp/releases/download/v0.2.4/transcribe-native-0.2.4-" + native[0] + ".tar.gz", archive, native[1])
  const unpack = path.join(stage, "native")
  await mkdir(unpack)
  run("tar", ["-xzf", archive, "-C", unpack, "--strip-components=1"])
  await cp(unpack, path.join(root, "transcribe", target), { recursive: true })
  if (target === "win-x64") {
    const runtime = path.join(root, "downloads", "electron-win.zip")
    await download("https://github.com/electron/electron/releases/download/v44.10.0/electron-v44.10.0-win32-x64.zip",
      runtime, "64c2d874fea1bd4c8d2e1f2df3a547497044159a6b853dee7fcdff357ff0e3cd")
    if (process.platform === "win32" && process.arch === "x64") {
      const electron = path.resolve(root, "../node_modules/electron")
      const dist = path.join(electron, "dist")
      const installed = await access(path.join(dist, "electron.exe")).then(() => true, () => false)
      if (!installed) { await mkdir(dist, { recursive: true }); run("tar", ["-xf", runtime, "-C", dist]) }
      await writeFile(path.join(electron, "path.txt"), "electron.exe")
    }
  }
  console.log("Ready: " + target)
} finally {
  await rm(stage, { recursive: true, force: true })
}
