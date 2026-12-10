// TanStack Query keys (CONTRACT section 9) and the hooks every screen uses.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ItemKind, SettingsData } from "@/contract/api-types";
import { api } from "./api";

export const keys = {
  me: ["me"] as const,
  search: (q: string, sort: string, scope: string) => ["search", q, sort, scope] as const,
  item: (id: string) => ["item", id] as const,
  entity: (id: string) => ["entity", id] as const,
  sources: ["sources"] as const,
  source: (id: string) => ["source", id] as const,
  runs: (id: string) => ["runs", id] as const,
  errors: (id: string) => ["errors", id] as const,
  profiles: ["profiles"] as const,
  draft: (id: string) => ["draft", id] as const,
  settings: ["settings"] as const,
  engine: ["engine"] as const,
  onePlan: ["one-plan"] as const,
  access: ["access"] as const,
  ledger: (filters: Record<string, unknown>) => ["ledger", filters] as const,
  saved: ["saved"] as const,
  recent: ["recent"] as const,
  catalog: (q: string) => ["catalog", q] as const,
  chats: ["chats"] as const,
  chat: (id: string) => ["chat", id] as const,
  setup: ["setup", "connect"] as const,
  oauthClients: ["oauth-clients"] as const,
  agents: ["agents"] as const,
  agentPrompt: ["agents", "prompt"] as const,
  connections: ["connections"] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: api.me, staleTime: 30_000 });

/** `rev` starts a new query after Refresh; `fresh()` is read when the request goes out (Refresh skips the server caches). */
export function useSearch(q: string, sort: string, scope: ItemKind | "all", enabled = true, o: { rev?: number; fresh?: () => boolean; since?: string | null; until?: string | null } = {}) {
  return useQuery({
    queryKey: [...keys.search(q, sort, scope), o.since ?? "", o.until ?? "", o.rev ?? 0],
    // TanStack passes an AbortSignal: a new keystroke cancels the old request.
    queryFn: ({ signal }) => api.search({ q, sort, scope, fresh: o.fresh?.(), since: o.since ?? undefined, until: o.until ?? undefined }, signal),
    enabled: enabled && q.trim().length > 0,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

export const useItem = (id: string | null) => useQuery({ queryKey: keys.item(id ?? ""), queryFn: () => api.item(id!), enabled: !!id, staleTime: 30_000 });
export const useEntity = (id: string | null, source?: string | null) => useQuery({
  // the tool filter is a server read (its counts are that tool's), so it is part of the key; keys.entity(id) still invalidates every filter
  queryKey: [...keys.entity(id ?? ""), source ?? ""] as const, queryFn: () => api.entity(id!, source), enabled: !!id, placeholderData: (prev) => prev });
/** `poll` (ms) rereads while something is moving, like a first index on home. */
// while a fresh sign-in is still making her sources, look again every 1.5 s (B-16)
export const useSources = (o: { poll?: number | false } = {}) => useQuery({ queryKey: keys.sources, queryFn: api.sources, refetchInterval: (q) => (q.state.data?.settingUp ? 1500 : o.poll ?? false) });
export const useSource = (id: string | null) => useQuery({ queryKey: keys.source(id ?? ""), queryFn: () => api.source(id!), enabled: !!id });
export const useRuns = (id: string | null) => useQuery({ queryKey: keys.runs(id ?? ""), queryFn: () => api.runs(id!), enabled: !!id });
export const useErrors = (id: string | null) => useQuery({ queryKey: keys.errors(id ?? ""), queryFn: () => api.errors(id!), enabled: !!id });
export const useProfiles = () => useQuery({ queryKey: keys.profiles, queryFn: api.profiles });
export const useSettings = () => useQuery({ queryKey: keys.settings, queryFn: api.settings });
/** Refreshes every 5 s while Settings is open: the count of the last minute moves. */
export const useOnePlan = () => useQuery({ queryKey: keys.onePlan, queryFn: api.onePlan, refetchInterval: 5_000 });
export const useEngine = () => useQuery({ queryKey: keys.engine, queryFn: api.engine, staleTime: 60_000 });
export const useAccess = () => useQuery({ queryKey: keys.access, queryFn: api.access });
export const useLedger = (filters: { limit?: number; actor?: string; sourceId?: string } = {}) =>
  useQuery({ queryKey: keys.ledger(filters), queryFn: () => api.ledger(filters) });
export const useSaved = () => useQuery({ queryKey: keys.saved, queryFn: api.saved });
export const useRecent = () => useQuery({ queryKey: keys.recent, queryFn: api.recent });
export const useCatalog = (q: string) => useQuery({ queryKey: keys.catalog(q), queryFn: () => api.catalog(q), placeholderData: keepPreviousData });
export const useChats = () => useQuery({ queryKey: keys.chats, queryFn: api.chats });
export const useOAuthClients = () => useQuery({ queryKey: keys.oauthClients, queryFn: api.oauthClients });
/** The Agents screen. While an agent waits for its sign-in, check every 3 s so the card flips to Connected by itself. */
export const useAgents = () => useQuery({
  queryKey: keys.agents, queryFn: api.agents,
  refetchInterval: (q) => (q.state.data?.agents.some((a) => a.state === "added") ? 3000 : false),
});
/** A-01: should the app lead this person to connect an AI app. Onboarding may call this too. */
export const useAgentPrompt = () => useQuery({ queryKey: keys.agentPrompt, queryFn: api.agentPrompt, staleTime: 60_000, retry: false });
export const useConnections = () => useQuery({ queryKey: keys.connections, queryFn: api.connections });

export function useSettingsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<SettingsData>) => api.putSettings(patch),
    onSuccess: (r) => { qc.setQueryData(keys.settings, r.settings); void qc.invalidateQueries({ queryKey: keys.me }); void qc.invalidateQueries({ queryKey: keys.engine }); },
  });
}

export function useSaveSearch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, query }: { name: string; query: string }) => api.createSaved(name, query),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.saved }),
  });
}

export function useSyncSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, full }: { id: string; full?: boolean }) => api.syncSource(id, full),
    onSuccess: (_r, v) => { void qc.invalidateQueries({ queryKey: keys.source(v.id) }); void qc.invalidateQueries({ queryKey: keys.sources }); void qc.invalidateQueries({ queryKey: keys.runs(v.id) }); },
  });
}

export function usePatchSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; paused?: boolean; scheduleEvery?: string; settings?: Record<string, unknown> }) => api.patchSource(id, body),
    onSuccess: (s) => { qc.setQueryData(keys.source(s.id), s); void qc.invalidateQueries({ queryKey: keys.sources }); },
  });
}
