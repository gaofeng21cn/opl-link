import "./styles/tokens.css";
import "./styles/app.css";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { initOplTheme } from "./components/OplBrandChrome.tsx";

initOplTheme();
createRoot(document.getElementById("root")!).render(<App />);
