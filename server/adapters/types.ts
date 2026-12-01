import type { RepoKey } from "../security.ts";

export interface PublicApiSymbol {
  symbol: string;
  kind: string;
  module: string;
  signature: string;
  methods?: string[];
}

export interface SourceModuleInfo {
  path: string;
  lines: number;
  exports: string[];
  imports: string[];
  classes: Array<{
    name: string;
    bases?: string[];
    line: number;
    docstring?: string;
    methods: Array<{ name: string; signature: string; line: number; is_public: boolean }>;
  }>;
  functions: Array<{
    name: string;
    signature: string;
    line: number;
    is_public: boolean;
    docstring?: string;
  }>;
}

export interface ExistingTestFile {
  path: string;
  lines: number;
  test_count: number;
  test_names: string[];
}

export interface RepositoryKnowledgeReport {
  repoKey: RepoKey;
  language: "Python" | "TypeScript" | "C++";
  test_framework: string;
  commit_sha: string;
  total_files: number;
  source_modules: SourceModuleInfo[];
  public_apis: PublicApiSymbol[];
  test_files: ExistingTestFile[];
  summary: {
    module_count: number;
    class_count: number;
    function_count: number;
    public_api_count: number;
    test_file_count: number;
    total_test_cases: number;
  };
}

export interface EnvCheckResult {
  ready: boolean;
  runtimeVersion: string;
  testRunnerAvailable: boolean;
  testRunnerTool: string;
  dependencies: Record<string, string>;
  notes: string[];
}

export interface ExistingTestVerificationResult {
  passed: boolean;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  runnerUsed: string;
  summary: string;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface SandboxTestExecutionResult {
  featurePassed: number;
  featureFailed: number;
  regressionPassed: number;
  regressionFailed: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface RepoAdapter {
  key: RepoKey;
  getTestFilename(taskCode: string): string;
  checkEnvironment(repoDir: string): Promise<EnvCheckResult>;
  verifyExistingTests(repoDir: string): Promise<ExistingTestVerificationResult>;
  analyzeRepository(repoDir: string, commitSha: string): Promise<RepositoryKnowledgeReport>;
  getSourceContextForGeneration(repoDir: string, targetHint?: string): Promise<string>;
  getDefaultRegressionTests(analysis: RepositoryKnowledgeReport): string[];
  buildTestRunnerScript(testFilename: string, regressionFiles: string[]): string;
  buildDockerfile(commitSha: string): string;
  runSandboxTests(params: {
    sandboxDir: string;
    testFilename: string;
    regressionFiles: string[];
  }): Promise<SandboxTestExecutionResult>;
}
