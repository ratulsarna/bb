declare const __BB_PLUGIN_ID__: string | undefined;

type PluginScopeAttribute = `data-bb-plugin-scope-${string}`;

type PortalScopeProps = {
  "data-bb-portaled-overlay": "";
  "data-bb-plugin-root"?: "";
  "data-bb-plugin"?: string;
} & { [attribute in PluginScopeAttribute]?: "" };

const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/u;

export function usePortalScopeProps(): PortalScopeProps {
  const pluginId =
    typeof __BB_PLUGIN_ID__ === "string" ? __BB_PLUGIN_ID__ : undefined;
  const props: PortalScopeProps = {
    "data-bb-portaled-overlay": "",
    "data-bb-plugin-root": "",
  };
  if (pluginId !== undefined) {
    props["data-bb-plugin"] = pluginId;
    if (PLUGIN_ID_PATTERN.test(pluginId)) {
      props[`data-bb-plugin-scope-${pluginId}`] = "";
    }
  }
  return props;
}
