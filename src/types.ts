export type PageId =
  | "dashboard"
  | "projects"
  | "repositories"
  | "analysis"
  | "studio"
  | "explorer"
  | "task-detail"
  | "solutions"
  | "tests"
  | "harbor"
  | "mutation"
  | "logs"
  | "reports"
  | "settings";

export interface DashboardData {
  metrics: {
    totalRepositories: number;
    clonedRepositories: number;
    totalGeneratedTasks: number;
    validatedTasks: number;
    failedTasks: number;
    avgDiversityScore: number;
    avgMutationScore: number;
    baselineSuccessRate: number;
    oracleSuccessRate: number;
  };
  repositories: RepoRecord[];
  recentTasks: TaskSummary[];
  recentValidations: Array<{
    id: number;
    task_id: number;
    task_code: string;
    repo_key: string;
    mode: "nop" | "oracle";
    reward: number | null;
    passed_expectation: number;
    classification: string;
    runner_mode: string;
    duration_ms: number;
    summary: string;
    created_at: string;
  }>;
  recentMutations: Array<{
    id: number;
    task_id: number;
    task_code: string;
    repo_key: string;
    total_mutants: number;
    killed_mutants: number;
    survived_mutants: number;
    mutation_score: number;
    created_at: string;
  }>;
  modelUsageSummary: {
    calls: number;
    inputTokens: number;
    outputTokens: number;
  };
}

export interface RepoRecord {
  id: number;
  key: "click" | "zod" | "jsoncpp";
  name: string;
  github_url: string;
  language: string;
  test_framework: string;
  license: string;
  default_tag: string;
  local_path: string | null;
  clone_status: string;
  last_synced_at: string | null;
  commits?: Array<{
    id: number;
    commit_sha: string;
    ref_name: string;
    commit_message: string;
    author_name: string;
    committed_at: string;
    is_clean: number;
    dependency_versions_json: string;
    env_verified: number;
    baseline_tests_passed: number;
    baseline_test_summary: string;
    created_at: string;
  }>;
  latestAnalysis?: {
    id: number;
    language: string;
    total_files: number;
    module_count: number;
    public_api_count: number;
    test_file_count: number;
    total_test_cases: number;
    created_at: string;
  } | null;
}

export interface TaskSummary {
  id: number;
  project_id: number;
  repository_id: number;
  repo_key: "click" | "zod" | "jsoncpp";
  repo_name: string;
  language: string;
  test_framework: string;
  commit_sha: string;
  ref_name: string;
  task_code: string;
  title: string;
  category: string;
  target_module: string;
  diversity_score: number;
  status: string;
  applies_cleanly: number;
  modified_files_json: string;
  test_filename: string;
  positive_count: number;
  negative_count: number;
  edge_count: number;
  package_dir: string;
  harbor_version: string;
  nop_reward: number | null;
  nop_passed: number | null;
  oracle_reward: number | null;
  oracle_passed: number | null;
  mutation_score: number | null;
  created_at: string;
}

export interface TaskDetailPayload {
  task: TaskSummary & {
    github_url: string;
    license: string;
    instruction_md: string;
    task_toml: string;
    patch_content: string;
    apply_error: string | null;
    test_content: string;
    test_runner_sh: string;
    fail_to_pass_json: string;
    pass_to_pass_json: string;
    dockerfile_content: string;
    manifest_json: string;
  };
  harborRuns: Array<{
    id: number;
    agent: "nop" | "oracle";
    runner_mode: string;
    command: string;
    harbor_cli_available: number;
    docker_available: number;
    reward: number | null;
    classification: string;
    exit_code: number;
    duration_ms: number;
    stdout_log: string;
    stderr_log: string;
    created_at: string;
  }>;
  validations: Array<{
    id: number;
    mode: "nop" | "oracle";
    feature_tests_passed: number;
    feature_tests_failed: number;
    regression_tests_passed: number;
    regression_tests_failed: number;
    reward: number | null;
    passed_expectation: number;
    summary: string;
    created_at: string;
  }>;
  mutations: Array<{
    id: number;
    total_mutants: number;
    killed_mutants: number;
    survived_mutants: number;
    mutation_score: number;
    mutants_json: string;
    weak_tests_json: string;
    created_at: string;
  }>;
}
