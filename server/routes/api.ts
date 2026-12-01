import { Router } from "express";
import fs from "node:fs";
import path from "node:path";
import { getRepoAdapter } from "../adapters/index.ts";
import { getProviderStatus, setPreferredProvider, type AIProviderName } from "../ai/provider.ts";
import { appendLog, getDb } from "../db.ts";
import {
  APPROVED_REPOS,
  REPORTS_DIR,
  WORKSPACE_ROOT,
  assertApprovedRepoKey,
  resolveConfinedPath,
  type RepoKey,
} from "../security.ts";
import { checkHarborEnvironment, executeTaskValidation } from "../services/harbor.ts";
import { runMutationTesting } from "../services/mutation.ts";
import {
  getActivePipelineRuns,
  getPipelineRun,
  pipelineEvents,
  runAutonomousPipeline,
  syncAndAnalyzeRepository,
} from "../services/pipeline.ts";
import { exportTaskPackageZip, generateAllReports } from "../services/reporting.ts";

export const apiRouter = Router();

apiRouter.get("/health", async (_req, res) => {
  const harbor = await checkHarborEnvironment();
  const ai = getProviderStatus();
  res.json({ ok: true, harbor, ai });
});

apiRouter.get("/dashboard", async (_req, res) => {
  const db = getDb();
  const repos = db.prepare("SELECT * FROM repositories ORDER BY id ASC").all();
  const tasks = db
    .prepare(
      `SELECT t.*, r.key as repo_key, r.name as repo_name, r.language, bc.commit_sha
       FROM generated_tasks t
       JOIN repositories r ON r.id = t.repository_id
       JOIN base_commits bc ON bc.id = t.base_commit_id
       ORDER BY t.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const validations = db
    .prepare(
      `SELECT vr.*, hr.classification, hr.runner_mode, hr.duration_ms, t.task_code, r.key as repo_key
       FROM validation_results vr
       JOIN harbor_runs hr ON hr.id = vr.harbor_run_id
       JOIN generated_tasks t ON t.id = vr.task_id
       JOIN repositories r ON r.id = t.repository_id
       ORDER BY vr.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const mutations = db
    .prepare(
      `SELECT mr.*, t.task_code, r.key as repo_key
       FROM mutation_results mr
       JOIN generated_tasks t ON t.id = mr.task_id
       JOIN repositories r ON r.id = t.repository_id
       ORDER BY mr.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const modelUsage = db.prepare("SELECT * FROM model_usage ORDER BY id DESC LIMIT 100").all() as Array<
    Record<string, unknown>
  >;

  const nopRuns = validations.filter((v) => v.mode === "nop");
  const oracleRuns = validations.filter((v) => v.mode === "oracle");

  const avgDiversity =
    tasks.length > 0
      ? Number((tasks.reduce((a, t) => a + Number(t.diversity_score || 0), 0) / tasks.length).toFixed(1))
      : 0;
  const avgMutation =
    mutations.length > 0
      ? Number((mutations.reduce((a, m) => a + Number(m.mutation_score || 0), 0) / mutations.length).toFixed(1))
      : 0;

  const baselineSuccessRate =
    nopRuns.length > 0
      ? Number(((nopRuns.filter((r) => r.passed_expectation === 1).length / nopRuns.length) * 100).toFixed(1))
      : 0;
  const oracleSuccessRate =
    oracleRuns.length > 0
      ? Number(((oracleRuns.filter((r) => r.passed_expectation === 1).length / oracleRuns.length) * 100).toFixed(1))
      : 0;

  res.json({
    metrics: {
      totalRepositories: repos.length,
      clonedRepositories: repos.filter((r) => (r as { clone_status: string }).clone_status === "ready").length,
      totalGeneratedTasks: tasks.length,
      validatedTasks: tasks.filter((t) => t.status === "validated").length,
      failedTasks: tasks.filter((t) => t.status === "failed").length,
      avgDiversityScore: avgDiversity,
      avgMutationScore: avgMutation,
      baselineSuccessRate,
      oracleSuccessRate,
    },
    repositories: repos,
    recentTasks: tasks.slice(0, 12),
    recentValidations: validations.slice(0, 15),
    recentMutations: mutations.slice(0, 10),
    modelUsageSummary: {
      calls: modelUsage.length,
      inputTokens: modelUsage.reduce((a, m) => a + Number(m.input_tokens || 0), 0),
      outputTokens: modelUsage.reduce((a, m) => a + Number(m.output_tokens || 0), 0),
    },
  });
});

// Projects
apiRouter.get("/projects", (_req, res) => {
  const db = getDb();
  const projects = db
    .prepare(
      `SELECT p.*, u.name as owner_name, u.email as owner_email,
              (SELECT COUNT(*) FROM generated_tasks gt WHERE gt.project_id = p.id) as task_count
       FROM projects p
       JOIN users u ON u.id = p.user_id
       ORDER BY p.id DESC`
    )
    .all();
  res.json({ projects });
});

apiRouter.post("/projects", (req, res) => {
  const { name, description } = req.body as { name?: string; description?: string };
  if (!name || !name.trim()) {
    res.status(400).json({ error: "Project name is required." });
    return;
  }
  const db = getDb();
  const user = db.prepare("SELECT id FROM users ORDER BY id ASC LIMIT 1").get() as { id: number };
  const result = db
    .prepare("INSERT INTO projects (user_id, name, description) VALUES (?, ?, ?)")
    .run(user.id, name.trim(), (description ?? "").trim());
  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(Number(result.lastInsertRowid));
  res.status(201).json({ project });
});

// Repositories
apiRouter.get("/repositories", (_req, res) => {
  const db = getDb();
  const repos = db.prepare("SELECT * FROM repositories ORDER BY id ASC").all() as Array<Record<string, unknown>>;
  const commits = db.prepare("SELECT * FROM base_commits ORDER BY id DESC").all() as Array<Record<string, unknown>>;
  const analyses = db
    .prepare("SELECT id, repository_id, base_commit_id, language, total_files, module_count, public_api_count, test_file_count, total_test_cases, created_at FROM repository_analyses ORDER BY id DESC")
    .all() as Array<Record<string, unknown>>;

  res.json({
    repositories: repos.map((r) => ({
      ...r,
      commits: commits.filter((c) => c.repository_id === r.id),
      latestAnalysis: analyses.find((a) => a.repository_id === r.id) ?? null,
    })),
    approvedSpecs: APPROVED_REPOS,
  });
});

apiRouter.post("/repositories/:key/sync", async (req, res) => {
  try {
    const repoKey = assertApprovedRepoKey(req.params.key);
    const { ref } = (req.body ?? {}) as { ref?: string };
    const result = await syncAndAnalyzeRepository({ repoKeyRaw: repoKey, targetRef: ref });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

apiRouter.post("/repositories/:key/verify-tests", async (req, res) => {
  try {
    const repoKey = assertApprovedRepoKey(req.params.key);
    const db = getDb();
    const repo = db.prepare("SELECT * FROM repositories WHERE key = ?").get(repoKey) as {
      id: number;
      local_path: string | null;
    };
    if (!repo?.local_path || !fs.existsSync(repo.local_path)) {
      res.status(400).json({ error: `Repository ${repoKey} is not cloned yet. Sync repository first.` });
      return;
    }
    const adapter = getRepoAdapter(repoKey);
    const env = await adapter.checkEnvironment(repo.local_path);
    const tests = await adapter.verifyExistingTests(repo.local_path);
    appendLog({
      runKey: `verify_${repoKey}_${Date.now()}`,
      repositoryId: repo.id,
      stage: "verify_existing_tests",
      level: tests.passed ? "success" : "error",
      message: tests.summary,
    });
    res.json({ env, tests });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Repository Analyses
apiRouter.get("/analyses", (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT ra.*, r.key as repo_key, r.name as repo_name, bc.commit_sha, bc.ref_name
       FROM repository_analyses ra
       JOIN repositories r ON r.id = ra.repository_id
       JOIN base_commits bc ON bc.id = ra.base_commit_id
       ORDER BY ra.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  res.json({
    analyses: rows.map((row) => ({
      ...row,
      knowledge_report: JSON.parse(String(row.knowledge_report_json || "{}")),
    })),
  });
});

// Pipeline Runs
apiRouter.get("/pipeline/runs", (_req, res) => {
  res.json({ runs: getActivePipelineRuns() });
});

apiRouter.get("/pipeline/runs/:runKey", (req, res) => {
  const run = getPipelineRun(req.params.runKey);
  if (!run) {
    res.status(404).json({ error: "Run not found" });
    return;
  }
  res.json({ run });
});

apiRouter.post("/pipeline/start", async (req, res) => {
  try {
    const { repoKey, projectId, targetRef, runMutation } = (req.body ?? {}) as {
      repoKey?: string;
      projectId?: number;
      targetRef?: string;
      runMutation?: boolean;
    };
    const key = assertApprovedRepoKey(String(repoKey ?? ""));
    const started = await runAutonomousPipeline({
      repoKeyRaw: key,
      projectId,
      targetRef,
      runMutation: Boolean(runMutation),
    });
    res.status(202).json(started);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

apiRouter.get("/pipeline/stream/:runKey", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  const runKey = req.params.runKey;
  const existing = getPipelineRun(runKey);
  if (existing) {
    for (const evt of existing.stages) {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    }
  }

  const listener = (evt: unknown) => {
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  };
  pipelineEvents.on(runKey, listener);
  req.on("close", () => {
    pipelineEvents.off(runKey, listener);
  });
});

// Tasks Explorer & Detail
apiRouter.get("/tasks", (req, res) => {
  const db = getDb();
  const repoFilter = req.query.repo ? String(req.query.repo) : null;
  let query = `
    SELECT t.*, r.key as repo_key, r.name as repo_name, r.language, r.test_framework, bc.commit_sha, bc.ref_name,
           rs.applies_cleanly, rs.modified_files_json,
           tc.test_filename, tc.positive_count, tc.negative_count, tc.edge_count,
           tp.package_dir, tp.harbor_version,
           (SELECT vr.reward FROM validation_results vr WHERE vr.task_id = t.id AND vr.mode = 'nop' ORDER BY vr.id DESC LIMIT 1) as nop_reward,
           (SELECT vr.passed_expectation FROM validation_results vr WHERE vr.task_id = t.id AND vr.mode = 'nop' ORDER BY vr.id DESC LIMIT 1) as nop_passed,
           (SELECT vr.reward FROM validation_results vr WHERE vr.task_id = t.id AND vr.mode = 'oracle' ORDER BY vr.id DESC LIMIT 1) as oracle_reward,
           (SELECT vr.passed_expectation FROM validation_results vr WHERE vr.task_id = t.id AND vr.mode = 'oracle' ORDER BY vr.id DESC LIMIT 1) as oracle_passed,
           (SELECT mr.mutation_score FROM mutation_results mr WHERE mr.task_id = t.id ORDER BY mr.id DESC LIMIT 1) as mutation_score
    FROM generated_tasks t
    JOIN repositories r ON r.id = t.repository_id
    JOIN base_commits bc ON bc.id = t.base_commit_id
    LEFT JOIN reference_solutions rs ON rs.task_id = t.id
    LEFT JOIN test_cases tc ON tc.task_id = t.id
    LEFT JOIN task_packages tp ON tp.task_id = t.id
  `;
  const params: string[] = [];
  if (repoFilter && ["click", "zod", "jsoncpp"].includes(repoFilter)) {
    query += " WHERE r.key = ?";
    params.push(repoFilter);
  }
  query += " ORDER BY t.id DESC";
  const tasks = db.prepare(query).all(...params);
  res.json({ tasks });
});

apiRouter.get("/tasks/:id", (req, res) => {
  const db = getDb();
  const taskId = Number(req.params.id);
  const task = db
    .prepare(
      `SELECT t.*, r.key as repo_key, r.name as repo_name, r.language, r.test_framework, r.github_url, r.license,
              bc.commit_sha, bc.ref_name,
              rs.patch_content, rs.modified_files_json, rs.applies_cleanly, rs.apply_error,
              tc.test_filename, tc.test_content, tc.test_runner_sh, tc.fail_to_pass_json, tc.pass_to_pass_json,
              tc.positive_count, tc.negative_count, tc.edge_count,
              tp.package_dir, tp.harbor_version, tp.dockerfile_content, tp.manifest_json
       FROM generated_tasks t
       JOIN repositories r ON r.id = t.repository_id
       JOIN base_commits bc ON bc.id = t.base_commit_id
       LEFT JOIN reference_solutions rs ON rs.task_id = t.id
       LEFT JOIN test_cases tc ON tc.task_id = t.id
       LEFT JOIN task_packages tp ON tp.task_id = t.id
       WHERE t.id = ?`
    )
    .get(taskId) as Record<string, unknown> | undefined;

  if (!task) {
    res.status(404).json({ error: "Task not found" });
    return;
  }

  const harborRuns = db
    .prepare("SELECT * FROM harbor_runs WHERE task_id = ? ORDER BY id DESC")
    .all(taskId);
  const validations = db
    .prepare("SELECT * FROM validation_results WHERE task_id = ? ORDER BY id DESC")
    .all(taskId);
  const mutations = db
    .prepare("SELECT * FROM mutation_results WHERE task_id = ? ORDER BY id DESC")
    .all(taskId);

  res.json({ task, harborRuns, validations, mutations });
});

apiRouter.get("/tasks/:id/download", async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const { filename, buffer } = await exportTaskPackageZip(taskId);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Harbor Validation Center
apiRouter.get("/validations", async (_req, res) => {
  const db = getDb();
  const harborEnv = await checkHarborEnvironment();
  const runs = db
    .prepare(
      `SELECT hr.*, vr.feature_tests_passed, vr.feature_tests_failed, vr.regression_tests_passed, vr.regression_tests_failed, vr.passed_expectation, vr.summary,
              t.task_code, t.title, r.key as repo_key
       FROM harbor_runs hr
       LEFT JOIN validation_results vr ON vr.harbor_run_id = hr.id
       JOIN generated_tasks t ON t.id = hr.task_id
       JOIN repositories r ON r.id = t.repository_id
       ORDER BY hr.id DESC LIMIT 100`
    )
    .all();
  res.json({ harborEnv, runs });
});

apiRouter.post("/tasks/:id/validate", async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const { mode, preferHarborCli } = (req.body ?? {}) as {
      mode?: "nop" | "oracle" | "both";
      preferHarborCli?: boolean;
    };
    const results = [];
    if (mode === "nop" || mode === "both" || !mode) {
      results.push(await executeTaskValidation({ taskId, mode: "nop", preferHarborCli: Boolean(preferHarborCli) }));
    }
    if (mode === "oracle" || mode === "both" || !mode) {
      results.push(await executeTaskValidation({ taskId, mode: "oracle", preferHarborCli: Boolean(preferHarborCli) }));
    }
    generateAllReports();
    res.json({ results });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Mutation Testing Center
apiRouter.get("/mutations", (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT mr.*, t.task_code, t.title, r.key as repo_key, r.language
       FROM mutation_results mr
       JOIN generated_tasks t ON t.id = mr.task_id
       JOIN repositories r ON r.id = t.repository_id
       ORDER BY mr.id DESC LIMIT 100`
    )
    .all() as Array<Record<string, unknown>>;
  res.json({
    mutations: rows.map((m) => ({
      ...m,
      mutants: JSON.parse(String(m.mutants_json || "[]")),
      weak_tests: JSON.parse(String(m.weak_tests_json || "[]")),
    })),
  });
});

apiRouter.post("/tasks/:id/mutate", async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const result = await runMutationTesting(taskId);
    generateAllReports();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Execution Logs
apiRouter.get("/logs", (req, res) => {
  const db = getDb();
  const level = req.query.level ? String(req.query.level) : null;
  const stage = req.query.stage ? String(req.query.stage) : null;
  let sql = `
    SELECT l.*, r.key as repo_key
    FROM execution_logs l
    LEFT JOIN repositories r ON r.id = l.repository_id
    WHERE 1=1
  `;
  const params: string[] = [];
  if (level && level !== "all") {
    sql += " AND l.level = ?";
    params.push(level);
  }
  if (stage && stage !== "all") {
    sql += " AND l.stage LIKE ?";
    params.push(`%${stage}%`);
  }
  sql += " ORDER BY l.id DESC LIMIT 250";
  const logs = db.prepare(sql).all(...params);
  res.json({ logs });
});

// Diversity Candidates
apiRouter.get("/candidates", (_req, res) => {
  const db = getDb();
  const candidates = db
    .prepare(
      `SELECT fc.*, r.key as repo_key
       FROM feature_candidates fc
       JOIN repositories r ON r.id = fc.repository_id
       ORDER BY fc.id DESC LIMIT 150`
    )
    .all();
  res.json({ candidates });
});

// Reports & Architecture Doc
apiRouter.get("/reports", (_req, res) => {
  const bundle = generateAllReports();
  const archPath = path.join(WORKSPACE_ROOT, "docs", "ARCHITECTURE.md");
  const architectureDoc = fs.existsSync(archPath) ? fs.readFileSync(archPath, "utf8") : "";
  res.json({ reports: bundle, architectureDoc });
});

apiRouter.get("/reports/:name/download", (req, res) => {
  const allowed = [
    "project_summary",
    "repository_analysis",
    "task_diversity_report",
    "validation_report",
    "mutation_report",
    "execution_metrics",
  ];
  const name = req.params.name.replace(/\.json$/, "");
  if (!allowed.includes(name)) {
    res.status(404).json({ error: "Report not found." });
    return;
  }
  generateAllReports();
  const filePath = resolveConfinedPath(REPORTS_DIR, `${name}.json`);
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", `attachment; filename="${name}.json"`);
  res.send(fs.readFileSync(filePath, "utf8"));
});

// Settings & AI Usage
apiRouter.get("/settings", async (_req, res) => {
  const db = getDb();
  const harbor = await checkHarborEnvironment();
  const ai = getProviderStatus();
  const usage = db.prepare("SELECT * FROM model_usage ORDER BY id DESC LIMIT 50").all();
  res.json({ ai, harbor, usage });
});

apiRouter.post("/settings/provider", (req, res) => {
  const { provider } = (req.body ?? {}) as { provider?: AIProviderName };
  if (provider !== "gemini" && provider !== "openai" && provider !== "anthropic") {
    res.status(400).json({ error: "Invalid provider. Must be gemini, openai, or anthropic." });
    return;
  }
  setPreferredProvider(provider);
  res.json({ ai: getProviderStatus() });
});
