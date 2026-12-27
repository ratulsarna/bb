import { getExperiments, type DbConnection } from "@bb/db";
import { sidebarBootstrapQuerySchema } from "@bb/server-contract";
import type { Context, Hono } from "hono";
import { getRequestAccess, isAuthenticatedAccess } from "./request-access.js";

export const APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID =
  "bb-sidebar-bootstrap-hint";

export interface AppShellSidebarBootstrapHint {
  sidebarPagination: boolean;
  childrenSummary: boolean;
}

const SUPPORTS_CHILDREN_SUMMARY = (() => {
  const parsed = sidebarBootstrapQuerySchema.safeParse({
    children: "summary",
  });
  return (
    parsed.success &&
    "children" in parsed.data &&
    parsed.data.children === "summary"
  );
})();

function renderHintJsonScriptElement(
  value: AppShellSidebarBootstrapHint,
): string {
  const json = JSON.stringify(value).replace(/</gu, "\\u003c");
  return `<script type="application/json" id="${APP_SHELL_SIDEBAR_BOOTSTRAP_HINT_ELEMENT_ID}">${json}</script>`;
}

export function renderSidebarBootstrapShellHint(
  db: DbConnection,
  authenticated: boolean,
): string {
  if (!authenticated) {
    return "";
  }
  return renderHintJsonScriptElement({
    sidebarPagination: getExperiments(db).sidebarPagination === true,
    childrenSummary: SUPPORTS_CHILDREN_SUMMARY,
  });
}

type RegisterStaticAppRoutesFn = (
  app: Hono,
  staticDir: string,
  renderShellHead: (context: Context) => string,
) => void;

export function createStaticAppRoutesWithSidebarBootstrapHint(
  db: DbConnection,
  registerRoutes: RegisterStaticAppRoutesFn,
): RegisterStaticAppRoutesFn {
  return (app, staticDir, renderShellHead) => {
    registerRoutes(app, staticDir, (context) => {
      const authenticated = isAuthenticatedAccess(getRequestAccess(context));
      const hint = renderSidebarBootstrapShellHint(db, authenticated);
      return `${hint}${renderShellHead(context)}`;
    });
  };
}
