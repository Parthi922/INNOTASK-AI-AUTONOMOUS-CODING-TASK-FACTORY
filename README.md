# InnoTask AI — Autonomous Coding Task Factory

InnoTask AI is an autonomous software engineering benchmark factory that analyzes real open-source repositories (**Click**, **Zod**, **JsonCpp**), discovers five maximally diverse missing features, synthesizes verified reference patches and test suites, packages **Harbor 0.25.x** task directories, runs Baseline (`nop`) and Oracle (`oracle`) validations, performs controlled mutation testing, and outputs structured JSON reports.

## Supported Repositories

| Key | Repository | Language | Test Framework | Default Tag |
| --- | --- | --- | --- | --- |
| `click` | `https://github.com/pallets/click` | Python | pytest | `8.1.8` |
| `zod` | `https://github.com/colinhacks/zod` | TypeScript | Vitest | `v3.24.2` |
| `jsoncpp` | `https://github.com/open-source-parsers/jsoncpp` | C++ | CMake & ctest | `1.9.6` |

## Setup & Running Locally

1. Configure environment secrets:
   - `GEMINI_API_KEY`: Required for AI feature discovery, specification, patch, and test generation.
   - Optional: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`.
2. Install dependencies and start the full-stack server on port `3000`:
   ```bash
   npm install
   npm run dev
   ```
3. Run the verification suite:
   ```bash
   npm run lint
   npm run build
   ```

## Generated Harbor 0.25.x Package Layout

Each generated task is exported to `generated_tasks/<repo>/task_001/`:

```
task_001/
  instruction.md
  task.toml
  solution/
    solution.patch
  tests/
    test_feature_task_001.*
    fail_to_pass.json
    pass_to_pass.json
    test_runner.sh
  environment/
    Dockerfile
```

To execute with Harbor CLI (0.25.x) on a Docker-enabled host:

```bash
harbor run -p generated_tasks/click/task_001 -a nop -k 1 -o ./harbor_out/nop --no-delete -y
harbor run -p generated_tasks/click/task_001 -a oracle -k 1 -o ./harbor_out/oracle --no-delete -y
```
