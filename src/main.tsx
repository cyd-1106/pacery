import React, { useSyncExternalStore } from "react";
import ReactDOM from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { initializeAppearance } from "./shared/styles/appearance";
import { currentLanguage, initializeLanguage, subscribeLanguage } from "./shared/i18n/locale";
import Workspace from "./workspace/Workspace";
import QuickEntry from "./features/quick-entry/QuickEntry";

const Root = isTauri() && getCurrentWindow().label === "quick-entry" ? QuickEntry : Workspace;

initializeLanguage();
if (Root === QuickEntry) document.documentElement.dataset.captureWindow = "";
initializeAppearance();

function LocalizedApp() {
  useSyncExternalStore(subscribeLanguage, currentLanguage);
  return <Root />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <LocalizedApp />
  </React.StrictMode>,
);
