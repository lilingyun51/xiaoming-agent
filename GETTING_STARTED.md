# 本地开发与验证

## 启动

需要 Node.js 24.12 或以上版本（`node --version` 确认），先克隆实现仓库，进入目录（已有本地目录可直接使用）：

```sh
git clone https://github.com/lilingyun51/xiaoming-agent.git
cd xiaoming-agent
```

在仓库目录运行：

```sh
npm ci
npm run dev
```

打开 <http://127.0.0.1:3000>。服务端修改自动重启；前端修改后执行 `npm run build` 并刷新页面。生产预览用 `npm run build` 后 `npm start`。

端口占用时，PowerShell 可运行 `$env:PORT=3001; npm run dev`，macOS/Linux 可运行 `PORT=3001 npm run dev`。

## 两种理解模式

- **本地演示**：不配置密钥即可启动，支持下方常见中文句式。规则解析只用于可复现演示，不是通用自然语言模型。
- **DeepSeek**：将 `.env.example` 复制为 `.env`，设置 `DEEPSEEK_API_KEY`，重启。默认模型为模板提供的 `deepseek-flash`，可通过 `DEEPSEEK_MODEL` 更改。
- `AGENT_MODE` 留空时，有密钥使用模型，无密钥使用本地模式；显式设置 `local` 或 `model` 可以固定模式。模型调用失败时返回未修改，不自动改用本地规则执行。
- `.env`、`data/` 已被 Git 忽略，请勿上传密钥或个人清单。模型模式会将近期对话和当前任务清单发送给 DeepSeek。

每轮最多调用一次模型，20 秒超时，不自动重试。模型只通过 `plan_tasks` 提交操作，服务端用 Zod 严格校验，再调用与任务 API 共用的 `TaskStore`；结果直接根据持久化结果生成。为兼容指定工具调用，显式使用 `reasoning_effort: none`，依据 [DeepSeek 官方协议](https://api-docs.deepseek.com/api/create-chat-completion/)。

## 手动验收

依次在聊天框输入 README 的六句话，右侧清单应同步变化：

| 输入             | 真实任务状态             |
| ---------------- | ------------------------ |
| 帮我记一下买牛奶 | 买牛奶：待办             |
| 再记一条取快递   | 两条待办                 |
| 我有哪些任务？   | 列出两条及状态           |
| 牛奶买好了       | 买牛奶已完成，取快递待办 |
| 取快递这条删掉吧 | 取快递被删除             |
| 再给我看看清单   | 仅有已完成的买牛奶       |

刷新浏览器，再查清单；停止并重启服务，再查清单，结果都应保留。聊天历史仅保存在当前页面，刷新会清空；任务位于 `data/tasks.json`。不要同时启动多个进程写同一份文件。

其他本地演示句式：

- `帮我记一下洗衣服` → `衣服洗好了`
- `添加买面包、跑步`（最多 10 条）
- `查看未完成任务`、`查看已完成任务`
- `恢复买牛奶`、`把买牛奶改名为买面包`
- 查看清单后 `完成第1条`；存在同名项时使用回复中的完整 ID，例如 `删除 <ID>`。

重复的同名待办不会再次创建；已完成事项可再次安排。同名、多匹配、目标不存在或指代不清会追问。`不要删除取快递`、`牛奶还没买好` 不应修改清单。批量新增部分保存失败会明确列出已成功项及失败项，停止剩余项。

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

测试使用临时目录，不改用户清单，不请求真实 DeepSeek，也不产生模型费用。部分受限 Windows 环境禁止测试 runner 创建子进程，可用 `node --test --test-isolation=none server/*.test.ts` 运行同一套测试。

## 实现位置与限制

| 文件                    | 职责                                                 |
| ----------------------- | ---------------------------------------------------- |
| `server/agent.ts`       | 模型规划、参数校验、歧义与并发快照检查、真实操作回复 |
| `server/local-agent.ts` | 无密钥演示解析，未知表达先澄清                       |
| `server/index.ts`       | 注入同一个持久化 store 给聊天和任务 API              |
| `server/task-store.ts`  | 沿用模板同步 JSON 原子替换存储                       |
| `src/TaskPanel.tsx`     | 清单、筛选、计数、刷新和错误状态                     |
| `server/*.test.ts`      | 执行边界、HTTP 验收、重启持久化及原模板 API 回归     |

当前是单用户、单进程、本机应用；没有用户隔离、截止日期、优先级、子任务或定时提醒。每轮只执行一种操作，新增可以多条，批量删除/完成需逐条指定。模型语义理解仍可能出错，模糊请求应优先澄清。对话只传最近 30 条给模型，长期指代请重述；不提供跨请求事务或断网后的 exactly-once 保证，网络错误后先查看清单再重试。

真实 DeepSeek 语义验收需要使用自己的密钥运行；离线自动测试不能替代真实模型测试。提交前请完成这一步，并按仓库要求亲自填写 `SUBMIT.md`（保留模板原样）。
