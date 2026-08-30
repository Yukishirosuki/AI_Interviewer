# ASR 路线决策记录

## 问题
DashScope（阿里云百炼）实时语音识别在此 key 下返回：
`InternalError: Default task not found for task group 'audio'`

## 已尝试（全部失败）
- paraformer-realtime-v2 / fun-asr-realtime-2026-02-28 / qwen3-asr-flash-realtime
- 所有 task_group 候选：audio / asr / speech / speech-recognition / ai
- 所有字段位置组合：task/function/model 在 header vs payload
- 同步 recognition 端点 + 本地路径 / 公网 URL
- 文件转写 flash-filetrans + base64 / 公网 URL

## 结论
该 API key 的实时语音识别服务未激活（创建 key ≠ 开通模型服务）。
要启用需在百炼控制台 > 模型广场 单独开通语音识别服务，或领取 ASR 免费额度。

## 备用路线
- 浏览器 Web Speech API（免费、零 key、Chrome 内置、实时）→ 默认 ASR
- 语音指标：用 onresult 事件时间戳估算语速/停顿
