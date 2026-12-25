import { ApiError, LarperApiClient, NetworkError } from "@/api/client";
import type { LarperRepository } from "@/db/repository";
import type {
  NoteSummary,
  OutboxOperation,
  SyncStatusResponse,
  TaskItem,
} from "@/types/api";

export const MAX_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes
export const BASE_BACKOFF_MS = 2_000;
export const DEFAULT_SYNC_PAGE_SIZE = 100;
export const DEFAULT_OUTBOX_BATCH_SIZE = 25;

export function computeBackoffMs(retryCount: number): number {
  if (retryCount <= 0) return BASE_BACKOFF_MS;
  const exp = Math.min(10, retryCount - 1);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, exp));
}

export function buildRemoteSyncSignature(status: SyncStatusResponse): string {
  return [
    status.note_count,
    status.active_task_count,
    status.completed_task_count,
    status.deleted_note_count ?? 0,
    status.deleted_task_count ?? 0,
    status.max_note_revision,
    status.max_task_revision,
    status.last_note_updated_at ?? "",
    status.last_task_updated_at ?? "",
  ].join("|");
}

export const DEFAULT_SYNC_TIMEOUT_MS = 120_000;

export interface SyncAllOptions {
  ignoreBackoff?: boolean;
  pullRemote?: boolean;
  forcePull?: boolean;
}

interface NormalizedSyncOptions {
  ignoreBackoff: boolean;
  pullRemote: boolean;
  forcePull: boolean;
}

export interface SyncRunSummary {
  pushed: number;
  conflicts: number;
  rejected: number;
  pulledNotes: number;
  pulledTasks: number;
  skippedPullUpToDate?: boolean;
  skippedReason?: "offline" | "unconfigured" | "backoff" | "empty";
  error?: string;
  rejectionError?: string;
  authError?: boolean;
  nextRetryAt?: string;
  syncedAt?: string;
}

export interface SyncEngineDeps {
  repository: LarperRepository;
  getClient: () => LarperApiClient | null;
  isNetworkAvailable?: () => Promise<boolean>;
  onProgress?: (stage: string) => void;
  syncTimeoutMs?: number;
  now?: () => number;
  pageSize?: number;
  batchSize?: number;
}

function isRetryablePushError(err: unknown): boolean {
  if (err instanceof NetworkError) return true;
  if (err instanceof ApiError) {
    return err.status >= 500 || err.status === 408 || err.status === 429;
  }
  return false;
}

function isAuthError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

function formatSyncError(err: unknown, fallback: string): string {
  if (isAuthError(err)) {
    return "Authentication failed — check your API token in Settings";
  }
  return err instanceof Error ? err.message : fallback;
}

export class SyncEngine {
  private inFlight: Promise<SyncRunSummary> | null = null;
  private queuedOptions: NormalizedSyncOptions | null = null;
  private queuedPromise: Promise<SyncRunSummary> | null = null;
  private resolveQueued: ((summary: SyncRunSummary) => void) | null = null;
  private generation = 0;

  constructor(private readonly deps: SyncEngineDeps) {}

