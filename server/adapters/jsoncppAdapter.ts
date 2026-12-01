import fs from "node:fs";
import path from "node:path";
import { resolveConfinedPath, runSubprocess } from "../security.ts";
import type {
  EnvCheckResult,
  ExistingTestVerificationResult,
  PublicApiSymbol,
  RepoAdapter,
  RepositoryKnowledgeReport,
  SandboxTestExecutionResult,
  SourceModuleInfo,
} from "./types.ts";

function walkCppFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "build") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkCppFiles(full, exts));
    } else if (exts.some((e) => entry.name.endsWith(e))) {
      out.push(full);
    }
  }
  return out.sort();
}

export class JsonCppAdapter implements RepoAdapter {
  readonly key = "jsoncpp" as const;

  getTestFilename(taskCode: string): string {
    return `test_feature_${taskCode}.cpp`;
  }

  async checkEnvironment(repoDir: string): Promise<EnvCheckResult> {
    const gppVer = await runSubprocess("g++", ["--version"]);
    const cmakeVer = await runSubprocess("cmake", ["--version"]);
    const hasCmake = cmakeVer.exitCode === 0;
    const hasGpp = gppVer.exitCode === 0;

    const cmakeLists = path.join(repoDir, "CMakeLists.txt");
    const deps: Record<string, string> = {
      compiler: hasGpp ? gppVer.stdout.split("\n")[0].trim() : "not found",
      cmake: hasCmake ? cmakeVer.stdout.split("\n")[0].trim() : "not installed (direct g++ -std=c++17 active)",
    };

    if (fs.existsSync(cmakeLists)) {
      const txt = fs.readFileSync(cmakeLists, "utf8");
      const ver = txt.match(/project\(jsoncpp\s+VERSION\s+([0-9.]+)/i);
      if (ver) deps["jsoncpp-cmake-version"] = ver[1];
    }

    return {
      ready: hasGpp,
      runtimeVersion: deps.compiler,
      testRunnerAvailable: hasGpp,
      testRunnerTool: hasCmake ? "cmake/ctest" : "g++12-c++17",
      dependencies: deps,
      notes: hasCmake
        ? ["CMake and CTest detected."]
        : ["CMake not installed in container; isolated sandbox compiles lib_json + test suites directly via g++ -std=c++17 while Harbor packages use CMake & ctest."],
    };
  }

  async verifyExistingTests(repoDir: string): Promise<ExistingTestVerificationResult> {
    const libSources = walkCppFiles(path.join(repoDir, "src", "lib_json"), [".cpp"]);
    const testSources = walkCppFiles(path.join(repoDir, "src", "test_lib_json"), [".cpp"]);
    const binPath = path.join(repoDir, ".jsoncpp_base_test_bin");

    if (libSources.length === 0 || testSources.length === 0) {
      return {
        passed: false,
        passedCount: 0,
        failedCount: 1,
        skippedCount: 0,
        runnerUsed: "g++",
        summary: "Could not locate JsonCpp lib_json or test_lib_json sources.",
        stdout: "",
        stderr: "",
        durationMs: 0,
      };
    }

    const compileRes = await runSubprocess(
      "g++",
      ["-std=c++17", "-O2", "-Iinclude", ...libSources, ...testSources, "-o", binPath],
      { cwd: repoDir, timeoutMs: 90_000, stripSecrets: true }
    );

    if (compileRes.exitCode !== 0) {
      return {
        passed: false,
        passedCount: 0,
        failedCount: 1,
        skippedCount: 0,
        runnerUsed: "g++ -std=c++17",
        summary: "Compilation of JsonCpp base test suite failed.",
        stdout: compileRes.stdout,
        stderr: compileRes.stderr,
        durationMs: compileRes.durationMs,
      };
    }

    const runRes = await runSubprocess(binPath, [], {
      cwd: repoDir,
      timeoutMs: 60_000,
      stripSecrets: true,
    });
    fs.rmSync(binPath, { force: true });

    const combined = runRes.stdout + "\n" + runRes.stderr;
    const allMatch = combined.match(/All\s+(\d+)\s+tests\s+passed/i);
    const passedMatch = combined.match(/(\d+)\s+passed/i);
    const passedCount = allMatch ? Number(allMatch[1]) : passedMatch ? Number(passedMatch[1]) : runRes.exitCode === 0 ? 1 : 0;

    return {
      passed: runRes.exitCode === 0,
      passedCount,
      failedCount: runRes.exitCode === 0 ? 0 : 1,
      skippedCount: 0,
      runnerUsed: "g++ -std=c++17",
      summary: runRes.exitCode === 0
        ? `Compiled and executed JsonCpp test suite: ${passedCount} tests passed`
        : "JsonCpp existing tests failed",
      stdout: runRes.stdout,
      stderr: compileRes.stderr + runRes.stderr,
      durationMs: compileRes.durationMs + runRes.durationMs,
    };
  }

  async analyzeRepository(repoDir: string, commitSha: string): Promise<RepositoryKnowledgeReport> {
    const headerFiles = walkCppFiles(path.join(repoDir, "include", "json"), [".h"]);
    const cppFiles = walkCppFiles(path.join(repoDir, "src", "lib_json"), [".cpp"]);
    const testFilesRaw = walkCppFiles(path.join(repoDir, "src", "test_lib_json"), [".cpp"]);

    const sourceModules: SourceModuleInfo[] = [];
    const publicApis: PublicApiSymbol[] = [];

    for (const file of [...headerFiles, ...cppFiles]) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(repoDir, file);
      const lines = content.split("\n");
      const imports = [...content.matchAll(/#include\s+[<"]([^>"]+)[>"]/g)].map((m) => m[1]);
      const classes: SourceModuleInfo["classes"] = [];
      const functions: SourceModuleInfo["functions"] = [];
      const exports: string[] = [];

      // Structural C++ class and method parser
      const classRegex = /\b(?:class|struct)\s+(?:JSON_API\s+)?([A-Za-z_]\w*)(?:\s*:\s*public\s+([A-Za-z_:\w]+))?\s*\{/g;
      for (const m of content.matchAll(classRegex)) {
        const className = m[1];
        const line = content.slice(0, m.index ?? 0).split("\n").length;
        exports.push(className);
        const bodySlice = content.slice(m.index ?? 0, (m.index ?? 0) + 4500);
        const methods: SourceModuleInfo["classes"][0]["methods"] = [];
        const methodRegex = /^\s+(?:virtual\s+|static\s+|inline\s+)?([A-Za-z_][\w:<>*&\s]*?)\s+([A-Za-z_~]\w*)\s*\(([^;{}]*)\)\s*(?:const)?\s*(?:override)?\s*(?:;|=|\{)/gm;
        for (const mm of bodySlice.matchAll(methodRegex)) {
          const mName = mm[2];
          if (["if", "for", "while", "switch", "return"].includes(mName)) continue;
          methods.push({
            name: mName,
            signature: `(${mm[3].trim()}) -> ${mm[1].trim()}`,
            line,
            is_public: true,
          });
        }
        classes.push({
          name: className,
          bases: m[2] ? [m[2]] : [],
          line,
          methods: methods.slice(0, 40),
        });
        if (file.endsWith(".h")) {
          publicApis.push({
            symbol: `Json::${className}`,
            kind: "class",
            module: rel,
            signature: `class ${className}`,
            methods: methods.slice(0, 20).map((mt) => mt.name),
          });
        }
      }

      sourceModules.push({
        path: rel,
        lines: lines.length,
        exports: [...new Set(exports)],
        imports: [...new Set(imports)],
        classes,
        functions,
      });
    }

    const testFiles = testFilesRaw.map((f) => {
      const content = fs.readFileSync(f, "utf8");
      const matches = [...content.matchAll(/JSONTEST_FIXTURE(?:_V2)?\(\s*\w+\s*,\s*(\w+)\s*\)/g)].map((m) => m[1]);
      return {
        path: path.relative(repoDir, f),
        lines: content.split("\n").length,
        test_count: matches.length,
        test_names: matches.slice(0, 60),
      };
    });

    const totalFiles = walkCppFiles(repoDir, [""]).length;

    return {
      repoKey: "jsoncpp",
      language: "C++",
      test_framework: "CMake and ctest",
      commit_sha: commitSha,
      total_files: totalFiles,
      source_modules: sourceModules,
      public_apis: publicApis,
      test_files: testFiles,
      summary: {
        module_count: sourceModules.length,
        class_count: sourceModules.reduce((a, m) => a + m.classes.length, 0),
        function_count: sourceModules.reduce((a, m) => a + m.functions.length, 0),
        public_api_count: publicApis.length,
        test_file_count: testFiles.length,
        total_test_cases: testFiles.reduce((a, t) => a + t.test_count, 0),
      },
    };
  }

  async getSourceContextForGeneration(repoDir: string, targetHint?: string): Promise<string> {
    const preferred = [
      "include/json/value.h",
      "include/json/reader.h",
      "include/json/writer.h",
      "src/lib_json/json_value.cpp",
      "src/lib_json/json_reader.cpp",
      "src/lib_json/json_writer.cpp",
    ];
    if (targetHint && !preferred.includes(targetHint)) {
      preferred.unshift(targetHint);
    }

    const chunks: string[] = [];
    let totalChars = 0;
    for (const rel of preferred) {
      const full = path.join(repoDir, rel);
      if (!fs.existsSync(full)) continue;
      const lines = fs.readFileSync(full, "utf8").split("\n");
      const numbered = lines
        .slice(0, 240)
        .map((line, i) => `${i + 1}: ${line}`)
        .join("\n");
      const block = `=== FILE: ${rel} (${lines.length} lines, showing 1-${Math.min(240, lines.length)}) ===\n${numbered}`;
      if (totalChars + block.length > 36_000) break;
      chunks.push(block);
      totalChars += block.length;
    }

    const sampleTest = path.join(repoDir, "src", "test_lib_json", "main.cpp");
    if (fs.existsSync(sampleTest)) {
      const content = fs.readFileSync(sampleTest, "utf8").split("\n").slice(0, 80).join("\n");
      chunks.push(`=== SAMPLE TEST: src/test_lib_json/main.cpp ===\n${content}`);
    }

    return chunks.join("\n\n");
  }

  getDefaultRegressionTests(analysis: RepositoryKnowledgeReport): string[] {
    const existing = analysis.test_files.map((t) => t.path);
    return existing.length > 0 ? existing : ["src/test_lib_json/main.cpp"];
  }

  buildTestRunnerScript(testFilename: string, _regressionFiles: string[]): string {
    return `#!/usr/bin/env bash
set -euo pipefail

mkdir -p build
cmake -S . -B build -DJSONCPP_WITH_TESTS=ON
cmake --build build -j

echo "Running existing ctest regression suite"
ctest --test-dir build --output-on-failure

echo "Compiling and running feature test: tests/${testFilename}"
g++ -std=c++17 -Iinclude "tests/${testFilename}" src/lib_json/*.cpp -o build/feature_test_runner
./build/feature_test_runner
`;
  }

  buildDockerfile(commitSha: string): string {
    return `FROM gcc:12-bookworm

WORKDIR /workspace

RUN apt-get update && apt-get install -y --no-install-recommends git cmake && rm -rf /var/lib/apt/lists/*

RUN git clone https://github.com/open-source-parsers/jsoncpp.git /workspace \\
    && git checkout ${commitSha}

RUN cmake -S . -B build -DJSONCPP_WITH_TESTS=ON && cmake --build build -j

CMD ["ctest", "--test-dir", "build", "--output-on-failure"]
`;
  }

  async runSandboxTests(params: {
    sandboxDir: string;
    testFilename: string;
    regressionFiles: string[];
  }): Promise<SandboxTestExecutionResult> {
    const featureTestPath = resolveConfinedPath(params.sandboxDir, "tests", params.testFilename);
    const libSources = walkCppFiles(path.join(params.sandboxDir, "src", "lib_json"), [".cpp"]);
    const featureBin = path.join(params.sandboxDir, ".feature_test_bin");

    let featurePassed = 0;
    let featureFailed = 0;
    let regressionPassed = 0;
    let regressionFailed = 0;
    let stdout = "";
    let stderr = "";
    let durationMs = 0;
    let timedOut = false;

    const fCompile = await runSubprocess(
      "g++",
      ["-std=c++17", "-Iinclude", featureTestPath, ...libSources, "-o", featureBin],
      { cwd: params.sandboxDir, timeoutMs: 60_000, stripSecrets: true }
    );
    durationMs += fCompile.durationMs;
    timedOut = fCompile.timedOut;
    stderr += fCompile.stderr;

    if (fCompile.exitCode !== 0) {
      featureFailed = 1;
      stdout += `Compilation failed:\n${fCompile.stderr}`;
    } else {
      const fRun = await runSubprocess(featureBin, [], {
        cwd: params.sandboxDir,
        timeoutMs: 30_000,
        stripSecrets: true,
      });
      durationMs += fRun.durationMs;
      timedOut = timedOut || fRun.timedOut;
      stdout += fRun.stdout;
      stderr += fRun.stderr;
      const pMatch = fRun.stdout.match(/PASSED:\s*(\d+)/i);
      const fMatch = fRun.stdout.match(/FAILED:\s*(\d+)/i);
      if (pMatch || fMatch) {
        featurePassed = pMatch ? Number(pMatch[1]) : 0;
        featureFailed = fMatch ? Number(fMatch[1]) : 0;
      } else {
        featurePassed = fRun.exitCode === 0 ? 1 : 0;
        featureFailed = fRun.exitCode === 0 ? 0 : 1;
      }
      fs.rmSync(featureBin, { force: true });
    }

    // Run JsonCpp existing regression suite
    const testSources = walkCppFiles(path.join(params.sandboxDir, "src", "test_lib_json"), [".cpp"]);
    if (testSources.length > 0) {
      const regBin = path.join(params.sandboxDir, ".reg_test_bin");
      const rCompile = await runSubprocess(
        "g++",
        ["-std=c++17", "-Iinclude", ...libSources, ...testSources, "-o", regBin],
        { cwd: params.sandboxDir, timeoutMs: 60_000, stripSecrets: true }
      );
      durationMs += rCompile.durationMs;
      if (rCompile.exitCode !== 0) {
        regressionFailed = 1;
        stderr += "\nRegression compile failed:\n" + rCompile.stderr;
      } else {
        const rRun = await runSubprocess(regBin, [], {
          cwd: params.sandboxDir,
          timeoutMs: 45_000,
          stripSecrets: true,
        });
        durationMs += rRun.durationMs;
        timedOut = timedOut || rRun.timedOut;
        stdout += "\n--- REGRESSION ---\n" + rRun.stdout;
        stderr += rRun.stderr;
        const allMatch = rRun.stdout.match(/All\s+(\d+)\s+tests\s+passed/i);
        regressionPassed = allMatch ? Number(allMatch[1]) : rRun.exitCode === 0 ? 1 : 0;
        regressionFailed = rRun.exitCode === 0 ? 0 : 1;
        fs.rmSync(regBin, { force: true });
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
