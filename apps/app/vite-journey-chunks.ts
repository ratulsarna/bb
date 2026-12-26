import { readFileSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { normalizePath, parseAst } from "vite";

interface ModuleGraphInfo {
  code: string | null;
  exports: readonly string[];
  importedIds: readonly string[];
}

interface ModuleGraph {
  getModuleInfo(moduleId: string): ModuleGraphInfo | null;
}

export interface JourneyChunk {
  name: string;
  entries: readonly string[];
  sharedWith?: readonly string[];
  unionEntries?: boolean;
}

export interface JourneyChunkGroup {
  name: (moduleId: string, graph: ModuleGraph) => string | null;
  includeDependenciesRecursively?: boolean;
}

const EVERY_NAME = "*";
const ALL_NAMES: ReadonlySet<string> = new Set([EVERY_NAME]);

type SourceEdge =
  | { kind: "import"; names: ReadonlySet<string> }
  | { kind: "reexport"; locals: ReadonlyMap<string, string> }
  | { kind: "star" }
  | { kind: "namespace"; name: string };

type Edge = SourceEdge & { target: string };

interface ExportName {
  type: string;
  name?: string;
  value?: unknown;
}

function exportNameOf(node: ExportName): string {
  if (typeof node.name === "string") return node.name;
  if (typeof node.value === "string") return node.value;
  throw new Error(`Unsupported export name node ${node.type}`);
}

function sourceEdges(code: string): Map<string, SourceEdge[]> | null {
  let program;
  try {
    program = parseAst(code);
  } catch {
    return null;
  }
  const bySource = new Map<string, SourceEdge[]>();
  const add = (source: string, edge: SourceEdge) => {
    const edges = bySource.get(source);
    if (edges === undefined) bySource.set(source, [edge]);
    else edges.push(edge);
  };
  const isPureBarrel =
    program.body.length > 0 &&
    program.body.every(
      (node) =>
        node.type === "ImportDeclaration" ||
        node.type === "ExportAllDeclaration" ||
        (node.type === "ExportNamedDeclaration" && node.declaration === null),
    );
  const importedBindings = new Map<
    string,
    { source: string; imported: string }
  >();
  for (const node of program.body) {
    if (node.type === "ImportDeclaration") {
      if (isPureBarrel && node.specifiers.length > 0) {
        if (!bySource.has(node.source.value)) {
          bySource.set(node.source.value, []);
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportSpecifier") {
            importedBindings.set(specifier.local.name, {
              source: node.source.value,
              imported: exportNameOf(specifier.imported),
            });
          } else if (specifier.type === "ImportDefaultSpecifier") {
            importedBindings.set(specifier.local.name, {
              source: node.source.value,
              imported: "default",
            });
          } else {
            importedBindings.set(specifier.local.name, {
              source: node.source.value,
              imported: EVERY_NAME,
            });
          }
        }
        continue;
      }
      const names = new Set<string>();
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportSpecifier") {
          names.add(exportNameOf(specifier.imported));
        } else if (specifier.type === "ImportDefaultSpecifier") {
          names.add("default");
        } else {
          names.add(EVERY_NAME);
        }
      }
      add(node.source.value, {
        kind: "import",
        names: names.size === 0 ? ALL_NAMES : names,
      });
    } else if (node.type === "ExportNamedDeclaration" && node.source) {
      const locals = new Map<string, string>();
      for (const specifier of node.specifiers) {
        locals.set(
          exportNameOf(specifier.exported),
          exportNameOf(specifier.local),
        );
      }
      add(node.source.value, { kind: "reexport", locals });
    } else if (
      isPureBarrel &&
      node.type === "ExportNamedDeclaration" &&
      node.source === null
    ) {
      const localsBySource = new Map<string, Map<string, string>>();
      for (const specifier of node.specifiers) {
        const binding = importedBindings.get(exportNameOf(specifier.local));
        if (binding === undefined) continue;
        const exportedName = exportNameOf(specifier.exported);
        if (binding.imported === EVERY_NAME) {
          add(binding.source, { kind: "namespace", name: exportedName });
        } else {
          let locals = localsBySource.get(binding.source);
          if (locals === undefined) {
            locals = new Map<string, string>();
            localsBySource.set(binding.source, locals);
          }
          locals.set(exportedName, binding.imported);
        }
      }
      for (const [source, locals] of localsBySource) {
        add(source, { kind: "reexport", locals });
      }
    } else if (node.type === "ExportAllDeclaration") {
      add(
        node.source.value,
        node.exported === null
          ? { kind: "star" }
          : { kind: "namespace", name: exportNameOf(node.exported) },
      );
    }
  }
  return bySource;
}

