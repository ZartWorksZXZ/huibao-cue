import { useEffect, useReducer, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import { ArrowDownLeft, AudioLines, CircleHelp, Expand, ListFilter, Mic, Minimize2, Play, Settings2, Square } from "lucide-react"
import { api } from "./lib/api"
import { startAudioCapture, type AudioCapture, type AudioLevels } from "./lib/audio"
import { Markdown } from "./components/Markdown"
import { BRIEF_LIMIT, initialState, latestPeer, questionDraft, QUESTION_LIMIT, type PresenterState } from "../shared/presenter"
import type { SettingsView } from "../shared/types"
import "@fontsource-variable/inter/opsz.css"
import "./presenter.css"

function message(err: unknown) {
  const value = (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")
  if (value.includes("System audio capture is not available")) return "没有收到电脑播放的声音。请把 Windows 和会议软件的输出设备都设为会议耳机，然后重新开始收音。"
  if (value.includes("Microphone access was denied")) return "麦克风权限未开启。可在 Windows 隐私设置中允许桌面应用使用麦克风。"
  if (value.startsWith("Microphone error") || value.includes("selected microphone was not found")) return "未能打开麦克风。请检查 Windows 默认输入设备。"
  return value
}
function stamp(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(s / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":")
}
function Setup({ settings, saved }: { settings: SettingsView; saved: (v: SettingsView) => void }) {
  const own = settings.ownKey
  const [notes, setNotes] = useState(settings.prompts.find((p) => p.id === settings.activePromptId)?.notes ?? "")
  const [mic, setMic] = useState(settings.audioSource === "both")
  const [url, setUrl] = useState(own?.baseUrl ?? "http://127.0.0.1:11434/v1")
  const [model, setModel] = useState(own?.model ?? "")
  const [key, setKey] = useState("")
  const [models, setModels] = useState<string[]>([])
  const [feedback, setFeedback] = useState("")
  const [modelFeedback, setModelFeedback] = useState("")
  const [busy, setBusy] = useState(false)
  const config = { baseUrl: url.trim(), key: key.trim(), model: model.trim() }
  async function saveNotes() {
    try { saved(await api.invoke("presenter:prepare", notes, mic)); setFeedback("已保存到本机。") }
    catch (err) { setFeedback(message(err)) }
  }
  async function configure(list: boolean) {
    setBusy(true); setModelFeedback(list ? "正在读取模型列表…" : "正在测试模型连接…")
    try {
      if (list) {
        const available = await api.invoke("ownkey:models", config)
        setModels(available)
        if (!model && available.length) setModel(available[0])
        setModelFeedback(available.length ? "已读取模型列表，可选择或填写模型名。" : "服务未返回模型，可以手动填写。")
      } else {
        saved(await api.invoke("ownkey:save", config)); setKey(""); setModelFeedback("连接成功，已保存。")
      }
    } catch (err) { setModelFeedback(message(err)) }
    finally { setBusy(false) }
  }
  return <div className="setup-grid">
    <section className="card prep">
      <h2>这次汇报讲什么</h2>
      <p className="hint">把方案里的结论、数字和还没确定的事贴进来，回答会参考这些内容。</p>
      <label htmlFor="brief">汇报材料</label>
      <textarea id="brief" maxLength={BRIEF_LIMIT} value={notes} onChange={(e) => { setNotes(e.target.value); setFeedback("") }}
        placeholder={"可直接粘贴 PPT 提纲。例如：\n\n本次要做的决定\n已验证的事实和数字\n还需要核实的风险"} />
      <span className="count">{notes.length} / {BRIEF_LIMIT}</span>
      <label className="check"><input type="checkbox" checked={mic} onChange={(e) => { setMic(e.target.checked); setFeedback("") }} /> 同时识别我的麦克风</label>
      <p className="hint">耳机里的对方通过系统声音收音。麦克风选项在下次开始收音时生效。</p>
      <button className="primary" onClick={saveNotes}>保存材料和收音设置</button>
      <output>{feedback}</output>
    </section>
    <section className="card prep">
      <h2>回答模型</h2>
      <p className="hint">可以连接本机 Ollama，也可以使用公司允许的兼容接口。点求助时，材料、近期对话和问题会发给这里选的模型。</p>
      <label htmlFor="endpoint">接口地址</label>
      <input id="endpoint" value={url} disabled={busy} spellCheck={false} onChange={(e) => { setUrl(e.target.value); setModels([]); setKey(""); setModelFeedback("") }} />
      <label htmlFor="key">API 密钥<span>（本机 Ollama 可留空）</span></label>
      <input id="key" type="password" autoComplete="off" disabled={busy} value={key} onChange={(e) => setKey(e.target.value)} placeholder={own?.hasKey && url === own.baseUrl ? "已保存，留空可沿用" : "填写服务提供的密钥"} />
      <div className="labelrow"><label htmlFor="model">模型名称</label>
        <button className="text" disabled={busy || !url.trim()} onClick={() => void configure(true)}>读取模型列表</button></div>
      <input id="model" list="models" value={model} disabled={busy} onChange={(e) => setModel(e.target.value)} placeholder="填写接口中的完整模型名" />
      <datalist id="models">{models.map((m) => <option key={m} value={m} />)}</datalist>
      <button className="outline" disabled={busy || !model.trim() || !url.trim()} onClick={() => void configure(false)}>测试并保存连接</button>
      <output role="status">{modelFeedback}</output>
    </section>
  </div>
}

function App() {
  const [state, setState] = useState<PresenterState>(initialState)
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [tab, setTab] = useState<"meeting" | "setup">("meeting")
  const [question, setQuestion] = useReducer(questionDraft, { text: "" })
  const [audioHint, setAudioHint] = useState("")
  const [levels, setLevels] = useState<AudioLevels>({ microphone: null, system: null })
  const [opening, setOpening] = useState(false)
  const capture = useRef<AudioCapture | null>(null)
  const run = useRef(0)
  const draft = useRef(question)
  draft.current = question
  const feed = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const active = opening || state.phase !== "idle"
  const target = latestPeer(state)

  useEffect(() => {
    let mounted = true
    const stopUpdates = api.on("presenter:update", (patch) => {
      setState((s) => ({ ...s, ...patch }))
      if (patch.phase === "loading") { setQuestion({ type: "clear" }); follow.current = true }
      if (patch.phase === "idle") {
        run.current++; capture.current?.stop(); capture.current = null; setOpening(false)
        setLevels({ microphone: null, system: null })
      }
    })
    const hotkey = api.on("presenter:hotkey", () => {
      setTab("meeting")
      void api.invoke("presenter:ask", draft.current.text.trim() ? draft.current : undefined).catch((e) => setAudioHint(message(e)))
    })
    void Promise.all([api.invoke("presenter:state"), api.invoke("settings:get")]).then(([s, cfg]) => {
      if (mounted) { setState(s); setSettings(cfg) }
    }).catch((e) => setAudioHint(message(e)))
    return () => { mounted = false; stopUpdates(); hotkey(); run.current++; capture.current?.stop() }
  }, [])
  useEffect(() => {
    if (follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [state.turns, state.live, tab, state.compact])

  async function listen() {
    if (!settings || active) return
    const id = ++run.current
    setOpening(true); setAudioHint("")
    try {
      const openingAudio = startAudioCapture(settings.audioSource, "", (pcm) => {
        if (run.current === id) void api.invoke("session:audio", pcm).catch(() => {})
      }, (v) => { if (run.current === id) setLevels(v) }, {
        requireSystem: true,
        onSystemEnded: () => {
          if (id !== run.current) return
          setAudioHint("系统声音已断开。请确认会议耳机仍是默认输出设备，再重新开始收音。")
          void stop()
        }
      }).then((c) => {
        if (id !== run.current) c.stop()
        else { capture.current = c; if (c.warnings.length) setAudioHint(c.warnings.map(message).join(" ")) }
      })
      await Promise.all([openingAudio, api.invoke("presenter:start")])
    } catch (err) {
      if (run.current === id) {
        run.current++; capture.current?.stop(); capture.current = null
        setOpening(false)
        setAudioHint(message(err)); await api.invoke("presenter:stop")
      }
    } finally { if (id === run.current) setOpening(false) }
  }
  async function stop() {
    run.current++; capture.current?.stop(); capture.current = null; setOpening(false)
    await api.invoke("presenter:stop")
  }
  const ask = () => api.invoke("presenter:ask", question.text.trim() ? question : undefined).catch((e) => setAudioHint(message(e)))
  const compact = () => { setTab("meeting"); void api.invoke("presenter:compact", !state.compact) }
  const phaseLabel = state.phase === "stopping" ? "正在结束" : opening || state.phase === "loading" ? "正在准备收音" : state.phase === "listening" ? "正在收音" : "收音已关闭"
  return <div className={state.compact ? "shell compact" : "shell"}>
    <header><div className="brand"><AudioLines size={22} /><h1>汇报提词</h1></div>
      {!state.compact && <nav aria-label="视图"><button className={tab === "meeting" ? "current" : ""} onClick={() => setTab("meeting")}>会议现场</button>
        <button className={tab === "setup" ? "current" : ""} onClick={() => setTab("setup")}>会前准备</button></nav>}
      <button className="windowmode" onClick={compact}>{state.compact ? <Expand size={15} /> : <Minimize2 size={15} />}{state.compact ? "展开" : "提词小窗"}</button>
    </header>
    <main hidden={tab !== "meeting"}>
      <div className="controls"><div className="recordstate" role="status"><i className={active ? "dot on" : "dot"} />{phaseLabel}</div>
        {state.phase === "listening" && !state.compact && <div className="level" title="电脑播放声音的音量"><span>对方</span><meter min={0} max={1} value={levels.system ?? 0} />{settings?.audioSource === "both" && <><span>我</span><meter min={0} max={1} value={levels.microphone ?? 0} /></>}</div>}
        <button className="outline record" disabled={!settings || state.phase === "stopping"} onClick={() => void (active ? stop() : listen())}>
          {active ? <Square size={13} /> : <Play size={14} />}{active ? "结束收音" : "开始收音"}</button></div>
      {(state.audioError || audioHint) && <p className="issue" role="alert">{state.audioError || audioHint}</p>}
      <div className="meeting-grid">
        {!state.compact && <section className="card transcript"><h2><ListFilter size={18} /> 实时转写</h2>
          <div className="lines" ref={feed} onScroll={() => { const el = feed.current; if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 35 }}>
            {!state.turns.length && !Object.values(state.live).some(Boolean) && <p className="empty">{active ? "等对方开口后，这里会出现字幕。" : "点击「开始收音」，这里会显示对方说的话。"}</p>}
            {state.turns.map((t, i) => <div className={"turn " + t.side} key={t.time + "-" + i}>
              <div className="who"><b>{t.side === "you" ? "我" : "对方"}</b><time>{stamp(t.time - state.started)}</time>
                {t.side === "them" && <button className="text" title="用这一句作为问题" onClick={() => setQuestion({ type: "select", turn: t })}>选作问题</button>}</div><p>{t.text}</p></div>)}
            {(["them", "you"] as const).map((side) => state.live[side] && <div className="turn pending" key={side}><div className="who"><b>{side === "them" ? "对方" : "我"}</b><span>识别中</span></div><p>{state.live[side]}</p></div>)}
          </div></section>}
        <section className="card answer">
          <div className="answerhead"><h2><CircleHelp size={18} /> 临场回答</h2>
            {!state.compact && <span className="shortcut">{state.shortcut ? "Ctrl + Alt + J" : "请点击下方按钮求助"}</span>}</div>
          <div className="askbox"><label htmlFor="question">要回答的问题</label>
            <textarea id="question" maxLength={QUESTION_LIMIT} rows={state.compact ? 1 : 2} value={question.text}
              onChange={(e) => setQuestion({ type: "edit", text: e.target.value })}
              placeholder={target?.text ?? "自动跟随对方最新一句，也可以手动输入"} />
            <div className="askactions">{question.text && <button className="text" onClick={() => setQuestion({ type: "clear" })}>跟随最新一句</button>}
              <button className="primary ask" disabled={state.writing || (!question.text.trim() && !target)} onClick={() => void ask()}><ArrowDownLeft size={17} />{state.writing ? "正在生成…" : "帮我回答"}</button></div>
          </div>
          {state.answerError && <p className="issue" role="alert">{state.answerError}</p>}
          <div className="reply" aria-busy={state.writing}>
            {state.question && <p className="subject">回应 · {state.question}</p>}
            {state.answer ? <Markdown text={state.answer} /> : <p className="empty">{state.writing ? "正在整理回答…" : "遇到难题时，点一下「帮我回答」。"}</p>}
          </div>
        </section>
      </div>
      {!state.compact && <footer><span><Mic size={14} /> 中文本机转写</span>
        <button className="text" onClick={() => setTab("setup")}><Settings2 size={14} />{settings?.ownKey?.model ?? "连接回答模型"}</button></footer>}
    </main>
    <div className="settingspage" hidden={tab !== "setup" || state.compact}>{settings && <Setup settings={settings} saved={setSettings} />}</div>
  </div>
}

createRoot(document.getElementById("root")!).render(<App />)
