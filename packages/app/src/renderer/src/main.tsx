import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyTheme, readSavedTheme } from "./theme";
import "./styles.css";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Renderer root element #root is missing from index.html");

applyTheme(readSavedTheme());

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