function specifierNamesModule(specifier: string, moduleId: string): boolean {
  if (
    !specifier.startsWith(".") &&
    !specifier.startsWith("/") &&
    !specifier.startsWith("@/") &&
    !specifier.startsWith("@bb/") &&
    moduleId.includes("/node_modules/")
  ) {
    return true;
  }
  const segments = specifier.split("/").filter((segment) => segment !== "");
  const last = segments.at(-1);
  if (last === undefined || last === "." || last === "..") return true;
  const stem = basename(last, extname(last));
  return stem === "" || moduleId.includes(stem);
}

function readSourceFile(moduleId: string): string | null {
  const filePath = moduleId.split(/[?#]/, 1)[0];
  if (filePath === undefined || filePath === "" || filePath.startsWith("\0")) {
    return null;
  }
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function specifierMatchesTarget(specifier: string, moduleId: string): boolean {
  if (specifier.startsWith(".")) {
    const cleaned = specifier.replace(/^\.+(?:\/\.+)*/, "");
    const stem = cleaned.replace(/\.[^./]+$/, "");
    if (stem === "" || stem === "/") return false;
    return (
      moduleId.endsWith(cleaned) ||
      moduleId.includes(`${stem}.`) ||
      moduleId.includes(`${stem}/index.`)
    );
  }
  if (specifier.startsWith("@/")) {
    const cleaned = specifier.slice(2);
    const stem = cleaned.replace(/\.[^./]+$/, "");
    return (
      moduleId.includes(`/src/${stem}.`) ||
      moduleId.includes(`/src/${stem}/index.`) ||
      moduleId.endsWith(`/src/${cleaned}`)
    );
  }
  if (specifier.startsWith("@bb/")) {
    const [, pkg, ...rest] = specifier.split("/");
    if (pkg === undefined) return false;
    if (
      !moduleId.includes(`/packages/${pkg}/`) &&
      !moduleId.includes(`/@bb/${pkg}/`)
    ) {
      return false;
    }
    if (rest.length === 0) return true;
    const tail = rest.join("/").replace(/\.[^./]+$/, "");
    return moduleId.includes(`/${tail}.`) || moduleId.includes(`/${tail}/`);
  }
  if (!specifier.startsWith("/")) {
    const pkgParts = specifier.split("/");
    const pkgName = specifier.startsWith("@")
      ? pkgParts.slice(0, 2).join("/")
      : (pkgParts[0] ?? "");
    if (pkgName !== "" && moduleId.includes(`/node_modules/${pkgName}/`)) {
      const rest = pkgParts.slice(specifier.startsWith("@") ? 2 : 1).join("/");
      if (rest === "") return true;
      const tail = rest.replace(/\.[^./]+$/, "");
      return moduleId.includes(`/${tail}.`) || moduleId.includes(`/${tail}/`);
    }
  }
  return false;
}

function matchSourcesToImportedIds(
  sources: readonly string[],
  importedIds: readonly string[],
): Map<string, string> | null {
  if (
    sources.length === importedIds.length &&
    sources.every((source, index) =>
      specifierNamesModule(source, importedIds[index] ?? ""),
    )
  ) {
    return new Map(
      importedIds.map((target, index) => [target, sources[index]!] as const),
    );
  }
  const matched = new Map<string, string>();
  for (const target of importedIds) {
    const hits = sources.filter((source) =>
      specifierMatchesTarget(source, target),
    );
    if (hits.length === 1) {
      matched.set(target, hits[0]!);
    }
  }
  return matched.size > 0 ? matched : null;
}

function moduleEdges(moduleId: string, info: ModuleGraphInfo): Edge[] {
  const importedIds = info.importedIds.filter((id) => !id.startsWith("\0"));
  const conservative = importedIds.map((target): Edge => ({
    kind: "import",
    target,
    names: ALL_NAMES,
  }));
  const code = info.code ?? readSourceFile(moduleId);
  if (code === null) return conservative;
  const bySource = sourceEdges(code);
  if (bySource === null) return conservative;
  const sources = [...bySource.keys()];
  const matched = matchSourcesToImportedIds(sources, importedIds);
  if (matched === null) return conservative;
  return importedIds.flatMap((target) => {
    const source = matched.get(target);
    if (source === undefined) {
      return [{ kind: "import", target, names: ALL_NAMES } satisfies Edge];
    }
    return (bySource.get(source) ?? []).map((edge): Edge => ({
      ...edge,
      target,
    }));
  });
}

function requests(names: ReadonlySet<string>, name: string): boolean {
  return names.has(EVERY_NAME) || names.has(name);
}

function newNames(
  requested: ReadonlySet<string> | undefined,
  names: ReadonlySet<string>,
): ReadonlySet<string> {
  if (requested === undefined) return names;
  if (requested.has(EVERY_NAME)) return new Set();
  if (names.has(EVERY_NAME)) return ALL_NAMES;
  return new Set([...names].filter((name) => !requested.has(name)));
}

function moduleClosure(
  graph: ModuleGraph,
  edgesOf: (moduleId: string, info: ModuleGraphInfo) => Edge[],
  entry: string,
): Set<string> {
  const requested = new Map<string, Set<string>>();
  const pending: [string, ReadonlySet<string>][] = [[entry, ALL_NAMES]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [id, names] = next;
    if (id.startsWith("\0")) continue;
    const previous = requested.get(id);
    const added = newNames(previous, names);
    if (previous !== undefined && added.size === 0) continue;
    if (previous === undefined) requested.set(id, new Set(added));
    else for (const name of added) previous.add(name);
    const info = graph.getModuleInfo(id);
    if (info === null) {
      if (id === entry) throw new Error(`Missing journey entry ${entry}`);
      continue;
    }
    for (const edge of edgesOf(id, info)) {
      if (edge.kind === "import") {
        if (previous === undefined) pending.push([edge.target, edge.names]);
      } else if (edge.kind === "reexport") {
        const forwarded = new Set<string>();
        for (const [exported, local] of edge.locals) {
          if (requests(added, exported)) forwarded.add(local);
        }
        if (forwarded.size > 0) pending.push([edge.target, forwarded]);
      } else if (edge.kind === "namespace") {
        if (requests(added, edge.name)) pending.push([edge.target, ALL_NAMES]);
      } else if (added.has(EVERY_NAME)) {
        pending.push([edge.target, ALL_NAMES]);
      } else {
        const exported = graph.getModuleInfo(edge.target)?.exports;
        const forwarded = new Set(
          [...added].filter(
            (name) =>
              name !== "default" &&
              (exported === undefined || exported.includes(name)),
          ),
        );
        if (forwarded.size > 0) pending.push([edge.target, forwarded]);
      }
    }
  }
  return new Set(requested.keys());
}

export function assignJourneyChunks(
  graph: ModuleGraph,
  journeys: readonly JourneyChunk[],
): Map<string, string> {
  const edges = new Map<string, Edge[]>();
  const edgesOf = (moduleId: string, info: ModuleGraphInfo) => {
    let moduleEdgeList = edges.get(moduleId);
    if (moduleEdgeList === undefined) {
      moduleEdgeList = moduleEdges(moduleId, info);
      edges.set(moduleId, moduleEdgeList);
    }
    return moduleEdgeList;
  };
  const closures = new Map<string, Set<string>>();
  const closureOf = (entry: string) => {
    let closure = closures.get(entry);
    if (closure === undefined) {
      closure = moduleClosure(graph, edgesOf, entry);
      closures.set(entry, closure);
    }
    return closure;
  };
  const primaryJourneyEntries = new Set(
    journeys
      .filter((journey) => journey.sharedWith === undefined)
      .flatMap((journey) => journey.entries),
  );
  const assignment = new Map<string, string>();
  for (const journey of journeys) {
    const entryClosures = journey.entries.map(closureOf);
    if (entryClosures.length === 0) continue;
    const candidates = journey.unionEntries
      ? new Set(entryClosures.flatMap((closure) => [...closure]))
      : entryClosures[0]!;
    const sharedUnion =
      journey.sharedWith === undefined
        ? null
        : new Set(journey.sharedWith.flatMap((entry) => [...closureOf(entry)]));
    for (const moduleId of candidates) {
      if (assignment.has(moduleId)) continue;
      if (sharedUnion !== null) {
        if (primaryJourneyEntries.has(moduleId) || !sharedUnion.has(moduleId)) {
          continue;
        }
      }
      if (
        journey.unionEntries ||
        entryClosures.every((closure) => closure.has(moduleId))
      ) {
        assignment.set(moduleId, journey.name);
      }
    }
  }
  return assignment;
}

export function journeyChunkGroups(
  rootDir: string,
  journeys: readonly JourneyChunk[],
): JourneyChunkGroup[] {
  const resolveEntry = (entry: string) =>
    normalizePath(resolve(rootDir, entry));
  const absolute = journeys.map((journey) => ({
    name: journey.name,
    entries: journey.entries.map(resolveEntry),
    ...(journey.sharedWith !== undefined
      ? { sharedWith: journey.sharedWith.map(resolveEntry) }
      : {}),
    ...(journey.unionEntries ? { unionEntries: true } : {}),
  }));
  let assignment: Map<string, string> | undefined;
  const chunkOf = (moduleId: string, graph: ModuleGraph) => {
    assignment ??= assignJourneyChunks(graph, absolute);
    return assignment.get(moduleId);
  };
  const uniqueNames = [...new Set(journeys.map((journey) => journey.name))];
  return uniqueNames.map((name) => ({
    name: (moduleId, graph) =>
      chunkOf(moduleId, graph) === name ? name : null,
    includeDependenciesRecursively: false,
  }));
}
