import { ApiError } from "../../errors.js";
import { createAsyncTtlMemo } from "@bb/async-cache";
import type {
  RegistryPagination,
  RegistryRanking,
  RegistrySkill,
  RegistrySkillDetail,
  RegistrySkillFile,
  RegistrySkillsPage,
} from "@bb/server-contract";
import {
  githubRepoForSource,
  hasLoadableSkillContent,
  isApiSkill,
  isRecord,
  parsePublicDetailSkill,
  parsePublicDirectorySkills,
  parsePublicSkillMarkdown,
  parseRegistryDetailFiles,
  parseRegistrySkillId,
  hasUnsafePathSegment,
  REGISTRY_DETAIL_FILE_SIZE_LIMIT,
  registrySkillUrl,
  SKILLS_BASE_URL,
  type SkillsApiPage,
} from "./registry-parse.js";

const MAX_SEARCH_RESULTS = 200;
const GITHUB_SKILL_PATH_CACHE_TTL_MS = 30 * 60 * 1000;
const GITHUB_SKILL_PATH_CACHE_MAX_ENTRIES = 64;
const GITHUB_SKILL_PATH_CACHE_MAX_BYTES = 8 * 1024 * 1024;
const GITHUB_SKILL_PATH_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const GITHUB_REPOSITORY_STARS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const GITHUB_REPOSITORY_STARS_FAILURE_TTL_MS = 5 * 60 * 1000;
const GITHUB_REPOSITORY_STARS_CACHE_MAX_ENTRIES = 1_024;
const REGISTRY_ENTRY_CACHE_TTL_MS = 30 * 60 * 1000;
const REGISTRY_ENTRY_CACHE_MAX_ENTRIES = 512;
const REGISTRY_DETAIL_CACHE_TTL_MS = 30 * 60 * 1000;
const REGISTRY_DETAIL_CACHE_MAX_ENTRIES = 256;
const REGISTRY_DETAIL_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const REGISTRY_DETAIL_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const REGISTRY_FETCH_TIMEOUT_MS = 10_000;

function estimateSkillDetailBytes(detail: RegistrySkillDetail): number {
  let bytes =
    256 +
    (detail.id.length +
      detail.source.length +
      detail.skillId.length +
      (detail.hash?.length ?? 0)) *
      2;
  if (detail.files !== null) {
    for (const file of detail.files) {
      bytes += 96 + (file.path.length + file.contents.length) * 2;
    }
  }
  return bytes;
}

function estimateStringListBytes(paths: readonly string[]): number {
  let bytes = 64;
  for (const path of paths) {
    bytes += 48 + path.length * 2;
  }
  return bytes;
}

const registryDetailCache = new Map<
  string,
  { bytes: number; detail: RegistrySkillDetail; expiresAt: number }
>();
let registryDetailCacheBytes = 0;

function deleteRegistryDetailCacheEntry(id: string): void {
  const existing = registryDetailCache.get(id);
  if (existing === undefined) return;
  registryDetailCache.delete(id);
  registryDetailCacheBytes -= existing.bytes;
}

function setRegistryDetailCacheEntry(
  id: string,
  detail: RegistrySkillDetail,
  now: number,
): void {
  for (const [key, entry] of registryDetailCache) {
    if (entry.expiresAt <= now) deleteRegistryDetailCacheEntry(key);
  }
  deleteRegistryDetailCacheEntry(id);
  const bytes = estimateSkillDetailBytes(detail);
  if (bytes > REGISTRY_DETAIL_CACHE_MAX_ENTRY_BYTES) return;
  while (
    registryDetailCache.size >= REGISTRY_DETAIL_CACHE_MAX_ENTRIES ||
    registryDetailCacheBytes + bytes > REGISTRY_DETAIL_CACHE_MAX_BYTES
  ) {
    const oldest = registryDetailCache.keys().next();
    if (oldest.done) break;
    deleteRegistryDetailCacheEntry(oldest.value);
  }
  registryDetailCache.set(id, {
    bytes,
    detail,
    expiresAt: now + REGISTRY_DETAIL_CACHE_TTL_MS,
  });
  registryDetailCacheBytes += bytes;
}

const registryEntryMemo = createAsyncTtlMemo<string, RegistrySkill>({
  ttlMs: REGISTRY_ENTRY_CACHE_TTL_MS,
  maxEntries: REGISTRY_ENTRY_CACHE_MAX_ENTRIES,
});
const githubSkillPathMemo = createAsyncTtlMemo<string, string[]>({
  ttlMs: GITHUB_SKILL_PATH_CACHE_TTL_MS,
  maxEntries: GITHUB_SKILL_PATH_CACHE_MAX_ENTRIES,
  maxBytes: GITHUB_SKILL_PATH_CACHE_MAX_BYTES,
  maxEntryBytes: GITHUB_SKILL_PATH_CACHE_MAX_ENTRY_BYTES,
  measureBytes: estimateStringListBytes,
});
const githubRepositoryStarsCache = new Map<
  string,
  { stars: number | null; expiresAt: number }
