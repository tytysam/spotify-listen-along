// Fetch wrappers for the Worker's /api and /auth routes.

import type { HistoryPage, RoomSummary, UserSummary } from "../../shared/types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message || code);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    credentials: "same-origin",
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) throw new ApiError(res.status, body.error ?? `http_${res.status}`, body.message);
  return body as T;
}

/** The logged-in user, or null when there's no session. */
export async function getMe(): Promise<UserSummary | null> {
  try {
    return await request<UserSummary>("/api/me");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

export const listRooms = () => request<RoomSummary[]>("/api/rooms");
export const getRoom = (slug: string) => request<RoomSummary>(`/api/rooms/${encodeURIComponent(slug)}`);
export const createRoom = (name: string) => request<RoomSummary>("/api/rooms", { method: "POST", body: JSON.stringify({ name }) });
export function getHistory(slug: string, opts: { before?: number | null; since?: number; limit?: number } = {}): Promise<HistoryPage> {
  const q = new URLSearchParams();
  if (opts.before != null) q.set("before", String(opts.before));
  if (opts.since != null) q.set("since", String(opts.since));
  if (opts.limit != null) q.set("limit", String(opts.limit));
  return request<HistoryPage>(`/api/rooms/${encodeURIComponent(slug)}/history?${q}`);
}
export const logout = () => request<{ ok: true }>("/auth/logout", { method: "POST" });

export const loginUrl = (returnTo = location.pathname + location.search) => `/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
