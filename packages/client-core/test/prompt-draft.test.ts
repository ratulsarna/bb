import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  promptTextMentionSchema,
  type PromptMentionResource,
} from "@bb/domain";
import { uploadedPromptAttachmentSchema } from "@bb/server-contract/prompt-attachments";
import { z } from "zod";
import {
  emptyPromptDraftState,
  getProjectStoredPromptAttachmentPaths,
  mergeUnsentPromptDraft,
  parsePromptDraftStorage,
  promptDraftToInput,
  promptInputToDraft,
  serializePromptDraftStorage,
} from "../src/prompt/prompt-draft.js";

describe("prompt draft helpers", () => {
  it("drops invalid legacy raw text drafts", () => {
    const parsed = parsePromptDraftStorage("Investigate flaky login redirect");
    expect(parsed).toEqual({
      text: "",
      mentions: [],
      attachments: [],
    });
  });

  it("treats a stored zero attachment size as unknown", () => {
    const parsed = parsePromptDraftStorage(
      JSON.stringify({
        text: "",
        attachments: [
          {
            type: "localFile",
            path: "/tmp/spec.md",
            name: "spec.md",
            sizeBytes: 0,
          },
        ],
      }),
    );

    expect(parsed.attachments).toEqual([
      { type: "localFile", path: "/tmp/spec.md", name: "spec.md" },
    ]);
    expect(promptDraftToInput(parsed)).toEqual([
      { type: "localFile", path: "/tmp/spec.md", name: "spec.md" },
    ]);
  });

  it("preserves portable attachments through history conversion and persisted drafts", () => {
    const input = [
      {
        type: "localImage" as const,
        path: "shot.png",
        sourceProjectId: "proj_source",
      },
      {
        type: "localFile" as const,
        path: "notes.txt",
        name: "notes.txt",
        sizeBytes: 5,
        mimeType: "text/plain",
        sourceProjectId: "proj_other",
      },
      {
        type: "localFile" as const,
        path: "/tmp/report.txt",
        name: "report.txt",
        hostId: "host_1",
      },
    ];
    const restored = parsePromptDraftStorage(
      serializePromptDraftStorage(promptInputToDraft(input)),
    );

    expect(promptDraftToInput(restored)).toEqual(input);
    expect(
      getProjectStoredPromptAttachmentPaths([
        ...restored.attachments,
        {
          type: "localFile",
          path: "legacy.txt",
          name: "legacy.txt",
          sizeBytes: 1,
        },
      ]),
    ).toEqual(["legacy.txt"]);
  });

  it("keeps attachment mentions only while their attachment is in the draft", () => {
    const text = "Compare @Pasted text.txt with @Pasted text 2.txt";
    const attached = {
      kind: "attachment" as const,
      path: "Pasted-text-1.txt",
      label: "Pasted text.txt",
    };
    const removed = {
      kind: "attachment" as const,
      path: "Pasted-text-2.txt",
      label: "Pasted text 2.txt",
    };
    const input = promptDraftToInput({
      text,
      mentions: [
        { start: 8, end: 24, resource: attached },
        { start: 30, end: 48, resource: removed },
      ],
      attachments: [
        {
          type: "localFile",
          path: "Pasted-text-1.txt",
          name: "Pasted text.txt",
        },
      ],
    });

    expect(input[0]).toEqual({
      type: "text",
      text,
      mentions: [{ start: 8, end: 24, resource: attached }],
    });
  });

  it("sends no size for an unknown or zero-size placeholder attachment", () => {
    const input = promptDraftToInput({
      text: "",
      mentions: [],
      attachments: [
        { type: "localFile", path: "uploads/spec.md", name: "spec.md" },
        {
          type: "localFile",
          path: "uploads/plugin.md",
          name: "plugin.md",
          sizeBytes: 0,
        },
      ],
    });

    expect(input).toEqual([
      { type: "localFile", path: "uploads/spec.md", name: "spec.md" },
      { type: "localFile", path: "uploads/plugin.md", name: "plugin.md" },
    ]);
  });

  it("keeps visible mention ranges when trailing trim clips mention whitespace", () => {
    const resource: PromptMentionResource = {
      kind: "thread",
      threadId: "thr_parent",
      label: "Prompt UX thread",
    };
    const text = "  Ask @manager   ";
    const token = "@manager";
    const start = text.indexOf(token);
    if (start < 0) {
      throw new Error("Expected mention token in test text");
    }

    const input = promptDraftToInput({
      text,
      mentions: [
        {
          start,
          end: text.length,
          resource,
        },
      ],
      attachments: [],
    });

    expect(input).toEqual([
      {
        type: "text",
        text: "Ask @manager",
        mentions: [
          {
            start: "Ask ".length,
            end: "Ask @manager".length,
            resource,
          },
        ],
      },
    ]);
  });

  it("maps prompt input back to an editable draft", () => {
    const draft = promptInputToDraft([
      { type: "text", text: "Investigate", mentions: [] },
      { type: "image", url: "https://example.com/image.png" },
      { type: "localImage", path: "/tmp/screenshot.png" },
      {
        type: "localFile",
        path: "/tmp/spec.md",
        name: "spec.md",
        sizeBytes: 42,
        mimeType: "text/markdown",
      },
    ]);

    expect(draft).toEqual({
      text: "Investigate",
      mentions: [],
      attachments: [
        {
          type: "localImage",
          path: "/tmp/screenshot.png",
          name: "screenshot.png",
        },
        {
          type: "localFile",
          path: "/tmp/spec.md",
          name: "spec.md",
          sizeBytes: 42,
          mimeType: "text/markdown",
        },
      ],
    });
  });
});

