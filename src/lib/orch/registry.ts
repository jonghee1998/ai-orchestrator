// Hub registry (docs/projects.json) bundled at build time: a project added there by a reviewed PR reaches the
// dashboard on the next deploy, so a new project needs no ORCH_REPOS change (2026-12-11).
import projects from "../../../docs/projects.json";
import { configuredRepos, registryRepos } from "./model";

export const REGISTRY_REPOS: readonly string[] = registryRepos(projects);

const LABELS = new Map(projects.projects.map((p) => [p.repo, p.label] as const));

/** 화면에 쓰는 짧은 프로젝트 이름(등록부 label). 등록부에 없는 저장소는 저장소 이름. */
export function projectLabel(repo: string): string {
  return LABELS.get(repo) ?? repo.split("/")[1] ?? repo;
}

/** The dashboard's repo list: env list plus the registry. API routes use this, never `configuredRepos(process.env)` alone. */
export function dashboardRepos(env: Readonly<Record<string, string | undefined>>): string[] {
  return configuredRepos(env, REGISTRY_REPOS);
}
