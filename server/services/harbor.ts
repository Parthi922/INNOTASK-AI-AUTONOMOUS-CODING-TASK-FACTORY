import fs from "node:fs";
import path from "node:path";
import { getRepoAdapter } from "../adapters/index.ts";
import { appendLog, getDb } from "../db.ts";
import {
  APPROVED_REPOS,
  GENERATED_TASKS_DIR,
  SANDBOX_ROOT_DIR,
  resolveConfinedPath,
  runSubprocess,
  type RepoKey,
} from "../security.ts";

export interface HarborEnvironmentStatus {
  harborCliAvailable: boolean;
  harborVersion: string | null;
  dockerAvailable: boolean;
  dockerVersion: string | null;
  harborCompatibleVersion: boolean;
}

export async function checkHarborEnvironment(): Promise<HarborEnvironmentStatus> {
  const [harborRes, dockerRes] = await Promise.all([
    runSubprocess("harbor", ["--version"], { timeoutMs: 5000 }),
    runSubprocess("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 5000 }),
  ]);

  const harborAvailable = harborRes.exitCode === 0;
  const harborVersion = harborAvailable ? harborRes.stdout.trim() || harborRes.stderr.trim() : null;
  const dockerAvailable = dockerRes.exitCode === 0;
  const dockerVersion = dockerAvailable ? dockerRes.stdout.trim() : null;

  return {
    harborCliAvailable: harborAvailable,
    harborVersion,
    dockerAvailable,
    dockerVersion,
    harborCompatibleVersion: Boolean(harborVersion && /0\.25\./.test(harborVersion)),
  };
}

export function buildTaskToml(params: {
  repoKey: RepoKey;
  taskCode: string;
  title: string;
  category: string;
  commitSha: string;
  testFilename: string;
  timeoutSec?: number;
}): string {
  const spec = APPROVED_REPOS[params.repoKey];
  return `version = "0.25"

[metadata]
id = "${params.repoKey}_${params.taskCode}"
title = ${JSON.stringify(params.title)}
category = ${JSON.stringify(params.category)}
repository = ${JSON.stringify(spec.githubUrl)}
language = ${JSON.stringify(spec.language)}
test_framework = ${JSON.stringify(spec.testFramework)}
license = ${JSON.stringify(spec.license)}
base_commit = "${params.commitSha}"
difficulty = "medium-hard"

[environment]
build_timeout_sec = 600
docker_image = "innotask/${params.repoKey}:${params.commitSha.slice(0, 12)}"
network_mode = "none"

[verifier]
timeout_sec = ${params.timeoutSec ?? 300}
test_script = "tests/test_runner.sh"
feature_test_file = "tests/${params.testFilename}"
fail_to_pass = "tests/fail_to_pass.json"
pass_to_pass = "tests/pass_to_pass.json"

[solution]
patch_file = "solution/solution.patch"
`;
}

export function writeHarborPackageFiles(params: {
  repoKey: RepoKey;
  taskCode: string;
  instructionMd: string;
  taskToml: string;
  patchContent: string;
  testFilename: string;
  testContent: string;
  testRunnerSh: string;
  failToPass: string[];
  passToPass: string[];
  dockerfileContent: string;
}): string {
  const pkgDir = resolveConfinedPath(GENERATED_TASKS_DIR, params.repoKey, params.taskCode);
  const solDir = resolveConfinedPath(pkgDir, "solution");
  const testsDir = resolveConfinedPath(pkgDir, "tests");
  const envDir = resolveConfinedPath(pkgDir, "environment");

  fs.mkdirSync(solDir, { recursive: true });
  fs.mkdirSync(testsDir, { recursive: true });
  fs.mkdirSync(envDir, { recursive: true });

  fs.writeFileSync(resolveConfinedPath(pkgDir, "instruction.md"), params.instructionMd, "utf8");
  fs.writeFileSync(resolveConfinedPath(pkgDir, "task.toml"), params.taskToml, "utf8");
  fs.writeFileSync(resolveConfinedPath(solDir, "solution.patch"), params.patchContent, "utf8");
  fs.writeFileSync(resolveConfinedPath(testsDir, params.testFilename), params.testContent, "utf8");
  fs.writeFileSync(
    resolveConfinedPath(testsDir, "fail_to_pass.json"),
    JSON.stringify({ tests: params.failToPass }, null, 2),
    "utf8"
  );
  fs.writeFileSync(
    resolveConfinedPath(testsDir, "pass_to_pass.json"),
    JSON.stringify({ tests: params.passToPass }, null, 2),
    "utf8"
  );
  const runnerPath = resolveConfinedPath(testsDir, "test_runner.sh");
  fs.writeFileSync(runnerPath, params.testRunnerSh, "utf8");
  fs.chmodSync(runnerPath, 0o755);
  fs.writeFileSync(resolveConfinedPath(envDir, "Dockerfile"), params.dockerfileContent, "utf8");

  return pkgDir;
}

export async function createIsolatedSandbox(repoDir: string, sandboxName: string): Promise<string> {
  fs.mkdirSync(SANDBOX_ROOT_DIR, { recursive: true });
  const sandboxDir = resolveConfinedPath(SANDBOX_ROOT_DIR, sandboxName);
  fs.rmSync(sandboxDir, { recursive: true, force: true });
  fs.cpSync(repoDir, sandboxDir, {
    recursive: true,
    filter: (src) => !src.includes(`${path.sep}node_modules`) && !src.includes(`${path.sep}build`),
  });
  return sandboxDir;
}

export async function verifyPatchAppliesCleanly(params: {
  repoDir: string;
  patchContent: string;
  sandboxName: string;
}): Promise<{ ok: boolean; error: string | null; modifiedFiles: string[] }> {
  const sandboxDir = await createIsolatedSandbox(params.repoDir, params.sandboxName);
  try {
    const patchFile = resolveConfinedPath(sandboxDir, ".candidate_solution.patch");
    fs.writeFileSync(patchFile, params.patchContent.endsWith("\n") ? params.patchContent : `${params.patchContent}\n`, "utf8");

    const checkRes = await runSubprocess("git", ["apply", "--check", patchFile], {
      cwd: sandboxDir,
      timeoutMs: 20_000,
    });
    if (checkRes.exitCode !== 0) {
      return { ok: false, error: checkRes.stderr || checkRes.stdout, modifiedFiles: [] };
    }

    const applyRes = await runSubprocess("git", ["apply", patchFile], {
      cwd: sandboxDir,
      timeoutMs: 20_000,
    });
    if (applyRes.exitCode !== 0) {
      return { ok: false, error: applyRes.stderr || applyRes.stdout, modifiedFiles: [] };
    }

    const statusRes = await runSubprocess("git", ["status", "--porcelain"], { cwd: sandboxDir });
    const modifiedFiles = statusRes.stdout
      .split("\n")
      .map((l) => l.trim().replace(/^[AMDR?]+\s+/, ""))
      .filter((f) => f && f !== ".candidate_solution.patch");

    return { ok: true, error: null, modifiedFiles };
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

export async function executeTaskValidation(params: {
  taskId: number;
  mode: "nop" | "oracle";
  preferHarborCli?: boolean;
  runKey?: string;
}): Promise<{
  harborRunId: number;
  reward: number | null;
  classification: string;
  runnerMode: string;
  passedExpectation: boolean;
}> {
  const db = getDb();
  const task = db
    .prepare(
      `SELECT t.*, r.key as repo_key, r.local_path, r.id as repo_id,
              rs.patch_content, tc.test_filename, tc.test_content, tc.pass_to_pass_json,
              tp.package_dir
       FROM generated_tasks t
       JOIN repositories r ON r.id = t.repository_id
       JOIN reference_solutions rs ON rs.task_id = t.id
       JOIN test_cases tc ON tc.task_id = t.id
       JOIN task_packages tp ON tp.task_id = t.id
       WHERE t.id = ?`
    )
    .get(params.taskId) as
    | {
        id: number;
        task_code: string;
        repo_key: RepoKey;
        local_path: string;
        repo_id: number;
        patch_content: string;
        test_filename: string;
        test_content: string;
        pass_to_pass_json: string;
        package_dir: string;
      }
    | undefined;

  if (!task) {
    throw new Error(`Task id ${params.taskId} not found or incomplete.`);
  }

  const runKey = params.runKey ?? `val_${task.id}_${params.mode}_${Date.now()}`;
  const envStatus = await checkHarborEnvironment();
  const harborCmd = `harbor run -p ${task.package_dir} -a ${params.mode} -k 1 -o ${path.join(
    GENERATED_TASKS_DIR,
    task.repo_key,
    ".harbor_outputs",
    task.task_code,
    params.mode
  )} --no-delete -y`;

  // If user explicitly requests Harbor CLI and Harbor + Docker are present, invoke actual Harbor CLI
  if (params.preferHarborCli && envStatus.harborCliAvailable && envStatus.dockerAvailable) {
    const outDir = path.join(GENERATED_TASKS_DIR, task.repo_key, ".harbor_outputs", task.task_code, params.mode);
    fs.mkdirSync(outDir, { recursive: true });
    const hRes = await runSubprocess(
      "harbor",
      ["run", "-p", task.package_dir, "-a", params.mode, "-k", "1", "-o", outDir, "--no-delete", "-y"],
      { timeoutMs: 300_000, stripSecrets: true }
    );

    let reward: number | null = null;
    const rewardMatch = (hRes.stdout + "\n" + hRes.stderr).match(/reward["':\s=]+([0-9.]+|null)/i);
    if (rewardMatch && rewardMatch[1] !== "null") {
      reward = Number(rewardMatch[1]);
    }

    const classification =
      reward === null
        ? "ENV_FAILURE_NULL_REWARD"
        : params.mode === "nop"
        ? reward === 0
          ? "BASELINE_NOP_PASS"
          : "BASELINE_UNEXPECTED_PASS"
        : reward === 1
        ? "ORACLE_PASS"
        : "ORACLE_FEATURE_FAIL";

    const passedExpectation =
      reward !== null && ((params.mode === "nop" && reward === 0) || (params.mode === "oracle" && reward === 1));

    const runInsert = db
      .prepare(
        `INSERT INTO harbor_runs (task_id, agent, runner_mode, command, harbor_cli_available, docker_available, reward, classification, exit_code, duration_ms, output_dir, stdout_log, stderr_log)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.id,
        params.mode,
        "harbor-cli-0.25",
        harborCmd,
        1,
        1,
        reward,
        classification,
        hRes.exitCode,
        hRes.durationMs,
        outDir,
        hRes.stdout,
        hRes.stderr
      );

    const harborRunId = Number(runInsert.lastInsertRowid);
    db.prepare(
      `INSERT INTO validation_results (task_id, harbor_run_id, mode, feature_tests_passed, feature_tests_failed, regression_tests_passed, regression_tests_failed, reward, passed_expectation, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      task.id,
      harborRunId,
      params.mode,
      passedExpectation && params.mode === "oracle" ? 1 : 0,
      params.mode === "nop" && passedExpectation ? 1 : 0,
      passedExpectation ? 1 : 0,
      0,
      reward,
      passedExpectation ? 1 : 0,
      `Harbor CLI (${params.mode}) reward=${reward === null ? "null" : reward}`
    );

    return { harborRunId, reward, classification, runnerMode: "harbor-cli-0.25", passedExpectation };
  }

  // If Harbor CLI was explicitly forced but unavailable, record real ENV_FAILURE with null reward
  if (params.preferHarborCli && (!envStatus.harborCliAvailable || !envStatus.dockerAvailable)) {
    const missing = [
      !envStatus.harborCliAvailable ? "harbor CLI (0.25.x)" : null,
      !envStatus.dockerAvailable ? "Docker daemon" : null,
    ]
      .filter(Boolean)
      .join(" and ");

    const runInsert = db
      .prepare(
        `INSERT INTO harbor_runs (task_id, agent, runner_mode, command, harbor_cli_available, docker_available, reward, classification, exit_code, duration_ms, output_dir, stdout_log, stderr_log)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.id,
        params.mode,
        "harbor-cli-0.25",
        harborCmd,
        envStatus.harborCliAvailable ? 1 : 0,
        envStatus.dockerAvailable ? 1 : 0,
        null,
        "INFRASTRUCTURE_UNAVAILABLE",
        127,
        0,
        null,
        "",
        `Cannot execute Harbor CLI: ${missing} not installed/running in current container environment.`
      );

    const harborRunId = Number(runInsert.lastInsertRowid);
    db.prepare(
      `INSERT INTO validation_results (task_id, harbor_run_id, mode, feature_tests_passed, feature_tests_failed, regression_tests_passed, regression_tests_failed, reward, passed_expectation, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      task.id,
      harborRunId,
      params.mode,
      0,
      0,
      0,
      0,
      null,
      0,
      `Environment failure (null reward): ${missing} unavailable in container.`
    );

    return {
      harborRunId,
      reward: null,
      classification: "INFRASTRUCTURE_UNAVAILABLE",
      runnerMode: "harbor-cli-0.25",
      passedExpectation: false,
    };
  }

  // Isolated Local Sandbox Validation Runner (real test execution on cloned repo in temp directory)
  const adapter = getRepoAdapter(task.repo_key);
  const sandboxDir = await createIsolatedSandbox(
    task.local_path,
    `val_${task.repo_key}_${task.task_code}_${params.mode}_${Date.now()}`
  );

  try {
    let applyError: string | null = null;
    if (params.mode === "oracle") {
      const patchFile = resolveConfinedPath(sandboxDir, ".solution.patch");
      fs.writeFileSync(patchFile, task.patch_content.endsWith("\n") ? task.patch_content : `${task.patch_content}\n`, "utf8");
      const applyRes = await runSubprocess("git", ["apply", patchFile], { cwd: sandboxDir, timeoutMs: 20_000 });
      if (applyRes.exitCode !== 0) {
        applyError = applyRes.stderr || applyRes.stdout;
      }
    }

    if (applyError) {
      const runInsert = db
        .prepare(
          `INSERT INTO harbor_runs (task_id, agent, runner_mode, command, harbor_cli_available, docker_available, reward, classification, exit_code, duration_ms, output_dir, stdout_log, stderr_log)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          task.id,
          params.mode,
          "isolated-sandbox",
          harborCmd,
          envStatus.harborCliAvailable ? 1 : 0,
          envStatus.dockerAvailable ? 1 : 0,
          null,
          "PATCH_APPLY_ERROR",
          1,
          0,
          null,
          "",
          applyError
        );
      const harborRunId = Number(runInsert.lastInsertRowid);
      db.prepare(
        `INSERT INTO validation_results (task_id, harbor_run_id, mode, feature_tests_passed, feature_tests_failed, regression_tests_passed, regression_tests_failed, reward, passed_expectation, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(task.id, harborRunId, params.mode, 0, 0, 0, 0, null, 0, `Patch failed to apply cleanly: ${applyError}`);

      return {
        harborRunId,
        reward: null,
        classification: "PATCH_APPLY_ERROR",
        runnerMode: "isolated-sandbox",
        passedExpectation: false,
      };
    }

    // Write generated feature test into isolated sandbox
    const testsDir = resolveConfinedPath(sandboxDir, "tests");
    fs.mkdirSync(testsDir, { recursive: true });
    fs.writeFileSync(resolveConfinedPath(testsDir, task.test_filename), task.test_content, "utf8");

    const passToPass = JSON.parse(task.pass_to_pass_json) as string[];
    const execRes = await adapter.runSandboxTests({
      sandboxDir,
      testFilename: task.test_filename,
      regressionFiles: passToPass,
    });

    let reward: number | null = null;
    let classification = "";
    let passedExpectation = false;

    if (execRes.timedOut) {
      reward = null;
      classification = "ENV_FAILURE_TIMEOUT";
    } else if (params.mode === "nop") {
      // Baseline expects feature tests to FAIL and regression tests to PASS -> reward = 0.0
      const featureFailedAsExpected = execRes.featureFailed > 0;
      const regressionOk = execRes.regressionFailed === 0;
      reward = featureFailedAsExpected && regressionOk ? 0.0 : featureFailedAsExpected ? null : 1.0;
      passedExpectation = featureFailedAsExpected && regressionOk;
      classification = passedExpectation
        ? "BASELINE_NOP_VERIFIED"
        : !featureFailedAsExpected
        ? "BASELINE_TESTS_ALREADY_PASS"
        : "BASELINE_REGRESSION_FAILURE";
    } else {
      // Oracle expects feature tests to PASS and regression tests to PASS -> reward = 1.0
      const featureOk = execRes.featurePassed > 0 && execRes.featureFailed === 0;
      const regressionOk = execRes.regressionFailed === 0;
      reward = featureOk && regressionOk ? 1.0 : 0.0;
      passedExpectation = featureOk && regressionOk;
      classification = passedExpectation
        ? "ORACLE_VERIFIED"
        : !featureOk
        ? "ORACLE_FEATURE_TEST_FAILURE"
        : "ORACLE_REGRESSION_FAILURE";
    }

    const runInsert = db
      .prepare(
        `INSERT INTO harbor_runs (task_id, agent, runner_mode, command, harbor_cli_available, docker_available, reward, classification, exit_code, duration_ms, output_dir, stdout_log, stderr_log)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.id,
        params.mode,
        "isolated-sandbox",
        harborCmd,
        envStatus.harborCliAvailable ? 1 : 0,
        envStatus.dockerAvailable ? 1 : 0,
        reward,
        classification,
        passedExpectation ? 0 : 1,
        execRes.durationMs,
        task.package_dir,
        execRes.stdout,
        execRes.stderr
      );

    const harborRunId = Number(runInsert.lastInsertRowid);
    const summary = `${params.mode.toUpperCase()} sandbox: feature ${execRes.featurePassed} passed / ${execRes.featureFailed} failed, regression ${execRes.regressionPassed} passed / ${execRes.regressionFailed} failed (reward=${reward === null ? "null" : reward.toFixed(1)})`;

    db.prepare(
      `INSERT INTO validation_results (task_id, harbor_run_id, mode, feature_tests_passed, feature_tests_failed, regression_tests_passed, regression_tests_failed, reward, passed_expectation, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      task.id,
      harborRunId,
      params.mode,
      execRes.featurePassed,
      execRes.featureFailed,
      execRes.regressionPassed,
      execRes.regressionFailed,
      reward,
      passedExpectation ? 1 : 0,
      summary
    );

    // Update generated_tasks status if both nop and oracle passed
    const latestNop = db
      .prepare("SELECT passed_expectation FROM validation_results WHERE task_id = ? AND mode = 'nop' ORDER BY id DESC LIMIT 1")
      .get(task.id) as { passed_expectation: number } | undefined;
    const latestOracle = db
      .prepare("SELECT passed_expectation FROM validation_results WHERE task_id = ? AND mode = 'oracle' ORDER BY id DESC LIMIT 1")
      .get(task.id) as { passed_expectation: number } | undefined;

    if (latestNop?.passed_expectation === 1 && latestOracle?.passed_expectation === 1) {
      db.prepare("UPDATE generated_tasks SET status = 'validated' WHERE id = ?").run(task.id);
    } else if (params.mode === "oracle" && !passedExpectation) {
      db.prepare("UPDATE generated_tasks SET status = 'failed' WHERE id = ?").run(task.id);
    }

    appendLog({
      runKey,
      repositoryId: task.repo_id,
      taskId: task.id,
      stage: `validation_${params.mode}`,
      level: passedExpectation ? "success" : "warn",
      message: summary,
      details: { classification, runnerMode: "isolated-sandbox", harborCliAvailable: envStatus.harborCliAvailable },
    });

    return {
      harborRunId,
      reward,
      classification,
      runnerMode: "isolated-sandbox",
      passedExpectation,
    };
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}
