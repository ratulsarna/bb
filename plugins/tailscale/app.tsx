import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

const TailscaleSettingsSection = experimental_lazy(
  () => import("./TailscaleSettingsSection.js"),
);

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "tailscale",
    component: TailscaleSettingsSection,
  });
});
