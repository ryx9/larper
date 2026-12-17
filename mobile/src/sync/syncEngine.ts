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
}

export class SyncEngine {
  private inFlight: Promise<SyncRunSummary> | null = null;
  private queuedOptions: NormalizedSyncOptions | null = null;
  private lastSummary: SyncRunSummary | null = null;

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

  private consumeQueuedOptions(): NormalizedSyncOptions | null {
    const next = this.queuedOptions;
    this.queuedOptions = null;
    return next;
  }

  private async runSyncWithTimeout(options: NormalizedSyncOptions): Promise<SyncRunSummary> {
    const timeoutMs = this.deps.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<SyncRunSummary>((resolve) => {
      timer = setTimeout(() => {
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
      return await Promise.race([this.runSync(options), timeoutPromise]);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  async syncAll(options?: SyncAllOptions): Promise<SyncRunSummary> {
    const normalized = this.normalizeOptions(options);

    while (this.inFlight) {
      this.mergeQueuedOptions(normalized);
      const current = this.inFlight;
      try {
        await current;
      } catch {
        // Errors are captured inside SyncRunSummary
      }
      if (this.inFlight) {
        return this.inFlight;
      }
      const next = this.consumeQueuedOptions();
      if (next) {
        return this.syncAll(next);
      }
      return (
        this.lastSummary ?? {
          pushed: 0,
          conflicts: 0,
          rejected: 0,
          pulledNotes: 0,
          pulledTasks: 0,
        }
      );
    }

    const promise = this.runSyncWithTimeout(normalized)
      .then((res) => {
        this.lastSummary = res;
        return res;
      })
      .finally(() => {
        this.inFlight = null;
      });
    this.inFlight = promise;
    return promise;
  }

  private async fetchAllNotes(client: LarperApiClient, pageSize: number): Promise<NoteSummary[]> {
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

  private async fetchAllTasks(client: LarperApiClient, pageSize: number): Promise<TaskItem[]> {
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

  private async safeSetSyncMetadata(key: string, value: string): Promise<void> {
    try {
      await this.deps.repository.setSyncMetadata(key, value);
    } catch {
      // Never allow metadata persistence failures to crash sync settlement
    }
  }

  private async runSync(options: NormalizedSyncOptions): Promise<SyncRunSummary> {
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
        if (!online) {
          summary.skippedReason = "offline";
          return summary;
        }
      }

      const { ignoreBackoff, pullRemote, forcePull } = options;
      const pageSize = Math.max(1, this.deps.pageSize ?? DEFAULT_SYNC_PAGE_SIZE);
      let rejectedError: string | null = null;

      // 1. Push ordered outbox operations
      const allOps = await this.deps.repository.listOutboxOperations();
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
          this.reportProgress(`Pushing ${readyOps.length} change${readyOps.length > 1 ? "s" : ""}...`);
          try {
            const resolvedOps = await Promise.all(
              readyOps.map((op) => this.deps.repository.resolvePayloadServerIds(op))
            );
            const response = await client.syncOperations(
              resolvedOps.map((op) => ({
                operation_id: op.operation_id,
                operation_type: op.operation_type,
                payload: op.payload,
                created_at: op.created_at,
                base_revision: op.base_revision,
              }))
            );

            const opMap = new Map(resolvedOps.map((op) => [op.operation_id, op]));
            for (const outcome of response.results) {
              const matched = opMap.get(outcome.operation_id);
              if (!matched) continue;

              if (outcome.status === "applied") {
                await this.deps.repository.markOperationApplied(matched, outcome);
                summary.pushed += 1;
              } else if (outcome.status === "conflict") {
                await this.deps.repository.markOperationConflict(matched, outcome);
                summary.conflicts += 1;
              } else {
                const rejectionMsg = outcome.error ?? "Operation rejected";
                await this.deps.repository.markOperationRejected(
                  matched,
                  rejectionMsg
                );
                summary.rejected += 1;
                rejectedError = rejectionMsg;
              }
            }
          } catch (err) {
            const isRetryable =
              err instanceof NetworkError ||
              (err instanceof ApiError && err.status >= 500);
            const errMessage = err instanceof Error ? err.message : "Sync failed";

            if (isRetryable) {
              for (const op of readyOps) {
                const nextRetryCount = op.retry_count + 1;
                const delayMs = computeBackoffMs(nextRetryCount);
                const nextRetryIso = new Date(this.currentNow() + delayMs).toISOString();
                await this.deps.repository.markOperationRetry(
                  op.operation_id,
                  nextRetryCount,
                  nextRetryIso,
                  errMessage
                );
              }
            }
            await this.safeSetSyncMetadata("last_sync_error", errMessage);
            summary.error = errMessage;
            return summary;
          }
        }
      }

      // 2. Pull authoritative notes & tasks from laptop (with delta check when not forced)
      if (pullRemote) {
        try {
          let nextSignature: string | null = null;
          try {
            this.reportProgress("Checking laptop status...");
            const remoteStatus = await client.getSyncStatus();
            nextSignature = buildRemoteSyncSignature(remoteStatus);

            if (!forcePull && summary.pushed === 0 && summary.conflicts === 0) {
              const [prevSignature, localCounts] = await Promise.all([
                this.deps.repository.getSyncMetadata("remote_sync_signature"),
                this.deps.repository.countCachedEntities(),
              ]);
              const expectedTaskCount =
                remoteStatus.active_task_count + remoteStatus.completed_task_count;
              const localCachePopulated =
                (remoteStatus.note_count === 0 || localCounts.notes > 0) &&
                (expectedTaskCount === 0 || localCounts.tasks > 0);

              if (prevSignature && prevSignature === nextSignature && localCachePopulated) {
                summary.skippedPullUpToDate = true;
                const syncedAt = new Date(this.currentNow()).toISOString();
                await this.safeSetSyncMetadata("last_sync_at", syncedAt);
                await this.safeSetSyncMetadata(
                  "last_sync_error",
                  rejectedError ?? ""
                );
                if (rejectedError) {
                  summary.rejectionError = rejectedError;
                }
                summary.syncedAt = syncedAt;
                return summary;
              }
            }
          } catch (statusErr) {
            if (statusErr instanceof ApiError && statusErr.status === 404) {
              nextSignature = null;
            } else {
              throw statusErr;
            }
          }

          const notes = await this.fetchAllNotes(client, pageSize);
          const tasks = await this.fetchAllTasks(client, pageSize);

          this.reportProgress("Saving offline cache...");
          await this.deps.repository.upsertNotesFromServer(notes, true);
          await this.deps.repository.upsertTasksFromServer(tasks, true);
          if (nextSignature) {
            await this.safeSetSyncMetadata("remote_sync_signature", nextSignature);
          }

          summary.pulledNotes = notes.length;
          summary.pulledTasks = tasks.length;
        } catch (err) {
          const errMessage = err instanceof Error ? err.message : "Failed to refresh cache";
          await this.safeSetSyncMetadata("last_sync_error", errMessage);
          summary.error = errMessage;
          return summary;
        }
      }

      const syncedAt = new Date(this.currentNow()).toISOString();
      await this.safeSetSyncMetadata("last_sync_at", syncedAt);
      await this.safeSetSyncMetadata(
        "last_sync_error",
        rejectedError ?? ""
      );
      if (rejectedError) {
        summary.rejectionError = rejectedError;
      }
      summary.syncedAt = syncedAt;
      return summary;
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : "Unexpected sync failure";
      await this.safeSetSyncMetadata("last_sync_error", errMessage);
      summary.error = errMessage;
      return summary;
    }
  }
}
