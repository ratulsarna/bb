import { describe, expect, it } from "vitest";
import {
  dropAnonymousPluginRootScope,
  dropHostProvidedTailwind,
  findUnnamedPluginRoots,
  keyPluginScopeOnAttribute,
  pluginScopeRoots,
  scopePluginUtilities,
} from "./scope-plugin-utilities.js";

const ROOTS = pluginScopeRoots("demo");
const SCOPE = `:where(${ROOTS})`;

function scopeUtilities(utilities: string): string {
  return scopePluginUtilities(`@layer utilities{${utilities}}`, ROOTS);
}

describe("scopePluginUtilities", () => {
  it("emits separate descendant and self rules per selector", () => {
    expect(scopeUtilities(".flex-col{flex-direction:column}")).toBe(
      `@layer utilities{${SCOPE} .flex-col{flex-direction:column}${SCOPE}.flex-col{flex-direction:column}}`,
    );
  });

  it("scopes each selector in a list", () => {
    expect(scopeUtilities(".a,.b{color:red}")).toBe(
      `@layer utilities{${SCOPE} .a,${SCOPE}.a,${SCOPE} .b,${SCOPE}.b{color:red}}`,
    );
  });

  it("preserves nesting specificity when the original selector list has different specificities", () => {
    expect(scopeUtilities(".a,#b{&:hover{color:red}}")).toBe(
      `@layer utilities{${SCOPE} .a,${SCOPE}.a,${SCOPE} #b,${SCOPE}#b{&:hover{color:red}}}`,
    );
  });

  it("keeps commas inside :is()/:not() out of the selector split", () => {
    const scoped = scopeUtilities(":is(.a,.b) > .c{color:red}");
    expect(scoped).toBe(
      `@layer utilities{${SCOPE} :is(.a,.b) > .c{color:red}${SCOPE}:is(.a,.b) > .c{color:red}}`,
    );
  });

  it("drops the self arm for sibling combinators so a portal root cannot reach host siblings", () => {
    const hidden = String.raw`.\[\&\~\*\]\:hidden`;
    expect(scopeUtilities(`${hidden}{&~*{display:none}}`)).toBe(
      `@layer utilities{${SCOPE} ${hidden}{&~*{display:none}}}`,
    );
    expect(scopeUtilities(`${hidden} ~ *{display:none}`)).toBe(
      `@layer utilities{${SCOPE} ${hidden} ~ *{display:none}}`,
    );
    expect(scopeUtilities(".a{+ .b{color:red}}")).toBe(
      `@layer utilities{${SCOPE} .a{+ .b{color:red}}}`,
    );
    expect(
      scopeUtilities(".a{@media (hover:hover){&:hover + .b{color:red}}}"),
    ).toBe(
      `@layer utilities{${SCOPE} .a{@media (hover:hover){&:hover + .b{color:red}}}}`,
    );
  });

  it("keeps both arms when a sibling combinator precedes & so the subject stays on the element", () => {
    expect(scopeUtilities(".x{.a ~ &{color:red}}")).toBe(
      `@layer utilities{${SCOPE} .x{.a ~ &{color:red}}${SCOPE}.x{.a ~ &{color:red}}}`,
    );
    expect(scopeUtilities(".x{&:hover{color:red}}")).toBe(
      `@layer utilities{${SCOPE} .x{&:hover{color:red}}${SCOPE}.x{&:hover{color:red}}}`,
    );
  });

  it("keeps both arms when + or ~ only appear escaped, in attributes, or inside :is()", () => {
    const peer = String.raw`.peer-checked\:hidden:is(:where(.peer):checked ~ *)`;
    expect(scopeUtilities(`${peer}{display:none}`)).toContain(
      `${SCOPE}${peer}`,
    );
    const attr = String.raw`[data-x~="a"].mt-\[calc\(1px\+2px\)\]`;
    expect(scopeUtilities(`${attr}{margin:0}`)).toContain(`${SCOPE}${attr}`);
  });

  it("keeps the scope in front of a pseudo-element so the selector stays valid", () => {
    expect(scopeUtilities(".content-x::before{content:'x'}")).toContain(
      `${SCOPE}.content-x::before`,
    );
  });

  it("survives escaped class names and braces inside strings", () => {
    const scoped = scopeUtilities(String.raw`.w-\[50\%\]{content:"}"}`);
    expect(scoped).toBe(
      `@layer utilities{${SCOPE} .w-\\[50\\%\\]{content:"}"}${SCOPE}.w-\\[50\\%\\]{content:"}"}}`,
    );
  });

  it("scopes rules nested in conditional at-rules", () => {
    const scoped = scopeUtilities(
      "@media (min-width:40rem){.md-flex{display:flex}}",
    );
    expect(scoped).toBe(
      `@layer utilities{@media (min-width:40rem){${SCOPE} .md-flex{display:flex}${SCOPE}.md-flex{display:flex}}}`,
    );
  });

  it("leaves keyframe selectors alone", () => {
    const scoped = scopeUtilities(
      "@keyframes spin{from{rotate:0deg}to{rotate:360deg}}",
    );
    expect(scoped).toBe(
      "@layer utilities{@keyframes spin{from{rotate:0deg}to{rotate:360deg}}}",
    );
  });

  it("leaves theme variables and @property registrations unscoped", () => {
    const css = [
      "@layer theme{:root{--color-red:red}}",
      '@property --tw-scale-x{syntax:"*";inherits:false}',
      "@layer utilities{.scale-x-50{--tw-scale-x:50%}}",
    ].join("");
    const scoped = scopePluginUtilities(css, ROOTS);
    expect(scoped).toContain("@layer theme{:root{--color-red:red}}");
    expect(scoped).toContain(
      '@property --tw-scale-x{syntax:"*";inherits:false}',
    );
    expect(scoped).toContain(`${SCOPE}.scale-x-50`);
  });

  it("preserves the license banner in readable optimized CSS", () => {
    const banner =
      "/*! tailwindcss v4.3.0 | MIT License | https://tailwindcss.com */";
    expect(
      scopePluginUtilities(`${banner}@layer utilities{.a{color:red}}`, ROOTS),
    ).toBe(
      `${banner}@layer utilities{${SCOPE} .a{color:red}${SCOPE}.a{color:red}}`,
    );
  });

  it("throws when a class rule lands outside the utilities layer", () => {
    expect(() =>
      scopePluginUtilities(
        "@layer theme{.flex-col{flex-direction:column}}",
        ROOTS,
      ),
    ).toThrow(/class rule outside the utilities layer/);
  });

  it("allows the universal registered-property fallback layer", () => {
    const css =
      "@layer properties{@supports (top:1px){*,::before{--tw-blur:initial}}}" +
      "@layer utilities{.blur-sm{filter:blur(4px)}}";
    expect(() => scopePluginUtilities(css, ROOTS)).not.toThrow();
  });
});