describe("mergeUnsentPromptDraft", () => {
  const threadMention = {
    start: 0,
    end: 5,
    resource: { kind: "thread" as const, threadId: "thr_a", label: "a.ts" },
  };
  const spec = {
    type: "localFile" as const,
    path: "uploads/spec.md",
    name: "spec.md",
  };
  const log = {
    type: "localFile" as const,
    path: "uploads/log.txt",
    name: "log.txt",
  };

  it("restores the unsent draft into an empty composer", () => {
    const unsent = { text: "sent", mentions: [], attachments: [spec] };
    expect(mergeUnsentPromptDraft(unsent, emptyPromptDraftState())).toBe(
      unsent,
    );
  });

  it("puts the unsent draft ahead of newer text and keeps both mention sets aligned", () => {
    const merged = mergeUnsentPromptDraft(
      { text: "@a.ts fix it", mentions: [threadMention], attachments: [spec] },
      {
        text: "@a.ts then this",
        mentions: [threadMention],
        attachments: [log, spec],
      },
    );

    expect(merged).toEqual({
      text: "@a.ts fix it\n\n@a.ts then this",
      mentions: [threadMention, { ...threadMention, start: 14, end: 19 }],
      attachments: [spec, log],
    });
    expect(merged.text.slice(14, 19)).toBe("@a.ts");
  });

  it("keeps attachment-only drafts without inserting a separator", () => {
    expect(
      mergeUnsentPromptDraft(
        { text: "", mentions: [], attachments: [spec] },
        { text: "newer", mentions: [], attachments: [] },
      ),
    ).toEqual({ text: "newer", mentions: [], attachments: [spec] });
  });

  it("does not duplicate a draft the composer already holds", () => {
    const current = { text: "same", mentions: [], attachments: [] };
    expect(
      mergeUnsentPromptDraft(
        { text: "same", mentions: [], attachments: [] },
        current,
      ),
    ).toBe(current);
  });
});

