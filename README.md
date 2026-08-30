# SecondTake · AI 面试官（表达版）

> **会点评"你怎么说"的 AI 面试官** —— 听你没贴出来的真实回答，用面试官视角抓你没答到的那一点。
>
> 产品名：**SecondTake**。取"第二遍"之意——你敢不敢放下提示卡，把同一道题再答一次？

## 是什么

市面上大量"AI 模拟面试官"只做一件事：**模拟考官出题**。但真正让求职者在真实面试里失分的，往往不是"不知道答案"，而是**答不到点上、说不出重点、不知道面试官在问什么**。

SecondTake 做的是另一件事：**模拟考官点评你的回答**。你开口说，它听完，逐字引用你的原话，告诉你——

- **扣题度**：面试官问"你的分工"，你答的是"团队的项目背景"，扣题多少分？
- **内容漏点**：哪句话根本没答到点上？逐字引用给你看。
- **病因判断**：组织不清、答偏了、还是真不会？（用面试官视角，不下诊断。）
- **表达指标**：语速、口头禅密度、停顿、逻辑连接词（由真实数据计算）。
- **处方**：针对最重的一条，给一句今晚就能练的可执行动作。

最关键的差异：**它听的是你亲口说的、没贴出来的回答** —— 这是 ChatGPT 做不到的。

## 核心闭环（微信聊天式面试）

```
一场 = 3 题。像微信聊天：面试官语音发问 → 3 秒倒计时 → 自动开始录音
     → 你停顿 5 秒自动结束 → 问下一题。
   ↓
第 1 轮 · 3 题连答（中途零反馈，保真实面试感）
   ↓
逐题四层诊断（扣题度 / 内容漏点 / 病因 / 表达指标 / 处方）
   ↓
第 2 轮 · 同题重答（每题作答前展示【提示卡】：问题 / 结构 / 内容checklist）
   ↓
第 2 轮复盘（相较第一轮的提升 / 仍存在的不足 / 今天下去练什么）
```

## 三个板块（底部导航整页切换）

| 板块 | 内容 |
|---|---|
| **练习** | 完整测试流程：3 题连答 → 四层诊断 → 提示卡重答 → 复盘 |
| **总结** | 首轮扣题分跨场趋势图 + 高频口头语/逻辑词缺失/内容漏点/病因统计 + 各题型平均分 |
| **回顾** | 扣题分 < 60 的题，按题型分组；点开看当时的原话、漏点、处方，反复反刍 |

学习数据存于本机 `localStorage`，跨场次累积。

## 运行方式

### 前置要求

- Node.js 18+
- 麦克风 + **Chrome**（Chrome 优先，Web Speech 识别中文最稳）
- **一个 Anthropic API key**（诊断用）+ **一个 DashScope key**（TTS 语音发问用）

### 启动

```bash
npm install
# 在项目根目录创建 .env：
#   ANTHROPIC_API_KEY=sk-ant-...
#   DASHSCOPE_API_KEY=sk-...       # TTS + (可选) 更精准 ASR
#   DIAG_MODEL=claude-sonnet-4-6

npm start        # 或 node server/index.js  /  ./start.sh  (Linux)  /  start.bat (Windows)
```

打开浏览器访问 `http://localhost:3000`，**允许麦克风权限**，点「开始面试」。

### .env 变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `ANTHROPIC_API_KEY` | 是 | 四层诊断 + 复盘用 Claude |
| `DASHSCOPE_API_KEY` | 是 | 面试官语音发问（qwen-tts）；开通后还能获得逐词 ASR |
| `DIAG_MODEL` | 否 | 默认 `claude-sonnet-4-6`（诊断最快且质量足够） |
| `ASR_PROVIDER` | 否 | 默认 `webspeech`（浏览器转写） |

## 技术栈

| 层 | 选型 | 为什么 |
|---|---|---|
| 前端 | 原生 HTML/CSS/JS | 零框架，Chrome 录音 + Web Speech |
| 后端 | Node.js + Express | 轻量，任意云服务器可部署 |
| 诊断 | Claude（Anthropic SDK） | 归因/逻辑强，能逐字引用原话并分型 |
| 语音发问 | DashScope qwen-tts | 面试官语音外放 |
| ASR | 浏览器 Web Speech（默认）/ DashScope 实时（开通后） | Web Speech 零成本；DashScope 给逐词时间戳 |
| 存储 | localStorage | 跨场次学习数据（折线/高频问题/低分题） |

### ASR 说明（诚实披露）

默认用浏览器内置 `webkitSpeechRecognition`（Chrome）：**零 key、零费用、实时、国内可用**；缺点：**不返回逐词时间戳**，所以"语速/停顿/口头禅"按录音时长和字数近似估算。若你在阿里云百炼控制台开通语音识别服务，可切换到 DashScope 实时 ASR 获得逐词时间戳，表达指标更精准。详见 `docs/asr-decision.md`。

## 刻意不做（MVP 边界）

- **不做** 真·自适应追问、实时自由对话、多人格/排行榜、真账号体系（本机 localStorage 足够 16h 项目）。
- **不做** 长期效果证明 —— 这需数天真实数据，本 demo 展示的是**机制**，不是结论。
- **不做** 压力面试（计时、不可重来、无提示）—— 列入下一步，用扣题分门槛解锁。

> 为什么切"怎么说"？因为内容是红海、ChatGPT 已能做；"怎么说"没人做、ChatGPT 帮不了。这是面试准备被所有工具忽略的另一半。

## 部署（阿里云）

完整步骤见 `docs/deploy.md`。要点：Node 20 + PM2 守护 + 安全组放行 3000 端口 + `.env` 需在服务器上手动创建（含 API key，已被 gitignore）。

## 开发说明 / 公平与诚信

本项目主要编码由 **AI Coding 工具（Claude Code）** 生成：

- 前后端骨架、Express 服务、前端录音 + Web Speech 集成、四层诊断管线、扣题评分、三栏导航、总结/回顾 —— AI 生成。
- `prompts/diagnosis.txt`、`prompts/review.txt`（诊断/复盘提示词）、`docs/`（ASR 决策、部署文档）—— 人类设计 + AI 辅助迭代。

**无 fork**。所有代码为本项目从头编写。

## 目录

```
public/         前端（index.html / app.js / style.css）
server/         后端（index.js / diagnose.js / asr.js / questions.js）
prompts/        诊断提示词（diagnosis / review）
docs/           决策与部署文档（asr-decision / deploy）
start.sh/bat    一键启动
```

## 一键启动

- Linux/macOS：`./start.sh`
- Windows：双击 `start.bat`
- 或 `node server/index.js`
