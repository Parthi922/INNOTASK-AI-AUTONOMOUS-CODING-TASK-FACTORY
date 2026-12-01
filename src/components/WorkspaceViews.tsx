import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FolderGit2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Terminal,
  XCircle,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DashboardData, PageId, RepoRecord } from "../types";

export function DashboardView({
  data,
  loading,
  onNavigate,
  onSelectTask,
}: {
  data: DashboardData | null;
  loading: boolean;
  onNavigate: (page: PageId) => void;
  onSelectTask: (taskId: number, page: PageId) => void;
}) {
  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 rounded-lg border border-slate-800 bg-[#0F172A] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const m = data?.metrics ?? {
    totalRepositories: 3,
    clonedRepositories: 0,
    totalGeneratedTasks: 0,
    validatedTasks: 0,
    failedTasks: 0,
    avgDiversityScore: 0,
    avgMutationScore: 0,
    baselineSuccessRate: 0,
    oracleSuccessRate: 0,
  };

  const repoBreakdown = (["click", "zod", "jsoncpp"] as const).map((key) => {
    const tasks = (data?.recentTasks ?? []).filter((t) => t.repo_key === key);
    return {
      repo: key.toUpperCase(),
      generated: tasks.length,
      validated: tasks.filter((t) => t.status === "validated").length,
      failed: tasks.filter((t) => t.status === "failed").length,
    };
  });

  const kpis = [
    { label: "Total Repositories", value: String(m.totalRepositories), sub: `${m.clonedRepositories} cloned locally` },
    { label: "Generated Tasks", value: String(m.totalGeneratedTasks), sub: "Across Click, Zod, JsonCpp" },
    { label: "Validated Tasks", value: String(m.validatedTasks), sub: "Passed nop + oracle checks" },
    { label: "Failed Tasks", value: String(m.failedTasks), sub: "Requires repair or review" },
    { label: "Avg Diversity Score", value: `${m.avgDiversityScore}`, sub: "Out of 100 TF-IDF scale" },
    { label: "Avg Mutation Score", value: `${m.avgMutationScore}%`, sub: "Mutants killed by tests" },
    { label: "Baseline (Nop) Rate", value: `${m.baselineSuccessRate}%`, sub: "Feature fail · Reg pass" },
    { label: "Oracle Success Rate", value: `${m.oracleSuccessRate}%`, sub: "Patch pass · Reg pass" },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Factory Overview</h1>
          <p className="mt-1 text-sm text-slate-400">
            Live database metrics from repository acquisition, task synthesis, Harbor validation, and mutation testing.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => onNavigate("repositories")}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            Manage Repositories
          </button>
          <button
            onClick={() => onNavigate("studio")}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
          >
            <Play className="w-3.5 h-3.5" />
            Launch Task Studio
          </button>
        </div>
      </div>

      {/* 8 Requested KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi) => (
          <div key={kpi.label} className="rounded-lg border border-slate-800 bg-[#0F172A] p-4">
            <div className="text-xs font-medium text-slate-400">{kpi.label}</div>
            <div className="mt-2 text-2xl font-semibold text-slate-100 tabular-nums font-mono">{kpi.value}</div>
            <div className="mt-1 text-xs text-slate-500">{kpi.sub}</div>
          </div>
        ))}
      </div>

      {/* Charts + Repository Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-lg border border-slate-800 bg-[#0F172A] p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">Task Generation & Validation by Repository</h2>
              <p className="text-xs text-slate-400 mt-0.5">Actual counts stored in generated_tasks table</p>
            </div>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              AI calls: {data?.modelUsageSummary.calls ?? 0}
            </span>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={repoBreakdown} margin={{ top: 8, right: 16, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis dataKey="repo" stroke="#94A3B8" fontSize={12} />
                <YAxis stroke="#94A3B8" fontSize={12} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0F172A",
                    borderColor: "#334155",
                    borderRadius: "8px",
                    fontSize: "12px",
                    color: "#F1F5F9",
                  }}
                />
                <Bar dataKey="generated" name="Generated" fill="#3B82F6" radius={[4, 4, 0, 0]} />
                <Bar dataKey="validated" name="Validated" fill="#8B5CF6" radius={[4, 4, 0, 0]} />
                <Bar dataKey="failed" name="Failed" fill="#EF4444" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 flex flex-col justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 mb-3">Approved Target Repositories</h2>
            <div className="divide-y divide-slate-800/80">
              {(data?.repositories ?? []).map((repo) => (
                <div key={repo.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-100 truncate">{repo.name}</div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {repo.language} · {repo.test_framework} · {repo.default_tag}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-xs font-medium flex items-center gap-1 ${
                        repo.clone_status === "ready" ? "text-emerald-400" : "text-slate-400"
                      }`}
                    >
                      {repo.clone_status === "ready" ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <FolderGit2 className="w-3.5 h-3.5" />
                      )}
                      {repo.clone_status === "ready" ? "Cloned" : "Not Cloned"}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <button
            onClick={() => onNavigate("analysis")}
            className="mt-4 w-full py-2 px-4 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors flex items-center justify-center gap-1.5"
          >
            Inspect Repository Intelligence
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Recent Generated Tasks */}
      <div className="rounded-lg border border-slate-800 bg-[#0F172A]">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">Recent Generated Tasks</h2>
          <button
            onClick={() => onNavigate("explorer")}
            className="text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors whitespace-nowrap shrink-0"
          >
            View All Tasks
          </button>
        </div>
        {(data?.recentTasks ?? []).length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm text-slate-300">No tasks generated yet.</p>
            <p className="text-xs text-slate-500 mt-1">
              Open the Task Generation Studio to clone a repository, analyze AST symbols, and synthesize 5 diverse Harbor tasks.
            </p>
            <button
              onClick={() => onNavigate("studio")}
              className="mt-4 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              Generate First 5 Tasks
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-3 px-4 font-medium">Task</th>
                  <th className="py-3 px-4 font-medium">Repository</th>
                  <th className="py-3 px-4 font-medium">Category</th>
                  <th className="py-3 px-4 font-medium text-right">Diversity</th>
                  <th className="py-3 px-4 font-medium text-right">Nop</th>
                  <th className="py-3 px-4 font-medium text-right">Oracle</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(data?.recentTasks ?? []).map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => onSelectTask(t.id, "task-detail")}
                    className="hover:bg-slate-800/40 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-100">{t.title}</div>
                      <div className="text-slate-500 font-mono mt-0.5">{t.task_code} · {t.target_module}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-300">
                      {t.repo_name} · {t.language}
                    </td>
                    <td className="py-3 px-4 text-slate-400">{t.category}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">{t.diversity_score}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                      {t.nop_reward === null || t.nop_reward === undefined ? "—" : t.nop_reward.toFixed(1)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                      {t.oracle_reward === null || t.oracle_reward === undefined ? "—" : t.oracle_reward.toFixed(1)}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          t.status === "validated"
                            ? "text-emerald-400"
                            : t.status === "failed"
                            ? "text-rose-400"
                            : "text-blue-400"
                        }`}
                      >
                        {t.status === "validated" ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : t.status === "failed" ? (
                          <XCircle className="w-3.5 h-3.5" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5" />
                        )}
                        {t.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function ProjectsView() {
  const [projects, setProjects] = useState<Array<Record<string, unknown>>>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/projects");
      const json = await res.json();
      setProjects(json.projects ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const createProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description }),
      });
      if (res.ok) {
        setName("");
        setDescription("");
        await load();
      }
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Project Manager</h1>
        <p className="mt-1 text-sm text-slate-400">
          Organize benchmark task generation campaigns across Click, Zod, and JsonCpp.
        </p>
      </div>

      <form onSubmit={createProject} className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1.5">Project Name</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Q4 Python & TS Benchmark"
            className="w-full rounded-lg border border-slate-700 bg-[#080D1A] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1.5">Description</label>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Scope and evaluation target"
            className="w-full rounded-lg border border-slate-700 bg-[#080D1A] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>
        <button
          type="submit"
          disabled={creating || !name.trim()}
          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          {creating ? "Creating..." : "Create Project"}
        </button>
      </form>

      <div className="rounded-lg border border-slate-800 bg-[#0F172A] overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 text-slate-400">
            <tr>
              <th className="py-3 px-4 font-medium">Project</th>
              <th className="py-3 px-4 font-medium">Owner</th>
              <th className="py-3 px-4 font-medium text-right">Generated Tasks</th>
              <th className="py-3 px-4 font-medium">Status</th>
              <th className="py-3 px-4 font-medium">Created</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {loading ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-slate-400">Loading projects...</td>
              </tr>
            ) : (
              projects.map((p) => (
                <tr key={String(p.id)} className="hover:bg-slate-800/40">
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-100">{String(p.name)}</div>
                    <div className="text-slate-400 mt-0.5">{String(p.description || "—")}</div>
                  </td>
                  <td className="py-3 px-4 text-slate-300">{String(p.owner_name)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-100">{String(p.task_count ?? 0)}</td>
                  <td className="py-3 px-4 text-emerald-400 font-medium">{String(p.status)}</td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-400">{String(p.created_at)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function RepositoriesView({
  onRefreshDashboard,
  onNavigate,
}: {
  onRefreshDashboard: () => void;
  onNavigate: (page: PageId) => void;
}) {
  const [repos, setRepos] = useState<RepoRecord[]>([]);
  const [refsByKey, setRefsByKey] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const load = async () => {
    const res = await fetch("/api/repositories");
    const json = await res.json();
    const list = (json.repositories ?? []) as RepoRecord[];
    setRepos(list);
    const nextRefs: Record<string, string> = {};
    for (const r of list) {
      nextRefs[r.key] = refsByKey[r.key] ?? r.default_tag;
    }
    setRefsByKey(nextRefs);
  };

  useEffect(() => {
    load();
  }, []);

  const syncRepo = async (key: string) => {
    setBusyKey(key);
    setMessage(null);
    try {
      const res = await fetch(`/api/repositories/${key}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref: refsByKey[key] }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Sync failed");
      setMessage({
        type: "ok",
        text: `${key.toUpperCase()} verified at ${json.acquisition.commitSha} — ${json.existingTests.summary}`,
      });
      await load();
      onRefreshDashboard();
    } catch (err) {
      setMessage({ type: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyKey(null);
    }
  };

  const verifyTests = async (key: string) => {
    setBusyKey(`test_${key}`);
    setMessage(null);
    try {
      const res = await fetch(`/api/repositories/${key}/verify-tests`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Verification failed");
      setMessage({
        type: json.tests.passed ? "ok" : "err",
        text: `${key.toUpperCase()} (${json.tests.runnerUsed}): ${json.tests.summary}`,
      });
    } catch (err) {
      setMessage({ type: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Repository Manager</h1>
          <p className="mt-1 text-sm text-slate-400">
            Strictly allowlisted target repositories: Click (Python), Zod (TypeScript), and JsonCpp (C++).
          </p>
        </div>
        <button
          onClick={() => onNavigate("analysis")}
          className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
        >
          View AST Knowledge Reports
        </button>
      </div>

      {message && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs flex items-center gap-2 ${
            message.type === "ok"
              ? "border-emerald-800/80 bg-emerald-950/30 text-emerald-300"
              : "border-rose-800/80 bg-rose-950/30 text-rose-300"
          }`}
        >
          {message.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
          <span>{message.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {repos.map((repo) => {
          const latestCommit = repo.commits?.[0];
          const isSyncing = busyKey === repo.key;
          const isTesting = busyKey === `test_${repo.key}`;

          return (
            <div key={repo.id} className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-100">{repo.name}</h2>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {repo.language} · {repo.test_framework} · {repo.license}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-medium ${
                      repo.clone_status === "ready" ? "text-emerald-400" : "text-slate-400"
                    }`}
                  >
                    {repo.clone_status === "ready" ? "Ready" : "Pending"}
                  </span>
                </div>

                <div className="text-xs font-mono text-slate-400 truncate">{repo.github_url}</div>

                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">Target Release / Commit</label>
                  <input
                    value={refsByKey[repo.key] ?? repo.default_tag}
                    onChange={(e) => setRefsByKey({ ...refsByKey, [repo.key]: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-[#080D1A] px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                {latestCommit && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-1 text-xs">
                    <div className="text-slate-400">
                      SHA: <span className="font-mono text-slate-200">{latestCommit.commit_sha.slice(0, 16)}...</span>
                    </div>
                    <div className="text-slate-400 truncate">
                      Msg: <span className="text-slate-300">{latestCommit.commit_message}</span>
                    </div>
                    <div className={latestCommit.baseline_tests_passed ? "text-emerald-400" : "text-rose-400"}>
                      {latestCommit.baseline_test_summary}
                    </div>
                  </div>
                )}

                {repo.latestAnalysis && (
                  <div className="pt-2 border-t border-slate-800/80 text-xs text-slate-400 tabular-nums">
                    {repo.latestAnalysis.module_count} modules · {repo.latestAnalysis.public_api_count} APIs ·{" "}
                    {repo.latestAnalysis.total_test_cases} tests
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  onClick={() => syncRepo(repo.key)}
                  disabled={busyKey !== null}
                  className="flex-1 py-2 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                  {isSyncing ? "Syncing..." : "Clone & Analyze"}
                </button>
                <button
                  onClick={() => verifyTests(repo.key)}
                  disabled={busyKey !== null || repo.clone_status !== "ready"}
                  className="py-2 px-3 rounded-lg border border-slate-700 hover:bg-slate-800 disabled:opacity-40 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
                >
                  {isTesting ? "Running..." : "Verify Tests"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AnalysisView() {
  const [analyses, setAnalyses] = useState<Array<Record<string, unknown>>>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const res = await fetch("/api/analyses");
        const json = await res.json();
        const list = (json.analyses ?? []) as Array<Record<string, unknown>>;
        setAnalyses(list);
        if (list.length > 0) setSelectedId(Number(list[0].id));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const current = analyses.find((a) => Number(a.id) === selectedId) ?? analyses[0];
  const report = (current?.knowledge_report ?? {}) as {
    public_apis?: Array<{ symbol: string; kind: string; module: string; signature: string }>;
    test_files?: Array<{ path: string; test_count: number; lines: number }>;
    source_modules?: Array<{ path: string; lines: number; exports: string[] }>;
  };

  const filteredApis = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = report.public_apis ?? [];
    if (!q) return list.slice(0, 80);
    return list.filter((a) => `${a.symbol} ${a.module} ${a.signature}`.toLowerCase().includes(q)).slice(0, 80);
  }, [report, search]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Repository Analysis</h1>
          <p className="mt-1 text-sm text-slate-400">
            Structured AST, TypeScript, and C++ symbol knowledge reports extracted from cloned repositories.
          </p>
        </div>
        {analyses.length > 0 && (
          <select
            value={selectedId ?? ""}
            onChange={(e) => setSelectedId(Number(e.target.value))}
            className="rounded-lg border border-slate-700 bg-[#0F172A] px-3 py-2 text-xs font-medium text-slate-100"
          >
            {analyses.map((a) => (
              <option key={String(a.id)} value={String(a.id)}>
                {String(a.repo_name)} ({String(a.ref_name)} · {String(a.commit_sha).slice(0, 10)})
              </option>
            ))}
          </select>
        )}
      </div>

      {loading ? (
        <div className="h-40 rounded-lg border border-slate-800 bg-[#0F172A] animate-pulse" />
      ) : !current ? (
        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-8 text-center text-sm text-slate-400">
          No repository analysis reports recorded yet. Clone & analyze a repository in Repository Manager first.
        </div>
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            {[
              { label: "Total Files", val: String(current.total_files) },
              { label: "Source Modules", val: String(current.module_count) },
              { label: "Public APIs", val: String(current.public_api_count) },
              { label: "Test Suites", val: String(current.test_file_count) },
              { label: "Existing Tests", val: String(current.total_test_cases) },
            ].map((s) => (
              <div key={s.label} className="rounded-lg border border-slate-800 bg-[#0F172A] p-4">
                <div className="text-xs text-slate-400">{s.label}</div>
                <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-slate-100">{s.val}</div>
              </div>
            ))}
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0F172A]">
            <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-100">Extracted Public API Symbols</h2>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter symbols or modules..."
                  className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-700 bg-[#080D1A] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-slate-400 sticky top-0 bg-[#0F172A]">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Symbol</th>
                    <th className="py-2.5 px-4 font-medium">Kind</th>
                    <th className="py-2.5 px-4 font-medium">Module</th>
                    <th className="py-2.5 px-4 font-medium">Signature</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredApis.map((api, idx) => (
                    <tr key={idx} className="hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-mono text-blue-300">{api.symbol}</td>
                      <td className="py-2.5 px-4 text-slate-400">{api.kind}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-300">{api.module}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-400 truncate max-w-md">{api.signature}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const WIZARD_STAGES = [
  "1. Repository Selection & Acquisition",
  "2. Base Commit & Environment Check",
  "3. Existing Test Verification",
  "4. AST / Structural Repository Analysis",
  "5. AI Feature Discovery",
  "6. Task Diversity Engine (5 Distinct Tasks)",
  "7. Instruction Specifications",
  "8. Reference Patches & Test Suites",
  "9. Harbor 0.25.x Packaging",
  "10. Baseline (Nop) & Oracle Validation",
];

export function GenerationStudioView({
  onSelectTask,
  onRefreshDashboard,
}: {
  onSelectTask: (taskId: number, page: PageId) => void;
  onRefreshDashboard: () => void;
}) {
  const [repoKey, setRepoKey] = useState<"click" | "zod" | "jsoncpp">("click");
  const [targetRef, setTargetRef] = useState("8.1.8");
  const [runMutation, setRunMutation] = useState(true);
  const [runKey, setRunKey] = useState<string | null>(null);
  const [events, setEvents] = useState<
    Array<{ stageNumber: number; stageName: string; status: string; message: string; timestamp: string }>
  >([]);
  const [createdTaskIds, setCreatedTaskIds] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const defaultTags = { click: "8.1.8", zod: "v3.24.2", jsoncpp: "1.9.6" };

  useEffect(() => {
    setTargetRef(defaultTags[repoKey]);
  }, [repoKey]);

  const startPipeline = async () => {
    setRunning(true);
    setError(null);
    setEvents([]);
    setCreatedTaskIds([]);
    try {
      const res = await fetch("/api/pipeline/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoKey, targetRef, runMutation }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to start pipeline");
      const rk = json.runKey as string;
      setRunKey(rk);

      const es = new EventSource(`/api/pipeline/stream/${rk}`);
      es.onmessage = (msg) => {
        const evt = JSON.parse(msg.data) as {
          stageNumber: number;
          stageName: string;
          status: string;
          message: string;
          timestamp: string;
          data?: { taskIds?: number[] };
        };
        setEvents((prev) => [...prev, evt]);
        if (evt.data?.taskIds) {
          setCreatedTaskIds(evt.data.taskIds);
        }
        if (evt.status === "failed" || (evt.stageNumber === 10 && evt.status === "completed")) {
          setRunning(false);
          if (evt.status === "failed") setError(evt.message);
          es.close();
          onRefreshDashboard();
        }
      };
      es.onerror = () => {
        es.close();
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setRunning(false);
    }
  };

  const currentStage = events.length > 0 ? events[events.length - 1].stageNumber : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Task Generation Studio</h1>
        <p className="mt-1 text-sm text-slate-400">
          Autonomous 10-stage pipeline generating 5 distinct, validated Harbor 0.25.x tasks from real upstream code.
        </p>
      </div>

      {/* Configuration Bar */}
      <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1.5">Target Repository</label>
          <select
            value={repoKey}
            disabled={running}
            onChange={(e) => setRepoKey(e.target.value as "click" | "zod" | "jsoncpp")}
            className="w-full rounded-lg border border-slate-700 bg-[#080D1A] px-3 py-2 text-sm text-slate-100"
          >
            <option value="click">Click (Python / pytest)</option>
            <option value="zod">Zod (TypeScript / Vitest)</option>
            <option value="jsoncpp">JsonCpp (C++ / CMake & ctest)</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1.5">Stable Release / Commit</label>
          <input
            value={targetRef}
            disabled={running}
            onChange={(e) => setTargetRef(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#080D1A] px-3 py-2 text-sm font-mono text-slate-100"
          />
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-300 py-2 cursor-pointer">
          <input
            type="checkbox"
            checked={runMutation}
            disabled={running}
            onChange={(e) => setRunMutation(e.target.checked)}
            className="rounded border-slate-600 bg-[#080D1A] text-blue-600"
          />
          Run Mutation Testing in Stage 10
        </label>

        <button
          onClick={startPipeline}
          disabled={running}
          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Play className="w-3.5 h-3.5" />
          {running ? "Pipeline Running..." : "Generate 5 Tasks"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-800/80 bg-rose-950/30 p-4 text-xs text-rose-300 flex items-start gap-2">
          <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Pipeline Halted</div>
            <div className="mt-1">{error}</div>
          </div>
        </div>
      )}

      {/* 10 Stage Tracker + Live Log Stream */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-5">
          <h2 className="text-sm font-semibold text-slate-100 mb-4">10-Stage Pipeline Progress</h2>
          <div className="space-y-2.5">
            {WIZARD_STAGES.map((label, i) => {
              const num = i + 1;
              const stageEvents = events.filter((e) => e.stageNumber === num);
              const last = stageEvents[stageEvents.length - 1];
              const isDone = last?.status === "completed";
              const isFail = last?.status === "failed";
              const isActive = running && currentStage === num && !isDone;
              return (
                <div key={num} className="flex items-center justify-between gap-2 text-xs py-1">
                  <span
                    className={
                      isDone
                        ? "text-emerald-300 font-medium"
                        : isFail
                        ? "text-rose-400 font-medium"
                        : isActive
                        ? "text-blue-300 font-medium"
                        : "text-slate-500"
                    }
                  >
                    {label}
                  </span>
                  <span className="font-mono text-[11px] shrink-0">
                    {isDone ? "Done" : isFail ? "Failed" : isActive ? "Active" : "Pending"}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-2 rounded-lg border border-slate-800 bg-[#0F172A] p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Terminal className="w-4 h-4 text-blue-400" />
              Live Pipeline Execution Stream
            </h2>
            {runKey && <span className="text-xs font-mono text-slate-400">{runKey}</span>}
          </div>
          <div className="flex-1 min-h-72 max-h-96 overflow-y-auto rounded-lg border border-slate-800 bg-[#050811] p-3 font-mono text-xs space-y-2">
            {events.length === 0 ? (
              <div className="text-slate-500">Select a repository above and click Generate 5 Tasks to begin.</div>
            ) : (
              events.map((evt, idx) => (
                <div key={idx} className="flex gap-2">
                  <span className="text-slate-600 shrink-0 tabular-nums">
                    [{new Date(evt.timestamp).toLocaleTimeString()}]
                  </span>
                  <span
                    className={
                      evt.status === "failed"
                        ? "text-rose-400"
                        : evt.status === "completed"
                        ? "text-emerald-400"
                        : "text-blue-300"
                    }
                  >
                    [S{evt.stageNumber}]
                  </span>
                  <span className="text-slate-200">{evt.message}</span>
                </div>
              ))
            )}
          </div>

          {createdTaskIds.length > 0 && (
            <div className="mt-4 pt-4 border-t border-slate-800 flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-400">Inspect Generated Tasks:</span>
              {createdTaskIds.map((id, idx) => (
                <button
                  key={id}
                  onClick={() => onSelectTask(id, "task-detail")}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-mono text-blue-300 transition-colors"
                >
                  Task #{idx + 1} (ID {id})
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
