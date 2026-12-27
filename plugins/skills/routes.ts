export const PANEL_PATH = "library";
export const MY_SKILLS = "my-skills";
export const PERSONAL_PROJECT_ID = "proj_personal";
export const SKILLS_ROUTE_PATH = `/plugins/bb--skills/${PANEL_PATH}`;
export const SKILLS_LIBRARY_ROUTE_PATH = `${SKILLS_ROUTE_PATH}/${MY_SKILLS}`;

export type SkillsPage =
  | { kind: "browse" | "library" | "not-found" }
  | { kind: "registry" | "skill"; id: string };

export function parseSkillsPage(subPath: string): SkillsPage {
  if (subPath === "" || subPath === "registry") return { kind: "browse" };
  if (subPath === MY_SKILLS) return { kind: "library" };
  const slash = subPath.indexOf("/");
  if (slash < 1 || slash === subPath.length - 1) return { kind: "not-found" };
  const kind = subPath.slice(0, slash);
  if (kind !== "registry" && kind !== "skill") return { kind: "not-found" };
  try {
    return { kind, id: decodeURIComponent(subPath.slice(slash + 1)) };
  } catch {
    return { kind: "not-found" };
  }
}
