import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { APPROVED_REPOS, DATA_DIR } from "./security.ts";

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const dbPath = path.join(DATA_DIR, "innotask.db");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'architect',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS repositories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE CHECK(key IN ('click', 'zod', 'jsoncpp')),
      name TEXT NOT NULL,
      github_url TEXT NOT NULL UNIQUE,
      language TEXT NOT NULL,
      test_framework TEXT NOT NULL,
      license TEXT NOT NULL,
      default_tag TEXT NOT NULL,
      local_path TEXT,
      clone_status TEXT NOT NULL DEFAULT 'not_cloned',
      last_synced_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS base_commits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
      commit_sha TEXT NOT NULL,
      ref_name TEXT NOT NULL,
      commit_message TEXT NOT NULL DEFAULT '',
      author_name TEXT NOT NULL DEFAULT '',
      committed_at TEXT NOT NULL DEFAULT '',
      is_clean INTEGER NOT NULL DEFAULT 0,
      dependency_versions_json TEXT NOT NULL DEFAULT '{}',
      env_verified INTEGER NOT NULL DEFAULT 0,
      baseline_tests_passed INTEGER NOT NULL DEFAULT 0,
      baseline_test_summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(repository_id, commit_sha)
    );

    CREATE TABLE IF NOT EXISTS repository_analyses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
      base_commit_id INTEGER NOT NULL REFERENCES base_commits(id) ON DELETE CASCADE,
      language TEXT NOT NULL,
      total_files INTEGER NOT NULL DEFAULT 0,
      module_count INTEGER NOT NULL DEFAULT 0,
      public_api_count INTEGER NOT NULL DEFAULT 0,
      test_file_count INTEGER NOT NULL DEFAULT 0,
      total_test_cases INTEGER NOT NULL DEFAULT 0,
      knowledge_report_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS feature_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
      base_commit_id INTEGER NOT NULL REFERENCES base_commits(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      slug TEXT NOT NULL,
      category TEXT NOT NULL,
      target_module TEXT NOT NULL,
      rationale TEXT NOT NULL,
      api_surface TEXT NOT NULL,
      similarity_max REAL NOT NULL DEFAULT 0.0,
      diversity_score REAL NOT NULL DEFAULT 0.0,
      status TEXT NOT NULL DEFAULT 'candidate',
      rejection_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS generated_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
      base_commit_id INTEGER NOT NULL REFERENCES base_commits(id) ON DELETE CASCADE,
      candidate_id INTEGER REFERENCES feature_candidates(id) ON DELETE SET NULL,
      task_code TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      target_module TEXT NOT NULL,
      diversity_score REAL NOT NULL DEFAULT 0.0,
      instruction_md TEXT NOT NULL,
      task_toml TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'generated',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS reference_solutions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL UNIQUE REFERENCES generated_tasks(id) ON DELETE CASCADE,
      patch_content TEXT NOT NULL,
      modified_files_json TEXT NOT NULL DEFAULT '[]',
      applies_cleanly INTEGER NOT NULL DEFAULT 0,
      apply_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS test_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL UNIQUE REFERENCES generated_tasks(id) ON DELETE CASCADE,
      test_filename TEXT NOT NULL,
      test_content TEXT NOT NULL,
      test_runner_sh TEXT NOT NULL,
      fail_to_pass_json TEXT NOT NULL DEFAULT '[]',
      pass_to_pass_json TEXT NOT NULL DEFAULT '[]',
      positive_count INTEGER NOT NULL DEFAULT 0,
      negative_count INTEGER NOT NULL DEFAULT 0,
      edge_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_packages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL UNIQUE REFERENCES generated_tasks(id) ON DELETE CASCADE,
      package_dir TEXT NOT NULL,
      harbor_version TEXT NOT NULL DEFAULT '0.25.x',
      dockerfile_content TEXT NOT NULL,
      manifest_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS harbor_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES generated_tasks(id) ON DELETE CASCADE,
      agent TEXT NOT NULL CHECK(agent IN ('nop', 'oracle')),
      runner_mode TEXT NOT NULL,
      command TEXT NOT NULL,
      harbor_cli_available INTEGER NOT NULL DEFAULT 0,
      docker_available INTEGER NOT NULL DEFAULT 0,
      reward REAL,
      classification TEXT NOT NULL,
      exit_code INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      output_dir TEXT,
      stdout_log TEXT NOT NULL DEFAULT '',
      stderr_log TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS validation_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES generated_tasks(id) ON DELETE CASCADE,
      harbor_run_id INTEGER REFERENCES harbor_runs(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK(mode IN ('nop', 'oracle')),
      feature_tests_passed INTEGER NOT NULL DEFAULT 0,
      feature_tests_failed INTEGER NOT NULL DEFAULT 0,
      regression_tests_passed INTEGER NOT NULL DEFAULT 0,
      regression_tests_failed INTEGER NOT NULL DEFAULT 0,
      reward REAL,
      passed_expectation INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS mutation_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES generated_tasks(id) ON DELETE CASCADE,
      total_mutants INTEGER NOT NULL DEFAULT 0,
      killed_mutants INTEGER NOT NULL DEFAULT 0,
      survived_mutants INTEGER NOT NULL DEFAULT 0,
      mutation_score REAL NOT NULL DEFAULT 0.0,
      mutants_json TEXT NOT NULL DEFAULT '[]',
      weak_tests_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS execution_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_key TEXT NOT NULL,
      repository_id INTEGER REFERENCES repositories(id) ON DELETE SET NULL,
      task_id INTEGER REFERENCES generated_tasks(id) ON DELETE SET NULL,
      stage TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS model_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      stage TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'success',
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Seed default architect user and project if empty
  const userRow = db.prepare("SELECT id FROM users LIMIT 1").get() as { id: number } | undefined;
  if (!userRow) {
    db.prepare("INSERT INTO users (email, name, role) VALUES (?, ?, ?)").run(
      "architect@innotask.local",
      "Principal Task Architect",
      "admin"
    );
  }
  const userId = (db.prepare("SELECT id FROM users LIMIT 1").get() as { id: number }).id;

  const projectRow = db.prepare("SELECT id FROM projects LIMIT 1").get() as { id: number } | undefined;
  if (!projectRow) {
    db.prepare("INSERT INTO projects (user_id, name, description, status) VALUES (?, ?, ?, ?)").run(
      userId,
      "Innodata Autonomous Benchmark Suite",
      "Harbor 0.25.x benchmark task generation for Click, Zod, and JsonCpp.",
      "active"
    );
  }

  // Seed strictly approved repositories
  const upsertRepo = db.prepare(`
    INSERT INTO repositories (key, name, github_url, language, test_framework, license, default_tag)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      name = excluded.name,
      github_url = excluded.github_url,
      language = excluded.language,
      test_framework = excluded.test_framework,
      license = excluded.license,
      default_tag = excluded.default_tag
  `);

  for (const spec of Object.values(APPROVED_REPOS)) {
    upsertRepo.run(
      spec.key,
      spec.name,
      spec.githubUrl,
      spec.language,
      spec.testFramework,
      spec.license,
      spec.defaultTag
    );
  }

  dbInstance = db;
  return db;
}

export function appendLog(params: {
  runKey: string;
  repositoryId?: number | null;
  taskId?: number | null;
  stage: string;
  level?: "info" | "warn" | "error" | "success";
  message: string;
  details?: unknown;
}): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO execution_logs (run_key, repository_id, task_id, stage, level, message, details_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    params.runKey,
    params.repositoryId ?? null,
    params.taskId ?? null,
    params.stage,
    params.level ?? "info",
    params.message,
    params.details !== undefined ? JSON.stringify(params.details) : null
  );
}
