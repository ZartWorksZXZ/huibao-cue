import { describe, expect, it } from "vitest"
import { answerMessages, initialState, latestPeer, questionDraft, type Turn } from "../shared/presenter"

const turns: Turn[] = [
  { side: "them", text: "为什么要先做试点？", time: 10 },
  { side: "you", text: "我想一下。", time: 20 },
  { side: "them", text: "那试点做多久？", time: 30 }
]

describe("presentation questions", () => {
  it("keeps the colleague's question after the presenter starts talking", () => {
    expect(latestPeer({ turns: turns.slice(0, 2), live: { you: "等我看一下" } })).toEqual({ text: turns[0].text, time: 10 })
  })
  it("uses incoming words immediately, then uses the finished peer turn", () => {
    expect(latestPeer({ turns, live: { them: "那预算呢" } })).toEqual({ text: "那预算呢" })
    expect(latestPeer({ turns, live: {} })).toEqual({ text: turns[2].text, time: 30 })
  })
  it("waits for a peer or manual question when only the presenter has spoken", () => {
    expect(latestPeer({ turns: [turns[1]], live: { you: "开始" } })).toBeNull()
    expect(latestPeer(initialState())).toBeNull()
  })
  it("uses the saved brief and the context that preceded a selected question", () => {
    const messages = answerMessages("两名同事支持试点。", { text: turns[0].text, time: 10 }, { turns, live: { them: "稍后的内容" } })
    const data = JSON.parse(String(messages[1].content))
    expect(data).toEqual({ 汇报材料: "两名同事支持试点。", 近期对话: "对方：为什么要先做试点？", 需要回答的内容: turns[0].text })
  })
  it("submits corrected text with the selected turn's cutoff", () => {
    const selected = questionDraft({ text: "" }, { type: "select", turn: turns[0] })
    const edited = questionDraft(selected, { type: "edit", text: "为什么先做小范围试点？" })
    const state = { turns, live: { them: "后续追问", you: "后续补充" } }
    const request = answerMessages("", edited, state)
    expect(JSON.parse(String(request[1].content))).toEqual({
      汇报材料: "", 近期对话: "对方：为什么要先做试点？", 需要回答的内容: "为什么先做小范围试点？"
    })
  })
  it.each([{ type: "clear" }, { type: "edit", text: "" }] as const)(
    "restores free questions after clearing the selection with $type", (action) => {
      const selected = questionDraft({ text: "" }, { type: "select", turn: turns[0] })
      const cleared = questionDraft(selected, action)
      const free = questionDraft(cleared, { type: "edit", text: "现在进展如何？" })
      const request = answerMessages("", free, { turns, live: { them: "当前进展" } })
      const data = JSON.parse(String(request[1].content))
      expect(data.需要回答的内容).toBe("现在进展如何？")
      expect(data.近期对话).toContain(turns[2].text)
      expect(data.近期对话).toContain("当前进展")
    }
  )
  it("keeps a manually edited question and caps the dialogue sent to the model", () => {
    const messages = answerMessages("", { text: "手动纠正的问题" }, { turns: [{ ...turns[0], text: "内容".repeat(5000) }], live: { them: "预算呢" } })
    const data = JSON.parse(String(messages[1].content))
    expect(data.需要回答的内容).toBe("手动纠正的问题")
    expect(data.近期对话.length).toBeLessThanOrEqual(6000)
    expect(data.近期对话).toContain("预算呢")
  })
})
