"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatBytes, loadCatalog, type BirdRigChannels } from "../birds";
import { RigReviewPreview, type RigReviewPlacement } from "./RigReviewPreview";

type RunStatus =
  | "queued"
  | "running"
  | "review_required"
  | "published"
  | "failed"
  | "cancelled";

type GenerationRun = {
  id: string;
  idempotencyKey: string;
  scheduledFor: string;
  status: RunStatus;
  speciesId: string;
  requestedBy: string;
  candidatesExpected: number;
  autoPublish: boolean;
  failureReason?: string;
  createdAt: string;
};

type CatalogRelease = {
  id: string;
  version: string;
  status: string;
  createdAt: string;
};

type AdminPublication = {
  id: string;
  slug: string;
  commonName: string;
  scientificName: string;
  visible: boolean;
  featured: boolean;
  publishedAt: string;
  hiddenAt?: string;
  candidateStatus: string;
};

type ResidentPublication = AdminPublication & {
  previewUrl?: string;
  palette?: {
    accent: string;
    back: string;
  };
};

type ValidationGate = {
  name: string;
  passed: boolean;
  measured?: number | string | boolean;
  limit?: number | string | boolean;
  message?: string;
};

type CandidateInspection = {
  candidateId: string;
  status: string;
  species: {
    slug: string;
    commonName: string;
    personality: "calm" | "curious" | "lively";
    displayScale: number;
  };
  technicalPassed: boolean;
  silhouettePassed: boolean;
  gates: ValidationGate[];
  rigging?: {
    passed: boolean;
    runtimeChannelsPassed: boolean;
    jointNames: string[];
    channels?: BirdRigChannels;
    placement?: RigReviewPlacement;
    curatorReviewRequired: boolean;
    curatorReviewReasons: string[];
  };
  rawAssets: Array<{
    role: string;
    sha256: string;
    bytes: number;
    quarantined: boolean;
  }>;
  derivatives: Array<{
    role: string;
    lod?: number;
    sha256: string;
    bytes: number;
    triangles?: number;
    filename: string;
    mediaType: string;
    url?: string;
  }>;
};

type Notice = {
  kind: "success" | "error";
  message: string;
};

const TOKEN_KEY = "canopy-slice.curator-token";
const API_BASE = (
  process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || "/api"
).replace(/\/$/, "");

