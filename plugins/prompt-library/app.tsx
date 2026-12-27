import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

const POPUP_ID = "prompt-library";

const PromptLibraryPopup = experimental_lazy(
  () => import("./PromptLibraryPopup.js"),
);

export default definePluginApp((app) => {
  app.composer.customize({
    id: POPUP_ID,
    experimental_popups: [
      { id: POPUP_ID, label: "Prompts…", component: PromptLibraryPopup },
    ],
    plusMenu: [
      {
        id: "open",
        label: "Prompts…",
        icon: "Clock",
        run: ({ composer }) => {
          composer.experimental_openPopup(POPUP_ID);
        },
      },
    ],
  });
  app.composer.experimental_registerCommand({
    id: "search-prompts",
    title: "Search prompts",
    defaultShortcut: { key: "r", control: true },
    run: ({ composer }) => {
      composer.experimental_openPopup(POPUP_ID);
    },
  });
});
