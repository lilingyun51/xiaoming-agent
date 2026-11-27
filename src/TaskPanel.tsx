import { useEffect, useState } from "react";

interface Task {
  id: string;
  title: string;
  done: boolean;
}

type Filter = "all" | "pending" | "done";
const filters: { value: Filter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "pending", label: "待办" },
  { value: "done", label: "已完成" },
];

function isTask(value: unknown): value is Task {
  if (!value || typeof value !== "object") return false;
  const task = value as Record<string, unknown>;
  return (
    typeof task.id === "string" && typeof task.title === "string" && typeof task.done === "boolean"
  );
}

export function TaskPanel({ version }: { version: number }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      try {
        const response = await fetch("/api/tasks", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("暂时无法读取清单，请重试。");
        const data: unknown = await response.json();
        if (!Array.isArray(data) || !data.every(isTask)) throw new Error("清单数据格式有误。");
        if (!controller.signal.aborted) setTasks(data);
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "暂时无法读取清单，请重试。");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [version, reload]);

  const doneCount = tasks.filter((task) => task.done).length;
  const visible = tasks.filter((task) => filter === "all" || task.done === (filter === "done"));

  return (
    <aside className="task-panel" aria-labelledby="tasks-heading">
      <div className="task-heading">
        <h2 id="tasks-heading">我的清单</h2>
        <button
          className="task-refresh"
          onClick={() => setReload((value) => value + 1)}
          disabled={loading}
        >
          {loading ? "刷新中…" : "刷新"}
        </button>
      </div>
      <p className="task-count" aria-live="polite">
        <strong>{tasks.length - doneCount}</strong> 项待办 · {doneCount} 项已完成
      </p>
      <div className="task-filters" role="group" aria-label="筛选任务">
        {filters.map((item) => (
          <button
            key={item.value}
            aria-pressed={filter === item.value}
            onClick={() => setFilter(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {error && (
        <p className="task-error" role="alert">
          {error} 清单可能不是最新的。
        </p>
      )}
      <div className="task-items" aria-busy={loading}>
        {visible.length > 0 ? (
          <ul>
            {visible.map((task) => (
              <li key={task.id} className={task.done ? "task-done" : "task-pending"}>
                <span className="task-indicator" aria-label={task.done ? "已完成" : "待办"}>
                  {task.done ? "✓" : "○"}
                </span>
                <span className="task-title">{task.title}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="task-empty">
            {loading
              ? "正在读取清单…"
              : error
                ? "请点击刷新重试。"
                : filter === "done"
                  ? "还没有已完成的任务。"
                  : filter === "pending"
                    ? "目前没有待办，歇一会儿吧。"
                    : "清单还是空的，和小明说说要做什么吧。"}
          </p>
        )}
      </div>
      <p className="task-hint">通过聊天管理任务，清单会自动更新。</p>
    </aside>
  );
}
