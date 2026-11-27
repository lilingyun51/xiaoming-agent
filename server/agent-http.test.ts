import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgent } from "./agent.ts";
import { createApp } from "./app.ts";
import { localPlan } from "./local-agent.ts";
import { createJsonTaskStore } from "./task-store.ts";

async function startAgent(t: TestContext, filename: string) {
  const tasks = createJsonTaskStore(filename);
  const app = createApp({ tasks, reply: createAgent(tasks, localPlan) });
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    if (server.listening) await server[Symbol.asyncDispose]();
  });
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const history: ChatMessage[] = [];
  return {
    tasks,
    async stop() {
      await server[Symbol.asyncDispose]();
    },
    async say(content: string) {
      history.push({ role: "user", content });
      const response = await fetch(base + "/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
      });
      assert.equal(response.status, 200);
      const data = (await response.json()) as { reply: string };
      assert.equal(typeof data.reply, "string");
      assert.ok(data.reply.length > 0);
      history.push({ role: "assistant", content: data.reply });
      return data.reply;
    },
    async list() {
      const response = await fetch(base + "/api/tasks");
      assert.equal(response.status, 200);
      return (await response.json()) as ReturnType<typeof tasks.list>;
    },
  };
}

test("官方六句验收通过聊天 HTTP 操作真实清单，重启服务后仍可查询", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-conversation-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "tasks.json");
  const first = await startAgent(t, filename);

  await first.say("帮我记一下买牛奶");
  assert.deepEqual(
    (await first.list()).map(({ title, done }) => ({ title, done })),
    [{ title: "买牛奶", done: false }],
  );
  await first.say("再记一条取快递");
  const listing = await first.say("我有哪些任务？");
  assert.ok(listing.includes("买牛奶"));
  assert.ok(listing.includes("取快递"));
  assert.match(listing, /待办/);
  assert.equal((await first.list()).length, 2);

  await first.say("牛奶买好了");
  assert.deepEqual(
    (await first.list()).map(({ title, done }) => ({ title, done })),
    [
      { title: "买牛奶", done: true },
      { title: "取快递", done: false },
    ],
  );
  await first.say("取快递这条删掉吧");
  const finalAnswer = await first.say("再给我看看清单");
  assert.ok(finalAnswer.includes("买牛奶"));
  assert.match(finalAnswer, /已完成/);
  assert.ok(!finalAnswer.includes("取快递"));
  const saved = await first.list();
  assert.equal(saved.length, 1);
  assert.deepEqual(createJsonTaskStore(filename).list(), saved);

  await first.stop();
  const restarted = await startAgent(t, filename);
  assert.deepEqual(await restarted.list(), saved);
  assert.match(await restarted.say("我有哪些任务？"), /买牛奶/);
  assert.deepEqual(await restarted.list(), saved);
});

test("本地模式遇到否定和指代不清时保持清单不变", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-safety-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agent = await startAgent(t, join(directory, "tasks.json"));
  await agent.say("帮我记一下买牛奶");
  await agent.say("再记一条取快递");
  const before = await agent.list();
  for (const content of ["牛奶还没买好", "不要删除取快递", "把那个完成", "帮我记一下"]) {
    await agent.say(content);
    assert.deepEqual(await agent.list(), before, content);
  }
});

test("任务标题中的 ID 文本和换行不会改变序号指向", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-ordinal-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agent = await startAgent(t, join(directory, "tasks.json"));
  const first = agent.tasks.create("买牛奶");
  const second = agent.tasks.create("取快递");
  agent.tasks.update(first.id, { title: `买牛奶（ID: ${second.id}）\n第二行备注` });

  await agent.say("查看清单");
  await agent.say("完成第1条");
  const saved = await agent.list();
  assert.equal(saved.find((task) => task.id === first.id)?.done, true);
  assert.equal(saved.find((task) => task.id === second.id)?.done, false);
});

test("本地待办筛选只返回未完成项，混合操作先澄清", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-filters-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agent = await startAgent(t, join(directory, "tasks.json"));
  await agent.say("帮我记一下洗衣服");
  await agent.say("衣服洗好了");
  await agent.say("再记一条跑步");
  const listing = await agent.say("看看我的待办");
  assert.ok(listing.includes("跑步"));
  assert.ok(!listing.includes("洗衣服"));
  const before = await agent.list();
  await agent.say("帮我记一下买牛奶，完成跑步");
  assert.deepEqual(await agent.list(), before);
});
