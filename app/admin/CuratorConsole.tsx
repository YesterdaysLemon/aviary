"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatBytes, loadCatalog } from "../birds";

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
  technicalPassed: boolean;
  silhouettePassed: boolean;
  gates: ValidationGate[];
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
    "reference" | "multiview" | "model" | "validation"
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
  retryStage: "reference" | "multiview" | "model" | "validation";
  reviewNote: string;
  featured: boolean;
  busyAction: string | null;
  setRetryStage: (
    stage: "reference" | "multiview" | "model" | "validation",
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
  const publishable = inspection.technicalPassed && inspection.silhouettePassed;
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
          onChange={(event) =>
            setRetryStage(
              event.target.value as
                "reference" | "multiview" | "model" | "validation",
            )
          }
          value={retryStage}
        >
          <option value="reference">Reference image</option>
          <option value="multiview">Multiview</option>
          <option value="model">3D model</option>
          <option value="validation">Validation only</option>
        </select>
        <button
          disabled={busyAction !== null}
          type="button"
          onClick={() =>
            mutate(
              "retry",
              `/candidates/${inspection.candidateId}/retry`,
              { fromStage: retryStage },
              `Candidate queued from ${retryStage}.`,
            )
          }
        >
          {busyAction === "retry" ? "Queueing…" : "Retry stage"}
        </button>
      </div>
    </div>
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