describe("dropAnonymousPluginRootScope", () => {
  it("matches scoping to the plugin's own root and leaves other CSS alone", () => {
    const utilities =
      "@layer utilities{.a,.b{color:red}@media (width>=40rem){.p-2{padding:.5rem}}}";
    const authored =
      ":where([data-bb-plugin-root]) .x,[data-bb-plugin-root]:not([data-bb-plugin]) .y{opacity:.5}";
    expect(
      dropAnonymousPluginRootScope(
        `${scopePluginUtilities(utilities, ROOTS)}${authored}`,
      ),
    ).toBe(
      `${scopePluginUtilities(utilities, '[data-bb-plugin="demo"]')}${authored}`,
    );
  });
});

describe("keyPluginScopeOnAttribute", () => {
  it("keys every utility on the plugin's own attribute name and leaves other CSS alone", () => {
    const utilities =
      "@layer utilities{.a,.b{color:red}@media (width>=40rem){.p-2{padding:.5rem}}}";
    const authored =
      '[data-bb-plugin="demo"] .x,[data-bb-plugin-root]:not([data-bb-plugin]) .y{opacity:.5}';
    expect(
      keyPluginScopeOnAttribute(
        `${scopePluginUtilities(utilities, ROOTS)}${authored}`,
      ),
    ).toBe(
      `${scopePluginUtilities(utilities, "[data-bb-plugin-scope-demo]")}${authored}`,
    );
  });

  it.each([
    ["an unquoted id", "[data-bb-plugin=bb--git]", "bb--git"],
    ["a quoted id", '[data-bb-plugin="1password"]', "1password"],
  ])("rewrites %s from minified CSS", (_name, root, pluginId) => {
    expect(
      keyPluginScopeOnAttribute(
        `@layer utilities{:where(${root},[data-bb-plugin-root]:not([data-bb-plugin])) .flex{display:flex}}`,
      ),
    ).toBe(
      `@layer utilities{:where([data-bb-plugin-scope-${pluginId}]) .flex{display:flex}}`,
    );
  });
});

