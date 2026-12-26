import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { atom, useSetAtom } from "jotai";
import type {
  ExperimentalPageTitle,
  PluginNavPanelRegistration,
} from "@get-bb/plugin-sdk/app";

const RELATIVE_APP_PATH_PATTERN = /^\/(?!\/)/;

function parsePageTitle(value: unknown): ExperimentalPageTitle | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid page title");
  }
  const rawWindowTitle = Reflect.get(value, "windowTitle");
  if (rawWindowTitle !== undefined && typeof rawWindowTitle !== "string") {
    throw new Error("Invalid page title windowTitle");
  }
  const keys = Object.keys(value);
  if (Object.hasOwn(value, "title")) {
    for (const key of keys) {
      if (key !== "title" && key !== "windowTitle") {
        throw new Error("Invalid page title");
      }
    }
    const title = Reflect.get(value, "title");
    if (typeof title !== "string") {
      throw new Error("Invalid page title");
    }
    return rawWindowTitle === undefined
      ? { title }
      : { title, windowTitle: rawWindowTitle };
  }
  if (Object.hasOwn(value, "breadcrumbs")) {
    for (const key of keys) {
      if (key !== "breadcrumbs" && key !== "windowTitle") {
        throw new Error("Invalid page title");
      }
    }
    const rawBreadcrumbs = Reflect.get(value, "breadcrumbs");
    if (!Array.isArray(rawBreadcrumbs)) {
      throw new Error("Invalid page title breadcrumbs");
    }
    const breadcrumbs: Array<{ label: string; to?: string }> = [];
    for (const item of rawBreadcrumbs) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw new Error("Invalid page title breadcrumb");
      }
      for (const itemKey of Object.keys(item)) {
        if (itemKey !== "label" && itemKey !== "to") {
          throw new Error("Invalid page title breadcrumb");
        }
      }
      const label = Reflect.get(item, "label");
      const to = Reflect.get(item, "to");
      if (typeof label !== "string") {
        throw new Error("Invalid page title breadcrumb label");
      }
      if (
        to !== undefined &&
        (typeof to !== "string" || !RELATIVE_APP_PATH_PATTERN.test(to))
      ) {
        throw new Error("Invalid page title breadcrumb link");
      }
      breadcrumbs.push(to === undefined ? { label } : { label, to });
    }
    return rawWindowTitle === undefined
      ? { breadcrumbs }
      : { breadcrumbs, windowTitle: rawWindowTitle };
  }
  throw new Error("Invalid page title");
}

const PageTitleContext = createContext<ExperimentalPageTitle | null>(null);
export const focusedPageTitleAtom = atom<ExperimentalPageTitle | null>(null);

export function PageTitleProvider({
  children,
  value,
  focused = true,
}: {
  children: ReactNode;
  value: ExperimentalPageTitle | null;
  focused?: boolean;
}) {
  const serialized = JSON.stringify(value);
  const parsed = useMemo(
    () => parsePageTitle(JSON.parse(serialized)),
    [serialized],
  );
  const setFocusedTitle = useSetAtom(focusedPageTitleAtom);
  useLayoutEffect(() => {
    if (!focused) return;
    setFocusedTitle(parsed);
    return () =>
      setFocusedTitle((current) => (current === parsed ? null : current));
  }, [focused, parsed, setFocusedTitle]);
  return (
    <PageTitleContext.Provider value={parsed}>
      {children}
    </PageTitleContext.Provider>
  );
}

export function usePageTitleValue() {
  return useContext(PageTitleContext);
}

type UsePageTitle = NonNullable<
  PluginNavPanelRegistration["experimental_usePageTitle"]
>;

interface PageTitleHookHostProps {
  subPath: string;
  search?: string;
  focused: boolean;
  children: ReactNode;
}

function createPageTitleHookHost(usePageTitle: UsePageTitle) {
  return function PageTitleHookComponent({
    subPath,
    search,
    focused,
    children,
  }: PageTitleHookHostProps) {
    const value = usePageTitle({ subPath, experimental_search: search });
    return (
      <PageTitleProvider value={value} focused={focused}>
        {children}
      </PageTitleProvider>
    );
  };
}

export function PageTitleHookHost({
  usePageTitle,
  subPath,
  search,
  focused = true,
  children,
}: {
  usePageTitle: UsePageTitle;
  subPath: string;
  search?: string;
  focused?: boolean;
  children: ReactNode;
}) {
  const [host, setHost] = useState(() => ({
    usePageTitle,
    Component: createPageTitleHookHost(usePageTitle),
  }));
  if (host.usePageTitle !== usePageTitle) {
    setHost({
      usePageTitle,
      Component: createPageTitleHookHost(usePageTitle),
    });
  }
  const { Component } = host;
  return (
    <Component subPath={subPath} search={search} focused={focused}>
      {children}
    </Component>
  );
}
