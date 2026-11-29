# 汇报提词

Windows x64 桌面工具，为线上汇报提供中文实时转写和按需回答。耳机里的声音记作「对方」，麦克风记作「我」。点求助时，软件把对方的问题、近期对话和会前贴入的材料交给所选模型，生成一段可以直接说出口的回答。

**先读[使用说明](使用说明.md)**。使用打包版只需解压并运行 `HuibaoCue.exe`。源码由 Meetingly 派生，保留 Git 历史记录。此次实现沿用了桌面音频采集、本地语音工作进程和密钥存储，在独立窗口中加入汇报材料、提问选择和置顶提词小窗。[Meetingly 源项目](https://github.com/iskandaryv/meetingly-ai)

## 在 Windows 上开发

开发环境使用 Node.js 24 和 npm。进入 `app` 目录，在 PowerShell 中执行以下命令。准备脚本通过 `127.0.0.1:7897` 下载固定版本的 Windows 运行时、语音引擎和中文语音模型，并核对 SHA-256。

```powershell
cd app
npm ci --ignore-scripts --no-audit --no-fund --proxy=http://127.0.0.1:7897 --https-proxy=http://127.0.0.1:7897
npm run prepare:win
npm run dev
```

运行 `npm run typecheck` 和 `npm test` 可检查类型与回归用例。运行 `npm run dist:win` 可生成 `app/release/HuibaoCue-Windows-x64-0.1.0.zip`。开发包按 Windows 10/11 x64 构建，项目未配置应用发行签名。

## 代码入口

| 想改的功能 | 从这里读起 |
| --- | --- |
| 会议窗口、提词小窗、会前材料与模型设置 | `app/src/presenter.tsx` |
| 采集耳机及麦克风、转换为双声道音频 | `app/src/lib/audio.ts` |
| 管理语音引擎、快捷键、连接和流式回答 | `app/electron/presenter.ts` |
| 选择提问、截取上下文、约束模型回答 | `app/shared/presenter.ts` |
| 对方说完后自己插话、选取较早提问等回归用例 | `app/tests/presenter.test.ts` |

当前桌面入口由 `app/vite.config.mts` 指向 `app/electron/presenter.ts`。转写用随包提供的 Nemotron 中文流式模型。回答通过本机 Ollama 或用户配置的兼容接口生成。源仓库中的 Meetingly 服务端和原版窗口可供阅读。许可与模型来源见 `LICENSE` 和 `app/notices/`。
