import React from "react";
import ReactDOM from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { initializeAppearance } from "./shared/styles/appearance";
import { language } from "./shared/i18n/locale";
import Workspace from "./workspace/Workspace";
import QuickEntry from "./features/quick-entry/QuickEntry";

const Root = isTauri() && getCurrentWindow().label === "quick-entry" ? QuickEntry : Workspace;

document.documentElement.lang = language;
if (Root === QuickEntry) document.documentElement.dataset.captureWindow = "";
initializeAppearance();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