describe("findUnnamedPluginRoots", () => {
  const current =
    'function p(){return{"data-bb-portaled-overlay":"","data-bb-plugin-root":"",...e!==void 0?{"data-bb-plugin":e}:{}}}';
  const preStamp =
    'function p(){return{"data-bb-portaled-overlay":"","data-bb-plugin-root":""}}';

  it.each([
    ["no plugin roots", "var a=1;", 0],
    ["the current portal-scope helper", current, 0],
    ["a pre-stamp portal-scope helper", preStamp, 1],
    [
      "an id written before the root",
      '{"data-bb-plugin":id,"data-bb-plugin-root":""}',
      0,
    ],
    ["an unnamed root next to a named one", `${current}${preStamp}`, 1],
    [
      "two roots sharing one id",
      '{"data-bb-plugin-root":"","data-bb-plugin":id,"data-bb-plugin-root":""}',
      1,
    ],
    [
      "a root and id written as HTML",
      '`<div data-bb-plugin-root data-bb-plugin="x">`',
      0,
    ],
    [
      "a selector excluding unnamed roots",
      '"[data-bb-plugin-root]:not([data-bb-plugin])"',
      0,
    ],
    ["a bare root selector", 'querySelector("[data-bb-plugin-root]")', 1],
  ])("counts unnamed roots in %s", (_name, js, expected) => {
    expect(findUnnamedPluginRoots(js)).toHaveLength(expected);
  });

  it("does not pair an id that is too far away", () => {
    expect(
      findUnnamedPluginRoots(
        `{"data-bb-plugin-root":""}${" ".repeat(200)}{"data-bb-plugin":id}`,
      ),
    ).toHaveLength(1);
  });
});