  private currentNow(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private reportProgress(stage: string): void {
    try {
      this.deps.onProgress?.(stage);
    } catch {
      // Ignore UI callback errors
    }
  }

  private normalizeOptions(options?: SyncAllOptions): NormalizedSyncOptions {
    return {
      ignoreBackoff: options?.ignoreBackoff ?? true,
      pullRemote: options?.pullRemote ?? true,
      forcePull: options?.forcePull ?? true,
    };
  }

  private mergeQueuedOptions(next: NormalizedSyncOptions): void {
    if (!this.queuedOptions) {
      this.queuedOptions = { ...next };
      return;
    }
    this.queuedOptions.ignoreBackoff = this.queuedOptions.ignoreBackoff || next.ignoreBackoff;
    this.queuedOptions.pullRemote = this.queuedOptions.pullRemote || next.pullRemote;
    this.queuedOptions.forcePull = this.queuedOptions.forcePull || next.forcePull;
  }

  private enqueueOptions(next: NormalizedSyncOptions): Promise<SyncRunSummary> {
    this.mergeQueuedOptions(next);
    if (!this.queuedPromise) {
      this.queuedPromise = new Promise<SyncRunSummary>((resolve) => {
        this.resolveQueued = resolve;
      });
    }
    return this.queuedPromise;
  }

  private async runSyncWithTimeout(options: NormalizedSyncOptions): Promise<SyncRunSummary> {
    const timeoutMs = this.deps.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
    const runGeneration = ++this.generation;
    const controller = new AbortController();
    const isStale = () => runGeneration !== this.generation || controller.signal.aborted;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<SyncRunSummary>((resolve) => {
      timer = setTimeout(() => {
        // Bump generation first so any late-resolving DB writes are skipped
        if (this.generation === runGeneration) {
          this.generation += 1;
        }
        try {
          controller.abort();
        } catch {
          // Ignore abort errors on non-standard fetch shims
        }
        resolve({
          pushed: 0,
          conflicts: 0,
          rejected: 0,
          pulledNotes: 0,
          pulledTasks: 0,
          error: "Sync timed out waiting for server response",
        });
      }, timeoutMs);
    });

    try {
      return await Promise.race([
        this.runSync(options, controller.signal, isStale),
        timeoutPromise,
      ]);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  private startRun(
    options: NormalizedSyncOptions,
    queuedResolve?: ((summary: SyncRunSummary) => void) | null
  ): Promise<SyncRunSummary> {
    const promise = this.runSyncWithTimeout(options).finally(() => {
      const nextOpts = this.queuedOptions;
      const nextResolve = this.resolveQueued;
      this.queuedOptions = null;
      this.queuedPromise = null;
      this.resolveQueued = null;

      if (nextOpts) {
        this.startRun(nextOpts, nextResolve);
      } else {
        this.inFlight = null;
      }
    });

    this.inFlight = promise;
    if (queuedResolve) {
      void promise.then(queuedResolve);
    }
    return promise;
  }

  async syncAll(options?: SyncAllOptions): Promise<SyncRunSummary> {
    const normalized = this.normalizeOptions(options);
    if (this.inFlight) {
      return this.enqueueOptions(normalized);
    }
    return this.startRun(normalized);
  }

  private async fetchAllNotes(
    client: LarperApiClient,
    pageSize: number,
    signal: AbortSignal
  ): Promise<NoteSummary[]> {
    const all: NoteSummary[] = [];
    const seen = new Set<number>();
    let offset = 0;
    let pageNum = 1;

    while (true) {
      this.reportProgress(pageNum === 1 ? "Fetching notes..." : `Fetching notes (page ${pageNum})...`);
      const page = await client.listNotes({
        limit: pageSize,
        offset,
        include_content: true,
        signal,
      });
      let added = 0;
      for (const item of page) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          all.push(item);
          added += 1;
        }
      }
      if (page.length < pageSize || added === 0) {
        break;
      }
      offset += page.length;
      pageNum += 1;
    }

    return all;
  }

  private async fetchAllTasks(
    client: LarperApiClient,
    pageSize: number,
    signal: AbortSignal
  ): Promise<TaskItem[]> {
    const all: TaskItem[] = [];
    const seen = new Set<number>();
    let offset = 0;
    let pageNum = 1;

    while (true) {
      this.reportProgress(pageNum === 1 ? "Fetching tasks..." : `Fetching tasks (page ${pageNum})...`);
      const page = await client.listTasks({
        status: "all",
        limit: pageSize,
        offset,
        signal,
      });
      let added = 0;
      for (const item of page) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          all.push(item);
          added += 1;
        }
      }
      if (page.length < pageSize || added === 0) {
        break;
      }
      offset += page.length;
      pageNum += 1;
    }

