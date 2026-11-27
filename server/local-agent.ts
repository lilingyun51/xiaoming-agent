import type { ChatMessage } from "../shared/chat.ts";
import type { TaskStore } from "./task-store.ts";
import type { Plan } from "./agent.ts";

const help =
  "我可以添加、查看、完成、恢复、改名和删除任务。例如：帮我记一下买牛奶。本地演示模式只支持常见句式，更灵活的表达请配置 DeepSeek。";
const clean = (text: string) =>
  text
    .trim()
    .replace(/[。！!？?，,]+$/g, "")
    .replace(/^(请|帮我|麻烦你|把)+/, "")
    .trim();

// 无密钥时的可复现演示；无法确定意图就澄清，不用模糊规则猜着写入。
export async function localPlan(
  messages: ChatMessage[],
  tasks: ReturnType<TaskStore["list"]>,
): Promise<Plan> {
  const text = clean(messages.at(-1)?.content || "");
  const clarify = (question: string): Plan => ({ action: "clarify", question });
  if (/定时|到期|截止|优先级|子任务|每天|后天|明天|今天|点提醒/.test(text)) {
    return clarify(
      "目前支持普通待办，暂不支持日期、定时通知、优先级和子任务。请直接提供任务标题或普通清单操作。",
    );
  }
  if (
    /怎么|如何|不要|别删|别完成|还没|没做|没买|未做|不删除|不完成/.test(text) &&
    !/^(看看|查看|列出|我有哪些)/.test(text)
  )
    return clarify("未修改任务。" + help);
  if (/全部.*(完成|删)|清空|都删|都完成|然后|再把|并且/.test(text)) {
    return clarify("请每次指定一条要修改的任务；可以一次新增多条，用顿号分隔。");
  }
  const create = text.match(
    /^(?:再记一条|记一下|记一条|记下|添加(?:待办|任务)?|新增(?:待办|任务)?|提醒我)\s*[:：]?\s*(.*)$/,
  );
  if (create) {
    const titles = create[1]
      .split(/[、，,\n]/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (!titles.length || titles.length > 10 || titles.some((value) => value.length > 200))
      return clarify("请提供 1 至 10 条任务，每条标题 1 至 200 个字符。");
    if (
      titles.some((value) => /(完成了|删掉|删除|改名为|恢复为待办)/.test(value)) ||
      (titles.length > 1 && titles.some((value) => /^(完成|恢复|重新打开|标记完成)/.test(value)))
    )
      return clarify("这句话包含多个操作，请分开告诉我。");
    return { action: "create", titles };
  }
  if (/清单|有哪些任务|哪些待办|我的待办|列出.*任务|查看.*任务|看看.*任务/.test(text)) {
    const filter = /未完成|没完成|待办/.test(text)
      ? "pending"
      : /已完成|完成的/.test(text)
        ? "done"
        : "all";
    return { action: "list", filter };
  }
  const rename = text.match(/^(.+?)(?:改名为|改名成|改成)\s*(.+)$/);
  if (rename) return resolve("rename", rename[1], rename[2]);
  const reopen =
    text.match(/^(?:恢复|重新打开)\s*(.+?)(?:为待办)?$/) ||
    text.match(/^(.+?)(?:恢复为待办|重新打开)$/);
  if (reopen) return resolve("reopen", reopen[1]);
  const remove =
    text.match(/^(?:删除|删掉)\s*(.+)$/) ||
    text.match(/^(.+?)(?:这条|这项|这个任务)?(?:删除|删掉)(?:吧|了)?$/);
  if (remove) return resolve("delete", remove[1]);
  const complete =
    text.match(/^(?:标记完成|完成)\s*(.+)$/) ||
    text.match(
      /^(.+?)(?:这条|这项|这个任务)?(?:已经)?(?:买好了|洗好了|取好了|做完了|完成了|做好了|弄好了|已完成|完成)$/,
    );
  if (complete) return resolve("complete", complete[1]);
  return clarify(help);

  function resolve(
    action: "complete" | "delete" | "reopen" | "rename",
    raw: string,
    newTitle?: string,
  ): Plan {
    const query = clean(raw)
      .replace(/(?:这条|这项|这个任务|已经)$/g, "")
      .trim();
    if (!query || /^(它|那个|这个|刚才那个|所有|全部)$/.test(query))
      return clarify("请告诉我任务的完整标题或 ID，也可以先说：查看清单。");
    const ordinal = query.match(/^第([1-9]\d*)条$/);
    let candidates;
    if (ordinal) {
      const lastList = [...messages]
        .reverse()
        .find(
          (message) => message.role === "assistant" && message.content.startsWith("你的任务清单："),
        );
      const ids = (lastList?.content || "").split("\n").flatMap((line) => {
        const match = line.match(/^\d+\..*（ID: ([^)）]+)）$/);
        return match ? [match[1]] : [];
      });
      candidates = tasks.filter((task) => task.id === ids[Number(ordinal[1]) - 1]);
      if (!candidates.length) return clarify("请先查看清单，再按其中的序号或 ID 指定任务。");
    } else {
      const exact = tasks.filter((task) => task.id === query || task.title === query);
      candidates = exact.length ? exact : tasks.filter((task) => task.title.includes(query));
    }
    if (!candidates.length)
      return clarify("找不到“" + query + "”。请先查看清单，再指定完整标题或 ID。");
    if (candidates.length > 1)
      return clarify(
        "找到多条任务，请指定完整标题或 ID：\n" +
          candidates.map((task) => task.title + "（ID: " + task.id + "）").join("\n"),
      );
    if (action === "rename") {
      if (!newTitle?.trim() || newTitle.trim().length > 200)
        return clarify("新标题需要 1 至 200 个字符。");
      return { action, target: candidates[0].id, title: newTitle.trim() };
    }
    return { action, target: candidates[0].id };
  }
}