>();
const githubRepositoryStarsRequests = new Map<string, Promise<number | null>>();

function setGithubRepositoryStarsCacheEntry(
  cacheKey: string,
  stars: number | null,
  now: number,
): void {
  for (const [key, entry] of githubRepositoryStarsCache) {
    if (entry.expiresAt <= now) githubRepositoryStarsCache.delete(key);
  }
  githubRepositoryStarsCache.delete(cacheKey);
  while (
    githubRepositoryStarsCache.size >= GITHUB_REPOSITORY_STARS_CACHE_MAX_ENTRIES
  ) {
    const oldest = githubRepositoryStarsCache.keys().next();
    if (oldest.done) break;
    githubRepositoryStarsCache.delete(oldest.value);
  }
  githubRepositoryStarsCache.set(cacheKey, {
    stars,
    expiresAt:
      now +
      (stars === null
        ? GITHUB_REPOSITORY_STARS_FAILURE_TTL_MS
        : GITHUB_REPOSITORY_STARS_CACHE_TTL_MS),
  });
}

function registryFetch(
  input: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(input, {
    ...init,
    signal: AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS),
  });
}

async function fetchRegistryJson(url: URL): Promise<SkillsApiPage | null> {
  const token = process.env.VERCEL_OIDC_TOKEN;
  if (!token) return null;
  const response = await registryFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as {
    data?: unknown;
    count?: unknown;
    pagination?: unknown;
  } | null;
  if (!Array.isArray(body?.data)) return null;
  const skills = body.data.filter(isApiSkill);
  const pagination = isRecord(body.pagination) ? body.pagination : null;
  const total =
    pagination && typeof pagination.total === "number"
      ? pagination.total
      : typeof body.count === "number"
        ? body.count
        : skills.length;
  const hasMore =
    pagination && typeof pagination.hasMore === "boolean"
      ? pagination.hasMore
      : false;
  return { skills, total, hasMore };
}

async function fetchAuthenticatedRegistryDetail(
  source: string,
  skillId: string,
): Promise<RegistrySkillDetail | null> {
  const token = process.env.VERCEL_OIDC_TOKEN;
  if (!token) return null;
  if (hasUnsafePathSegment(source) || hasUnsafePathSegment(skillId)) {
    throw new ApiError(
      400,
      "invalid_registry_source",
      "Invalid registry source",
    );
  }
  const id = `${source}/${skillId}`;
  const url = new URL(
    `/api/v1/skills/${id
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/")}`,
    SKILLS_BASE_URL,
  );
  const response = await registryFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  const body: unknown = await response.json().catch(() => null);
  if (!isRecord(body)) return null;
  const files = parseRegistryDetailFiles(body.files);
  if (body.files !== null && files === null) return null;
  return {
    id,
    source,
    skillId,
    hash: typeof body.hash === "string" ? body.hash : null,
    files,
  };
}

async function fetchGithubMarkdown(
  repo: string,
  filePath: string,
): Promise<RegistrySkillFile[] | null> {
  try {
    const encodedPath = filePath
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    const response = await registryFetch(
      `https://raw.githubusercontent.com/${repo}/HEAD/${encodedPath}`,
      { headers: { "user-agent": "bb-skills-registry" } },
    );
    if (!response.ok) return null;
    const contents = await response.text();
    return contents.length <= REGISTRY_DETAIL_FILE_SIZE_LIMIT
      ? [{ path: "SKILL.md", contents }]
      : null;
  } catch {
    return null;
  }
}

async function fetchGithubSkillMarkdown(
  source: string,
  skillId: string,
): Promise<RegistrySkillFile[] | null> {
  const repo = githubRepoForSource(source);
  if (repo === null) return null;
  const candidatePaths = [
    `skills/${skillId}/SKILL.md`,
    `.agents/skills/${skillId}/SKILL.md`,
    `.claude/skills/${skillId}/SKILL.md`,
    `.github/skills/${skillId}/SKILL.md`,
    `${skillId}/SKILL.md`,
  ];
  const candidates = await Promise.all(
    candidatePaths.map((candidatePath) =>
      fetchGithubMarkdown(repo, candidatePath),
    ),
  );
  const directMatch = candidates.find((candidate) => candidate !== null);
  if (directMatch) return directMatch;

  const repositoryPaths = await fetchGithubSkillPaths(repo).catch(() => null);
  if (repositoryPaths === null) return null;
  const normalizedSkillId = skillId.toLowerCase();
  const nestedPath = repositoryPaths
    .filter((path) => {
      const normalizedPath = path.replaceAll("\\", "/").toLowerCase();
      return (
        normalizedPath === `${normalizedSkillId}/skill.md` ||
        normalizedPath.endsWith(`/${normalizedSkillId}/skill.md`)
      );
    })
    .sort(
      (left, right) =>
        left.split("/").length - right.split("/").length ||
        left.localeCompare(right),
    )[0];
  if (!nestedPath) return null;

  return fetchGithubMarkdown(repo, nestedPath);
}

