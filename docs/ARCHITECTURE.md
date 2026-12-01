# InnoTask AI — Technical Architecture

## 1. Design Decisions

InnoTask AI is built as an autonomous, end-to-end coding benchmark factory targeting three strictly allowlisted open-source repositories: **Click** (Python / pytest), **Zod** (TypeScript / Vitest), and **JsonCpp** (C++ / CMake & ctest).

Key architectural principles:
- **Correctness over fabrication**: Every metric, diversity score, baseline/oracle reward, and mutation score is backed by real git checkouts, static/AST analysis, and isolated subprocess execution. Unavailable host infrastructure (such as Harbor CLI or Docker daemon inside a restricted container) is explicitly classified as `INFRASTRUCTURE_UNAVAILABLE` with a `null` reward rather than simulated.
- **Immutability of base checkouts**: Cached upstream clones under `.cache/repos/` are never mutated during patch verification, baseline/oracle runs, or mutation testing. Every verification executes inside an ephemeral copy under `.cache/sandboxes/`.
- **Exact diff generation via search/replace + `git diff`**: Rather than asking LLMs to hand-calculate unified diff hunk line offsets, the factory prompts for verbatim `search_block`/`replace_block` edits verified against the exact base commit, generates `solution/solution.patch` via `git diff`, and validates `git apply --check` + `git apply`.

## 2. Repository Adapters

Each supported repository has an isolated adapter implementing `RepoAdapter`:
- **ClickAdapter** (`server/adapters/clickAdapter.ts`): Uses `python3` stdlib `ast` (`scripts/analyze_python_ast.py`) to inspect `src/click/*.py` and `tests/*.py`. Executes tests with `pytest` when installed or `scripts/run_py_tests.py` (Python 3.11 pytest-compatible runner) in host sandboxes, while Harbor packages target `pytest` inside Python 3.11 Docker containers.
- **ZodAdapter** (`server/adapters/zodAdapter.ts`): Parses TypeScript modules (`src/**/*.ts`) to extract exported classes, functions, types, interfaces, and methods, and executes `.test.ts` suites via Bun's Vitest-compatible runner (`bun test`) or `npx vitest run` inside Node 22 Harbor containers.
- **JsonCppAdapter** (`server/adapters/jsoncppAdapter.ts`): Structurally parses `include/json/*.h` and `src/lib_json/*.cpp` to map `Json::Value`, `CharReader`, and `StreamWriter` APIs, compiling and executing C++17 test targets via `g++` or `cmake`/`ctest`.

## 3. AI Model Integration

`server/ai/provider.ts` implements a provider-independent structured generation layer:
- Primary default: `@google/genai` (`gemini-4-hydrogen`) with strict JSON `responseSchema`, exponential backoff retries, prompt versioning, and server-only `GEMINI_API_KEY` handling.
- Optional server-configured providers: OpenAI-compatible (`OPENAI_API_KEY`) and Anthropic (`ANTHROPIC_API_KEY`).
- Every invocation records provider, model, prompt version, stage, token counts, latency, and status in the `model_usage` table.

## 4. Task Generation & Diversity Methodology

1. **Repository Acquisition & Verification**: Shallow/tag clone, checkout verified stable tag, full 40-char SHA recording, clean working tree assertion, and existing test suite verification.
2. **Knowledge Report**: AST/structural symbol extraction across modules, classes, functions, and existing test suites.
3. **Feature Discovery**: AI proposes 8 candidate missing features grounded in the knowledge report, explicitly excluding bug fixes, typos, and existing APIs.
4. **Task Diversity Engine**: Computes pairwise TF-IDF cosine similarity + category/module overlap penalties across candidates, rejecting semantic duplicates and selecting 5 maximally distinct tasks (`task_001`..`task_005`).
5. **Self-Repair Artifact Loop**: Generates `instruction.md` (without exposing reference code), `file_edits`, and `test_content`, then compiles/executes the oracle sandbox up to 3 attempts, feeding real stderr back to repair broken edits or assertions.

## 5. Test Generation & Validation Strategy

- **Harbor 0.25.x Packaging**: Emits `instruction.md`, `task.toml`, `solution/solution.patch`, `tests/test_feature.*`, `tests/fail_to_pass.json`, `tests/pass_to_pass.json`, `tests/test_runner.sh`, and `environment/Dockerfile`.
- **Baseline (`nop`)**: Runs generated feature tests + selected regression tests against the unpatched base commit (expects feature tests to fail and regression tests to pass, reward = `0.0`).
- **Oracle (`oracle`)**: Applies `solution/solution.patch` and runs feature + regression tests (expects both to pass, reward = `1.0`).
- **Mutation Testing**: Injects controlled AST/operator mutations into patched files, runs `test_feature.*`, computes killed vs. surviving mutants, and flags weak test assertions.

## 6. Known Limitations

- In container environments without a Docker daemon or `harbor` CLI binary installed, Harbor CLI validation records `INFRASTRUCTURE_UNAVAILABLE` (`reward = null`), while the Isolated Sandbox Runner executes real language-native test suites directly on ephemeral filesystem clones.
- Click host verification without `pytest` installed uses `scripts/run_py_tests.py` covering core pure-Python Click test suites; full `pytest` plugin behavior runs inside the generated Docker image.
