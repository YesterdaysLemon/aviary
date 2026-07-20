import { makeWorkerUtils, type WorkerUtils } from "graphile-worker";

export const WORKER_TASKS = {
  weeklyGeneration: "weekly_generation",
  bootstrapGeneration: "bootstrap_generation",
  generateReference: "generate_reference",
  pollProviderTask: "poll_provider_task",
  validateCandidate: "validate_candidate",
} as const;

export type WorkerTaskName = (typeof WORKER_TASKS)[keyof typeof WORKER_TASKS];

export interface GenerationJobQueue {
  enqueue(
    task: WorkerTaskName,
    payload: Record<string, unknown>,
    options: {
      jobKey: string;
      queueName?: string;
      maxAttempts?: number;
      runAt?: Date;
    },
  ): Promise<{ id?: string | number }>;
  close(): Promise<void>;
}

export class GraphileGenerationJobQueue implements GenerationJobQueue {
  private constructor(private readonly workerUtils: WorkerUtils) {}

  static async connect(
    connectionString: string,
  ): Promise<GraphileGenerationJobQueue> {
    return new GraphileGenerationJobQueue(
      await makeWorkerUtils({ connectionString }),
    );
  }

  async enqueue(
    task: WorkerTaskName,
    payload: Record<string, unknown>,
    options: {
      jobKey: string;
      queueName?: string;
      maxAttempts?: number;
      runAt?: Date;
    },
  ): Promise<{ id?: string | number }> {
    const job = await this.workerUtils.addJob(task, payload, {
      jobKey: options.jobKey,
      jobKeyMode: "preserve_run_at",
      queueName: options.queueName,
      maxAttempts: options.maxAttempts,
      runAt: options.runAt,
    });
    if (!job)
      throw new Error(
        "Graphile Worker could not reserve the requested job key.",
      );
    return { id: job.id };
  }

  async close(): Promise<void> {
    await this.workerUtils.release();
  }
}

export class MemoryGenerationJobQueue implements GenerationJobQueue {
  readonly jobs: Array<{
    task: WorkerTaskName;
    payload: Record<string, unknown>;
    options: {
      jobKey: string;
      queueName?: string;
      maxAttempts?: number;
      runAt?: Date;
    };
  }> = [];

  async enqueue(
    task: WorkerTaskName,
    payload: Record<string, unknown>,
    options: {
      jobKey: string;
      queueName?: string;
      maxAttempts?: number;
      runAt?: Date;
    },
  ): Promise<{ id: number }> {
    this.jobs.push({ task, payload, options });
    return { id: this.jobs.length };
  }

  async close(): Promise<void> {}
}
