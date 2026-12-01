import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { getDb } from "../db.ts";
import { GENERATED_TASKS_DIR, REPORTS_DIR, resolveConfinedPath } from "../security.ts";

export interface GeneratedReportsBundle {
  project_summary: Record<string, unknown>;
  repository_analysis: Record<string, unknown>;
  task_diversity_report: Record<string, unknown>;
  validation_report: Record<string, unknown>;
  mutation_report: Record<string, unknown>;
  execution_metrics: Record<string, unknown>;
}

export function generateAllReports(): GeneratedReportsBundle {
  const db = getDb();
  fs.mkdirSync(REPORTS_DIR, { recursive: true });

  const projects = db.prepare("SELECT * FROM projects ORDER BY id ASC").all();
  const repositories = db.prepare("SELECT * FROM repositories ORDER BY id ASC").all();
  const baseCommits = db.prepare("SELECT * FROM base_commits ORDER BY id DESC").all();
  const analyses = db
    .prepare(
      `SELECT ra.*, r.key as repo_key, bc.commit_sha
       FROM repository_analyses ra
       JOIN repositories r ON r.id = ra.repository_id
       JOIN base_commits bc ON bc.id = ra.base_commit_id
       ORDER BY ra.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const candidates = db
    .prepare(
      `SELECT fc.*, r.key as repo_key
       FROM feature_candidates fc
       JOIN repositories r ON r.id = fc.repository_id
       ORDER BY fc.id DESC`
    )
    .all();

  const tasks = db
    .prepare(
      `SELECT t.id, t.task_code, t.title, t.category, t.target_module, t.diversity_score, t.status, t.created_at,
              r.key as repo_key, bc.commit_sha
       FROM generated_tasks t
       JOIN repositories r ON r.id = t.repository_id
       JOIN base_commits bc ON bc.id = t.base_commit_id
       ORDER BY t.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const validations = db
    .prepare(
      `SELECT vr.*, hr.agent, hr.runner_mode, hr.classification, hr.duration_ms, hr.harbor_cli_available, hr.docker_available,
              t.task_code, t.title, r.key as repo_key
       FROM validation_results vr
       JOIN harbor_runs hr ON hr.id = vr.harbor_run_id
       JOIN generated_tasks t ON t.id = vr.task_id
       JOIN repositories r ON r.id = t.repository_id
       ORDER BY vr.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const mutations = db
    .prepare(
      `SELECT mr.*, t.task_code, t.title, r.key as repo_key
       FROM mutation_results mr
       JOIN generated_tasks t ON t.id = mr.task_id
       JOIN repositories r ON r.id = t.repository_id
       ORDER BY mr.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const modelUsage = db.prepare("SELECT * FROM model_usage ORDER BY id DESC").all() as Array<Record<string, unknown>>;

  const nopRuns = validations.filter((v) => v.mode === "nop");
  const oracleRuns = validations.filter((v) => v.mode === "oracle");

  const project_summary = {
    generated_at: new Date().toISOString(),
    projects,
    repositories,
    base_commits_count: baseCommits.length,
    total_generated_tasks: tasks.length,
    validated_tasks: tasks.filter((t) => t.status === "validated").length,
    failed_tasks: tasks.filter((t) => t.status === "failed").length,
    tasks_by_repository: {
      click: tasks.filter((t) => t.repo_key === "click").length,
      zod: tasks.filter((t) => t.repo_key === "zod").length,
      jsoncpp: tasks.filter((t) => t.repo_key === "jsoncpp").length,
    },
  };

  const repository_analysis = {
    generated_at: new Date().toISOString(),
    analyses: analyses.map((a) => ({
      id: a.id,
      repo_key: a.repo_key,
      commit_sha: a.commit_sha,
      language: a.language,
      total_files: a.total_files,
      module_count: a.module_count,
      public_api_count: a.public_api_count,
      test_file_count: a.test_file_count,
      total_test_cases: a.total_test_cases,
      created_at: a.created_at,
    })),
  };

  const task_diversity_report = {
    generated_at: new Date().toISOString(),
    average_task_diversity_score:
      tasks.length > 0
        ? Number((tasks.reduce((acc, t) => acc + Number(t.diversity_score || 0), 0) / tasks.length).toFixed(2))
        : 0,
    total_candidates_evaluated: candidates.length,
    candidates,
  };

  const validation_report = {
    generated_at: new Date().toISOString(),
    baseline_total: nopRuns.length,
    baseline_passed_expectation: nopRuns.filter((r) => r.passed_expectation === 1).length,
    oracle_total: oracleRuns.length,
    oracle_passed_expectation: oracleRuns.filter((r) => r.passed_expectation === 1).length,
    runs: validations,
  };

  const mutation_report = {
    generated_at: new Date().toISOString(),
    average_mutation_score:
      mutations.length > 0
        ? Number((mutations.reduce((acc, m) => acc + Number(m.mutation_score || 0), 0) / mutations.length).toFixed(2))
        : 0,
    runs: mutations.map((m) => ({
      ...m,
      mutants: JSON.parse(String(m.mutants_json || "[]")),
      weak_tests: JSON.parse(String(m.weak_tests_json || "[]")),
    })),
  };

  const execution_metrics = {
    generated_at: new Date().toISOString(),
    ai_calls_total: modelUsage.length,
    ai_calls_success: modelUsage.filter((m) => m.status === "success").length,
    total_input_tokens: modelUsage.reduce((acc, m) => acc + Number(m.input_tokens || 0), 0),
    total_output_tokens: modelUsage.reduce((acc, m) => acc + Number(m.output_tokens || 0), 0),
    avg_ai_latency_ms:
      modelUsage.length > 0
        ? Math.round(modelUsage.reduce((acc, m) => acc + Number(m.latency_ms || 0), 0) / modelUsage.length)
        : 0,
    model_usage: modelUsage.slice(0, 100),
  };

  const bundle: GeneratedReportsBundle = {
    project_summary,
    repository_analysis,
    task_diversity_report,
    validation_report,
    mutation_report,
    execution_metrics,
  };

  for (const [name, payload] of Object.entries(bundle)) {
    fs.writeFileSync(resolveConfinedPath(REPORTS_DIR, `${name}.json`), JSON.stringify(payload, null, 2), "utf8");
  }

  return bundle;
}

export async function exportTaskPackageZip(taskId: number): Promise<{ filename: string; buffer: Buffer }> {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT t.task_code, r.key as repo_key, tp.package_dir
       FROM generated_tasks t
       JOIN repositories r ON r.id = t.repository_id
       JOIN task_packages tp ON tp.task_id = t.id
       WHERE t.id = ?`
    )
    .get(taskId) as { task_code: string; repo_key: string; package_dir: string } | undefined;

  if (!row) {
    throw new Error(`Task package not found for task id ${taskId}`);
  }

  const pkgDir = resolveConfinedPath(GENERATED_TASKS_DIR, row.repo_key, row.task_code);
  if (!fs.existsSync(pkgDir)) {
    throw new Error(`Package directory missing on disk: ${pkgDir}`);
  }

  const zip = new JSZip();
  const addDirToZip = (dir: string, zipFolder: JSZip) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const sub = zipFolder.folder(entry.name);
        if (sub) addDirToZip(full, sub);
      } else {
        zipFolder.file(entry.name, fs.readFileSync(full));
      }
    }
  };

  const rootFolder = zip.folder(row.task_code);
  if (rootFolder) addDirToZip(pkgDir, rootFolder);
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return {
    filename: `${row.repo_key}_${row.task_code}_harbor_0.25.zip`,
    buffer,
  };
}
