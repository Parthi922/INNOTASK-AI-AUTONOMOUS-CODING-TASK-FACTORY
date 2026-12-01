import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FlaskConical,
  Play,
  RefreshCw,
  ShieldCheck,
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
import type { TaskSummary } from "../types";

export function HarborValidationView({ onRefreshDashboard }: { onRefreshDashboard: () => void }) {
  const [harborEnv, setHarborEnv] = useState<{
    harborCliAvailable: boolean;
    harborVersion: string | null;
    dockerAvailable: boolean;
    dockerVersion: string | null;
    harborCompatibleVersion: boolean;
  } | null>(null);
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const load = async () => {
    const [valRes, tRes] = await Promise.all([fetch("/api/validations"), fetch("/api/tasks")]);
    const valJson = await valRes.json();
    const tJson = await tRes.json();
    setHarborEnv(valJson.harborEnv ?? null);
    setRuns(valJson.runs ?? []);
    const list = (tJson.tasks ?? []) as TaskSummary[];
    setTasks(list);
    if (!selectedTaskId && list.length > 0) setSelectedTaskId(list[0].id);
  };

  useEffect(() => {
    load();
  }, []);

  const runValidation = async (mode: "nop" | "oracle" | "both", preferHarborCli = false) => {
    if (!selectedTaskId) return;
    setBusy(true);
    try {
      await fetch(`/api/tasks/${selectedTaskId}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, preferHarborCli }),
      });
      await load();
      onRefreshDashboard();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Harbor Validation Center</h1>
        <p className="mt-1 text-sm text-slate-400">
          Baseline (nop, reward=0.0) and Oracle (oracle, reward=1.0) verification with Harbor 0.25.x diagnostics.
        </p>
      </div>

      {/* Infrastructure diagnostics */}
      <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div>
          <div className="text-slate-400">Harbor CLI (0.25.x)</div>
          <div className={`mt-1 font-medium flex items-center gap-1.5 ${harborEnv?.harborCliAvailable ? "text-emerald-400" : "text-amber-400"}`}>
            {harborEnv?.harborCliAvailable ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            {harborEnv?.harborCliAvailable ? harborEnv.harborVersion : "Not installed in container"}
          </div>
        </div>
        <div>
          <div className="text-slate-400">Docker Daemon</div>
          <div className={`mt-1 font-medium flex items-center gap-1.5 ${harborEnv?.dockerAvailable ? "text-emerald-400" : "text-amber-400"}`}>
            {harborEnv?.dockerAvailable ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            {harborEnv?.dockerAvailable ? `Docker ${harborEnv.dockerVersion}` : "Docker daemon unavailable"}
          </div>
        </div>
        <div>
          <div className="text-slate-400">Active Sandbox Execution</div>
          <div className="mt-1 font-medium text-blue-300">
            {harborEnv?.harborCliAvailable && harborEnv?.dockerAvailable
              ? "Harbor CLI + Docker"
              : "Isolated Local Sandbox Runner (null reward on Harbor CLI)"}
          </div>
        </div>
      </div>

      {/* Run controls */}
      <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-4 flex flex-wrap items-center justify-between gap-3">
        <select
          value={selectedTaskId ?? ""}
          onChange={(e) => setSelectedTaskId(Number(e.target.value))}
          className="rounded-lg border border-slate-700 bg-[#080D1A] px-3 py-2 text-xs text-slate-100 max-w-md"
        >
          {tasks.length === 0 ? (
            <option value="">No tasks available</option>
          ) : (
            tasks.map((t) => (
              <option key={t.id} value={t.id}>
                [{t.repo_key}] {t.task_code} — {t.title}
              </option>
            ))
          )}
        </select>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => runValidation("both", false)}
            disabled={busy || !selectedTaskId}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            {busy ? "Running..." : "Run Nop + Oracle Sandbox"}
          </button>
          <button
            onClick={() => runValidation("oracle", true)}
            disabled={busy || !selectedTaskId}
            className="px-4 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
          >
            Probe Harbor CLI
          </button>
        </div>
      </div>

      {/* Run history */}
      <div className="rounded-lg border border-slate-800 bg-[#0F172A] overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 text-slate-400">
            <tr>
              <th className="py-3 px-4 font-medium">Task</th>
              <th className="py-3 px-4 font-medium">Agent</th>
              <th className="py-3 px-4 font-medium">Runner</th>
              <th className="py-3 px-4 font-medium">Classification</th>
              <th className="py-3 px-4 font-medium text-right">Reward</th>
              <th className="py-3 px-4 font-medium text-right">Duration</th>
              <th className="py-3 px-4 font-medium">Summary</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {runs.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-slate-400">
                  No validation runs recorded yet.
                </td>
              </tr>
            ) : (
              runs.map((r) => {
                const id = Number(r.id);
                const reward = r.reward === null || r.reward === undefined ? null : Number(r.reward);
                const ok = r.passed_expectation === 1;
                return (
                  <React.Fragment key={id}>
                    <tr
                      onClick={() => setExpandedId(expandedId === id ? null : id)}
                      className="hover:bg-slate-800/40 cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono text-slate-200">
                        {String(r.repo_key)}/{String(r.task_code)}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-300">{String(r.agent)}</td>
                      <td className="py-3 px-4 text-slate-400">{String(r.runner_mode)}</td>
                      <td className="py-3 px-4">
                        <span className={ok ? "text-emerald-400 font-medium" : reward === null ? "text-amber-400 font-medium" : "text-rose-400 font-medium"}>
                          {String(r.classification)}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-100">
                        {reward === null ? "null" : reward.toFixed(1)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                        {String(r.duration_ms)} ms
                      </td>
                      <td className="py-3 px-4 text-slate-300 truncate max-w-xs">{String(r.summary || "—")}</td>
                    </tr>
                    {expandedId === id && (
                      <tr className="bg-[#050811]">
                        <td colSpan={7} className="p-4 font-mono text-[11px] space-y-2">
                          <div className="text-slate-400">Command: {String(r.command)}</div>
                          {String(r.stdout_log || "") && (
                            <pre className="text-slate-200 whitespace-pre-wrap max-h-48 overflow-y-auto">{String(r.stdout_log)}</pre>
                          )}
                          {String(r.stderr_log || "") && (
                            <pre className="text-rose-300 whitespace-pre-wrap max-h-48 overflow-y-auto">{String(r.stderr_log)}</pre>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function MutationCenterView({ onRefreshDashboard }: { onRefreshDashboard: () => void }) {
  const [mutations, setMutations] = useState<Array<Record<string, unknown>>>([]);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const [mRes, tRes] = await Promise.all([fetch("/api/mutations"), fetch("/api/tasks")]);
    const mJson = await mRes.json();
    const tJson = await tRes.json();
    setMutations(mJson.mutations ?? []);
    const list = (tJson.tasks ?? []) as TaskSummary[];
    setTasks(list);
    if (!selectedTaskId && list.length > 0) setSelectedTaskId(list[0].id);
  };

  useEffect(() => {
    load();
  }, []);

  const triggerMutation = async () => {
    if (!selectedTaskId) return;
    setRunning(true);
    setError(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTaskId}/mutate`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Mutation test failed");
      await load();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Mutation Testing Center</h1>
        <p className="mt-1 text-sm text-slate-400">
          Introduce controlled faults into oracle implementations to measure feature test suite detection strength.
        </p>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-4 flex flex-wrap items-center justify-between gap-3">
        <select
          value={selectedTaskId ?? ""}
          onChange={(e) => setSelectedTaskId(Number(e.target.value))}
          className="rounded-lg border border-slate-700 bg-[#080D1A] px-3 py-2 text-xs text-slate-100 max-w-md"
        >
          {tasks.length === 0 ? (
            <option value="">No tasks available</option>
          ) : (
            tasks.map((t) => (
              <option key={t.id} value={t.id}>
                [{t.repo_key}] {t.task_code} — {t.title}
              </option>
            ))
          )}
        </select>

        <button
          onClick={triggerMutation}
          disabled={running || !selectedTaskId}
          className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <FlaskConical className="w-3.5 h-3.5" />
          {running ? "Mutating & Executing..." : "Run Mutation Suite"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-800 bg-rose-950/30 p-3 text-xs text-rose-300">{error}</div>
      )}

      {mutations.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-8 text-center text-sm text-slate-400">
          No mutation testing reports recorded yet.
        </div>
      ) : (
        <div className="space-y-4">
          {mutations.map((m) => {
            const mutants = (m.mutants ?? []) as Array<{
              id: string;
              file: string;
              line: number;
              operator: string;
              originalSnippet: string;
              mutatedSnippet: string;
              status: string;
              durationMs: number;
            }>;
            const weak = (m.weak_tests ?? []) as string[];
            return (
              <div key={String(m.id)} className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-100">
                      {String(m.repo_key)}/{String(m.task_code)} — {String(m.title)}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                      Killed {String(m.killed_mutants)}/{String(m.total_mutants)} mutants · Score: {String(m.mutation_score)}%
                    </div>
                  </div>
                  <span
                    className={`text-sm font-mono font-semibold tabular-nums ${
                      Number(m.mutation_score) >= 60 ? "text-emerald-400" : "text-amber-400"
                    }`}
                  >
                    {String(m.mutation_score)}%
                  </span>
                </div>

                {weak.length > 0 && (
                  <div className="rounded-lg border border-amber-800/60 bg-amber-950/20 p-3 text-xs text-amber-300 space-y-1">
                    {weak.map((w, i) => (
                      <div key={i}>{w}</div>
                    ))}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 text-slate-400">
                      <tr>
                        <th className="py-2 px-3 font-medium">Mutant</th>
                        <th className="py-2 px-3 font-medium">Location</th>
                        <th className="py-2 px-3 font-medium">Operator</th>
                        <th className="py-2 px-3 font-medium">Original → Mutated</th>
                        <th className="py-2 px-3 font-medium">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 font-mono">
                      {mutants.map((mt) => (
                        <tr key={mt.id}>
                          <td className="py-2 px-3 text-slate-200">{mt.id}</td>
                          <td className="py-2 px-3 text-slate-400">{mt.file}:{mt.line}</td>
                          <td className="py-2 px-3 text-slate-300">{mt.operator}</td>
                          <td className="py-2 px-3 text-[11px]">
                            <span className="text-rose-300">{mt.originalSnippet}</span>{" "}
                            <span className="text-slate-500">→</span>{" "}
                            <span className="text-amber-300">{mt.mutatedSnippet}</span>
                          </td>
                          <td className="py-2 px-3">
                            <span className={mt.status === "killed" ? "text-emerald-400" : "text-rose-400"}>
                              {mt.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ExecutionLogsView() {
  const [logs, setLogs] = useState<Array<Record<string, unknown>>>([]);
  const [level, setLevel] = useState("all");

  const load = async () => {
    const res = await fetch(`/api/logs?level=${encodeURIComponent(level)}`);
    const json = await res.json();
    setLogs(json.logs ?? []);
  };

  useEffect(() => {
    load();
  }, [level]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Execution Logs</h1>
          <p className="mt-1 text-sm text-slate-400">
            Auditable pipeline execution log entries across git acquisition, AST analysis, AI calls, and sandboxes.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0F172A] border border-slate-800">
            {(["all", "info", "success", "warn", "error"] as const).map((lv) => (
              <button
                key={lv}
                onClick={() => setLevel(lv)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  level === lv ? "bg-blue-600 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {lv}
              </button>
            ))}
          </div>
          <button
            onClick={load}
            className="p-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300"
            title="Refresh logs"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#050811] overflow-x-auto">
        <table className="w-full text-left text-xs font-mono">
          <thead className="border-b border-slate-800 text-slate-400">
            <tr>
              <th className="py-2.5 px-4 font-medium">Timestamp</th>
              <th className="py-2.5 px-4 font-medium">Repo</th>
              <th className="py-2.5 px-4 font-medium">Stage</th>
              <th className="py-2.5 px-4 font-medium">Level</th>
              <th className="py-2.5 px-4 font-medium">Message</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-slate-500">No execution logs yet.</td>
              </tr>
            ) : (
              logs.map((l) => (
                <tr key={String(l.id)} className="hover:bg-slate-900/50">
                  <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap tabular-nums">{String(l.created_at)}</td>
                  <td className="py-2.5 px-4 text-slate-400">{String(l.repo_key || "—")}</td>
                  <td className="py-2.5 px-4 text-blue-300">{String(l.stage)}</td>
                  <td className="py-2.5 px-4">
                    <span
                      className={
                        l.level === "error"
                          ? "text-rose-400"
                          : l.level === "warn"
                          ? "text-amber-400"
                          : l.level === "success"
                          ? "text-emerald-400"
                          : "text-slate-300"
                      }
                    >
                      {String(l.level)}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-slate-200">{String(l.message)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ReportsAnalyticsView() {
  const [reports, setReports] = useState<Record<string, unknown> | null>(null);
  const [architectureDoc, setArchitectureDoc] = useState("");
  const [activeReport, setActiveReport] = useState<string>("project_summary");

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/reports");
      const json = await res.json();
      setReports(json.reports ?? null);
      setArchitectureDoc(json.architectureDoc ?? "");
    })();
  }, []);

  const reportNames = [
    "project_summary",
    "repository_analysis",
    "task_diversity_report",
    "validation_report",
    "mutation_report",
    "execution_metrics",
  ];

  const divCandidates = ((reports?.task_diversity_report as { candidates?: Array<{ slug: string; diversity_score: number }> })?.candidates ?? []).slice(0, 10);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Analytics & Reports</h1>
          <p className="mt-1 text-sm text-slate-400">
            Download automated JSON reports and inspect technical architecture documentation.
          </p>
        </div>
        {activeReport !== "architecture" && (
          <a
            href={`/api/reports/${activeReport}/download`}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Download {activeReport}.json
          </a>
        )}
      </div>

      {divCandidates.length > 0 && (
        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-5">
          <h2 className="text-sm font-semibold text-slate-100 mb-3">Candidate Feature Diversity Scores</h2>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={divCandidates} margin={{ top: 8, right: 16, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis dataKey="slug" stroke="#94A3B8" fontSize={11} />
                <YAxis stroke="#94A3B8" fontSize={11} domain={[0, 100]} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0F172A",
                    borderColor: "#334155",
                    borderRadius: "8px",
                    fontSize: "12px",
                  }}
                />
                <Bar dataKey="diversity_score" name="Diversity Score" fill="#8B5CF6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#0F172A] border border-slate-800 w-fit">
        {reportNames.map((name) => (
          <button
            key={name}
            onClick={() => setActiveReport(name)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeReport === name ? "bg-blue-600 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {name}.json
          </button>
        ))}
        <button
          onClick={() => setActiveReport("architecture")}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
            activeReport === "architecture" ? "bg-blue-600 text-white" : "text-slate-400 hover:text-slate-200"
          }`}
        >
          ARCHITECTURE.md
        </button>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#050811] p-5 overflow-x-auto max-h-[32rem] overflow-y-auto">
        {activeReport === "architecture" ? (
          <pre className="whitespace-pre-wrap text-xs text-slate-200 font-sans leading-relaxed">{architectureDoc}</pre>
        ) : (
          <pre className="whitespace-pre text-xs font-mono text-slate-200">
            {reports ? JSON.stringify(reports[activeReport], null, 2) : "Loading reports..."}
          </pre>
        )}
      </div>
    </div>
  );
}

export function SettingsView() {
  const [settings, setSettings] = useState<{
    ai: {
      activeProvider: string;
      activeModel: string;
      providers: Record<string, { configured: boolean; defaultModel: string }>;
    };
    harbor: {
      harborCliAvailable: boolean;
      harborVersion: string | null;
      dockerAvailable: boolean;
      dockerVersion: string | null;
    };
    usage: Array<Record<string, unknown>>;
  } | null>(null);

  const load = async () => {
    const res = await fetch("/api/settings");
    setSettings(await res.json());
  };

  useEffect(() => {
    load();
  }, []);

  const switchProvider = async (provider: "gemini" | "openai" | "anthropic") => {
    await fetch("/api/settings/provider", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider }),
    });
    await load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100">Settings & Model Telemetry</h1>
        <p className="mt-1 text-sm text-slate-400">
          Server-side AI provider routing, runtime environment capabilities, and token usage ledger.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">AI Provider Routing</h2>
            <span className="text-xs font-mono text-blue-300">
              Active: {settings?.ai.activeProvider ?? "gemini"} ({settings?.ai.activeModel ?? "gemini-4-hydrogen"})
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Credentials are managed exclusively via server environment secrets (never exposed to browser clients).
          </p>
          <div className="space-y-2">
            {(["gemini", "openai", "anthropic"] as const).map((p) => {
              const info = settings?.ai.providers[p];
              const isActive = settings?.ai.activeProvider === p;
              return (
                <div key={p} className="flex items-center justify-between py-2 border-b border-slate-800/70 text-xs">
                  <div>
                    <div className="font-medium text-slate-100 uppercase">{p}</div>
                    <div className="text-slate-400 font-mono">{info?.defaultModel}</div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={info?.configured ? "text-emerald-400" : "text-slate-500"}>
                      {info?.configured ? "Configured" : "Env Unset"}
                    </span>
                    <button
                      onClick={() => switchProvider(p)}
                      disabled={!info?.configured || isActive}
                      className={`px-3 py-1 rounded-md text-xs font-medium ${
                        isActive
                          ? "bg-blue-600 text-white"
                          : "border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                      }`}
                    >
                      {isActive ? "Active" : "Select"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#0F172A] p-5 space-y-3 text-xs">
          <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Security & Sandbox Safeguards
          </h2>
          <ul className="space-y-2 text-slate-300">
            <li>· Repository URLs strictly restricted to Click, Zod, and JsonCpp allowlist</li>
            <li>· Path traversal confinement enforced on all clones, packages, and downloads</li>
            <li>· Subprocesses executed without shell interpolation with strict timeouts</li>
            <li>· Patches and generated tests execute only in ephemeral sandboxes</li>
            <li>
              · Harbor CLI: {settings?.harbor.harborCliAvailable ? settings.harbor.harborVersion : "Unavailable"} · Docker:{" "}
              {settings?.harbor.dockerAvailable ? settings.harbor.dockerVersion : "Unavailable"}
            </li>
          </ul>
        </div>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#0F172A] overflow-x-auto">
        <div className="px-5 py-3 border-b border-slate-800 text-sm font-semibold text-slate-100">
          Model Usage Log
        </div>
        <table className="w-full text-left text-xs font-mono">
          <thead className="border-b border-slate-800 text-slate-400">
            <tr>
              <th className="py-2.5 px-4 font-medium">Provider / Model</th>
              <th className="py-2.5 px-4 font-medium">Stage</th>
              <th className="py-2.5 px-4 font-medium">Version</th>
              <th className="py-2.5 px-4 font-medium text-right">Tokens In/Out</th>
              <th className="py-2.5 px-4 font-medium text-right">Latency</th>
              <th className="py-2.5 px-4 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {(settings?.usage ?? []).length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-500">No model calls recorded yet.</td>
              </tr>
            ) : (
              (settings?.usage ?? []).map((u) => (
                <tr key={String(u.id)}>
                  <td className="py-2.5 px-4 text-slate-200">{String(u.provider)} / {String(u.model)}</td>
                  <td className="py-2.5 px-4 text-blue-300">{String(u.stage)}</td>
                  <td className="py-2.5 px-4 text-slate-400">{String(u.prompt_version)}</td>
                  <td className="py-2.5 px-4 text-right tabular-nums text-slate-300">
                    {String(u.input_tokens)} / {String(u.output_tokens)}
                  </td>
                  <td className="py-2.5 px-4 text-right tabular-nums text-slate-400">{String(u.latency_ms)} ms</td>
                  <td className="py-2.5 px-4">
                    <span className={u.status === "success" ? "text-emerald-400" : "text-rose-400"}>
                      {String(u.status)}
                    </span>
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
