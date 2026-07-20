import { createHash } from "node:crypto";
import type {
  ModelGenerator,
  ModelRequest,
  MultiviewRequest,
  ProviderSubmission,
  ProviderTaskResult,
  ReferenceRequest,
  RigCheckRequest,
  RigRequest,
} from "./model-generator.js";

export type MockTaskFixture = Omit<ProviderTaskResult, "provider" | "taskId">;

export class MockModelGenerator implements ModelGenerator {
  readonly name = "mock";
  readonly modelVersion = "fixture-v1";
  readonly pipelineCredits = 90;
  readonly submissions: ProviderSubmission[] = [];
  private readonly tasks = new Map<string, MockTaskFixture>();
  private readonly assets = new Map<
    string,
    { data: Buffer; mediaType: string }
  >();
  private sequence = 0;

  constructor(
    private readonly fixtureFactory: (
      stage: ProviderSubmission["stage"],
      sequence: number,
    ) => MockTaskFixture,
  ) {}

  submitReference(request: ReferenceRequest): Promise<ProviderSubmission> {
    return this.submit("reference", 5, {
      prompt: request.prompt,
      negativePrompt: request.negativePrompt,
      seed: request.seed,
    });
  }

  submitMultiview(request: MultiviewRequest): Promise<ProviderSubmission> {
    return this.submit("multiview", 10, {
      sourceTaskId: request.referenceTaskId,
      referenceImageUrl: request.referenceImageUrl,
    });
  }

  submitModel(request: ModelRequest): Promise<ProviderSubmission> {
    return this.submit("model", 50, request);
  }

  submitRigCheck(request: RigCheckRequest): Promise<ProviderSubmission> {
    return this.submit("rigcheck", 0, request);
  }

  submitRig(request: RigRequest): Promise<ProviderSubmission> {
    return this.submit("rig", 25, request);
  }

  async getTask(taskId: string): Promise<ProviderTaskResult> {
    const fixture = this.tasks.get(taskId);
    if (!fixture) throw new Error(`Unknown mock provider task ${taskId}.`);
    return { provider: this.name, taskId, ...structuredClone(fixture) };
  }

  setTask(taskId: string, fixture: MockTaskFixture): void {
    if (!this.tasks.has(taskId))
      throw new Error(`Unknown mock provider task ${taskId}.`);
    this.tasks.set(taskId, structuredClone(fixture));
  }

  registerAsset(url: string, data: Uint8Array, mediaType: string): void {
    if (!url.startsWith("mock://"))
      throw new Error("Mock asset URLs must use the mock:// scheme.");
    this.assets.set(url, { data: Buffer.from(data), mediaType });
  }

  async readFixtureAsset(
    url: string,
  ): Promise<{ data: Buffer; mediaType: string }> {
    const asset = this.assets.get(url);
    if (!asset) throw new Error(`Unknown mock provider asset ${url}.`);
    return { data: Buffer.from(asset.data), mediaType: asset.mediaType };
  }

  private async submit(
    stage: ProviderSubmission["stage"],
    estimatedCredits: number,
    sanitizedInput: Record<string, unknown>,
  ): Promise<ProviderSubmission> {
    this.sequence += 1;
    const taskId = `mock-${stage}-${String(this.sequence).padStart(4, "0")}`;
    const submission: ProviderSubmission = {
      provider: this.name,
      taskId,
      stage,
      modelVersion: this.modelVersion,
      estimatedCredits,
      requestHash: createHash("sha256")
        .update(JSON.stringify(sanitizedInput))
        .digest("hex"),
      sanitizedInput,
    };
    this.submissions.push(submission);
    this.tasks.set(
      taskId,
      structuredClone(this.fixtureFactory(stage, this.sequence)),
    );
    return submission;
  }
}
