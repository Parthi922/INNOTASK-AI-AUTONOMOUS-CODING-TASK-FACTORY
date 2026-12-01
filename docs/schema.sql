-- PostgreSQL-compatible relational schema reference for InnoTask AI
-- Active runtime persistence uses SQLite (data/innotask.db) with matching 15-table structure.

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'architect',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE projects (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE repositories (
  id SERIAL PRIMARY KEY,
  key TEXT NOT NULL UNIQUE CHECK (key IN ('click', 'zod', 'jsoncpp')),
  name TEXT NOT NULL,
  github_url TEXT NOT NULL UNIQUE,
  language TEXT NOT NULL,
  test_framework TEXT NOT NULL,
  license TEXT NOT NULL,
  default_tag TEXT NOT NULL,
  local_path TEXT,
  clone_status TEXT NOT NULL DEFAULT 'not_cloned',
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE base_commits (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  commit_sha CHAR(40) NOT NULL,
  ref_name TEXT NOT NULL,
  commit_message TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  committed_at TEXT NOT NULL DEFAULT '',
  is_clean BOOLEAN NOT NULL DEFAULT FALSE,
  dependency_versions_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  env_verified BOOLEAN NOT NULL DEFAULT FALSE,
  baseline_tests_passed BOOLEAN NOT NULL DEFAULT FALSE,
  baseline_test_summary TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (repository_id, commit_sha)
);

CREATE TABLE repository_analyses (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  base_commit_id INTEGER NOT NULL REFERENCES base_commits(id) ON DELETE CASCADE,
  language TEXT NOT NULL,
  total_files INTEGER NOT NULL DEFAULT 0,
  module_count INTEGER NOT NULL DEFAULT 0,
  public_api_count INTEGER NOT NULL DEFAULT 0,
  test_file_count INTEGER NOT NULL DEFAULT 0,
  total_test_cases INTEGER NOT NULL DEFAULT 0,
  knowledge_report_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE feature_candidates (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  base_commit_id INTEGER NOT NULL REFERENCES base_commits(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  category TEXT NOT NULL,
  target_module TEXT NOT NULL,
  rationale TEXT NOT NULL,
  api_surface TEXT NOT NULL,
  similarity_max DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  diversity_score DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  status TEXT NOT NULL DEFAULT 'candidate',
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE generated_tasks (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  base_commit_id INTEGER NOT NULL REFERENCES base_commits(id) ON DELETE CASCADE,
  candidate_id INTEGER REFERENCES feature_candidates(id) ON DELETE SET NULL,
  task_code TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  target_module TEXT NOT NULL,
  diversity_score DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  instruction_md TEXT NOT NULL,
  task_toml TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'generated',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE reference_solutions (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL UNIQUE REFERENCES generated_tasks(id) ON DELETE CASCADE,
  patch_content TEXT NOT NULL,
  modified_files_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  applies_cleanly BOOLEAN NOT NULL DEFAULT FALSE,
  apply_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE test_cases (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL UNIQUE REFERENCES generated_tasks(id) ON DELETE CASCADE,
  test_filename TEXT NOT NULL,
  test_content TEXT NOT NULL,
  test_runner_sh TEXT NOT NULL,
  fail_to_pass_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  pass_to_pass_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  positive_count INTEGER NOT NULL DEFAULT 0,
  negative_count INTEGER NOT NULL DEFAULT 0,
  edge_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE task_packages (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL UNIQUE REFERENCES generated_tasks(id) ON DELETE CASCADE,
  package_dir TEXT NOT NULL,
  harbor_version TEXT NOT NULL DEFAULT '0.25.x',
  dockerfile_content TEXT NOT NULL,
  manifest_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE harbor_runs (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES generated_tasks(id) ON DELETE CASCADE,
  agent TEXT NOT NULL CHECK (agent IN ('nop', 'oracle')),
  runner_mode TEXT NOT NULL,
  command TEXT NOT NULL,
  harbor_cli_available BOOLEAN NOT NULL DEFAULT FALSE,
  docker_available BOOLEAN NOT NULL DEFAULT FALSE,
  reward DOUBLE PRECISION,
  classification TEXT NOT NULL,
  exit_code INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  output_dir TEXT,
  stdout_log TEXT NOT NULL DEFAULT '',
  stderr_log TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE validation_results (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES generated_tasks(id) ON DELETE CASCADE,
  harbor_run_id INTEGER REFERENCES harbor_runs(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('nop', 'oracle')),
  feature_tests_passed INTEGER NOT NULL DEFAULT 0,
  feature_tests_failed INTEGER NOT NULL DEFAULT 0,
  regression_tests_passed INTEGER NOT NULL DEFAULT 0,
  regression_tests_failed INTEGER NOT NULL DEFAULT 0,
  reward DOUBLE PRECISION,
  passed_expectation BOOLEAN NOT NULL DEFAULT FALSE,
  summary TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE mutation_results (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES generated_tasks(id) ON DELETE CASCADE,
  total_mutants INTEGER NOT NULL DEFAULT 0,
  killed_mutants INTEGER NOT NULL DEFAULT 0,
  survived_mutants INTEGER NOT NULL DEFAULT 0,
  mutation_score DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  mutants_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  weak_tests_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE execution_logs (
  id SERIAL PRIMARY KEY,
  run_key TEXT NOT NULL,
  repository_id INTEGER REFERENCES repositories(id) ON DELETE SET NULL,
  task_id INTEGER REFERENCES generated_tasks(id) ON DELETE SET NULL,
  stage TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  details_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE model_usage (
  id SERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  stage TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'success',
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
