// @vitest-environment jsdom
import { HOST_TAILWIND_VERSION } from "@bb/plugin-build/host-tailwind-version";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyPluginCss,
  prefetchPluginCss,
  resetPluginCssForTest,
  retainPluginCss,
} from "./plugin-css";

describe("plugin-css host-css query parameter", () => {
  afterEach(() => {
    resetPluginCssForTest();
  });

  const baseSheet = (hash: string) =>
    `/assets/app.css?h=${hash}&host-tailwind=${HOST_TAILWIND_VERSION}&css-scope=plugin-attribute-v1`;

  it("appends host-css when a built host stylesheet link is present and omits it when absent", () => {
    const hostLink = document.createElement("link");
    hostLink.rel = "stylesheet";
    hostLink.href = "/assets/index-abc123.css";
    document.head.append(hostLink);
    try {
      retainPluginCss("hello");
      void applyPluginCss("hello", "/assets/app.css?h=aaa");
      expect(
        document
          .querySelector('link[data-bb-plugin-css="hello"]')
          ?.getAttribute("href"),
      ).toBe(`${baseSheet("aaa")}&host-css=index-abc123.css`);

      prefetchPluginCss("/assets/prefetched.css");
      expect(
        document
          .querySelector("link[data-bb-plugin-css-prefetch]")
          ?.getAttribute("href"),
      ).toBe(
        `/assets/prefetched.css?host-tailwind=${HOST_TAILWIND_VERSION}&css-scope=plugin-attribute-v1&host-css=index-abc123.css`,
      );
    } finally {
      hostLink.remove();
    }

    resetPluginCssForTest();
    retainPluginCss("hello");
    void applyPluginCss("hello", "/assets/app.css?h=bbb");
    expect(
      document
        .querySelector('link[data-bb-plugin-css="hello"]')
        ?.getAttribute("href"),
    ).toBe(baseSheet("bbb"));
  });
});
