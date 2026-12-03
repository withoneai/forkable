import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import "./index.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyTheme } from "./lib/theme";
import { applyScale } from "./lib/scale";
import { captureSignInReturn } from "./lib/signin";

captureSignInReturn();
applyTheme();
applyScale();

async function boot() {
  // `vite --mode mock` (dev:mock, build:mock) or VITE_MOCK=1 answers every /api route in the
  // browser (ui/src/mock). Otherwise the same calls go through Vite's proxy to the server on 52289.
  // The mode, not an inline env var, so the scripts run in any shell, Windows included (E-40).
  if (import.meta.env.VITE_MOCK === "1" || import.meta.env.MODE === "mock") {
    const { installMockServer } = await import("./mock/server");
    installMockServer();
  }
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 5_000 },
      mutations: { retry: 0 },
    },
  });
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={qc}>
        <BrowserRouter>
          <ErrorBoundary>
            <App />
          </ErrorBoundary>
        </BrowserRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}

void boot();
