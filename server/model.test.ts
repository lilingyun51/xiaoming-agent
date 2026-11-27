import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import OpenAI from "openai";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgent, createModelPlanner } from "./agent.ts";
import { createJsonTaskStore } from "./task-store.ts";

function toolCall(args: string, name = "plan_tasks") {
  return { id: "call_1", type: "function", function: { name, arguments: args } };
}

function completion(calls: unknown[]) {
  return {
    id: "completion_test",
    object: "chat.completion",
    created: 1,
    model: "test-model",
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: { role: "assistant", content: null, tool_calls: calls },
      },
    ],
  };
}

function fakeModel(response: unknown, status = 200) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const client = new OpenAI({
    apiKey: "test-key-never-sent",
    baseURL: "https://api.deepseek.com",
    maxRetries: 0,
    fetch: async (input, init) => {
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return new Response(JSON.stringify(response), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  return { client, requests };
}

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-model-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return createJsonTaskStore(join(directory, "tasks.json"));
}

test("真实 OpenAI SDK 请求关闭 thinking 并携带工具约束、清单快照和最近历史", async (t) => {
  const tasks = await setup(t);
  const existing = tasks.create("取快递");
  const history: ChatMessage[] = [];
  for (let i = 0; i < 16; i++) {
    history.push({ role: "user", content: `以前的消息${i}` });
    history.push({ role: "assistant", content: "收到" });
  }
  history.push({ role: "user", content: "帮我记一下买牛奶" });
  const fake = fakeModel(
    completion([toolCall(JSON.stringify({ action: "create", titles: ["买牛奶"] }))]),
  );
  const answer = await createAgent(
    tasks,
    createModelPlanner(() => fake.client),
  )(history);

  assert.match(answer, /已添加.*买牛奶/);
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["取快递", "买牛奶"],
  );
  assert.equal(fake.requests.length, 1);
  const { url, body } = fake.requests[0];
  assert.equal(url, "https://api.deepseek.com/chat/completions");
  assert.equal(body.reasoning_effort, "none");
  assert.equal(body.parallel_tool_calls, false);
  assert.deepEqual(body.tool_choice, { type: "function", function: { name: "plan_tasks" } });
  const messages = body.messages as { role: string; content: string }[];
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "system");
  assert.ok(messages[1].content.includes(existing.id));
  assert.ok(messages[1].content.includes(existing.title));
  assert.deepEqual(messages.slice(2), history.slice(-30));
  const tools = body.tools as {
    type: string;
    function: { name: string; parameters: { additionalProperties: boolean } };
  }[];
  assert.equal(tools.length, 1);
  assert.equal(tools[0].function.name, "plan_tasks");
  assert.equal(tools[0].function.parameters.additionalProperties, false);
});

test("错误工具名、多工具、损坏 JSON 或空模型响应不会写入", async (t) => {
  const tasks = await setup(t);
  const existing = tasks.create("买牛奶");
  const valid = toolCall(JSON.stringify({ action: "delete", target: existing.id }));
  const responses = [
    completion([toolCall(valid.function.arguments, "delete_everything")]),
    completion([valid, { ...valid, id: "call_2" }]),
    completion([toolCall("{broken json")]),
    completion([toolCall(JSON.stringify({ action: "create", titles: [" "] }))]),
    completion([]),
    { choices: [] },
    { choices: [{ message: { content: "已经删除" } }] },
  ];
  for (const response of responses) {
    const { client, requests } = fakeModel(response);
    const answer = await createAgent(
      tasks,
      createModelPlanner(() => client),
    )([{ role: "user", content: "牛奶买好了" }]);
    assert.match(answer, /未修改/);
    assert.deepEqual(tasks.list(), [existing]);
    assert.equal(requests.length, 1);
  }
});

test("DeepSeek 错误响应经过 SDK 转换后不泄露密钥或误报执行成功", async (t) => {
  const tasks = await setup(t);
  const existing = tasks.create("买牛奶");
  const { client, requests } = fakeModel(
    {
      error: { message: "private-key-and-server-detail", type: "authentication_error" },
    },
    401,
  );
  const answer = await createAgent(
    tasks,
    createModelPlanner(() => client),
  )([{ role: "user", content: "牛奶买好了" }]);
  assert.match(answer, /未修改/);
  assert.ok(!answer.includes("private-key-and-server-detail"));
  assert.deepEqual(tasks.list(), [existing]);
  assert.equal(requests.length, 1);
});
