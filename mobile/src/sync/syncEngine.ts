import { ApiError, LarperApiClient, NetworkError } from "@/api/client";
import type { LarperRepository } from "@/db/repository";
import type { OutboxOperation } from "@/types/api";

export const MAX_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes
export const BASE_BACKOFF_MS = 2_000;

export function computeBackoffMs(retryCount: number): number {
  if (retryCount <= 0) return BASE_BACKOFF_MS;
  const exp = Math.min(10, retryCount - 1);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, exp));
}

export interface SyncRunSummary {
  pushed: number;
  conflicts: number;
  rejected: number;
  pulledNotes: number;
  pulledTasks: number;
  skippedReason?: "offline" | "unconfigured" | "backoff" | "empty";
  error?: string;
  syncedAt?: string;
}

export interface SyncEngineDeps {
  repository: LarperRepository;
  getClient: () => LarperApiClient | null;
  isNetworkAvailable?: () => Promise<boolean>;
  now?: () => number;
}

export class SyncEngine {
  private inFlight: Promise<SyncRunSummary> | null = null;

  constructor(private readonly deps: SyncEngineDeps) {}

  private currentNow(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  async syncAll(options?: {
    ignoreBackoff?: boolean;
    pullRemote?: boolean;
  }): Promise<SyncRunSummary> {
    if (this.inFlight) {
      return this.inFlight;
    }

    const promise = this.runSync(options).finally(() => {
      this.inFlight = null;
    });
    this.inFlight = promise;
    return promise;
  }

  private async runSync(options?: {
    ignoreBackoff?: boolean;
    pullRemote?: boolean;
  }): Promise<SyncRunSummary> {
    const summary: SyncRunSummary = {
      pushed: 0,
      conflicts: 0,
      rejected: 0,
      pulledNotes: 0,
      pulledTasks: 0,
    };

    const client = this.deps.getClient();
    if (!client || !client.isConfigured) {
      summary.skippedReason = "unconfigured";
      return summary;
    }

    if (this.deps.isNetworkAvailable) {
      const online = await this.deps.isNetworkAvailable();
      if (!online) {
        summary.skippedReason = "offline";
        return summary;
      }
    }

    const ignoreBackoff = options?.ignoreBackoff ?? true;
    const pullRemote = options?.pullRemote ?? true;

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
              await this.deps.repository.markOperationRejected(
                matched,
                outcome.error ?? "Operation rejected"
              );
              summary.rejected += 1;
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
          await this.deps.repository.setSyncMetadata("last_sync_error", errMessage);
          summary.error = errMessage;
          return summary;
        }
      }
    }

    // 2. Pull authoritative notes & tasks from laptop
    if (pullRemote) {
      try {
        const [notes, tasks] = await Promise.all([
          client.listNotes({ limit: 500, include_content: true }),
          client.listTasks({ status: "all", limit: 500 }),
        ]);

        await this.deps.repository.upsertNotesFromServer(notes, true);
        await this.deps.repository.upsertTasksFromServer(tasks, true);

        summary.pulledNotes = notes.length;
        summary.pulledTasks = tasks.length;
      } catch (err) {
        const errMessage = err instanceof Error ? err.message : "Failed to refresh cache";
        await this.deps.repository.setSyncMetadata("last_sync_error", errMessage);
        summary.error = errMessage;
        return summary;
      }
    }

    const syncedAt = new Date(this.currentNow()).toISOString();
    await this.deps.repository.setSyncMetadata("last_sync_at", syncedAt);
    await this.deps.repository.setSyncMetadata("last_sync_error", "");
    summary.syncedAt = syncedAt;
    return summary;
  }
}
