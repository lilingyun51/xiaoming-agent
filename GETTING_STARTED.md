# 本地运行与验证

本项目支持通过中文对话管理待办。以下说明涵盖环境准备、模型配置、功能验收和自动化检查。

## 启动

需要 Git、Node.js 24.12 或更高版本及 npm。可以通过 `node --version` 查看当前版本。

克隆仓库并进入项目目录：

```sh
git clone https://github.com/lilingyun51/xiaoming-agent.git
cd xiaoming-agent
```

在仓库目录运行：

```sh
npm ci
npm run dev
```

打开 <http://127.0.0.1:3000>，即可使用聊天和任务清单。首次使用无需配置密钥，默认进入本地演示模式。

`npm run dev` 会先构建前端，再启动服务。服务端代码修改后自动重启；前端代码修改后需要执行 `npm run build` 并刷新页面。

预览构建产物时，先停止开发服务，再运行：

```sh
npm run build
npm start
```

端口占用时，PowerShell 可运行 `$env:PORT=3001; npm run dev`，macOS/Linux 可运行 `PORT=3001 npm run dev`。

## 模式与配置

项目提供两种模式：

| 模式     | 用途                                                 | 配置                                                        |
| -------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| 本地演示 | 使用规则解析常见中文句式，便于快速体验和复现验收流程 | 无需密钥，可设置 `AGENT_MODE=local` 固定使用                |
| DeepSeek | 使用模型理解中文意图并返回结构化操作计划             | 配置 `DEEPSEEK_API_KEY`，可设置 `AGENT_MODE=model` 固定使用 |

`AGENT_MODE` 未设置或留空时，根据是否配置 `DEEPSEEK_API_KEY` 自动选择模式。模型请求失败时会返回未修改任务的提示，不会自动改用本地规则执行。

接入 DeepSeek 时，在项目根目录复制配置文件：

Windows PowerShell：

```powershell
Copy-Item .env.example .env
```

macOS / Linux：

```sh
cp .env.example .env
```

编辑 `.env`，将 `DEEPSEEK_API_KEY` 设置为自己的密钥，默认模型为 `deepseek-flash`，可通过 `DEEPSEEK_MODEL` 更改。配置完成后重启服务。

`.env` 和 `data/` 已加入 Git 忽略规则。模型模式会将最近 30 条对话消息及当前任务清单发送给 DeepSeek。

每轮最多调用一次模型，20 秒超时，不自动重试。模型只通过 `plan_tasks` 提交操作，服务端用 Zod 严格校验，再调用与任务 API 共用的 `TaskStore`；结果直接根据持久化结果生成。为兼容指定工具调用，显式使用 `reasoning_effort: none`，依据 [DeepSeek 官方协议](https://api-docs.deepseek.com/api/create-chat-completion/)。

## 手动验收

以下验收以空清单为起点，适合在首次启动或单独克隆的项目副本中进行。依次在聊天框输入六句话，右侧清单同步变化：

| 输入             | 真实任务状态             |
| ---------------- | ------------------------ |
| 帮我记一下买牛奶 | 买牛奶：待办             |
| 再记一条取快递   | 两条待办                 |
| 我有哪些任务？   | 列出两条及状态           |
| 牛奶买好了       | 买牛奶已完成，取快递待办 |
| 取快递这条删掉吧 | 取快递被删除             |
| 再给我看看清单   | 仅有已完成的买牛奶       |

随后刷新浏览器，再查询清单；停止并重启服务，再次查询，应仍然只保留已完成的“买牛奶”。

任务存储在项目根目录的 `data/tasks.json`，聊天历史只保存在当前页面，刷新会清空聊天记录。多个项目副本各自保存任务；同一份 JSON 文件应只由一个服务进程写入。

其他本地演示句式：

- `帮我记一下洗衣服` → `衣服洗好了`
- `添加买面包、跑步`（最多 10 条）
- `查看未完成任务`、`查看已完成任务`
- `恢复买牛奶`、`把买牛奶改名为买面包`
- 查看清单后 `完成第1条`；存在同名项时使用回复中的完整 ID，例如 `删除 <ID>`。

重复的同名待办不会再次创建；已完成事项可再次安排。同名、多匹配、目标不存在或指代不清时会提示补充标题或 ID。本地模式对 `不要删除取快递`、`牛奶还没买好` 这类否定表达保持清单不变。批量新增部分保存失败时，会列出已成功项及失败项并停止后续新增。

已有任务的项目可以使用不同标题验证，完整的自动化验收会在独立临时目录中创建清单。

也可以在 Node 24 终端验证 HTTP（兼容 Windows/macOS/Linux）：

```sh
node --input-type=module -e "const r=await fetch('http://127.0.0.1:3000/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:[{role:'user',content:'帮我记一下买牛奶'}]})});console.log(await r.json())"
node --input-type=module -e "console.log(await fetch('http://127.0.0.1:3000/api/tasks').then(r=>r.json()))"
```

## 自动验证

```sh
npm test
npm run typecheck
npm run lint
npm run fmt:check
npm run build
```

项目包含 21 项自动化测试，覆盖任务 API、官方六句 HTTP 对话、服务重启后的持久化、歧义处理、重复操作、异常响应和保存失败。模型适配测试使用 OpenAI SDK 与模拟 HTTP 响应，核对工具调用参数及异常处理。测试使用独立临时目录，不修改当前任务数据。

GitHub Actions 会在推送和提交 Pull Request 时运行上述检查。部分受限 Windows 环境禁止测试 runner 创建子进程时，可以运行：

```sh
node --test --test-isolation=none server/*.test.ts
```

## 实现位置与限制

| 文件                    | 职责                                                 |
| ----------------------- | ---------------------------------------------------- |
| `server/agent.ts`       | 模型规划、参数校验、歧义与并发快照检查、真实操作回复 |
| `server/local-agent.ts` | 无密钥演示解析，未知表达先澄清                       |
| `server/index.ts`       | 注入同一个持久化 store 给聊天和任务 API              |
| `server/task-store.ts`  | 沿用模板同步 JSON 原子替换存储                       |
| `src/TaskPanel.tsx`     | 清单、筛选、计数、刷新和错误状态                     |
| `server/*.test.ts`      | 执行边界、HTTP 验收、重启持久化及原模板 API 回归     |

当前适用于单用户、单进程的本机使用场景，支持普通待办，不包含截止日期、优先级、子任务和定时提醒。每轮处理一种操作，新增可以多条，删除和完成需要逐条指定。

本地模式支持本文列出的常见句式；目标不明确时需要补充完整标题或 ID。模型接收最近 30 条对话消息，较早的任务引用可以重新描述。项目没有跨请求事务和请求级幂等标识，网络错误后应先查看清单，再决定是否重试。

实现决策、边界处理和验证结果见 [SUBMIT.md](SUBMIT.md)。
