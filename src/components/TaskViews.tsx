import React, { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Download, FileCode2, Play, Search, XCircle } from "lucide-react";
import type { PageId, TaskDetailPayload, TaskSummary } from "../types";
import { DiffViewer } from "./DiffViewer";

export function TaskExplorerView({
  onSelectTask,
}: {
  onSelectTask: (taskId: number, page: PageId) => void;
}) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const res = await fetch("/api/tasks");
        const json = await res.json();
        setTasks(json.tasks ?? []);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (repoFilter !== "all" && t.repo_key !== repoFilter) return false;
      if (q && !`${t.title} ${t.task_code} ${t.category} ${t.target_module}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [tasks, repoFilter, search]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Generated Tasks Explorer</h1>
          <p className="mt-1 text-sm text-slate-400">
            Browse generated Harbor 0.25.x tasks, inspect diversity scores, patches, and validation rewards.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0F172A] border border-slate-800">
            {(["all", "click", "zod", "jsoncpp"] as const).map((k) => (
              <button
                key={k}
                onClick={() => setRepoFilter(k)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  repoFilter === k ? "bg-blue-600 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {k === "all" ? "All Repos" : k.toUpperCase()}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tasks..."
              className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-700 bg-[#0F172A] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#0F172A] overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 text-slate-400">
            <tr>
              <th className="py-3 px-4 font-medium">Task</th>
              <th className="py-3 px-4 font-medium">Repository</th>
              <th className="py-3 px-4 font-medium">Category</th>
              <th className="py-3 px-4 font-medium text-right">Diversity</th>
              <th className="py-3 px-4 font-medium text-right">Nop</th>
              <th className="py-3 px-4 font-medium text-right">Oracle</th>
              <th className="py-3 px-4 font-medium text-right">Mutation</th>
              <th className="py-3 px-4 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {loading ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-400">Loading tasks...</td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-400">
                  No tasks match the current filter. Generate tasks in Task Generation Studio.
                </td>
              </tr>
            ) : (
              filtered.map((t) => (
                <tr key={t.id} className="hover:bg-slate-800/40">
                  <td className="py-3 px-4">
                    <button
                      onClick={() => onSelectTask(t.id, "task-detail")}
                      className="text-left font-medium text-slate-100 hover:text-blue-400 transition-colors"
                    >
                      {t.title}
                    </button>
                    <div className="text-slate-500 font-mono mt-0.5">
                      {t.task_code} · {t.target_module}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-slate-300">
                    {t.repo_name} · {t.language}
                  </td>
                  <td className="py-3 px-4 text-slate-400">{t.category}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">{t.diversity_score}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    <span className={t.nop_passed === 1 ? "text-emerald-400" : "text-slate-400"}>
                      {t.nop_reward === null || t.nop_reward === undefined ? "—" : t.nop_reward.toFixed(1)}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    <span className={t.oracle_passed === 1 ? "text-emerald-400" : "text-slate-400"}>
                      {t.oracle_reward === null || t.oracle_reward === undefined ? "—" : t.oracle_reward.toFixed(1)}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                    {t.mutation_score === null || t.mutation_score === undefined ? "—" : `${t.mutation_score}%`}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        onClick={() => onSelectTask(t.id, "solutions")}
                        className="text-blue-400 hover:text-blue-300 font-medium"
                      >
                        Patch
                      </button>
                      <span className="text-slate-700">/</span>
                      <button
                        onClick={() => onSelectTask(t.id, "tests")}
                        className="text-violet-400 hover:text-violet-300 font-medium"
                      >
                        Tests
                      </button>
                      <span className="text-slate-700">/</span>
                      <a
                        href={`/api/tasks/${t.id}/download`}
                        className="text-slate-300 hover:text-white inline-flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" />
                        ZIP
                      </a>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function useTaskSelector(selectedTaskId: number | null, onSelectTaskId: (id: number) => void) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [detail, setDetail] = useState<TaskDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const loadTasks = async () => {
    const res = await fetch("/api/tasks");
    const json = await res.json();
    const list = (json.tasks ?? []) as TaskSummary[];
    setTasks(list);
    if (!selectedTaskId && list.length > 0) {
      onSelectTaskId(list[0].id);
    }
  };

  const loadDetail = async (id: number) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/tasks/${id}`);
      if (res.ok) {
        setDetail(await res.json());
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTasks();
  }, []);

  useEffect(() => {
    if (selectedTaskId) {
      loadDetail(selectedTaskId);
    } else {
      setLoading(false);
    }
  }, [selectedTaskId]);

  return { tasks, detail, loading, reloadDetail: () => selectedTaskId && loadDetail(selectedTaskId) };
}

