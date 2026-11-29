import path from "node:path"
import { app, BrowserWindow, globalShortcut, ipcMain, safeStorage, session } from "electron"
import OpenAI from "openai"
import { Agent, ProxyAgent, fetch as transportFetch } from "undici"
import { AsrModel } from "./services/asrModel"
import { LocalAsrSocket } from "./services/localAsr"
import { OwnKeyService, describeOwnKeyError, reasoningFor } from "./services/ownKey"
import { keychainBox } from "./services/secretBox"
import { SettingsStore } from "./services/settings"
import { trustedFrame } from "./ipc/guard"
import { setLocale } from "../shared/i18n"
import type { InvokeChannel, InvokeMap } from "../shared/ipc"
import type { OwnKeyInput, TranscriptEvent } from "../shared/types"
import { answerMessages, BRIEF_LIMIT, HOTKEY, initialState, latestPeer, QUESTION_LIMIT, type PresenterState, type Question } from "../shared/presenter"

const localHttp = new Agent({ connectTimeout: 10000, headersTimeout: 90000, bodyTimeout: 90000 })
const remoteHttp = new ProxyAgent({ uri: "http://127.0.0.1:7897", connectTimeout: 10000, headersTimeout: 90000, bodyTimeout: 90000 })
const modelFetch: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url)
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  try {
    return await transportFetch(url.href, { ...init, redirect: "error", dispatcher: local ? localHttp : remoteHttp } as Parameters<typeof transportFetch>[1]) as unknown as Response
  } catch (err) {
    if (init?.signal?.aborted) throw err
    throw new Error(local ? "连接本机模型服务失败，请检查它是否已启动及接口地址是否正确。" : "无法通过代理 127.0.0.1:7897 连接模型服务，请检查代理和接口地址。", { cause: err })
  }
}

app.setName("汇报提词")
const customDir = app.commandLine.getSwitchValue("user-data-dir")
app.setPath("userData", customDir || path.join(app.getPath("appData"), "HuibaoCue"))
setLocale("zh")
let win: BrowserWindow | null = null
let socket: LocalAsrSocket | null = null
let request: AbortController | null = null
const state = initialState()

function update(patch: Partial<PresenterState>) {
  Object.assign(state, patch)
  if (win && !win.isDestroyed()) win.webContents.send("presenter:update", patch)
}

function captureText(event: TranscriptEvent) {
  const side = event.channel
  if (!side || !event.text.trim()) return
  const live = { ...state.live }
  if (event.isFinal) {
    delete live[side]
    const turn = { side, text: event.text.trim(), time: Date.now() }
    update({ live, turns: [...state.turns.slice(-119), turn] })
  } else if (live[side] !== event.text) {
    update({ live: { ...live, [side]: event.text } })
  }
}

function stop() {
  if (!socket) return
  update({ phase: "stopping" })
  socket.flush()
  socket.close()
}

async function start() {
  if (state.phase !== "idle") return
  const dir = app.isPackaged ? path.join(process.resourcesPath, "models") : path.join(app.getAppPath(), "vendor", "models")
  const model = new AsrModel(dir)
  if (!model.isReady()) throw new Error("缺少完整的语音模型，请解压完整 Windows 压缩包后再启动。")
  request?.abort()
  request = null
  const current = new LocalAsrSocket({ language: "zh-CN", model })
  socket = current
  update({ phase: "loading", turns: [], live: {}, started: Date.now(), audioError: "", answerError: "", writing: false, answer: "", question: "" })
  current.on("transcript", (e: TranscriptEvent) => { if (socket === current) captureText(e) })
  current.on("error", (e: Error) => {
    if (socket === current) {
      update({ audioError: e.message })
      stop()
    }
  })
  current.on("close", (_code, _reason, expected) => {
    if (socket !== current) return
    socket = null
    update({ phase: "idle", live: {}, audioError: state.audioError || (expected ? "" : "语音引擎已停止，可以重新开始收音。") })
  })
  try {
    await current.connect()
    if (socket === current && current.isOpen && !stopping()) update({ phase: "listening" })
  } catch (err) {
    if (socket === current) {
      const cancelled = stopping() && !state.audioError
      socket = null
      current.close()
      update({ phase: "idle", audioError: cancelled ? "" : state.audioError || (err as Error).message })
    }
    if (state.audioError) throw err
  }
}

function stopping() { return state.phase === "stopping" }

function reveal() {
  if (win?.isMinimized()) win.restore()
  win?.showInactive()
}

