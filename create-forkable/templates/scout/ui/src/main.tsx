import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { Landing } from "./landing/Landing";
import "./styles.css";
import "./styles-table.css";
import "./styles-app.css";

createRoot(document.getElementById("root")!).render(<StrictMode><BrowserRouter>{import.meta.env.VITE_SITE === "1" ? <Landing /> : <App />}</BrowserRouter></StrictMode>);
