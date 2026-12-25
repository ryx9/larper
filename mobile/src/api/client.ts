import { normalizeServerUrl } from "@/api/credentials";
import type {
  AskHistoryTurn,
  AskResponse,
  HealthResponse,
  NoteDetail,
  NoteSummary,
  OutboxOperationType,
  SearchMode,
  SearchResponse,
  SyncOperationsResponse,
  SyncStatusResponse,
  TagSummary,
  TaskItem,
} from "@/types/api";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body?: unknown,
    public readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

function parseRetryAfterMs(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(5 * 60 * 1000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(5 * 60 * 1000, Math.max(0, dateMs - Date.now()));
  }
  return undefined;
}

export interface ApiClientConfig {
  baseUrl: string;
  apiToken?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SyncOpWireInput {
  operation_id: string;
  operation_type: OutboxOperationType;
  payload: Record<string, unknown>;
  created_at: string;
  base_revision: number | null;
}

export class LarperApiClient {
  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ApiClientConfig) {
    this.baseUrl = normalizeServerUrl(config.baseUrl);
    this.apiToken = (config.apiToken ?? "").trim();
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  get isConfigured(): boolean {
    return Boolean(this.baseUrl);
  }

  private async request<T>(
    path: string,
    options?: {
      method?: string;
      body?: unknown;
      timeoutMs?: number;
      signal?: AbortSignal;
    }
  ): Promise<T> {
    if (!this.baseUrl) {
      throw new NetworkError("Server URL is not configured");
    }

    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const externalSignal = options?.signal;
    const onExternalAbort = () => {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors on non-standard fetch shims
      }
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new NetworkError("Request aborted");
      }
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        try {
          controller.abort();
        } catch {
          // Ignore abort errors on non-standard fetch shims
        }
        reject(new NetworkError("Request timed out reaching laptop over Tailscale"));
      }, timeoutMs);
    });

    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (options?.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (this.apiToken) {
      headers.Authorization = `Bearer ${this.apiToken}`;
    }

    let response: Response;
    let text: string;
    try {
      response = await Promise.race([
        this.fetchImpl(`${this.baseUrl}${path}`, {
          method: options?.method ?? "GET",
          headers,
          body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);
      text = await Promise.race([response.text(), timeoutPromise]);
    } catch (err) {
      if (err instanceof NetworkError) {
        throw err;
      }
      const isAbort =
        timedOut || (err instanceof Error && err.name === "AbortError");
      const msg = isAbort
        ? externalSignal?.aborted
          ? "Request aborted"
          : "Request timed out reaching laptop over Tailscale"
        : err instanceof Error
        ? err.message
        : "Network request failed";
      throw new NetworkError(msg);
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }

    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const detail =
        typeof parsed === "object" && parsed !== null && "detail" in parsed
          ? String((parsed as { detail: unknown }).detail)
          : `HTTP ${response.status}`;
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after"));
      throw new ApiError(detail, response.status, parsed, retryAfterMs);
    }

    return parsed as T;
  }

  async health(): Promise<HealthResponse> {
    return this.request<HealthResponse>("/api/health", { timeoutMs: 8_000 });
  }

  async listNotes(params?: {
    tag?: string;
    note_type?: string;
    q?: string;
    limit?: number;
    offset?: number;
    include_content?: boolean;
    signal?: AbortSignal;
  }): Promise<NoteSummary[]> {
    const qs = new URLSearchParams();
    if (params?.tag) qs.set("tag", params.tag);
    if (params?.note_type) qs.set("note_type", params.note_type);
    if (params?.q) qs.set("q", params.q);
    qs.set("limit", String(params?.limit ?? 300));
    if (params?.offset) qs.set("offset", String(params.offset));
    if (params?.include_content) qs.set("include_content", "true");
    return this.request<NoteSummary[]>(`/api/notes?${qs.toString()}`, {
      timeoutMs: 30_000,
      signal: params?.signal,
    });
  }

  async listTokens(): Promise<import("@/types/api").ApiTokenSummary[]> {
    return this.request<import("@/types/api").ApiTokenSummary[]>("/api/tokens");
  }

  async createToken(name: string): Promise<import("@/types/api").ApiTokenCreateResponse> {
    return this.request<import("@/types/api").ApiTokenCreateResponse>("/api/tokens", {
      method: "POST",
      body: { name },
    });
  }

  async revokeToken(tokenId: number): Promise<{ revoked: boolean; id: number }> {
    return this.request<{ revoked: boolean; id: number }>(`/api/tokens/${tokenId}`, {
      method: "DELETE",
    });
  }

  async getNote(noteId: number): Promise<NoteDetail> {
    return this.request<NoteDetail>(`/api/notes/${noteId}`);
  }

  async getNoteByPath(filePath: string): Promise<NoteDetail> {
    const qs = new URLSearchParams({ path: filePath });
    return this.request<NoteDetail>(`/api/notes/by-path?${qs.toString()}`);
  }

  async listTags(): Promise<TagSummary[]> {
    return this.request<TagSummary[]>("/api/tags");
  }

  async listTasks(params?: {
    status?: "all" | "active" | "completed";
    priority?: string;
    tag?: string;
    overdue?: boolean;
    q?: string;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  }): Promise<TaskItem[]> {
    const qs = new URLSearchParams();
    qs.set("status", params?.status ?? "all");
    if (params?.priority) qs.set("priority", params.priority);
    if (params?.tag) qs.set("tag", params.tag);
    if (params?.overdue) qs.set("overdue", "true");
    if (params?.q) qs.set("q", params.q);
    qs.set("limit", String(params?.limit ?? 400));
    if (params?.offset) qs.set("offset", String(params.offset));
    return this.request<TaskItem[]>(`/api/tasks?${qs.toString()}`, {
      timeoutMs: 30_000,
      signal: params?.signal,
    });
  }

  async search(params: {
    q: string;
    mode?: SearchMode;
    tag?: string | null;
    k?: number;
  }): Promise<SearchResponse> {
    const qs = new URLSearchParams();
    qs.set("q", params.q);
    qs.set("mode", params.mode ?? "hybrid");
    if (params.tag) qs.set("tag", params.tag);
    qs.set("k", String(params.k ?? 12));
    return this.request<SearchResponse>(`/api/search?${qs.toString()}`);
  }

  async ask(params: {
    query: string;
    history?: AskHistoryTurn[];
    k?: number;
  }): Promise<AskResponse> {
    return this.request<AskResponse>("/api/ask", {
      method: "POST",
      body: {
        query: params.query,
        history: params.history ?? [],
        k: params.k ?? 6,
      },
      timeoutMs: 45_000,
    });
  }

  async syncOperations(
    operations: SyncOpWireInput[],
    options?: { signal?: AbortSignal }
  ): Promise<SyncOperationsResponse> {
    return this.request<SyncOperationsResponse>("/api/sync/operations", {
      method: "POST",
      body: { operations },
      timeoutMs: 25_000,
      signal: options?.signal,
    });
  }

  async getSyncStatus(options?: { signal?: AbortSignal }): Promise<SyncStatusResponse> {
    return this.request<SyncStatusResponse>("/api/sync/status", {
      signal: options?.signal,
    });
  }
}
