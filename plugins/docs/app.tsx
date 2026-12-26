import {
  definePluginApp,
  experimental_useAppPanel,
  useBbNavigate,
  type PluginMessageDirectiveProps,
} from "@get-bb/plugin-sdk/app";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";
import HtmlFile01Icon from "@hugeicons/core-free-icons/HtmlFile01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@/components/ui/button";
import { parseDocumentRef } from "./document-ref.js";
import { createLazySlot } from "./lazy-slot.js";

const LazyInlineDocument = createLazySlot(() =>
  import("./workspace.js").then((mod) => mod.InlineDocument),
);
const NotesPanel = createLazySlot(() =>
  import("./workspace.js").then((mod) => mod.NotesPanel),
);
const NotesNavigationPanel = createLazySlot(() =>
  import("./workspace.js").then((mod) => mod.NotesNavigationPanel),
);
const DocumentPanel = createLazySlot(() =>
  import("./workspace.js").then((mod) => mod.DocumentPanel),
);
const DocsFileOpener = createLazySlot(() =>
  import("./workspace.js").then((mod) => mod.DocsFileOpener),
);

function DocsDirectiveCard({ attributes }: PluginMessageDirectiveProps) {
  const navigate = useBbNavigate();
  const panel = experimental_useAppPanel();
  const document = parseDocumentRef(attributes);
  if (!document) {
    return (
      <div className="my-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
        Invalid Docs link. Expected a vault and a Markdown or HTML path.
      </div>
    );
  }
  const openInDocs = () =>
    navigate.toPluginPanel("docs", {
      subPath: `${document.vaultId}/${document.path}`,
    });
  const openPreview = (title = document.title) => {
    const opened = panel.openTab({
      tab: {
        id: "document",
        context: { kind: "thread" },
        availability: "action",
      },
      title,
      params: {
        vaultId: document.vaultId,
        path: document.path,
        title,
      },
    });
    if (!opened) openInDocs();
  };
  if (!/\.html?$/i.test(document.path)) {
    return <LazyInlineDocument document={document} openInTab={openPreview} />;
  }
  return (
    <div className="relative my-3 flex h-11 select-none items-center gap-1 rounded-lg border border-border bg-card px-2 shadow-sm transition-colors hover:bg-state-hover">
      <button
        type="button"
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onClick={() => openPreview()}
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <HugeiconsIcon icon={HtmlFile01Icon} className="size-4" />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {document.title}
        </span>
      </button>
      <Button
        className="relative size-8 shrink-0"
        size="icon"
        variant="ghost"
        aria-label="Open in Docs"
        onClick={openInDocs}
      >
        <HugeiconsIcon icon={ArrowUpRight01Icon} />
      </Button>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "docs",
    title: "Docs",
    icon: "FileText",
    path: "docs",
    component: NotesPanel,
  });
  app.slots.experimental_tab({
    context: { kind: "nav-panel", panelId: "docs" },
    availability: "fixed",
    id: "navigation",
    title: "Navigation",
    icon: "FileText",
    component: NotesNavigationPanel,
    layout: "flush",
  });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "document",
    title: "Document",
    icon: "FileText",
    component: DocumentPanel,
    layout: "flush",
  });
  app.slots.fileOpener({
    id: "docs",
    title: "Markdown",
    extensions: ["md", "mdx", "markdown"],
    component: DocsFileOpener,
  });
  app.slots.messageDirective({ id: "docs", component: DocsDirectiveCard });
});
