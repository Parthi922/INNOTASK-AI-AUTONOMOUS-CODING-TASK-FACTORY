import fs from "node:fs";
import path from "node:path";
import { WORKSPACE_ROOT, resolveConfinedPath, runSubprocess } from "../security.ts";
import type {
  EnvCheckResult,
  ExistingTestVerificationResult,
  RepoAdapter,
  RepositoryKnowledgeReport,
  SandboxTestExecutionResult,
} from "./types.ts";

export class ClickAdapter implements RepoAdapter {
  readonly key = "click" as const;

  getTestFilename(taskCode: string): string {
    return `test_feature_${taskCode}.py`;
  }

  async checkEnvironment(repoDir: string): Promise<EnvCheckResult> {
    const pyVer = await runSubprocess("python3", ["--version"]);
    const pytestCheck = await runSubprocess("python3", ["-m", "pytest", "--version"]);
    const pyprojectPath = path.join(repoDir, "pyproject.toml");
    const setupCfgPath = path.join(repoDir, "setup.cfg");

    const deps: Record<string, string> = {
      python: pyVer.stdout.trim() || pyVer.stderr.trim() || "unknown",
    };
    if (fs.existsSync(pyprojectPath)) {
      const content = fs.readFileSync(pyprojectPath, "utf8");
      const reqPy = content.match(/requires-python\s*=\s*"([^"]+)"/);
      if (reqPy) deps["requires-python"] = reqPy[1];
    } else if (fs.existsSync(setupCfgPath)) {
      deps["packaging"] = "setup.cfg";
    }

    const hasPytest = pytestCheck.exitCode === 0;
    deps["pytest"] = hasPytest ? pytestCheck.stdout.trim() : "not installed (using Python 3.11 AST/unittest shim)";