describe("dropHostProvidedTailwind", () => {
  const HOST = [
    "@layer theme {\n  :root, :host {\n    --spacing: 0.25rem;\n    --color-red-500: oklch(63.7% 0.237 25.331);\n  }\n}",
    '@property --tw-blur {\n  syntax: "*";\n  inherits: false;\n}',
    '@property --tw-shadow {\n  syntax: "*";\n  inherits: false;\n  initial-value: 0 0 #0000;\n}',
  ].join("\n");

  it("drops registrations the host makes and their fallback declarations", () => {
    const css =
      "@layer properties{@supports (top:1px){*,::before{--tw-blur:initial;--tw-shadow:0 0 #0000;--x-own:1}}}" +
      "@layer utilities{.shadow{--tw-shadow:0 1px #000;box-shadow:var(--tw-shadow)}}" +
      '@property --tw-blur{syntax:"*";inherits:false}' +
      '@property --tw-shadow{syntax:"*";inherits:false;initial-value:0 0 #0000}' +
      '@property --x-own{syntax:"*";inherits:false;initial-value:1}';
    expect(dropHostProvidedTailwind(css, HOST)).toBe(
      "@layer properties{@supports (top:1px){*,::before{--x-own:1}}}" +
        "@layer utilities{.shadow{--tw-shadow:0 1px #000;box-shadow:var(--tw-shadow)}}" +
        '@property --x-own{syntax:"*";inherits:false;initial-value:1}',
    );
  });

  it("keeps a registration whose descriptors differ from the host's", () => {
    const css =
      '@property --tw-shadow{syntax:"*";inherits:false;initial-value:none}';
    expect(dropHostProvidedTailwind(css, HOST)).toBe(css);
  });

  it("removes the fallback layer once every declaration in it is dropped", () => {
    const css =
      "@layer properties;@layer properties{@supports (top:1px){*{--tw-blur:initial}}}" +
      '@property --tw-blur{syntax:"*";inherits:false}' +
      "@layer utilities{.a{color:red}}";
    expect(dropHostProvidedTailwind(css, HOST)).toBe(
      "@layer properties;@layer utilities{.a{color:red}}",
    );
  });

  it("drops theme variables the host declares with the same value", () => {
    const css =
      "@layer theme{:root,:host{--spacing:0.25rem;--color-red-500:red;--text-xs:0.75rem}}" +
      "@layer utilities{.p-1{padding:calc(var(--spacing) * 1)}}";
    expect(dropHostProvidedTailwind(css, HOST)).toBe(
      "@layer theme{:root,:host{--color-red-500:red;--text-xs:0.75rem}}" +
        "@layer utilities{.p-1{padding:calc(var(--spacing) * 1)}}",
    );
  });

  it("removes the theme layer once the host declares all of it", () => {
    expect(
      dropHostProvidedTailwind(
        "@layer theme{:root,:host{--spacing:0.25rem}}@layer utilities{.a{color:red}}",
        HOST,
      ),
    ).toBe("@layer utilities{.a{color:red}}");
  });

  it("drops host-identical scoped utilities across standard, responsive, dark, and nested :where() rules while keeping plugin-only rules", () => {
    const hostUtilities = [
      "@layer utilities{",
      ".flex{display:flex}",
      ".p-2{padding:.5rem}",
      ".rounded-full{border-radius:2147483647px}",
      ":where(.space-y-2>:not(:last-child)){--tw-space-y-reverse:0;margin-block-end:calc(.5rem * calc(1 - var(--tw-space-y-reverse)))}",
      ".dark\\:text-white:is(.dark *){color:#fff}",
      "@media (width>=48rem){.md\\:flex{display:flex}}",
      "@supports (color:color-mix(in lab, red, red)){.bg-muted\\/50{background-color:color-mix(in oklab, var(--muted) 50%, transparent)}}",
      "}",
    ].join("");
    const pluginCss = [
      "@layer utilities{",
      ":where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .flex,:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])).flex{display:flex}",
      ":where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .p-2,:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])).p-2{padding:.5rem}",
      ":where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .rounded-full,:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])).rounded-full{border-radius:3.40282e38px}",
      ":where(:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .space-y-2>:not(:last-child)){--tw-space-y-reverse:0;margin-block-end:calc(.5rem * calc(1 - var(--tw-space-y-reverse)))}",
      ":where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .dark\\:text-white:is(.dark *){color:#fff}",
      ":where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .w-\\[317px\\],:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])).w-\\[317px\\]{width:317px}",
      "@media (min-width:48rem){:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .md\\:flex{display:flex}}",
      "@supports (color:color-mix(in lab, red, red)){:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .bg-muted\\/50{background-color:color-mix(in oklab, var(--muted) 50%, transparent)}}",
      "}",
      ".plugin-custom{border:1px solid red}",
    ].join("");

    expect(dropHostProvidedTailwind(pluginCss, HOST, hostUtilities)).toBe(
      "@layer utilities{:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])) .w-\\[317px\\],:where([data-bb-plugin=demo],[data-bb-plugin-root]:not([data-bb-plugin])).w-\\[317px\\]{width:317px}}" +
        ".plugin-custom{border:1px solid red}",
    );
  });

  it("drops the utilities layer completely when every scoped utility matches the host", () => {
    const hostUtilities = "@layer utilities{.flex{display:flex}}";
    const pluginCss =
      "@layer utilities{:where([data-bb-plugin-scope-demo]) .flex,:where([data-bb-plugin-scope-demo]).flex{display:flex}}";
    expect(dropHostProvidedTailwind(pluginCss, HOST, hostUtilities)).toBe("");
  });

  it("keeps a scoped utility whose declaration or !important flag differs from the host", () => {
    const hostUtilities =
      "@layer utilities{.p-2{padding:.5rem}.text-sm{font-size:.875rem}}";
    const pluginCss =
      "@layer utilities{" +
      ":where([data-bb-plugin=demo]) .p-2{padding:.5rem!important}" +
      ":where([data-bb-plugin=demo]) .text-sm{font-size:1rem}" +
      "}";
    expect(dropHostProvidedTailwind(pluginCss, HOST, hostUtilities)).toBe(
      pluginCss,
    );
  });

  it("keeps later host-identical rules that tie on specificity with an earlier kept plugin rule on overlapping longhands", () => {
    const hostUtilities = [
      "@layer utilities{",
      ".px-4{padding-inline:1rem}",
      ".py-4{padding-block:1rem}",
      ".hover\\:bg-muted:hover{background-color:var(--muted)}",
      ".md\\:bg-card{background-color:var(--card)}",
      ".text-sm{font-size:.875rem}",
      "}",
    ].join("");
    const pluginCss = [
      "@layer utilities{",
      ":where([data-bb-plugin=demo]) .p-\\[11px\\]{padding:11px}",
      ":where([data-bb-plugin=demo]) .px-4{padding-inline:1rem}",
      ":where([data-bb-plugin=demo]) .bg-custom{background-color:#123456}",
      ":where([data-bb-plugin=demo]) .hover\\:bg-muted:hover{background-color:var(--muted)}",
      ":where([data-bb-plugin=demo]) .md\\:bg-card{background-color:var(--card)}",
      ":where([data-bb-plugin=demo]) .text-sm{font-size:.875rem}",
      "}",
    ].join("");

    const stripped = dropHostProvidedTailwind(pluginCss, HOST, hostUtilities);
    expect(stripped).toContain(".p-\\[11px\\]");
    expect(stripped).toContain(".px-4{padding-inline:1rem}");
    expect(stripped).toContain(".bg-custom{background-color:#123456}");
    expect(stripped).toContain(".md\\:bg-card{background-color:var(--card)}");
    expect(stripped).not.toContain(".hover\\:bg-muted:hover");
    expect(stripped).not.toContain(".text-sm");
  });

  it("keeps a later host-identical rule when host CSS orders it before an earlier stripped rule on the same property and specificity", () => {
    const hostUtilities = "@layer utilities{.b{color:blue}.a{color:red}}";
    const pluginCss =
      "@layer utilities{" +
      ":where([data-bb-plugin=demo]) .a{color:red}" +
      ":where([data-bb-plugin=demo]) .b{color:blue}" +
      "}";
    expect(dropHostProvidedTailwind(pluginCss, HOST, hostUtilities)).toBe(
      "@layer utilities{:where([data-bb-plugin=demo]) .b{color:blue}}",
    );
  });

  it("splits comma-merged rules to drop only host-provided selector arms", () => {
    const hostUtilities =
      "@layer utilities{.bg-surface-recessed{background-color:var(--surface-recessed)}}";
    const pluginCss =
      "@layer utilities{:where([data-bb-plugin=demo]) .bg-surface-recessed,:where([data-bb-plugin=demo]) .bg-surface-recessed\\/40{background-color:var(--surface-recessed)}}";
    expect(dropHostProvidedTailwind(pluginCss, HOST, hostUtilities)).toBe(
      "@layer utilities{:where([data-bb-plugin=demo]) .bg-surface-recessed\\/40{background-color:var(--surface-recessed)}}",
    );
  });
});