async function fetchPublicSkillMarkdown(
  source: string,
  skillId: string,
): Promise<RegistrySkillFile[] | null> {
  try {
    const response = await registryFetch(
      registrySkillUrl(`${source}/${skillId}`),
    );
    if (!response.ok) return null;
    return parsePublicSkillMarkdown(await response.text());
  } catch {
    return null;
  }
}

function fetchGithubSkillPaths(repo: string): Promise<string[]> {
  return githubSkillPathMemo.run(repo, async () => {
    const response = await registryFetch(
      `https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`,
      {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "bb-skills-registry",
        },
      },
    );
    if (!response.ok) {
      throw new Error(
        `GitHub tree request failed with HTTP ${response.status}`,
      );
    }
    const body: unknown = await response.json().catch(() => null);
    if (!isRecord(body) || !Array.isArray(body.tree)) {
      throw new Error("GitHub tree response is malformed");
    }
    return body.tree.flatMap((entry) =>
      isRecord(entry) && entry.type === "blob" && typeof entry.path === "string"
        ? [entry.path]
        : [],
    );
  });
}

export async function fetchRegistryRepositoryStars(
  source: string,
): Promise<number | null> {
  const repo = githubRepoForSource(source);
  if (repo === null) return null;
  const cacheKey = repo.toLowerCase();
  const cached = githubRepositoryStarsCache.get(cacheKey);
  if (cached !== undefined) {
    if (cached.expiresAt > Date.now()) {
      githubRepositoryStarsCache.delete(cacheKey);
      githubRepositoryStarsCache.set(cacheKey, cached);
      return cached.stars;
    }
    githubRepositoryStarsCache.delete(cacheKey);
  }

  const inFlight = githubRepositoryStarsRequests.get(cacheKey);
  if (inFlight) return inFlight;

  const cacheStars = (stars: number | null): number | null => {
    setGithubRepositoryStarsCacheEntry(cacheKey, stars, Date.now());
    return stars;
  };

  const request = (async () => {
    try {
      const response = await registryFetch(
        `https://api.github.com/repos/${repo}`,
        {
          headers: {
            accept: "application/vnd.github+json",
            "user-agent": "bb-skills-registry",
          },
        },
      );
      if (!response.ok) return cacheStars(null);
      const body: unknown = await response.json().catch(() => null);
      if (
        !isRecord(body) ||
        typeof body.stargazers_count !== "number" ||
        !Number.isInteger(body.stargazers_count) ||
        body.stargazers_count < 0
      ) {
        return cacheStars(null);
      }
      return cacheStars(body.stargazers_count);
    } catch {
      return cacheStars(null);
    } finally {
      githubRepositoryStarsRequests.delete(cacheKey);
    }
  })();
  githubRepositoryStarsRequests.set(cacheKey, request);
  return request;
}

export async function fetchRegistrySkillDetail(
  source: string,
  skillId: string,
): Promise<RegistrySkillDetail> {
  const id = `${source}/${skillId}`;
  const cached = registryDetailCache.get(id);
  if (cached !== undefined) {
    if (cached.expiresAt > Date.now()) {
      registryDetailCache.delete(id);
      registryDetailCache.set(id, cached);
      return cached.detail;
    }
    deleteRegistryDetailCacheEntry(id);
  }
  const authenticated = await fetchAuthenticatedRegistryDetail(source, skillId);
  const authenticatedIsLoadable =
    authenticated !== null && hasLoadableSkillContent(authenticated);
  const publicFiles = authenticatedIsLoadable
    ? null
    : ((await fetchGithubSkillMarkdown(source, skillId)) ??
      (await fetchPublicSkillMarkdown(source, skillId)));
  const detail = authenticatedIsLoadable
    ? authenticated
    : ({
        id,
        source,
        skillId,
        hash: null,
        files: publicFiles,
      } satisfies RegistrySkillDetail);
  setRegistryDetailCacheEntry(id, detail, Date.now());
  return detail;
}

