import type { MasterRouterResult, MasterRouterSelection } from "@gemini-local-bridge/shared";

export function buildDefaultRouterSelection(result: MasterRouterResult): MasterRouterSelection {
  const agentCap = result.tier === 1 ? 0 : result.tier === 2 ? 2 : 5;
  return {
    skills: [
      ...result.core_pipeline.map((c) => c.name),
      ...result.domain_skills.map((d) => d.name),
    ],
    agents: result.agents.slice(0, agentCap).map((a) => a.name),
  };
}

export function selectAllRouterSkills(result: MasterRouterResult): string[] {
  return [
    ...result.core_pipeline.map((c) => c.name),
    ...result.domain_skills.map((d) => d.name),
  ];
}

export function selectCardSkillsOnly(result: MasterRouterResult): string[] {
  return [
    ...result.core_pipeline.filter((c) => c.read_mode === "card").map((c) => c.name),
    ...result.domain_skills.filter((d) => d.read_mode === "card").map((d) => d.name),
  ];
}

export function selectFullReadSkillsOnly(result: MasterRouterResult): string[] {
  return [
    ...result.core_pipeline.filter((c) => c.read_mode !== "card").map((c) => c.name),
    ...result.domain_skills.filter((d) => d.read_mode !== "card").map((d) => d.name),
  ];
}

export function toggleItemInList(list: string[], name: string): string[] {
  return list.includes(name) ? list.filter((x) => x !== name) : [...list, name];
}
