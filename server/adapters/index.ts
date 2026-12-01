import type { RepoKey } from "../security.ts";
import { ClickAdapter } from "./clickAdapter.ts";
import { JsonCppAdapter } from "./jsoncppAdapter.ts";
import type { RepoAdapter } from "./types.ts";
import { ZodAdapter } from "./zodAdapter.ts";

const adapters: Record<RepoKey, RepoAdapter> = {
  click: new ClickAdapter(),
  zod: new ZodAdapter(),
  jsoncpp: new JsonCppAdapter(),
};

export function getRepoAdapter(key: RepoKey): RepoAdapter {
  return adapters[key];
}