async function openApp() {
  const configDir = app.getPath("userData")
  const settings = new SettingsStore(path.join(configDir, "settings.json"), { version: app.getVersion(), platform: process.platform, locale: "zh" })
  const box = keychainBox(safeStorage)
  const ownKey = new OwnKeyService({ settings, box, fetch: modelFetch })
  const prefs = () => settings.view()

  async function ask(selected?: Question) {
    if (request) return
    const target = selected ?? latestPeer(state)
    const text = target?.text?.trim()
    if (!text || text.length > QUESTION_LIMIT) {
      update({ answerError: text ? "问题太长，可以仅选取最想问的一段。" : "还没听到对方说话。也可以在提问框里输入问题。" })
      return
    }
    const model = settings.get().ownKey
    if (!model) {
      update({ question: text, answer: "", answerError: "先到「会前准备」连接一个回答模型。" })
      return
    }
    const controller = new AbortController()
    request = controller
    update({ question: text, answer: "", answerError: "", writing: true })
    try {
      const client = new OpenAI({ apiKey: model.key ? box.decrypt(model.key) : "local", baseURL: model.baseUrl, fetch: modelFetch, maxRetries: 0, timeout: 90000 })
      const messages = answerMessages(settings.activePrompt().notes ?? "", { text, time: target?.time }, state)
      const stream = await client.chat.completions.create({ model: model.model, messages, stream: true, ...reasoningFor(model.model) }, { signal: controller.signal })
      for await (const part of stream) {
        if (request !== controller) break
        const delta = part.choices[0]?.delta?.content
        if (delta) update({ answer: state.answer + delta })
      }
      if (request === controller && !state.answer.trim()) update({ answerError: "模型返回了空内容，可以编辑问题后重试。" })
    } catch (e) {
      if (request === controller) update({ answerError: describeOwnKeyError(e, model).message })
    } finally {
      if (request === controller) {
        request = null
        update({ writing: false })
      }
    }
  }

  function handle<K extends InvokeChannel>(name: K, fn: (...args: Parameters<InvokeMap[K]>) => ReturnType<InvokeMap[K]> | Promise<ReturnType<InvokeMap[K]>>) {
    ipcMain.handle(name, (e, ...args) => {
      if (!trustedFrame(e.sender === win?.webContents, e.senderFrame, e.sender.mainFrame)) throw new Error("未知的窗口")
      return fn(...args as Parameters<InvokeMap[K]>)
    })
  }
  handle("presenter:state", () => state)
  handle("settings:get", prefs)
  handle("presenter:prepare", (notes, mic) => {
    if (typeof notes !== "string" || notes.length > BRIEF_LIMIT || typeof mic !== "boolean") throw new Error("请检查汇报材料的长度。")
    const active = settings.activePrompt()
    settings.update({ prompts: [{ ...active, notes }], activePromptId: active.id, audioSource: mic ? "both" : "system" })
    return prefs()
  })
  handle("ownkey:models", (input: OwnKeyInput) => ownKey.models(input))
  handle("ownkey:save", async (input: OwnKeyInput) => { await ownKey.save(input); return prefs() })
  handle("presenter:start", start)
  handle("presenter:stop", stop)
  handle("presenter:ask", ask)
  handle("session:audio", (pcm) => {
    if (state.phase === "listening" && pcm instanceof ArrayBuffer && pcm.byteLength <= 262144) socket?.sendAudio(pcm)
  })
  handle("app:log", (entry) => { if (entry.level === "warn" || entry.level === "error") console.warn("[audio]", entry.message) })

  let fullBounds: Electron.Rectangle | undefined
  handle("presenter:compact", (on) => {
    if (!win || on === state.compact) return
    if (on) fullBounds = win.getBounds()
    win.setMinimumSize(on ? 365 : 660, on ? 280 : 490)
    win.setAlwaysOnTop(on, "floating")
    if (on) win.setSize(450, 350)
    else if (fullBounds) win.setBounds(fullBounds)
    update({ compact: on })
  })

  session.defaultSession.setDisplayMediaRequestHandler((req, done) => {
    if (req.frame && req.frame === win?.webContents.mainFrame) done({ video: req.frame, audio: "loopback" })
    else done({})
  }, { useSystemPicker: false })
  win = new BrowserWindow({ width: 900, height: 690, minWidth: 660, minHeight: 490, title: "汇报提词", backgroundColor: "#f3f5f3",
    autoHideMenuBar: true, show: false, webPreferences: { preload: path.join(__dirname, "preload.js"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  win.setMenu(null)
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  win.webContents.on("will-navigate", (event) => event.preventDefault())
  win.webContents.on("render-process-gone", () => { stop(); request?.abort() })
  win.once("ready-to-show", () => win?.show())
  win.on("closed", () => { win = null; stop(); request?.abort() })
  const shortcut = globalShortcut.register(HOTKEY, () => { reveal(); win?.webContents.send("presenter:hotkey") })
  update({ shortcut })
  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (!app.isPackaged && devUrl) await win.loadURL(devUrl)
  else await win.loadFile(path.join(app.getAppPath(), "dist", "index.html"))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on("second-instance", reveal)
  app.on("window-all-closed", () => app.quit())
  app.on("will-quit", () => { globalShortcut.unregisterAll(); request?.abort() })
  app.whenReady().then(openApp).catch((e) => { console.error(e); app.quit() })
}