async function fetchPublicDirectoryRecords(
  directoryPath: string,
): Promise<RegistrySkill[] | null> {
  try {
    const response = await registryFetch(`${SKILLS_BASE_URL}${directoryPath}`);
    if (!response.ok) return null;
    const skills = parsePublicDirectorySkills(await response.text());
    return skills.length === 0 ? null : skills;
  } catch {
    return null;
  }
}

async function fetchPublicDirectorySkills(
  query: string,
  page: number,
  perPage: number,
  ranking: RegistryRanking,
): Promise<RegistrySkillsPage> {
  const trending = ranking === "trending";
  let servedRanking = ranking;
  let skills = await fetchPublicDirectoryRecords(trending ? "/trending" : "/");
  if (skills === null && trending) {
    skills = await fetchPublicDirectoryRecords("/");
    if (skills !== null) servedRanking = "all-time";
  }
  if (skills === null) {
    throw new ApiError(
      503,
      "skills_registry_unavailable",
      "skills.sh is unavailable",
    );
  }
  const normalizedQuery = query.trim().toLowerCase();
  const filtered =
    normalizedQuery.length === 0
      ? skills
      : skills.filter(
          (skill) =>
            skill.name.toLowerCase().includes(normalizedQuery) ||
            skill.source.toLowerCase().includes(normalizedQuery),
        );
  const ranked =
    normalizedQuery.length === 0
      ? filtered
      : [...filtered].sort(
          (left, right) =>
            right.installs - left.installs ||
            left.name.localeCompare(right.name),
        );
  const supported = ranked.filter(
    (skill) => githubRepoForSource(skill.source) !== null,
  );
  const start = page * perPage;
  return {
    skills: supported.slice(start, start + perPage),
    pagination: {
      page,
      perPage,
      total: supported.length,
      hasMore: start + perPage < supported.length,
    },
    ranking: servedRanking,
  };
}

export async function listRegistrySkills(
  query: string,
  page: number,
  perPage: number,
): Promise<RegistrySkillsPage> {
  const normalizedQuery = query.trim();
  const ranking: RegistryRanking =
    normalizedQuery.length > 0 ? "all-time" : "trending";
  const apiUrl = new URL(
    normalizedQuery.length > 0 ? "/api/v1/skills/search" : "/api/v1/skills",
    SKILLS_BASE_URL,
  );
  if (normalizedQuery.length > 0) {
    apiUrl.searchParams.set("q", normalizedQuery);
    apiUrl.searchParams.set("limit", String(MAX_SEARCH_RESULTS));
  } else {
    apiUrl.searchParams.set("view", ranking);
    apiUrl.searchParams.set("page", String(page));
    apiUrl.searchParams.set("per_page", String(perPage));
  }
  const apiPage = await fetchRegistryJson(apiUrl);
  const publicPage = apiPage
    ? null
    : await fetchPublicDirectorySkills(normalizedQuery, page, perPage, ranking);
  const mappedApiSkills =
    apiPage?.skills.map((skill) => ({
      id: skill.id,
      source: skill.source,
      skillId: skill.slug,
      name: skill.name,
      installs: skill.installs,
      stars: null,
      installUrl: skill.installUrl,
      url: skill.url,
      topic: null,
      summary: null,
    })) ?? null;
  const start = page * perPage;
  const skills =
    mappedApiSkills === null
      ? (publicPage?.skills ?? [])
      : normalizedQuery.length > 0
        ? mappedApiSkills.slice(start, start + perPage)
        : mappedApiSkills;
  const fetchedTotal =
    normalizedQuery.length > 0 && mappedApiSkills !== null
      ? mappedApiSkills.length
      : (apiPage?.total ?? skills.length);
  const pagination =
    publicPage?.pagination ??
    ({
      page,
      perPage,
      total: fetchedTotal,
      hasMore:
        normalizedQuery.length > 0
          ? start + perPage < fetchedTotal
          : (apiPage?.hasMore ?? false),
    } satisfies RegistryPagination);
  return { skills, pagination, ranking: publicPage?.ranking ?? ranking };
}

export async function resolveRegistrySkillById(
  id: string,
): Promise<RegistrySkill> {
  const { source, skillId } = parseRegistrySkillId(id);
  return registryEntryMemo.run(id, async () => {
    const response = await registryFetch(registrySkillUrl(id));
    if (!response.ok) {
      throw new ApiError(
        404,
        "registry_skill_not_found",
        "Registry skill not found",
      );
    }
    const entry = parsePublicDetailSkill(
      await response.text(),
      id,
      source,
      skillId,
    );
    if (!entry) {
      throw new ApiError(
        404,
        "registry_skill_not_found",
        "Registry skill not found",
      );
    }
    return entry;
  });
}