export function CuratorConsole() {
  const [token, setToken] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [authPhase, setAuthPhase] = useState<"checking" | "locked" | "ready">(
    "checking",
  );
  const [runs, setRuns] = useState<GenerationRun[]>([]);
  const [releases, setReleases] = useState<CatalogRelease[]>([]);
  const [birds, setBirds] = useState<ResidentPublication[]>([]);
  const [candidateId, setCandidateId] = useState("");
  const [inspection, setInspection] = useState<CandidateInspection | null>(
    null,
  );
  const [inspectionPhase, setInspectionPhase] = useState<
    "idle" | "loading" | "error"
  >("idle");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmSpend, setConfirmSpend] = useState(false);
  const [speciesId, setSpeciesId] = useState("");
  const [retryStage, setRetryStage] = useState<
    "reference" | "multiview" | "model" | "rigcheck" | "rig" | "validation"
  >("validation");
  const [reviewNote, setReviewNote] = useState("");
  const [featured, setFeatured] = useState(false);
  const [rollbackReason, setRollbackReason] = useState(
    "Restore the selected known-good release",
  );

  const refresh = useCallback(async (activeToken: string) => {
    const controller = new AbortController();
    try {
      const [runResponse, releaseResponse, publicationResponse, catalog] =
        await Promise.all([
          adminRequest<{ runs: GenerationRun[] }>("/runs", activeToken, {
            signal: controller.signal,
          }),
          adminRequest<{ releases: CatalogRelease[] }>(
            "/catalog/releases",
            activeToken,
            { signal: controller.signal },
          ),
          adminRequest<{ publications: AdminPublication[] }>(
            "/publications",
            activeToken,
            { signal: controller.signal },
          ),
          loadCatalog(controller.signal),
        ]);
      setRuns(runResponse.runs);
      setReleases(releaseResponse.releases);
      setBirds(
        publicationResponse.publications.map((publication) => {
          const catalogBird = catalog.birds.find(
            (bird) =>
              bird.id === publication.id || bird.slug === publication.slug,
          );
          return {
            ...publication,
            previewUrl: catalogBird?.previewUrl,
            palette: catalogBird?.palette,
          };
        }),
      );
    } finally {
      controller.abort();
    }
  }, []);

  useEffect(() => {
    const saved = window.sessionStorage.getItem(TOKEN_KEY);
    let active = true;
    window.queueMicrotask(() => {
      if (!active) return;
      if (!saved) {
        setAuthPhase("locked");
        return;
      }
      setTokenInput(saved);
      adminRequest<{ runs: GenerationRun[] }>("/runs", saved)
        .then(async (response) => {
          if (!active) return;
          setToken(saved);
          setRuns(response.runs);
          setAuthPhase("ready");
          await refresh(saved);
        })
        .catch(() => {
          window.sessionStorage.removeItem(TOKEN_KEY);
          if (active) setAuthPhase("locked");
        });
    });
    return () => {
      active = false;
    };
  }, [refresh]);

  const signIn = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidateToken = tokenInput.trim();
    if (!candidateToken) return;
    setAuthPhase("checking");
    setNotice(null);
    try {
      await adminRequest("/runs", candidateToken);
      window.sessionStorage.setItem(TOKEN_KEY, candidateToken);
      setToken(candidateToken);
      setAuthPhase("ready");
      await refresh(candidateToken);
    } catch (error) {
      window.sessionStorage.removeItem(TOKEN_KEY);
      setAuthPhase("locked");
      setNotice({ kind: "error", message: errorMessage(error) });
    }
  };

  const lockConsole = () => {
    window.sessionStorage.removeItem(TOKEN_KEY);
    setToken("");
    setTokenInput("");
    setRuns([]);
    setReleases([]);
    setInspection(null);
    setAuthPhase("locked");
    setNotice(null);
  };

  const mutate = async (
    key: string,
    path: string,
    body: Record<string, unknown>,
    successMessage: string,
  ) => {
    setBusyAction(key);
    setNotice(null);
    try {
      await adminRequest(path, token, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setNotice({ kind: "success", message: successMessage });
      await refresh(token);
      if (inspection?.candidateId) {
        try {
          setInspection(
            await adminRequest(`/candidates/${inspection.candidateId}`, token),
          );
        } catch {
          // The mutation may intentionally make the prior inspection unavailable.
        }
      }
    } catch (error) {
      setNotice({ kind: "error", message: errorMessage(error) });
    } finally {
      setBusyAction(null);
    }
  };

  const inspectCandidate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!candidateId.trim()) return;
    setInspectionPhase("loading");
    setNotice(null);
    try {
      const nextInspection = await adminRequest<CandidateInspection>(
        `/candidates/${candidateId.trim()}`,
        token,
      );
      setInspection(nextInspection);
      setInspectionPhase("idle");
    } catch (error) {
      setInspection(null);
      setInspectionPhase("error");
      setNotice({ kind: "error", message: errorMessage(error) });
    }
  };

  const activeRuns = runs.filter(
    (run) => run.status === "queued" || run.status === "running",
  ).length;
  const reviewRuns = runs.filter(
    (run) => run.status === "review_required",
  ).length;

  if (authPhase !== "ready") {
    return (
      <main className="curator-lock" data-testid="curator-lock">
        <div className="lock-botanical" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <section>
          <Link className="console-brand" href="/">
            <span>CS</span>
            <strong>Canopy Slice</strong>
          </Link>
          <p className="console-kicker">Local operations</p>
          <h1>Curator console</h1>
          <p className="lock-copy">
            Review candidates, manage the weekly queue, and protect the
            last-good catalog. Access is validated by the local API.
          </p>
          <form onSubmit={signIn}>
            <label htmlFor="curator-token">Curator token</label>
            <div className="token-field">
              <input
                autoComplete="off"
                autoFocus
                id="curator-token"
                name="curator-token"
                onChange={(event) => setTokenInput(event.target.value)}
                placeholder="Paste the local ADMIN_TOKEN"
                type="password"
                value={tokenInput}
              />
              <button
                disabled={authPhase === "checking" || !tokenInput.trim()}
                type="submit"
              >
                {authPhase === "checking" ? "Checking…" : "Unlock"}
              </button>
            </div>
            <small>
              Stored only for this browser tab and cleared when the session
              closes.
            </small>
          </form>
          {notice ? (
            <p className={`console-notice ${notice.kind}`} role="alert">
              {notice.message}
            </p>
          ) : null}
          <Link className="return-link" href="/">
            ← Return to the aviary
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className="curator-page" data-testid="curator-console">
      <header className="console-header">
        <Link className="console-brand" href="/">
          <span>CS</span>
          <strong>Canopy Slice</strong>
        </Link>
        <div className="console-environment">
          <i />
          Local curator
        </div>
        <button type="button" onClick={lockConsole}>
          Lock console
        </button>
      </header>

      <div className="console-shell">
        <section className="console-intro">
          <div>
            <p className="console-kicker">Collection operations</p>
            <h1>Good morning, curator.</h1>
            <span>
              The last-good catalog remains public unless an approved action
              replaces it.
            </span>
          </div>
          <Link href="/">Open public aviary ↗</Link>
        </section>

        {notice ? (
          <div
            className={`console-notice console-banner ${notice.kind}`}
            role={notice.kind === "error" ? "alert" : "status"}
          >
            <span>{notice.kind === "success" ? "✓" : "!"}</span>
            {notice.message}
            <button type="button" onClick={() => setNotice(null)}>
              ×
            </button>
          </div>
        ) : null}

        <section className="console-stats" aria-label="Pipeline summary">
          <article>
            <small>Cached residents</small>
            <strong>{birds.filter((bird) => bird.visible).length}</strong>
            <span>Public catalog</span>
          </article>
          <article>
            <small>Pipeline activity</small>
            <strong>{activeRuns}</strong>
            <span>{activeRuns === 1 ? "Active run" : "Active runs"}</span>
          </article>
          <article>
            <small>Needs a human</small>
            <strong>{reviewRuns}</strong>
            <span>Review required</span>
          </article>
          <article>
            <small>Catalog releases</small>
            <strong>{releases.length}</strong>
            <span>Rollback points</span>
          </article>
        </section>

        <div className="console-grid">
          <section className="console-card generation-card">
            <ConsoleCardHeading
              eyebrow="Provider action"
              title="Generate this week’s pair"
              detail="Queues two candidates behind the 1,000-credit monthly circuit breaker."
            />
            <label htmlFor="species-id">
              Preferred species UUID · optional
            </label>
            <input
              id="species-id"
              onChange={(event) => setSpeciesId(event.target.value)}
              placeholder="Let the non-repeating queue decide"
              value={speciesId}
            />
            <label className="spend-confirmation">
              <input
                checked={confirmSpend}
                onChange={(event) => setConfirmSpend(event.target.checked)}
                type="checkbox"
              />
              <span>
                I confirm this may spend provider credits.
                <small>
                  CI and passive page loads never trigger generation.
                </small>
              </span>
            </label>
            <button
              className="primary-console-action"
              data-testid="generate-now"
              disabled={!confirmSpend || busyAction !== null}
              type="button"
              onClick={() =>
                mutate(
                  "generate",
                  "/generate",
                  {
                    confirmSpend: true,
                    ...(speciesId.trim()
                      ? { speciesId: speciesId.trim() }
                      : {}),
                  },
                  "The weekly candidate pair is queued.",
                ).then(() => setConfirmSpend(false))
              }
            >
              {busyAction === "generate" ? "Queueing…" : "Generate now"}
              <span>→</span>
            </button>
          </section>

          <section className="console-card runs-card">
            <ConsoleCardHeading
              eyebrow="Durable queue"
              title="Generation runs"
              detail={`${runs.length} most recent runs`}
            />
            <div className="run-list">
              {runs.length ? (
                runs.slice(0, 8).map((run) => (
                  <article key={run.id}>
                    <StatusPill status={run.status} />
                    <div>
                      <strong>{shortId(run.id)}</strong>
                      <small>
                        {formatConsoleDate(run.createdAt)} ·{" "}
                        {run.candidatesExpected} candidates
                      </small>
                    </div>
                    <code title={run.speciesId}>{shortId(run.speciesId)}</code>
                  </article>
                ))
              ) : (
                <ConsoleEmpty>No generation runs yet.</ConsoleEmpty>
              )}
            </div>
          </section>

          <section className="console-card inspection-card">
            <ConsoleCardHeading
              eyebrow="Quarantine desk"
              title="Inspect a candidate"
              detail="Review every technical and silhouette gate before publishing."
            />
            <form className="inspect-form" onSubmit={inspectCandidate}>
              <label htmlFor="candidate-id">Candidate UUID</label>
              <div>
                <input
                  id="candidate-id"
                  onChange={(event) => setCandidateId(event.target.value)}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  value={candidateId}
                />
                <button
                  disabled={inspectionPhase === "loading"}
                  data-testid="inspect-candidate"
                  type="submit"
                >
                  {inspectionPhase === "loading" ? "Inspecting…" : "Inspect"}
                </button>
              </div>
            </form>

            {inspection ? (
              <CandidateReview
                key={`${inspection.candidateId}:${JSON.stringify(
                  inspection.rigging?.placement ?? null,
                )}:${
                  inspection.derivatives.find(
                    (asset) => asset.role === "rigged_model",
                  )?.sha256 ?? "no-rig"
                }:${JSON.stringify(inspection.rigging?.channels ?? null)}`}
                busyAction={busyAction}
                featured={featured}
                inspection={inspection}
                retryStage={retryStage}
                reviewNote={reviewNote}
                setFeatured={setFeatured}
                setRetryStage={setRetryStage}
                setReviewNote={setReviewNote}
                mutate={mutate}
              />
            ) : (
              <ConsoleEmpty>
                Enter a candidate UUID from worker output to open its validation
                record.
              </ConsoleEmpty>
            )}
          </section>

          <section className="console-card residents-card">
            <ConsoleCardHeading
              eyebrow="Public collection"
              title="Resident visibility"
              detail="Hide a published bird without deleting its cached assets."
            />
            <div className="resident-list">
              {birds.map((bird) => (
                <article key={bird.id} className={bird.visible ? "" : "hidden"}>
                  <div
                    className="resident-preview"
                    style={{
                      backgroundImage: bird.previewUrl
                        ? `url("${bird.previewUrl}")`
                        : `linear-gradient(145deg, ${bird.palette?.accent ?? "#8b9b6d"}, ${bird.palette?.back ?? "#334c37"})`,
                    }}
                  />
                  <div>
                    <strong>{bird.commonName}</strong>
                    <small>
                      {bird.visible ? "Published" : "Hidden from catalog"} ·{" "}
                      {shortId(bird.id)}
                    </small>
                  </div>
                  <button
                    disabled={busyAction !== null}
                    type="button"
                    onClick={async () => {
                      const action = bird.visible ? "hide" : "restore";
                      await mutate(
                        `${action}-${bird.id}`,
                        `/birds/${bird.id}/${action}`,
                        {
                          reason: bird.visible
                            ? "Hidden by local curator"
                            : "Restored by local curator",
                        },
                        `${bird.commonName} was ${bird.visible ? "hidden" : "restored"}.`,
                      );
                    }}
                  >
                    {busyAction === `hide-${bird.id}` ||
                    busyAction === `restore-${bird.id}`
                      ? "Saving…"
                      : bird.visible
                        ? "Hide"
                        : "Restore"}
                  </button>
                </article>
              ))}
            </div>
          </section>

          <section className="console-card releases-card">
            <ConsoleCardHeading
              eyebrow="Last-good safety net"
              title="Catalog releases"
              detail="Rollback creates a new audited release from an earlier manifest."
            />
            <label htmlFor="rollback-reason">Rollback reason</label>
            <input
              id="rollback-reason"
              onChange={(event) => setRollbackReason(event.target.value)}
              value={rollbackReason}
            />
            <div className="release-list">
              {releases.length ? (
                releases.map((release, index) => (
                  <article key={release.id}>
                    <span className="release-index">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <div>
                      <strong>{release.version}</strong>
                      <small>
                        {formatConsoleDate(release.createdAt)} ·{" "}
                        {release.status}
                      </small>
                    </div>
                    <button
                      disabled={
                        busyAction !== null ||
                        rollbackReason.trim().length < 3 ||
                        release.status === "active"
                      }
                      type="button"
                      onClick={() =>
                        mutate(
                          `rollback-${release.id}`,
                          "/catalog/rollback",
                          {
                            releaseId: release.id,
                            reason: rollbackReason.trim(),
                          },
                          `Catalog rolled back to ${release.version}.`,
                        )
                      }
                    >
                      {busyAction === `rollback-${release.id}`
                        ? "Rolling back…"
                        : release.status === "active"
                          ? "Active"
                          : "Rollback"}
                    </button>
                  </article>
                ))
              ) : (
                <ConsoleEmpty>No catalog releases recorded yet.</ConsoleEmpty>
              )}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

function CandidateReview({
  inspection,
  retryStage,
  reviewNote,
  featured,
  busyAction,
  setRetryStage,
  setReviewNote,
  setFeatured,
  mutate,
}: {
  inspection: CandidateInspection;
  retryStage:
    "reference" | "multiview" | "model" | "rigcheck" | "rig" | "validation";
  reviewNote: string;
  featured: boolean;
  busyAction: string | null;
  setRetryStage: (
    stage:
      "reference" | "multiview" | "model" | "rigcheck" | "rig" | "validation",
  ) => void;
  setReviewNote: (note: string) => void;
  setFeatured: (featured: boolean) => void;
  mutate: (
    key: string,
    path: string,
    body: Record<string, unknown>,
    successMessage: string,
  ) => Promise<void>;
}) {
  const inspectedPlacement = inspection.rigging?.placement;
  const [rigPlacement, setRigPlacement] = useState<RigReviewPlacement | null>(
    inspectedPlacement ?? null,
  );
  const inspectedChannels = inspection.rigging?.channels;
  const [rigChannels, setRigChannels] = useState<BirdRigChannels>(() =>
    copyRigChannels(inspectedChannels),
  );
  const [rigReviewConfirmed, setRigReviewConfirmed] = useState(false);
  const [rigPreviewPhase, setRigPreviewPhase] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [retrySpendConfirmed, setRetrySpendConfirmed] = useState(false);
  const handleRigPreviewReady = useCallback(
    () => setRigPreviewPhase("ready"),
    [],
  );
  const handleRigPreviewError = useCallback(() => {
    setRigPreviewPhase("error");
    setRigReviewConfirmed(false);
  }, []);
  const riggedAsset = inspection.derivatives.find(
    (asset) => asset.role === "rigged_model" && asset.url,
  );
  const inspectedJointNames = inspection.rigging?.jointNames ?? [];
  const channelProfileValid = validateRigChannels(
    rigChannels,
    inspectedJointNames,
  );
  const hasReviewableRig = Boolean(
    rigPlacement && riggedAsset?.url && inspectedJointNames.length > 0,
  );
  const canPreviewRig = Boolean(hasReviewableRig && channelProfileValid);
  const reviewSatisfied =
    inspection.rigging?.curatorReviewRequired !== true || rigReviewConfirmed;
  const reviseRigPlacement = (
    update: (current: RigReviewPlacement) => RigReviewPlacement,
  ) => {
    setRigPlacement((current) => (current ? update(current) : current));
    setRigReviewConfirmed(false);
    setRigPreviewPhase("loading");
  };
  const assignRigChannel = (
    jointName: string,
    channel: keyof BirdRigChannels | "ignore",
  ) => {
    setRigChannels((current) => {
      const next = {
        head: current.head.filter((name) => name !== jointName),
        spine: current.spine.filter((name) => name !== jointName),
        leftLimb: current.leftLimb.filter((name) => name !== jointName),
        rightLimb: current.rightLimb.filter((name) => name !== jointName),
      };
      if (channel !== "ignore") next[channel].push(jointName);
      return next;
    });
    setRigReviewConfirmed(false);
    setRigPreviewPhase("loading");
  };
  const publishable =
    inspection.technicalPassed &&
    inspection.silhouettePassed &&
    canPreviewRig &&
    rigPreviewPhase === "ready" &&
    reviewSatisfied;
  return (
    <div className="candidate-review" data-testid="candidate-inspection">
      <div className="candidate-summary">
        <StatusPill status={inspection.status} />
        <code>{inspection.candidateId}</code>
        <span className={publishable ? "passed" : "held"}>
          {publishable ? "All gates passed" : "Publication held"}
        </span>
      </div>
      <div className="gate-list">
        {inspection.gates.length ? (
          inspection.gates.map((gate) => (
            <article key={gate.name}>
              <span className={gate.passed ? "passed" : "failed"}>
                {gate.passed ? "✓" : "×"}
              </span>
              <div>
                <strong>{gate.name.replaceAll("_", " ")}</strong>
                <small>{gate.message ?? formatGateMeasure(gate)}</small>
              </div>
            </article>
          ))
        ) : (
          <ConsoleEmpty>No validation gates have reported yet.</ConsoleEmpty>
        )}
      </div>
      {inspection.rigging?.curatorReviewRequired ? (
        <div className="console-empty">
          <strong>Rig preview required before publication.</strong>
          {inspection.rigging.curatorReviewReasons.map((reason) => (
            <small key={reason}>{reason}</small>
          ))}
        </div>
      ) : null}
      {hasReviewableRig &&
      rigPlacement &&
      riggedAsset?.url &&
      inspection.rigging ? (
        <section className="rig-calibration" aria-label="Rig calibration">
          <div className="curator-section-heading">
            <div>
              <span>Live rig laboratory</span>
              <h3>{inspection.species.commonName}</h3>
            </div>
            <button
              type="button"
              onClick={() => {
                setRigPlacement(inspectedPlacement ?? null);
                setRigChannels(copyRigChannels(inspectedChannels));
                setRigReviewConfirmed(false);
                setRigPreviewPhase("loading");
              }}
            >
              Reset profile
            </button>
          </div>
          <RigChannelMapper
            channels={rigChannels}
            jointNames={inspectedJointNames}
            onAssign={assignRigChannel}
          />
          {canPreviewRig ? (
            <>
              <RigReviewPreview
                channels={rigChannels}
                displayScale={inspection.species.displayScale}
                modelUrl={riggedAsset.url}
                personality={inspection.species.personality}
                placement={rigPlacement}
                slug={inspection.species.slug}
                onError={handleRigPreviewError}
                onReady={handleRigPreviewReady}
              />
              <small
                className={`rig-preview-status ${rigPreviewPhase}`}
                data-testid="rig-preview-status"
                role="status"
              >
                {rigPreviewPhase === "ready"
                  ? "Verified skinned rig loaded. Orbit and inspect the live pose."
                  : rigPreviewPhase === "error"
                    ? "Rig preview failed its runtime skin/channel check. Publication remains held."
                    : "Loading and verifying the skinned rig…"}
              </small>
              <div className="rig-calibration-grid">
                <CalibrationRange
                  label="Rest yaw"
                  max={Math.PI}
                  min={-Math.PI}
                  onChange={(restYaw) =>
                    reviseRigPlacement((current) => ({ ...current, restYaw }))
                  }
                  step={0.01}
                  value={rigPlacement.restYaw}
                />
                <CalibrationRange
                  label="Foot anchor"
                  max={0.3}
                  min={-0.1}
                  onChange={(perchAnchor) =>
                    reviseRigPlacement((current) => ({
                      ...current,
                      perchAnchor,
                    }))
                  }
                  step={0.005}
                  value={rigPlacement.perchAnchor}
                />
                {(["X", "Y", "Z"] as const).map((axis, index) => (
                  <CalibrationRange
                    key={axis}
                    label={`Perch offset ${axis}`}
                    max={0.5}
                    min={-0.5}
                    onChange={(component) =>
                      reviseRigPlacement((current) => {
                        const perchOffset = [...current.perchOffset] as [
                          number,
                          number,
                          number,
                        ];
                        perchOffset[index] = component;
                        return { ...current, perchOffset };
                      })
                    }
                    step={0.005}
                    value={rigPlacement.perchOffset[index]}
                  />
                ))}
                <CalibrationRange
                  label="Branch radius"
                  max={0.15}
                  min={0.03}
                  onChange={(gripRadius) =>
                    reviseRigPlacement((current) => ({
                      ...current,
                      gripRadius,
                    }))
                  }
                  step={0.0025}
                  value={rigPlacement.gripRadius}
                />
              </div>
              <label className="rig-review-confirm">
                <input
                  checked={rigReviewConfirmed}
                  disabled={rigPreviewPhase !== "ready"}
                  onChange={(event) =>
                    setRigReviewConfirmed(event.currentTarget.checked)
                  }
                  type="checkbox"
                />
                I orbited around the bind pose, verified toe contact, and
                watched the conservative head/spine pose without implausible
                deformation.
              </label>
            </>
          ) : (
            <ConsoleEmpty>
              Assign at least one inspected joint to both Head and Spine.
              Duplicate assignments are prevented; limb channels are optional.
            </ConsoleEmpty>
          )}
        </section>
      ) : inspection.rigging ? (
        <ConsoleEmpty>
          This rig cannot be previewed because its public asset or exact channel
          profile is unavailable. Retry validation or reject it; publication is
          held.
        </ConsoleEmpty>
      ) : null}
      <div className="asset-summary">
        <span>
          <strong>{inspection.rawAssets.length}</strong>
          raw assets
        </span>
        <span>
          <strong>{inspection.derivatives.length}</strong>
          derivatives
        </span>
        <span>
          <strong>
            {formatBytes(
              inspection.derivatives.reduce(
                (total, asset) => total + asset.bytes,
                0,
              ),
            )}
          </strong>
          public bundle
        </span>
      </div>
      <label htmlFor="review-note">Curator note or rejection reason</label>
      <textarea
        id="review-note"
        onChange={(event) => setReviewNote(event.target.value)}
        placeholder="Record why this candidate should advance or stop."
        value={reviewNote}
      />
      <label className="featured-check">
        <input
          checked={featured}
          onChange={(event) => setFeatured(event.target.checked)}
          type="checkbox"
        />
        Feature this bird in the public aviary
      </label>
      <div className="review-actions">
        <button
          className="approve"
          disabled={!publishable || busyAction !== null}
          type="button"
          onClick={() =>
            mutate(
              "approve",
              `/candidates/${inspection.candidateId}/approve`,
              {
                ...(reviewNote.trim() ? { note: reviewNote.trim() } : {}),
                featured,
                ...(rigPlacement ? { rigPlacement } : {}),
                ...(channelProfileValid ? { rigChannels } : {}),
                ...(rigReviewConfirmed ? { confirmRigReview: true } : {}),
              },
              "Candidate approved and published.",
            )
          }
        >
          {busyAction === "approve" ? "Publishing…" : "Approve & publish"}
        </button>
        <button
          className="reject"
          disabled={reviewNote.trim().length < 3 || busyAction !== null}
          type="button"
          onClick={() =>
            mutate(
              "reject",
              `/candidates/${inspection.candidateId}/reject`,
              { reason: reviewNote.trim() },
              "Candidate rejected; the last-good catalog is unchanged.",
            )
          }
        >
          {busyAction === "reject" ? "Rejecting…" : "Reject"}
        </button>
      </div>
      <div className="retry-row">
        <label htmlFor="retry-stage">Retry from</label>
        <select
          id="retry-stage"
          onChange={(event) => {
            setRetrySpendConfirmed(false);
            setRetryStage(
              event.target.value as
                | "reference"
                | "multiview"
                | "model"
                | "rigcheck"
                | "rig"
                | "validation",
            );
          }}
          value={retryStage}
        >
          <option value="reference">Reference image</option>
          <option value="multiview">Multiview</option>
          <option value="model">3D model</option>
          <option value="rigcheck">Free rig pre-check</option>
          <option value="rig">Avian rig (up to 25 credits)</option>
          <option value="validation">
            Validation + fresh avian rig (up to 25 credits)
          </option>
        </select>
        <button
          disabled={!retrySpendConfirmed || busyAction !== null}
          type="button"
          onClick={() => {
            setRetrySpendConfirmed(false);
            void mutate(
              "retry",
              `/candidates/${inspection.candidateId}/retry`,
              { fromStage: retryStage, confirmSpend: true },
              `Candidate queued from ${retryStage}.`,
            );
          }}
        >
          {busyAction === "retry" ? "Queueing…" : "Retry stage"}
        </button>
        {retryStage === "rig" || retryStage === "validation" ? (
          <small className="retry-cost-warning">
            Paid retry: reserves up to 25 provider credits before submission.
          </small>
        ) : null}
        <label className="retry-spend-confirm">
          <input
            checked={retrySpendConfirmed}
            onChange={(event) =>
              setRetrySpendConfirmed(event.currentTarget.checked)
            }
            type="checkbox"
          />
          {`I authorize this retry to reserve up to ${retryCreditsForStage(
            retryStage,
          )} provider credits.`}
        </label>
      </div>
    </div>
  );
}

function retryCreditsForStage(
  stage:
    "reference" | "multiview" | "model" | "rigcheck" | "rig" | "validation",
): number {
  if (stage === "reference") return 90;
  if (stage === "multiview") return 85;
  if (stage === "model") return 75;
  return 25;
}

function copyRigChannels(
  channels: BirdRigChannels | undefined,
): BirdRigChannels {
  return {
    head: [...(channels?.head ?? [])],
    spine: [...(channels?.spine ?? [])],
    leftLimb: [...(channels?.leftLimb ?? [])],
    rightLimb: [...(channels?.rightLimb ?? [])],
  };
}

function validateRigChannels(
  channels: BirdRigChannels,
  jointNames: readonly string[],
): boolean {
  if (channels.head.length === 0 || channels.spine.length === 0) return false;
  const inspected = new Set(jointNames);
  const assigned = [
    ...channels.head,
    ...channels.spine,
    ...channels.leftLimb,
    ...channels.rightLimb,
  ];
  return (
    assigned.length <= inspected.size &&
    new Set(assigned).size === assigned.length &&
    assigned.every((name) => inspected.has(name))
  );
}

function RigChannelMapper({
  channels,
  jointNames,
  onAssign,
}: {
  channels: BirdRigChannels;
  jointNames: readonly string[];
  onAssign: (
    jointName: string,
    channel: keyof BirdRigChannels | "ignore",
  ) => void;
}) {
  const selectedChannel = (
    jointName: string,
  ): keyof BirdRigChannels | "ignore" => {
    if (channels.head.includes(jointName)) return "head";
    if (channels.spine.includes(jointName)) return "spine";
    if (channels.leftLimb.includes(jointName)) return "leftLimb";
    if (channels.rightLimb.includes(jointName)) return "rightLimb";
    return "ignore";
  };
  const valid = validateRigChannels(channels, jointNames);

  return (
    <div className="rig-channel-map" data-testid="rig-channel-map">
      <div>
        <strong>Runtime bone channels</strong>
        <small>
          Map inspected joints to conservative motion roles. Head and Spine are
          required; each joint can have only one role.
        </small>
      </div>
      <div className="rig-channel-rows">
        {jointNames.map((jointName, index) => {
          const id = `rig-joint-${index}`;
          return (
            <label key={jointName} htmlFor={id}>
              <code title={jointName}>{jointName}</code>
              <select
                id={id}
                aria-label={`Motion channel for ${jointName}`}
                onChange={(event) =>
                  onAssign(
                    jointName,
                    event.currentTarget.value as
                      keyof BirdRigChannels | "ignore",
                  )
                }
                value={selectedChannel(jointName)}
              >
                <option value="ignore">Ignore</option>
                <option value="head">Head</option>
                <option value="spine">Spine</option>
                <option value="leftLimb">Left limb</option>
                <option value="rightLimb">Right limb</option>
              </select>
            </label>
          );
        })}
      </div>
      <small className={valid ? "ready" : "held"} role="status">
        {valid
          ? `${channels.head.length} head · ${channels.spine.length} spine · ${channels.leftLimb.length + channels.rightLimb.length} limb joints assigned`
          : "Assign at least one unique Head joint and one unique Spine joint to unlock the live preview."}
      </small>
    </div>
  );
}

function CalibrationRange({
  label,
  min,
  max,
  step,
  value,
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const id = `rig-${label.toLowerCase().replaceAll(" ", "-")}`;
  return (
    <label className="rig-calibration-control" htmlFor={id}>
      <span>{label}</span>
      <output htmlFor={id}>{value.toFixed(3)}</output>
      <input
        id={id}
        max={max}
        min={min}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        step={step}
        type="range"
        value={value}
      />
    </label>
  );
}

function ConsoleCardHeading({
  eyebrow,
  title,
  detail,
}: {
  eyebrow: string;
  title: string;
  detail: string;
}) {
  return (
    <header className="console-card-heading">
      <p>{eyebrow}</p>
      <h2>{title}</h2>
      <span>{detail}</span>
    </header>
  );
}

function ConsoleEmpty({ children }: { children: React.ReactNode }) {
  return <p className="console-empty">{children}</p>;
}

function StatusPill({ status }: { status: string }) {
  return (
    <span
      className={`status-pill status-${status.replaceAll("_", "-")}`}
      data-status={status}
    >
      <i />
      {status.replaceAll("_", " ")}
    </span>
  );
}

async function adminRequest<T = unknown>(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${API_BASE}/v1/admin${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Canopy-Actor": "local-curator",
      ...init.headers,
    },
  });
  const payload = (await response.json().catch(() => null)) as
    { error?: { message?: string } } | T | null;
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      payload.error?.message
        ? payload.error.message
        : `Curator API returned ${response.status}.`;
    throw new Error(message);
  }
  return payload as T;
}

function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

function formatConsoleDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Pending";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function formatGateMeasure(gate: ValidationGate): string {
  if (gate.measured === undefined) return gate.passed ? "Passed" : "Failed";
  return gate.limit === undefined
    ? String(gate.measured)
    : `${String(gate.measured)} · limit ${String(gate.limit)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The curator action failed.";
}