    return {
      ready: pyVer.exitCode === 0,
      runtimeVersion: pyVer.stdout.trim() || "Python 3",
      testRunnerAvailable: pyVer.exitCode === 0,
      testRunnerTool: hasPytest ? "pytest" : "python3-pytest-shim",
      dependencies: deps,
      notes: hasPytest
        ? ["Native pytest detected in environment."]
        : ["Host pytest not installed; isolated sandbox executes test_feature via Python 3.11 pytest-compatible runner while Harbor packages target pytest."],
    };
  }

  async verifyExistingTests(repoDir: string): Promise<ExistingTestVerificationResult> {
    const absRepoDir = path.resolve(repoDir);
    const pytestCheck = await runSubprocess("python3", ["-m", "pytest", "--version"]);
    if (pytestCheck.exitCode === 0) {
      const res = await runSubprocess("python3", ["-m", "pytest", "-q"], {
        cwd: absRepoDir,
        timeoutMs: 120_000,
        stripSecrets: true,
      });
      const summaryLine = (res.stdout + "\n" + res.stderr).trim().split("\n").pop() || "";
      const passedMatch = summaryLine.match(/(\d+)\s+passed/);
      const failedMatch = summaryLine.match(/(\d+)\s+failed/);
      const skippedMatch = summaryLine.match(/(\d+)\s+skipped/);
      return {
        passed: res.exitCode === 0,
        passedCount: passedMatch ? Number(passedMatch[1]) : 0,
        failedCount: failedMatch ? Number(failedMatch[1]) : res.exitCode === 0 ? 0 : 1,
        skippedCount: skippedMatch ? Number(skippedMatch[1]) : 0,
        runnerUsed: "pytest",
        summary: summaryLine || (res.exitCode === 0 ? "pytest passed" : "pytest failed"),
        stdout: res.stdout,
        stderr: res.stderr,
        durationMs: res.durationMs,
      };
    }

    // Run core pure-Python tests via run_py_tests.py
    const runnerScript = path.join(WORKSPACE_ROOT, "scripts", "run_py_tests.py");
    const coreCandidates = [
      "tests/test_basic.py",
      "tests/test_arguments.py",
      "tests/test_formatting.py",
      "tests/test_chain.py",
      "tests/test_normalization.py",
    ].filter((rel) => fs.existsSync(path.join(absRepoDir, rel)));

    let totalPassed = 0;
    let totalFailed = 0;
    let totalSkipped = 0;
    let allStdout = "";
    let allStderr = "";
    let durationMs = 0;

    for (const rel of coreCandidates) {
      const target = path.join(absRepoDir, rel);
      const res = await runSubprocess("python3", [runnerScript, absRepoDir, target], {
        cwd: absRepoDir,
        timeoutMs: 60_000,
        stripSecrets: true,
      });
      durationMs += res.durationMs;
      allStderr += res.stderr;
      try {
        const parsed = JSON.parse(res.stdout) as {
          passed: number;
          failed: number;
          skipped: number;
        };
        totalPassed += parsed.passed;
        totalFailed += parsed.failed;
        totalSkipped += parsed.skipped;
        allStdout += `${rel}: ${parsed.passed} passed, ${parsed.failed} failed, ${parsed.skipped} skipped\n`;
      } catch {
        allStdout += `${rel}: ${res.stdout}\n`;
        if (res.exitCode !== 0) totalFailed += 1;
      }
    }

    const passed = totalFailed === 0 && totalPassed > 0;
    return {
      passed,
      passedCount: totalPassed,
      failedCount: totalFailed,
      skippedCount: totalSkipped,
      runnerUsed: "python3-pytest-shim",
      summary: `Verified ${coreCandidates.length} core Click test suites: ${totalPassed} passed, ${totalFailed} failed, ${totalSkipped} skipped`,
      stdout: allStdout,
      stderr: allStderr,
      durationMs,
    };
  }

  async analyzeRepository(repoDir: string, commitSha: string): Promise<RepositoryKnowledgeReport> {
    const analyzerScript = path.join(WORKSPACE_ROOT, "scripts", "analyze_python_ast.py");
    const res = await runSubprocess("python3", [analyzerScript, repoDir], { timeoutMs: 60_000 });
    if (res.exitCode !== 0) {
      throw new Error(`Python AST analysis failed: ${res.stderr || res.stdout}`);
    }
    const parsed = JSON.parse(res.stdout) as Omit<RepositoryKnowledgeReport, "repoKey" | "commit_sha">;
    return {
      repoKey: "click",
      commit_sha: commitSha,
      ...parsed,
    };
  }

  async getSourceContextForGeneration(repoDir: string, targetHint?: string): Promise<string> {
    const srcDir = fs.existsSync(path.join(repoDir, "src", "click"))
      ? path.join(repoDir, "src", "click")
      : path.join(repoDir, "click");

    const preferredFiles = [
      "core.py",
      "decorators.py",
      "types.py",
      "termui.py",
      "formatting.py",
      "parser.py",
      "utils.py",
      "exceptions.py",
      "__init__.py",
    ];
    if (targetHint) {
      const base = path.basename(targetHint);
      if (preferredFiles.includes(base)) {
        preferredFiles.unshift(base);
      }
    }

    const seen = new Set<string>();
    const chunks: string[] = [];
    let totalChars = 0;

    for (const file of preferredFiles) {
      if (seen.has(file)) continue;
      seen.add(file);
      const full = path.join(srcDir, file);
      if (!fs.existsSync(full)) continue;
      const content = fs.readFileSync(full, "utf8");
      const lines = content.split("\n");
      const numbered = lines
        .slice(0, 260)
        .map((line, i) => `${i + 1}: ${line}`)
        .join("\n");
      const rel = path.relative(repoDir, full);
      const block = `=== FILE: ${rel} (${lines.length} lines, showing 1-${Math.min(260, lines.length)}) ===\n${numbered}`;
      if (totalChars + block.length > 36_000) break;
      chunks.push(block);
      totalChars += block.length;
    }

    // Also include a sample existing test file for test conventions
    const sampleTest = path.join(repoDir, "tests", "test_basic.py");
    if (fs.existsSync(sampleTest)) {
      const content = fs.readFileSync(sampleTest, "utf8").split("\n").slice(0, 90).join("\n");
      chunks.push(`=== SAMPLE TEST: tests/test_basic.py ===\n${content}`);
    }

    return chunks.join("\n\n");
  }

  getDefaultRegressionTests(analysis: RepositoryKnowledgeReport): string[] {
    const preferred = [
      "tests/test_basic.py",
      "tests/test_arguments.py",
      "tests/test_formatting.py",
      "tests/test_normalization.py",
    ];
    const existing = new Set(analysis.test_files.map((t) => t.path));
    const matched = preferred.filter((p) => existing.has(p));
    if (matched.length > 0) return matched;
    return analysis.test_files.slice(0, 3).map((t) => t.path);
  }

  buildTestRunnerScript(testFilename: string, regressionFiles: string[]): string {
    const regList = regressionFiles.join(" ");
    return `#!/usr/bin/env bash
set -euo pipefail

echo "Running feature tests: tests/${testFilename}"
pytest -v "tests/${testFilename}"

echo "Running regression tests: ${regList}"
pytest -q ${regList}
`;
  }

  buildDockerfile(commitSha: string): string {
    return `FROM python:3.11-slim

WORKDIR /workspace

RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*

RUN git clone https://github.com/pallets/click.git /workspace \\
    && git checkout ${commitSha}

RUN pip install --no-cache-dir -e . pytest

CMD ["pytest", "-q"]
`;
  }

  async runSandboxTests(params: {
    sandboxDir: string;
    testFilename: string;
    regressionFiles: string[];
  }): Promise<SandboxTestExecutionResult> {
    const runnerScript = path.join(WORKSPACE_ROOT, "scripts", "run_py_tests.py");
    const featureTestPath = resolveConfinedPath(params.sandboxDir, "tests", params.testFilename);

    const pytestCheck = await runSubprocess("python3", ["-m", "pytest", "--version"]);
    const useNativePytest = pytestCheck.exitCode === 0;

    let featurePassed = 0;
    let featureFailed = 0;
    let regressionPassed = 0;
    let regressionFailed = 0;
    let stdout = "";
    let stderr = "";
    let durationMs = 0;
    let timedOut = false;

    if (useNativePytest) {
      const fRes = await runSubprocess("python3", ["-m", "pytest", "-v", featureTestPath], {
        cwd: params.sandboxDir,
        timeoutMs: 45_000,
        stripSecrets: true,
      });
      durationMs += fRes.durationMs;
      timedOut = fRes.timedOut;
      stdout += fRes.stdout;
      stderr += fRes.stderr;
      const pMatch = fRes.stdout.match(/(\d+)\s+passed/);
      const fMatch = fRes.stdout.match(/(\d+)\s+failed/);
      const eMatch = fRes.stdout.match(/(\d+)\s+error/);
      featurePassed = pMatch ? Number(pMatch[1]) : 0;
      featureFailed = (fMatch ? Number(fMatch[1]) : 0) + (eMatch ? Number(eMatch[1]) : 0);
      if (fRes.exitCode !== 0 && featureFailed === 0) featureFailed = 1;

      const regPaths = params.regressionFiles
        .map((r) => resolveConfinedPath(params.sandboxDir, r))
        .filter((p) => fs.existsSync(p));
      if (regPaths.length > 0) {
        const rRes = await runSubprocess("python3", ["-m", "pytest", "-q", ...regPaths], {
          cwd: params.sandboxDir,
          timeoutMs: 60_000,
          stripSecrets: true,
        });
        durationMs += rRes.durationMs;
        timedOut = timedOut || rRes.timedOut;
        stdout += "\n--- REGRESSION ---\n" + rRes.stdout;
        stderr += rRes.stderr;
        const rpMatch = rRes.stdout.match(/(\d+)\s+passed/);
        const rfMatch = rRes.stdout.match(/(\d+)\s+failed/);
        regressionPassed = rpMatch ? Number(rpMatch[1]) : 0;
        regressionFailed = rfMatch ? Number(rfMatch[1]) : rRes.exitCode !== 0 ? 1 : 0;
      }
    } else {
      const fRes = await runSubprocess("python3", [runnerScript, params.sandboxDir, featureTestPath], {
        cwd: params.sandboxDir,
        timeoutMs: 45_000,
        stripSecrets: true,
      });
      durationMs += fRes.durationMs;
      timedOut = fRes.timedOut;
      stderr += fRes.stderr;
      try {
        const parsed = JSON.parse(fRes.stdout) as { passed: number; failed: number; results: Array<{ name: string; status: string; error?: string }> };
        featurePassed = parsed.passed;
        featureFailed = parsed.failed;
        stdout += parsed.results
          .map((r) => `[${r.status.toUpperCase()}] ${r.name}${r.error ? `\n${r.error}` : ""}`)
          .join("\n");
      } catch {
        featureFailed = 1;
        stdout += fRes.stdout;
      }

      for (const rel of params.regressionFiles) {
        const regPath = resolveConfinedPath(params.sandboxDir, rel);
        if (!fs.existsSync(regPath)) continue;
        const rRes = await runSubprocess("python3", [runnerScript, params.sandboxDir, regPath], {
          cwd: params.sandboxDir,
          timeoutMs: 45_000,
          stripSecrets: true,
        });
        durationMs += rRes.durationMs;
        timedOut = timedOut || rRes.timedOut;
        stderr += rRes.stderr;
        try {
          const parsed = JSON.parse(rRes.stdout) as { passed: number; failed: number };
          regressionPassed += parsed.passed;
          regressionFailed += parsed.failed;
          stdout += `\n[REGRESSION ${rel}] ${parsed.passed} passed, ${parsed.failed} failed`;
        } catch {
          regressionFailed += 1;
          stdout += `\n[REGRESSION ${rel}] parse error: ${rRes.stdout}`;
        }
      }
    }

    return {
      featurePassed,
      featureFailed,
      regressionPassed,
      regressionFailed,
      stdout,
      stderr,
      durationMs,
      timedOut,
    };
  }
}