describe("parsePromptDraftStorage parity", () => {
  const draftAttachmentFields = uploadedPromptAttachmentSchema
    .omit({ sourceProjectId: true })
    .extend({ sizeBytes: z.number().nonnegative().optional() });
  const zodAttachmentSchema = z.union([
    draftAttachmentFields.extend({
      hostId: z.string().min(1),
      sourceProjectId: z.undefined().optional(),
    }),
    draftAttachmentFields.extend({
      sourceProjectId: z.string().min(1).optional(),
      hostId: z.undefined().optional(),
    }),
  ]);
  const zodStorageSchema = z.object({
    text: z.string().default(""),
    mentions: z
      .array(z.unknown())
      .default([])
      .transform((items) =>
        items.flatMap((item) => {
          const result = promptTextMentionSchema.safeParse(item);
          return result.success ? [result.data] : [];
        }),
      ),
    attachments: z
      .array(z.unknown())
      .default([])
      .transform((items) =>
        items.flatMap((item) => {
          const result = zodAttachmentSchema.safeParse(item);
          if (!result.success) return [];
          const { sizeBytes, ...attachment } = result.data;
          return [
            sizeBytes === undefined || sizeBytes === 0
              ? attachment
              : { ...attachment, sizeBytes },
          ];
        }),
      ),
  });

  it("matches Zod storage schema across every mention kind, attachment branch, and invalid payload", () => {
    const cases: unknown[] = [
      {},
      { text: "hello" },
      { text: 123 },
      { text: "bad mentions", mentions: "nope" },
      { text: "bad attachments", attachments: {} },
      [],
      null,
      {
        text: "all mentions",
        mentions: [
          {
            start: 0,
            end: 4,
            resource: { kind: "thread", threadId: "thr_1", label: "t1" },
          },
          {
            start: 0,
            end: 4,
            resource: {
              kind: "thread",
              threadId: "thr_1",
              projectId: "proj_1",
              label: "t1",
              extra: true,
            },
          },
          {
            start: 1,
            end: 5,
            resource: { kind: "project", projectId: "proj_1", label: "p1" },
          },
          {
            start: 1,
            end: 5,
            resource: { kind: "section", sectionId: "sec_1", label: "s1" },
          },
          {
            start: 1,
            end: 5,
            resource: { kind: "folder", folderId: "sec_legacy", label: "old" },
          },
          {
            start: 1,
            end: 5,
            resource: {
              kind: "path",
              source: "workspace",
              entryKind: "file",
              path: "a.ts",
              label: "a.ts",
            },
          },
          {
            start: 1,
            end: 5,
            resource: {
              kind: "path",
              source: "thread-storage",
              entryKind: "directory",
              path: "dir",
              label: "dir",
            },
          },
          {
            start: 0,
            end: 6,
            resource: {
              kind: "command",
              trigger: "/",
              name: "plan",
              source: "command",
              origin: "builtin",
              label: "/plan",
              argumentHint: null,
            },
          },
          {
            start: 0,
            end: 6,
            resource: {
              kind: "command",
              trigger: "$",
              name: "skill",
              source: "skill",
              origin: "project",
              label: "$skill",
              argumentHint: "arg",
            },
          },
          {
            start: 0,
            end: 4,
            resource: {
              kind: "plugin",
              pluginId: "plg",
              itemId: "it",
              label: "item",
              icon: null,
            },
          },
          {
            start: 0,
            end: 4,
            resource: {
              kind: "plugin",
              pluginId: "plg",
              itemId: "it",
              label: "item",
              icon: "Sparkles",
            },
          },
          {
            start: 0,
            end: 4,
            resource: { kind: "attachment", path: "a.txt", label: "a.txt" },
          },
          {
            start: -1,
            end: 2,
            resource: { kind: "attachment", path: "a", label: "a" },
          },
          {
            start: 0,
            end: 1.5,
            resource: { kind: "attachment", path: "a", label: "a" },
          },
          { start: 0, end: 1, resource: { kind: "unknown", label: "bad" } },
          {
            start: 0,
            end: 1,
            resource: { kind: "folder", folderId: 5, label: "bad" },
          },
          {
            start: 0,
            end: 1,
            resource: {
              kind: "command",
              trigger: "!",
              name: "x",
              source: "skill",
              origin: "user",
              label: "x",
              argumentHint: null,
            },
          },
          null,
        ],
        attachments: [
          { type: "localFile", path: "a.txt", name: "a.txt" },
          { type: "localFile", path: "b.txt", name: "b.txt", sizeBytes: 0 },
          {
            type: "localImage",
            path: "c.png",
            name: "c.png",
            sizeBytes: 120,
            mimeType: "image/png",
            sourceProjectId: "proj_1",
            extra: "stripped",
          },
          {
            type: "localFile",
            path: "d.txt",
            name: "d.txt",
            hostId: "host_1",
          },
          {
            type: "localFile",
            path: "both.txt",
            name: "both.txt",
            hostId: "host_1",
            sourceProjectId: "proj_1",
          },
          {
            type: "localFile",
            path: "empty-host.txt",
            name: "empty-host.txt",
            hostId: "",
          },
          {
            type: "localFile",
            path: "empty-proj.txt",
            name: "empty-proj.txt",
            sourceProjectId: "",
          },
          {
            type: "localFile",
            path: "neg.txt",
            name: "neg.txt",
            sizeBytes: -1,
          },
          { type: "invalid", path: "x", name: "x" },
          null,
        ],
      },
    ];

    for (const candidate of cases) {
      const raw = JSON.stringify(candidate);
      const zodParsed = zodStorageSchema.safeParse(JSON.parse(raw));
      const expected = zodParsed.success
        ? zodParsed.data
        : emptyPromptDraftState();
      expect(parsePromptDraftStorage(raw), raw).toEqual(expected);
    }
  });

  it("keeps prompt-draft.ts free of runtime imports", () => {
    const source = readFileSync(
      new URL("../src/prompt/prompt-draft.ts", import.meta.url),
      "utf8",
    );
    expect([...source.matchAll(/^import\s+(?!type\b)/gm)]).toEqual([]);
  });
});
