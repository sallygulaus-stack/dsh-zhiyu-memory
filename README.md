# dsh-zhiyu-memory (v2.0.0)

DeepSeek Harness（DSH）长期伴生记忆系统 v2。基于 Node.js 24 原生 `node:sqlite`（WAL 模式），实现零外部原生依赖的三层记忆架构、1024 维语义召回、前两轮对话收尾接续、3D WebGL 记忆星海控制台以及冷热分离的后台双通道自动提炼。

> 旧版（`v0.1.34` JSON 架构）已完整保留在 `legacy-v1` 分支及 `v0.1.34` Tag，便于历史对照与迁移。

## 核心特性

### 1. 三层记忆架构（Prompt Cache 友好）
- **常驻核心层（Core）**：最多 35 条 / 1500 字，稳定注入系统提示词，不随单轮聊天频繁抖动，保护大模型 Prompt Cache 命中率。
- **72 小时滚动笔记层（Daily Notes）**：按会话冻结快照，自动归档封箱，支持 `daily_note_append` 工具追加。
- **远期情景层（Episodic）**：单轮通过 DSH `request-tail` 尾插通道动态召回（最多 4 条 / 600 字），不修改历史消息、不击穿前缀缓存。

### 2. 语义召回 + 多维重排 + 防误召回门禁
- 支持 `Qwen/Qwen3-Embedding-8B`（1024 维 MRL 截断）向量检索与离线词法兜底。
- **多维重排**：语义相似度主权重（`0.78`）+ 鲜活度 + 重要度 + 情绪强度 + **北京时间显式日期/时段加权** + **具体实词微加权**。
- **双通道 1-Hop 联想**：支持稀有主题标签 1-Hop 与**同日邻近 6 小时 1-Hop**，并在多轮追问（「那天 / 当时 / 后来」）时自动锚定上一轮日期进行重排。
- **灰区负样本门禁**：在低置信灰区要求命中日期或具体实词/标签交集，大幅降低日常闲聊与虚构事件的误召回。

### 3. 前两轮对话收尾接续（Session Handoff）
- 新会话仅在第 1、2 轮通过 `request-tail` 尾插附带上一场对话最后 10 句收尾记录（带明确来源标签与 `[HH:mm]` 时间戳，48 小时过期），第 3 轮自动退场，兼顾连续性与零缓存击穿。

### 4. 冷热分离后台自动提炼（主备双通道 + 向量查重合并）
- **完全异步解耦**：不打扰主对话，支持静默 15 分钟 / 满 12 轮触发对话观察，以及每日凌晨 04:00 自动消化 48 小时前封箱随手笔记。
- **独立主备通道**：支持在 `private-config.json` 中独立配置 `background`（推荐官方 `deepseek-flash`，自动关闭思考模式，`max_tokens=8192`）与 `backgroundFallback`（如 `gemini-3.5-flash-lite`），主通道遇接口报错、超时、`finish_reason` 异常、非法 JSON 或长日记 `rawItems===0` / `accepted===0` 时自动切兜底并记录诊断。
- **入库前向量查重与合并（`ADD / UPDATE / SKIP`）**：比对 Top 3 高相似现役记忆，杜绝重复卡片与新旧冲突；防游标误标保护确保异常日记不会被静默跳过。
- **北京时间时段还原**：自动解析笔记时间戳或中文钟点，正文统一规范为 `MM-DD 时段`，保留具体实体与关键短原话。

### 5. 3D WebGL 记忆星海控制台
- 零前端外部依赖，挂载于 DSH `webServer`（`/companion-memory/console` 与 `/companion-memory/starmap`，受 DSH `connection` 鉴权保护）。
- 支持 3D 螺旋星云交互、标签星团筛选、北京时间日期显示、当日随手笔记溯源以及升常驻 / 降回星海 / 标签编辑 / 30 天防复活屏蔽。

## 环境要求

- **Node.js >= 24**（使用内置 `node:sqlite`）
- DeepSeek Harness（DSH）运行时

## 快速配置

1. 复制 `private-config.example.json` 为独立路径（例如 `~/.dsh/companion-memory-v2/private-config.json`），设置权限 `chmod 600` 并填入自己的 API Key：
   - `embedding`：硅基流动 `Qwen/Qwen3-Embedding-8B`（1024 维，也支持 `SILICONFLOW_API_KEY` 环境变量）
   - `background`：后台提炼主通道（推荐 DeepSeek 官方 `https://api.deepseek.com/v1` + `deepseek-flash`）
   - `backgroundFallback`：独立兜底通道（也支持环境变量 `DSH_MEMORY_FALLBACK_BASE_URL`、`DSH_MEMORY_FALLBACK_API_KEY`、`DSH_MEMORY_FALLBACK_MODEL`）
2. 参考 `cordis.patch.yml` 在 DSH profile 中启用 `dsh-zhiyu-memory`（请先禁用 v1，切勿两版同开）。

## 常用 CLI 命令

```bash
# 从 v1 旧库只读副本离线迁移（先预演再落盘）
node cli.mjs migrate --legacy <legacy-backup-dir> --dry-run --show-candidates
node cli.mjs migrate --legacy <legacy-backup-dir> --db <target/memory.db> --anchors <anchors.json>

# 离线重算全部远期记忆向量（可续跑）
node cli.mjs reembed --db <target/memory.db> --config <private-config.json>

# 重置指定日期或空产出的日记消化标记（需在离线副本上执行，不删旧记忆）
node cli.mjs redigest --db <offline-copy.db> --date 2026-12-01
node cli.mjs redigest --db <offline-copy.db> --reset-empty

# 本地预览 3D 记忆星海
node cli.mjs preview --db <memory.db> --port 46888
```

## 运行测试

```bash
npm test
# 指定 DSH 运行时路径可额外执行真实 LlmRuntime 契约测试：
DSH_CONTRACT_ROOT=/path/to/@deepseek-ai npm test
```

## License

MIT
