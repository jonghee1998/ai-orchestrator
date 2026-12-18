// Hub registry (docs/projects.json) bundled at build time: a project added there by a reviewed PR reaches the
// dashboard on the next deploy, so a new project needs no ORCH_REPOS change (2026-12-11).
import projects from "../../../docs/projects.json";
import { configuredRepos, registryRepos } from "./model";

export const REGISTRY_REPOS: readonly string[] = registryRepos(projects);

/** The dashboard's repo list: env list plus the registry. API routes use this, never `configuredRepos(process.env)` alone. */
export function dashboardRepos(env: Readonly<Record<string, string | undefined>>): string[] {
  return configuredRepos(env, REGISTRY_REPOS);
}
