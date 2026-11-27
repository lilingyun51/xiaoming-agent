import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgent, type Planner } from "./agent.ts";
import { createJsonTaskStore, type TaskStore } from "./task-store.ts";

const request: ChatMessage[] = [{ role: "user", content: "请处理这条任务" }];

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-executor-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return createJsonTaskStore(join(directory, "tasks.json"));
}

function planned(tasks: TaskStore, plan: unknown) {
  return createAgent(tasks, async () => plan);
}

test("无效的模型规划不会写入任务", async (t) => {
  const tasks = await setup(t);
  tasks.create("买牛奶");
  const before = tasks.list();
  const invalidPlans = [
    null,
    "不是 JSON 对象",
    { action: "unknown" },
    { action: "create", titles: [] },
    { action: "create", titles: ["  "] },
    { action: "create", titles: ["长".repeat(201)] },
    { action: "create", titles: Array.from({ length: 11 }, (_, i) => String(i)) },
    { action: "complete", target: "买牛奶", done: true },
    { action: "delete", target: "" },
    { action: "list", filter: "invalid" },
  ];
  for (const plan of invalidPlans) {
    const answer = await planned(tasks, plan)(request);
    assert.match(answer, /未修改/);
    assert.deepEqual(tasks.list(), before);
  }
});

test("目标不存在或同名时不猜测，使用唯一 ID 后可准确修改", async (t) => {
  const tasks = await setup(t);
  const first = tasks.create("买牛奶");
  const second = tasks.create("买牛奶");
  const before = tasks.list();

  assert.match(await planned(tasks, { action: "delete", target: "missing" })(request), /找不到/);
  const ambiguous = await planned(tasks, { action: "complete", target: "买牛奶" })(request);
  assert.ok(ambiguous.includes(first.id));
  assert.ok(ambiguous.includes(second.id));
  assert.deepEqual(tasks.list(), before);

  await planned(tasks, { action: "complete", target: second.id })(request);
  assert.deepEqual(
    tasks.list().map(({ id, done }) => ({ id, done })),
    [
      { id: first.id, done: false },
      { id: second.id, done: true },
    ],
  );
});

test("新增去除重复待办，已完成的同名事项可再次安排", async (t) => {
  const tasks = await setup(t);
  await planned(tasks, { action: "create", titles: ["买牛奶", " 买 牛奶 "] })(request);
  assert.equal(tasks.list().length, 1);
  assert.equal(tasks.list()[0].title, "买牛奶");
  tasks.update(tasks.list()[0].id, { done: true });
  await planned(tasks, { action: "create", titles: ["买牛奶"] })(request);
  assert.deepEqual(
    tasks.list().map(({ title, done }) => ({ title, done })),
    [
      { title: "买牛奶", done: true },
      { title: "买牛奶", done: false },
    ],
  );
});

test("完成可重复调用且不重复写入，重命名和恢复保持任务身份", async (t) => {
  const tasks = await setup(t);
  const task = tasks.create("买牛奶");
  let writes = 0;
  const observed: TaskStore = {
    ...tasks,
    update(id, changes) {
      writes++;
      return tasks.update(id, changes);
    },
  };
  const complete = planned(observed, { action: "complete", target: task.id });
  await complete(request);
  await complete(request);
  assert.equal(writes, 1);
  await planned(observed, { action: "rename", target: task.id, title: "买面包" })(request);
  await planned(observed, { action: "reopen", target: task.id })(request);
  assert.deepEqual(tasks.list(), [{ ...task, title: "买面包", done: false }]);
});

test("规划期间任务发生变化时拒绝使用旧快照修改", async (t) => {
  const tasks = await setup(t);
  const task = tasks.create("买牛奶");
  const planner: Planner = async (_messages, snapshot) => {
    assert.equal(snapshot[0].title, "买牛奶");
    tasks.update(task.id, { title: "买面包" });
    return { action: "complete", target: task.id };
  };
  const answer = await createAgent(tasks, planner)(request);
  assert.match(answer, /变化/);
  assert.deepEqual(tasks.list(), [{ ...task, title: "买面包", done: false }]);
});

test("规划期间新增的任务不被旧请求误删", async (t) => {
  const tasks = await setup(t);
  const planner: Planner = async () => {
    const added = tasks.create("取快递");
    return { action: "delete", target: added.id };
  };
  const answer = await createAgent(tasks, planner)(request);
  assert.match(answer, /变化/);
  assert.equal(tasks.list()[0].title, "取快递");
});

test("模型故障与保存失败不返回成功且不泄露错误详情", async (t) => {
  const tasks = await setup(t);
  const task = tasks.create("买牛奶");
  const privateDetail = "secret-api-key-and-internal-path";
  const failedPlanner: Planner = async () => {
    throw new Error(privateDetail);
  };
  const modelAnswer = await createAgent(tasks, failedPlanner)(request);
  assert.match(modelAnswer, /未修改/);
  assert.ok(!modelAnswer.includes(privateDetail));
  const failedStore: TaskStore = {
    ...tasks,
    update() {
      throw new Error(privateDetail);
    },
  };
  const saveAnswer = await planned(failedStore, { action: "complete", target: task.id })(request);
  assert.match(saveAnswer, /失败/);
  assert.ok(!saveAnswer.includes(privateDetail));
  assert.deepEqual(tasks.list(), [task]);
});

test("批量新增中途保存失败会保留已成功项并停止后续写入", async (t) => {
  const tasks = await setup(t);
  const failing: TaskStore = {
    ...tasks,
    create(title) {
      if (title === "取快递") throw new Error("disk unavailable");
      return tasks.create(title);
    },
  };
  const answer = await planned(failing, {
    action: "create",
    titles: ["买牛奶", "取快递", "跑步"],
  })(request);
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["买牛奶"],
  );
  assert.match(answer, /已添加.*买牛奶/);
  assert.match(answer, /失败.*取快递/);
  assert.doesNotMatch(answer, /已添加.*跑步/);
});

test("查询使用当前清单和状态筛选，历史新增消息不会由执行器重放", async (t) => {
  const tasks = await setup(t);
  const milk = tasks.create("买牛奶");
  tasks.create("取快递");
  tasks.update(milk.id, { done: true });
  const history: ChatMessage[] = [
    { role: "user", content: "帮我记一下买牛奶" },
    { role: "assistant", content: "已添加：买牛奶" },
    { role: "user", content: "看看没做完的任务" },
  ];
  const planner: Planner = async (messages, snapshot) => {
    assert.deepEqual(messages, history);
    assert.equal(snapshot.length, 2);
    return { action: "list", filter: "pending" };
  };
  const answer = await createAgent(tasks, planner)(history);
  assert.ok(answer.includes("取快递"));
  assert.ok(!answer.includes("买牛奶"));
  assert.equal(tasks.list().length, 2);
  const done = await planned(tasks, { action: "list", filter: "done" })(request);
  assert.ok(done.includes("买牛奶"));
  assert.ok(!done.includes("取快递"));
});

test("澄清和空清单查询不会创建任务", async (t) => {
  const tasks = await setup(t);
  const answer = await planned(tasks, { action: "clarify", question: "请说明是哪一条任务？" })(
    request,
  );
  assert.ok(answer.includes("哪一条"));
  assert.match(await planned(tasks, { action: "list", filter: "all" })(request), /空/);
  assert.deepEqual(tasks.list(), []);
});