    return all;
  }

  private async safeSetSyncMetadata(
    key: string,
    value: string,
    isStale: () => boolean
  ): Promise<void> {
    if (isStale()) return;
    try {
      await this.deps.repository.setSyncMetadata(key, value);
    } catch {
      // Never allow metadata persistence failures to crash sync settlement
    }
  }

  private async scheduleRetryForOps(
    ops: OutboxOperation[],
    errMessage: string,
    retryAfterMs?: number,
    isStale?: () => boolean
  ): Promise<string | undefined> {
    if (isStale?.()) return undefined;
    let earliestRetryIso: string | undefined;
    const baseNow = this.currentNow();
    for (const op of ops) {
      if (isStale?.()) break;
      const nextRetryCount = op.retry_count + 1;
      const backoffMs = computeBackoffMs(nextRetryCount);
      const delayMs =
        retryAfterMs !== undefined ? Math.max(retryAfterMs, backoffMs) : backoffMs;
      const nextRetryIso = new Date(baseNow + delayMs).toISOString();
      if (!earliestRetryIso || nextRetryIso < earliestRetryIso) {
        earliestRetryIso = nextRetryIso;
      }
      await this.deps.repository.markOperationRetry(
        op.operation_id,
        nextRetryCount,
        nextRetryIso,
        errMessage
      );
    }
    return earliestRetryIso;
  }

  private async pushBatch(
    client: LarperApiClient,
    resolvedOps: OutboxOperation[],
    summary: SyncRunSummary,
    signal: AbortSignal,
    isStale: () => boolean
  ): Promise<{
    fatalError: string | null;
    authError: boolean;
    nextRetryAt?: string;
    rejectionError: string | null;
  }> {
    let rejectionError: string | null = null;
    try {
      const response = await client.syncOperations(
        resolvedOps.map((op) => ({
          operation_id: op.operation_id,
          operation_type: op.operation_type,
          payload: op.payload,
          created_at: op.created_at,
          base_revision: op.base_revision,
        })),
        { signal }
      );
      if (isStale()) {
        return { fatalError: "Sync aborted", authError: false, rejectionError };
      }

      const opMap = new Map(resolvedOps.map((op) => [op.operation_id, op]));
      const seenIds = new Set<string>();
      for (const outcome of response.results) {
        const matched = opMap.get(outcome.operation_id);
        if (!matched) continue;
        seenIds.add(outcome.operation_id);

        if (outcome.status === "applied") {
          await this.deps.repository.markOperationApplied(matched, outcome);
          summary.pushed += 1;
        } else if (outcome.status === "conflict") {
          await this.deps.repository.markOperationConflict(matched, outcome);
          summary.conflicts += 1;
        } else {
          const rejectionMsg = outcome.error ?? "Operation rejected";
          await this.deps.repository.markOperationRejected(matched, rejectionMsg);
          summary.rejected += 1;
          rejectionError = rejectionMsg;
        }
      }

      // Guard against servers silently omitting an operation_id from results
      const missingOps = resolvedOps.filter((op) => !seenIds.has(op.operation_id));
      if (missingOps.length > 0) {
        const missingMsg = "Server omitted operation result";
        const nextRetryAt = await this.scheduleRetryForOps(
          missingOps,
          missingMsg,
          undefined,
          isStale
        );
        return {
          fatalError: missingMsg,
          authError: false,
          nextRetryAt,
          rejectionError,
        };
      }

      return { fatalError: null, authError: false, rejectionError };
    } catch (err) {
      if (isStale()) {
        return { fatalError: "Sync aborted", authError: false, rejectionError };
      }

      const authFailure = isAuthError(err);
      const errMessage = formatSyncError(err, "Sync failed");
      if (authFailure) {
        return { fatalError: errMessage, authError: true, rejectionError };
      }

      if (isRetryablePushError(err)) {
        const retryAfterMs = err instanceof ApiError ? err.retryAfterMs : undefined;
        const nextRetryAt = await this.scheduleRetryForOps(
          resolvedOps,
          errMessage,
          retryAfterMs,
          isStale
        );
        return { fatalError: errMessage, authError: false, nextRetryAt, rejectionError };
      }

      // Non-retryable 4xx on a multi-op batch: isolate ops individually so one bad
      // payload does not block valid changes behind it.
      if (resolvedOps.length > 1) {
        for (const singleOp of resolvedOps) {
          if (isStale()) break;
          const singleRes = await this.pushBatch(client, [singleOp], summary, signal, isStale);
          if (singleRes.rejectionError) {
            rejectionError = singleRes.rejectionError;
          }
          if (singleRes.fatalError) {
            return { ...singleRes, rejectionError };
          }
        }
        return { fatalError: null, authError: false, rejectionError };
      }

      // Single op rejected with non-retryable 4xx (e.g. 400/413/422): mark rejected
      // so the queue doesn't deadlock forever, and allow pulling remote updates.
      const single = resolvedOps[0];
      if (single) {
        await this.deps.repository.markOperationRejected(single, errMessage);
        summary.rejected += 1;
        rejectionError = errMessage;
        return { fatalError: null, authError: false, rejectionError };
      }

      return { fatalError: errMessage, authError: false, rejectionError };
    }
  }

  private async runSync(
    options: NormalizedSyncOptions,
    signal: AbortSignal,
    isStale: () => boolean
  ): Promise<SyncRunSummary> {
    const summary: SyncRunSummary = {
      pushed: 0,
      conflicts: 0,
      rejected: 0,
      pulledNotes: 0,
      pulledTasks: 0,
    };

    try {
      const client = this.deps.getClient();
      if (!client || !client.isConfigured) {
        summary.skippedReason = "unconfigured";
        return summary;
      }

      if (this.deps.isNetworkAvailable) {
        this.reportProgress("Checking network...");
        const online = await this.deps.isNetworkAvailable();
        if (isStale()) return summary;
        if (!online) {
          summary.skippedReason = "offline";
          return summary;
        }
      }

      const { ignoreBackoff, pullRemote, forcePull } = options;
      const pageSize = Math.max(1, this.deps.pageSize ?? DEFAULT_SYNC_PAGE_SIZE);
      const batchSize = Math.max(1, this.deps.batchSize ?? DEFAULT_OUTBOX_BATCH_SIZE);
      let rejectedError: string | null = null;

      // 1. Push ordered outbox operations in bounded batches
      const allOps = await this.deps.repository.listOutboxOperations();
      if (isStale()) return summary;
      const activeOps = allOps.filter((op) => op.status !== "conflict");

      if (activeOps.length > 0) {
        const nowMs = this.currentNow();
        const head = activeOps[0];

        // Preserve FIFO ordering: if head operation is waiting on backoff and we're in timer mode, wait.
        if (
          !ignoreBackoff &&
          head.status === "retry_wait" &&
          head.next_retry_at &&
          Date.parse(head.next_retry_at) > nowMs
        ) {
          summary.skippedReason = "backoff";
          summary.nextRetryAt = head.next_retry_at;
          return summary;
        }

        const readyOps: OutboxOperation[] = [];
        for (const op of activeOps) {
          if (
            !ignoreBackoff &&
            op.status === "retry_wait" &&
            op.next_retry_at &&
            Date.parse(op.next_retry_at) > nowMs
          ) {
            break;
          }
          readyOps.push(op);
        }

        if (readyOps.length > 0) {
          this.reportProgress(
            `Pushing ${readyOps.length} change${readyOps.length > 1 ? "s" : ""}...`
          );

          for (let offset = 0; offset < readyOps.length; offset += batchSize) {
            if (isStale()) return summary;
            const slice = readyOps.slice(offset, offset + batchSize);
            // Resolve server IDs per batch so tasks referencing notes created in the
            // previous batch receive the newly assigned note server_id.
            const resolvedSlice = await Promise.all(
              slice.map((op) => this.deps.repository.resolvePayloadServerIds(op))
            );
            const batchRes = await this.pushBatch(client, resolvedSlice, summary, signal, isStale);
            if (batchRes.rejectionError) {
              rejectedError = batchRes.rejectionError;
            }
            if (batchRes.fatalError) {
              await this.safeSetSyncMetadata("last_sync_error", batchRes.fatalError, isStale);
              summary.error = batchRes.fatalError;
              if (batchRes.authError) summary.authError = true;
              if (batchRes.nextRetryAt) summary.nextRetryAt = batchRes.nextRetryAt;
              return summary;
            }
          }
        }
      }

      // 2. Pull authoritative notes & tasks from laptop (with delta check when not forced)
      if (pullRemote) {
        try {
          let nextSignature: string | null = null;
          try {
            this.reportProgress("Checking laptop status...");
            const remoteStatus = await client.getSyncStatus({ signal });
            if (isStale()) return summary;
            nextSignature = buildRemoteSyncSignature(remoteStatus);

            if (!forcePull && summary.pushed === 0 && summary.conflicts === 0) {
              const [prevSignature, localCounts] = await Promise.all([
                this.deps.repository.getSyncMetadata("remote_sync_signature"),
                this.deps.repository.countCachedEntities(),
              ]);
              if (isStale()) return summary;
              const expectedTaskCount =
                remoteStatus.active_task_count + remoteStatus.completed_task_count;
              const localCachePopulated =
                (remoteStatus.note_count === 0 || localCounts.notes > 0) &&
                (expectedTaskCount === 0 || localCounts.tasks > 0);

              if (prevSignature && prevSignature === nextSignature && localCachePopulated) {
                summary.skippedPullUpToDate = true;
                const syncedAt = new Date(this.currentNow()).toISOString();
                await this.safeSetSyncMetadata("last_sync_at", syncedAt, isStale);
                await this.safeSetSyncMetadata(
                  "last_sync_error",
                  rejectedError ?? "",
                  isStale
                );
                if (rejectedError) {
                  summary.rejectionError = rejectedError;
                }
                summary.syncedAt = syncedAt;
                return summary;
              }
            }
          } catch (statusErr) {
            if (isStale()) return summary;
            if (statusErr instanceof ApiError && statusErr.status === 404) {
              nextSignature = null;
            } else {
              throw statusErr;
            }
          }

          const notes = await this.fetchAllNotes(client, pageSize, signal);
          if (isStale()) return summary;
          const tasks = await this.fetchAllTasks(client, pageSize, signal);
          if (isStale()) return summary;

          this.reportProgress("Saving offline cache...");
          await this.deps.repository.upsertNotesFromServer(notes, true);
          await this.deps.repository.upsertTasksFromServer(tasks, true);
          if (nextSignature) {
            await this.safeSetSyncMetadata("remote_sync_signature", nextSignature, isStale);
          }

          summary.pulledNotes = notes.length;
          summary.pulledTasks = tasks.length;
        } catch (err) {
          if (isStale()) return summary;
          const errMessage = formatSyncError(err, "Failed to refresh cache");
          await this.safeSetSyncMetadata("last_sync_error", errMessage, isStale);
          summary.error = errMessage;
          if (isAuthError(err)) summary.authError = true;
          return summary;
        }
      }

      const syncedAt = new Date(this.currentNow()).toISOString();
      await this.safeSetSyncMetadata("last_sync_at", syncedAt, isStale);
      await this.safeSetSyncMetadata(
        "last_sync_error",
        rejectedError ?? "",
        isStale
      );
      if (rejectedError) {
        summary.rejectionError = rejectedError;
      }
      summary.syncedAt = syncedAt;
      return summary;
    } catch (err) {
      if (isStale()) return summary;
      const errMessage = formatSyncError(err, "Unexpected sync failure");
      await this.safeSetSyncMetadata("last_sync_error", errMessage, isStale);
      summary.error = errMessage;
      if (isAuthError(err)) summary.authError = true;
      return summary;
    }
  }
}
