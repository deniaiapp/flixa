import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { TooltipLayer } from "./components/Tooltip";
import "./lib/font-faces";
import "./styles.css";

/** How much room a scrollbar takes here (0 where scrollbars overlay the content). */
function measureScrollbar(): number {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-999px;width:100px;height:100px;overflow-y:scroll";
  document.body.append(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return width;
}

document.documentElement.style.setProperty("--scrollbar-width", `${measureScrollbar()}px`);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
      <TooltipLayer />
    </StrictMode>,
  );
}
