import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, type TestContext } from "vitest";
import {
  copyWorktreeIncludeFiles,
  WORKTREE_INCLUDE_FILE_NAME,
} from "./worktree-include.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  return result.stdout;
}

async function createRepoPair(onTestFinished: TestContext["onTestFinished"]) {
  const root = await mkdtemp(path.join(tmpdir(), "bb-worktree-include-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, "source");
  const targetPath = path.join(root, "target");
  await mkdir(sourcePath, { recursive: true });
  await mkdir(targetPath, { recursive: true });
  await git(sourcePath, "init", "-b", "main");
  await writeFile(path.join(sourcePath, "README.md"), "hello\n");
  await git(sourcePath, "add", "README.md");
  await git(sourcePath, "commit", "-m", "initial");
  return { root, sourcePath, targetPath };
}

describe("copyWorktreeIncludeFiles", () => {
  it("returns ran=false when .worktreeinclude is missing or has no patterns", async ({
    onTestFinished,
  }) => {
    const { sourcePath, targetPath } = await createRepoPair(onTestFinished);
    expect(await copyWorktreeIncludeFiles({ sourcePath, targetPath })).toEqual({
      ran: false,
      copied: [],
      skipped: [],
    });

    await writeFile(
      path.join(sourcePath, WORKTREE_INCLUDE_FILE_NAME),
      "# comment only\n\n   \n",
    );
    expect(await copyWorktreeIncludeFiles({ sourcePath, targetPath })).toEqual({
      ran: false,
      copied: [],
      skipped: [],
    });
  });

  it("copies many nested ignored files with bounded concurrency in deterministic order", async ({
    onTestFinished,
  }) => {
    const { sourcePath, targetPath } = await createRepoPair(onTestFinished);
    await writeFile(
      path.join(sourcePath, WORKTREE_INCLUDE_FILE_NAME),
      ".env*\ncache/**\n",
    );

    const expected: string[] = [];
    for (let index = 0; index < 48; index += 1) {
      const bucket = String(index % 6).padStart(2, "0");
      const name = String(index).padStart(3, "0");
      const relativePath =
        index < 4 ? `.env.${name}` : `cache/dir-${bucket}/file-${name}.txt`;
      const fullPath = path.join(sourcePath, relativePath);
      await mkdir(path.dirname(fullPath), { recursive: true });
      await writeFile(fullPath, `payload-${name}`);
      expected.push(relativePath);
    }
    expected.sort();

    const result = await copyWorktreeIncludeFiles({ sourcePath, targetPath });
    expect(result).toEqual({
      ran: true,
      copied: expected,
      skipped: [],
    });

    for (const relativePath of expected) {
      expect(await readFile(path.join(targetPath, relativePath), "utf8")).toBe(
        await readFile(path.join(sourcePath, relativePath), "utf8"),
      );
    }
  });

  it("preserves exact skip reasons for symlinks, existing target files, and escaping destinations", async ({
    onTestFinished,
  }) => {
    const { root, sourcePath, targetPath } =
      await createRepoPair(onTestFinished);
    const outsideDir = path.join(root, "outside");
    await mkdir(outsideDir, { recursive: true });
    await writeFile(
      path.join(sourcePath, WORKTREE_INCLUDE_FILE_NAME),
      "items/**\n",
    );

    await mkdir(path.join(sourcePath, "items", "escaped"), { recursive: true });
    await writeFile(path.join(sourcePath, "items", "a-copy.txt"), "copy-me");
    await writeFile(
      path.join(sourcePath, "items", "b-existing.txt"),
      "from-source",
    );
    await symlink(
      path.join(sourcePath, "items", "a-copy.txt"),
      path.join(sourcePath, "items", "c-link.txt"),
    );
    await writeFile(
      path.join(sourcePath, "items", "escaped", "d-out.txt"),
      "do-not-write",
    );

    await mkdir(path.join(targetPath, "items"), { recursive: true });
    await writeFile(
      path.join(targetPath, "items", "b-existing.txt"),
      "keep-existing",
    );
    await symlink(outsideDir, path.join(targetPath, "items", "escaped"));

    const result = await copyWorktreeIncludeFiles({ sourcePath, targetPath });
    expect(result).toEqual({
      ran: true,
      copied: ["items/a-copy.txt"],
      skipped: [
        "items/b-existing.txt: already exists in the worktree",
        "items/c-link.txt: symlink",
        "items/escaped/d-out.txt: destination escapes the worktree",
      ],
    });
    expect(
      await readFile(path.join(targetPath, "items", "a-copy.txt"), "utf8"),
    ).toBe("copy-me");
    expect(
      await readFile(path.join(targetPath, "items", "b-existing.txt"), "utf8"),
    ).toBe("keep-existing");
  });

  it("aborts cleanly when the signal is already cancelled", async ({
    onTestFinished,
  }) => {
    const { sourcePath, targetPath } = await createRepoPair(onTestFinished);
    await writeFile(
      path.join(sourcePath, WORKTREE_INCLUDE_FILE_NAME),
      "*.env\n",
    );
    await writeFile(path.join(sourcePath, "local.env"), "SECRET=1");

    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(
      copyWorktreeIncludeFiles({
        sourcePath,
        targetPath,
        signal: controller.signal,
      }),
    ).rejects.toThrow("Environment setup was cancelled");
  });
});
