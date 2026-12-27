import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

const AccountSettingsSection = experimental_lazy(
  () => import("./AccountSettingsSection.js"),
);

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "account",
    description: "The getbb.app account this bb is signed in to.",
    component: AccountSettingsSection,
  });
});