export function TaskDetailView({
  selectedTaskId,
  onSelectTaskId,
  onNavigate,
}: {
  selectedTaskId: number | null;
  onSelectTaskId: (id: number) => void;
  onNavigate: (page: PageId) => void;
}) {
  const { tasks, detail, loading } = useTaskSelector(selectedTaskId, onSelectTaskId);
  const [tab, setTab] = useState<"instruction" | "toml" | "dockerfile" | "cases">("instruction");

  const t = detail?.task;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Task Detail View</h1>
          <p className="mt-1 text-sm text-slate-400">
            Inspect full Harbor 0.25.x specification, metadata, and container environment definition.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {tasks.length > 0 && (
            <select
              value={selectedTaskId ?? ""}
              onChange={(e) => onSelectTaskId(Number(e.target.value))}
              className="rounded-lg border border-slate-700 bg-[#0F172A] px-3 py-2 text-xs font-medium text-slate-100 max-w-xs"
            >
              {tasks.map((item) => (
                <option key={item.id} value={item.id}>
                  [{item.repo_key}] {item.task_code} — {item.title}
                </option>
              ))}
            </select>
          )}
          {t && (
            <a
              href={`/api/tasks/${t.id}/download`}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Download Harbor ZIP
            </a>
          )}
        </div>
      </div>

      {loading ? (
        <div className="h-64 rounded-lg border border-slate-800 bg-[#0F172A] animate-pulse" />
      ) : !t ? (
        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-8 text-center text-sm text-slate-400">
          No generated tasks available yet.
        </div>
      ) : (
        <div className="space-y-5">
          <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-xs text-slate-400 font-mono">
                {t.repo_name} · {t.task_code} · commit {t.commit_sha.slice(0, 12)} · {t.license}
              </div>
              <h2 className="text-lg font-semibold text-slate-100 mt-1">{t.title}</h2>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={() => onNavigate("solutions")}
                className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200"
              >
                Reference Patch
              </button>
              <button
                onClick={() => onNavigate("tests")}
                className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200"
              >
                Feature Tests
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0F172A] border border-slate-800 w-fit">
            {(
              [
                ["instruction", "instruction.md"],
                ["toml", "task.toml"],
                ["dockerfile", "environment/Dockerfile"],
                ["cases", "fail_to_pass / pass_to_pass"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  tab === k ? "bg-blue-600 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#050811] p-5 overflow-x-auto">
            {tab === "instruction" && (
              <pre className="whitespace-pre-wrap text-xs text-slate-200 font-sans leading-relaxed">{t.instruction_md}</pre>
            )}
            {tab === "toml" && (
              <pre className="whitespace-pre text-xs font-mono text-blue-200 leading-relaxed">{t.task_toml}</pre>
            )}
            {tab === "dockerfile" && (
              <pre className="whitespace-pre text-xs font-mono text-violet-200 leading-relaxed">{t.dockerfile_content}</pre>
            )}
            {tab === "cases" && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 font-mono text-xs">
                <div>
                  <div className="text-slate-300 font-semibold mb-2">tests/fail_to_pass.json</div>
                  <pre className="text-rose-300 whitespace-pre-wrap">{t.fail_to_pass_json}</pre>
                </div>
                <div>
                  <div className="text-slate-300 font-semibold mb-2">tests/pass_to_pass.json</div>
                  <pre className="text-emerald-300 whitespace-pre-wrap">{t.pass_to_pass_json}</pre>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function SolutionViewerView({
  selectedTaskId,
  onSelectTaskId,
}: {
  selectedTaskId: number | null;
  onSelectTaskId: (id: number) => void;
}) {
  const { tasks, detail, loading } = useTaskSelector(selectedTaskId, onSelectTaskId);
  const t = detail?.task;
  const modifiedFiles = t ? (JSON.parse(t.modified_files_json || "[]") as string[]) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Reference Solution Viewer</h1>
          <p className="mt-1 text-sm text-slate-400">
            Inspect verified unified git patches against the exact base commit.
          </p>
        </div>

        {tasks.length > 0 && (
          <select
            value={selectedTaskId ?? ""}
            onChange={(e) => onSelectTaskId(Number(e.target.value))}
            className="rounded-lg border border-slate-700 bg-[#0F172A] px-3 py-2 text-xs font-medium text-slate-100 max-w-xs"
          >
            {tasks.map((item) => (
              <option key={item.id} value={item.id}>
                [{item.repo_key}] {item.task_code} — {item.title}
              </option>
            ))}
          </select>
        )}
      </div>

      {loading ? (
        <div className="h-64 rounded-lg border border-slate-800 bg-[#0F172A] animate-pulse" />
      ) : !t ? (
        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-8 text-center text-sm text-slate-400">
          No reference patches generated yet.
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="space-y-1">
              <div className="font-semibold text-slate-100 flex items-center gap-2">
                <FileCode2 className="w-4 h-4 text-blue-400" />
                solution/solution.patch
              </div>
              <div className="text-slate-400 font-mono">
                Modified files: {modifiedFiles.join(", ") || "—"}
              </div>
            </div>
            <div className={`flex items-center gap-1.5 font-medium ${t.applies_cleanly ? "text-emerald-400" : "text-rose-400"}`}>
              {t.applies_cleanly ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
              {t.applies_cleanly ? "git apply --check passed" : `Apply error: ${t.apply_error || "failed"}`}
            </div>
          </div>

          <DiffViewer patch={t.patch_content} />
        </div>
      )}
    </div>
  );
}

export function TestManagementView({
  selectedTaskId,
  onSelectTaskId,
}: {
  selectedTaskId: number | null;
  onSelectTaskId: (id: number) => void;
}) {
  const { tasks, detail, loading, reloadDetail } = useTaskSelector(selectedTaskId, onSelectTaskId);
  const [runningMode, setRunningMode] = useState<string | null>(null);
  const [runMessage, setRunMessage] = useState<string | null>(null);
  const t = detail?.task;

  const triggerRun = async (mode: "nop" | "oracle") => {
    if (!t) return;
    setRunningMode(mode);
    setRunMessage(null);
    try {
      const res = await fetch(`/api/tasks/${t.id}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Run failed");
      const r = json.results[0];
      setRunMessage(`${mode.toUpperCase()} completed: ${r.classification} (reward=${r.reward === null ? "null" : r.reward})`);
      await reloadDetail();
    } catch (err) {
      setRunMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningMode(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Test Management</h1>
          <p className="mt-1 text-sm text-slate-400">
            Review generated feature tests, regression selections, test runner scripts, and run isolated checks.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {tasks.length > 0 && (
            <select
              value={selectedTaskId ?? ""}
              onChange={(e) => onSelectTaskId(Number(e.target.value))}
              className="rounded-lg border border-slate-700 bg-[#0F172A] px-3 py-2 text-xs font-medium text-slate-100 max-w-xs"
            >
              {tasks.map((item) => (
                <option key={item.id} value={item.id}>
                  [{item.repo_key}] {item.task_code} — {item.title}
                </option>
              ))}
            </select>
          )}
          {t && (
            <>
              <button
                onClick={() => triggerRun("nop")}
                disabled={runningMode !== null}
                className="px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
              >
                {runningMode === "nop" ? "Running Nop..." : "Run Baseline (Nop)"}
              </button>
              <button
                onClick={() => triggerRun("oracle")}
                disabled={runningMode !== null}
                className="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                {runningMode === "oracle" ? "Running Oracle..." : "Run Oracle"}
              </button>
            </>
          )}
        </div>
      </div>

      {runMessage && (
        <div className="rounded-lg border border-slate-700 bg-[#0F172A] px-4 py-3 text-xs font-mono text-blue-300">
          {runMessage}
        </div>
      )}

      {loading ? (
        <div className="h-64 rounded-lg border border-slate-800 bg-[#0F172A] animate-pulse" />
      ) : !t ? (
        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-8 text-center text-sm text-slate-400">
          No tests generated yet.
        </div>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-3 gap-4">
            <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-4">
              <div className="text-xs text-slate-400">Positive Cases</div>
              <div className="mt-1 text-xl font-mono tabular-nums font-semibold text-emerald-400">{t.positive_count}</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-4">
              <div className="text-xs text-slate-400">Negative Cases</div>
              <div className="mt-1 text-xl font-mono tabular-nums font-semibold text-amber-400">{t.negative_count}</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-4">
              <div className="text-xs text-slate-400">Edge Cases</div>
              <div className="mt-1 text-xl font-mono tabular-nums font-semibold text-violet-400">{t.edge_count}</div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#050811] p-4">
            <div className="text-xs font-mono text-slate-400 mb-2">tests/{t.test_filename}</div>
            <pre className="overflow-x-auto text-xs font-mono text-slate-200 leading-relaxed">{t.test_content}</pre>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#050811] p-4">
            <div className="text-xs font-mono text-slate-400 mb-2">tests/test_runner.sh</div>
            <pre className="overflow-x-auto text-xs font-mono text-blue-200 leading-relaxed">{t.test_runner_sh}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
