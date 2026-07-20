"use client";

import {
  Component,
  startTransition,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { AviaryScene, type SceneQuality } from "./AviaryScene";
import {
  STUDIO_BIRDS,
  formatBytes,
  formatDate,
  loadCatalog,
  type BirdRecord,
  type CatalogState,
} from "./birds";

type InspectorView = "field-note" | "archive";
type MotionSetting = "system" | "full" | "reduced";

const QUALITY_LABELS: Record<SceneQuality, string> = {
  high: "High",
  balanced: "Balanced",
  lite: "Lite",
};

export function CanopySliceApp() {
  const systemReducedMotion = useReducedMotion();
  const [motionSetting, setMotionSetting] = useState<MotionSetting>("system");
  const reducedMotion =
    motionSetting === "reduced" ||
    (motionSetting === "system" && systemReducedMotion);
  const [quality, setQuality] = useState<SceneQuality>("balanced");
  const [catalog, setCatalog] = useState<CatalogState>({
    source: "studio",
    birds: [...STUDIO_BIRDS],
  });
  const [catalogPhase, setCatalogPhase] = useState<
    "loading" | "live" | "studio"
  >("loading");
  const [selectedId, setSelectedId] = useState<string | null>(
    STUDIO_BIRDS[0]?.id ?? null,
  );
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [sceneKey, setSceneKey] = useState(0);
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [inspectorView, setInspectorView] =
    useState<InspectorView>("field-note");
  const [inspectorOpen, setInspectorOpen] = useState(true);

  const birds = catalog.birds;
  const selectedBird =
    birds.find((bird) => bird.id === selectedId) ?? birds[0] ?? null;
  const nextIssue = Math.max(0, ...birds.map((bird) => bird.issue)) + 1;

  useEffect(() => {
    const controller = new AbortController();
    loadCatalog(controller.signal)
      .then((nextCatalog) => {
        startTransition(() => {
          setCatalog(nextCatalog);
          setCatalogPhase("live");
          setSelectedId((current) => {
            const currentSlug = STUDIO_BIRDS.find(
              (bird) => bird.id === current,
            )?.slug;
            return (
              nextCatalog.birds.find((bird) => bird.slug === currentSlug)?.id ??
              nextCatalog.birds.find((bird) => bird.featured)?.id ??
              nextCatalog.birds[0]?.id ??
              null
            );
          });
          setFocusedId((current) => {
            if (!current) return null;
            const currentSlug = STUDIO_BIRDS.find(
              (bird) => bird.id === current,
            )?.slug;
            return (
              nextCatalog.birds.find((bird) => bird.slug === currentSlug)?.id ??
              null
            );
          });
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCatalogPhase("studio");
        } else {
          setCatalogPhase("studio");
        }
      })
      .finally(() => undefined);
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const coarse = window.matchMedia("(pointer: coarse)").matches;
      const lowConcurrency =
        typeof navigator.hardwareConcurrency === "number" &&
        navigator.hardwareConcurrency <= 4;
      if (coarse || lowConcurrency) setQuality("lite");
      if (coarse) setInspectorOpen(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const selectBird = useCallback((id: string) => {
    startTransition(() => {
      setSelectedId(id || null);
      setFocusedId(id || null);
      if (id) {
        setInspectorView("field-note");
        setInspectorOpen(true);
      }
    });
  }, []);

  const resetCamera = useCallback(() => {
    setFocusedId(null);
    setResetKey((value) => value + 1);
  }, []);

  const cycleBird = useCallback(
    (direction: number) => {
      if (birds.length === 0) return;
      const currentIndex = birds.findIndex((bird) => bird.id === selectedId);
      const nextIndex =
        (Math.max(0, currentIndex) + direction + birds.length) % birds.length;
      selectBird(birds[nextIndex].id);
    },
    [birds, selectBird, selectedId],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.key === "Escape" || event.key.toLowerCase() === "r") {
        resetCamera();
      } else if (event.key === "]") {
        cycleBird(1);
      } else if (event.key === "[") {
        cycleBird(-1);
      } else if (event.key.toLowerCase() === "m") {
        setMotionSetting((current) =>
          current === "reduced" ? "full" : "reduced",
        );
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [cycleBird, resetCamera]);

  const cycleQuality = () => {
    setQuality((current) =>
      current === "lite"
        ? "balanced"
        : current === "balanced"
          ? "high"
          : "lite",
    );
  };

  const motionLabel =
    motionSetting === "system"
      ? systemReducedMotion
        ? "Reduced · system"
        : "Motion · system"
      : motionSetting === "reduced"
        ? "Reduced"
        : "Motion on";

  return (
    <main
      className="canopy-app"
      data-catalog-source={catalog.source}
      data-reduced-motion={reducedMotion ? "true" : "false"}
      data-testid="canopy-slice-app"
    >
      <ViewerBoundary
        fallback={
          <SceneUnavailable
            onRetry={() => {
              setSceneReady(false);
              setSceneFailed(false);
              setSceneKey((value) => value + 1);
            }}
          />
        }
        onError={() => {
          setSceneFailed(true);
          setSceneReady(true);
        }}
        resetKey={sceneKey}
      >
        <AviaryScene
          birds={birds}
          focusedId={focusedId}
          key={sceneKey}
          onReady={() => {
            setSceneFailed(false);
            setSceneReady(true);
          }}
          onSelect={selectBird}
          quality={quality}
          reducedMotion={reducedMotion}
          resetKey={resetKey}
          selectedId={selectedId}
        />
      </ViewerBoundary>

      {!sceneReady && !sceneFailed ? (
        <div className="scene-opening" role="status" aria-live="polite">
          <span />
          Warming the glasshouse
        </div>
      ) : null}

      <header className="topbar">
        <button
          className="wordmark"
          type="button"
          onClick={resetCamera}
          aria-label="Canopy Slice — return to aviary overview"
        >
          <span className="wordmark-seal" aria-hidden="true">
            CS
          </span>
          <span>
            <strong>Canopy Slice</strong>
            <small>Weekly generative aviary</small>
          </span>
        </button>
        <div className="topbar-center" aria-label="Collection status">
          <span className="live-dot" data-live={catalogPhase === "live"} />
          <span data-testid="catalog-status">
            {catalogPhase === "loading"
              ? "Checking the model cache"
              : catalogPhase === "live"
                ? `${birds.length} cached residents`
                : "Studio specimens on view"}
          </span>
        </div>
        <button
          className="round-button info-button"
          type="button"
          aria-expanded={inspectorOpen}
          aria-controls="field-guide"
          onClick={() => setInspectorOpen((open) => !open)}
        >
          <span aria-hidden="true">i</span>
          <span className="sr-only">Toggle field guide</span>
        </button>
      </header>

      <section className="hero-copy" data-testid="hero-copy">
        <p className="eyebrow">
          <span>
            Specimen {String(selectedBird?.issue ?? 7).padStart(2, "0")}
          </span>
          <span aria-hidden="true" />
          <span>July collection</span>
        </p>
        <h1>
          The aviary
          <br />
          <em>grows itself.</em>
        </h1>
        <p className="hero-lede">
          Every week, a new AI-crafted bird passes through our model lab and
          settles into this quiet, sunlit glasshouse.
        </p>
        <div className="next-arrival">
          <span className="calendar-mark" aria-hidden="true">
            M
          </span>
          <span>
            <small>Next arrival</small>
            <strong>Monday · 16:00 UTC</strong>
          </span>
        </div>
      </section>

      <aside
        className={`field-guide ${inspectorOpen ? "is-open" : "is-closed"}`}
        id="field-guide"
        data-testid="catalog-panel"
        aria-label="Bird field guide"
      >
        <div
          className="guide-tabs"
          role="tablist"
          aria-label="Field guide views"
        >
          <button
            type="button"
            role="tab"
            aria-selected={inspectorView === "field-note"}
            onClick={() => setInspectorView("field-note")}
          >
            Field note
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inspectorView === "archive"}
            onClick={() => setInspectorView("archive")}
          >
            Archive
          </button>
          <button
            className="guide-close"
            type="button"
            aria-label="Close field guide"
            onClick={() => setInspectorOpen(false)}
          >
            ×
          </button>
        </div>

        {inspectorView === "field-note" && selectedBird ? (
          <FieldNote bird={selectedBird} />
        ) : (
          <Archive
            birds={birds}
            onSelect={selectBird}
            selectedId={selectedBird?.id ?? null}
          />
        )}
      </aside>

      <div className="scene-controls" aria-label="Aviary view controls">
        <button
          type="button"
          data-testid="reset-camera"
          onClick={resetCamera}
          title="Reset camera (R)"
        >
          <span className="control-icon orbit-icon" aria-hidden="true" />
          <span>Reset view</span>
        </button>
        <button
          type="button"
          data-testid="motion-toggle"
          aria-pressed={reducedMotion}
          onClick={() =>
            setMotionSetting((current) =>
              current === "system"
                ? systemReducedMotion
                  ? "full"
                  : "reduced"
                : current === "reduced"
                  ? "full"
                  : "system",
            )
          }
          title="Toggle motion (M)"
        >
          <span className="control-icon motion-icon" aria-hidden="true" />
          <span>{motionLabel}</span>
        </button>
        <button
          type="button"
          data-testid="quality-toggle"
          onClick={cycleQuality}
          title="Cycle rendering quality"
        >
          <span className="control-icon quality-icon" aria-hidden="true" />
          <span>{QUALITY_LABELS[quality]}</span>
        </button>
      </div>

      <div className="orbit-hint" aria-hidden="true">
        <span className="mouse-mark" />
        Drag to orbit <i /> Pinch to zoom
      </div>

      <nav
        className="bird-rail"
        aria-label="Bird arrival timeline"
        data-testid="bird-timeline"
      >
        <div className="rail-heading">
          <span>Recent arrivals</span>
          <small>[ / ] to browse</small>
        </div>
        <div className="rail-list">
          {birds.map((bird) => (
            <BirdRailCard
              bird={bird}
              key={bird.id}
              onSelect={selectBird}
              selected={bird.id === selectedBird?.id}
            />
          ))}
          <div className="future-card" aria-label="Next bird arriving Monday">
            <span>{String(nextIssue).padStart(2, "0")}</span>
            <div className="future-mark">?</div>
            <small>Monday</small>
          </div>
        </div>
      </nav>

      <div className="screen-reader-help">
        <p id="keyboard-help">
          Use arrow keys to orbit, plus and minus to zoom, left bracket and
          right bracket to select birds, R or Escape to reset the camera, and M
          to toggle reduced motion.
        </p>
      </div>
    </main>
  );
}

function FieldNote({ bird }: { bird: BirdRecord }) {
  const isGenerated = bird.source === "live";
  return (
    <div className="field-note" role="tabpanel">
      <div
        className="specimen-portrait"
        style={
          {
            "--bird-back": bird.palette.back,
            "--bird-breast": bird.palette.breast,
            "--bird-accent": bird.palette.accent,
          } as React.CSSProperties
        }
      >
        {bird.previewUrl ? (
          <div
            className="portrait-preview"
            aria-label={`Generated study of ${bird.commonName}`}
            role="img"
            style={{ backgroundImage: `url("${bird.previewUrl}")` }}
          />
        ) : (
          <div className="portrait-bird" aria-hidden="true">
            <span className="portrait-tail" />
            <span className="portrait-body" />
            <span className="portrait-wing" />
            <span className="portrait-head" />
            <span className="portrait-beak" />
          </div>
        )}
        <span className="portrait-number">
          № {String(bird.issue).padStart(2, "0")}
        </span>
        <span
          className={`asset-badge ${isGenerated ? "verified" : "stand-in"}`}
        >
          <i />
          {isGenerated ? "Cached model" : "Procedural study"}
        </span>
      </div>

      <div className="note-heading">
        <div>
          <p>{bird.nickname}</p>
          <h2 data-testid="selected-bird-name">{bird.commonName}</h2>
          <em>{bird.scientificName}</em>
        </div>
        <span className="issue-stamp">
          CS·{String(bird.issue).padStart(2, "0")}
        </span>
      </div>

      <p className="bird-description">{bird.description}</p>
      <blockquote>“{bird.fieldNote}”</blockquote>

      <dl className="bird-facts">
        <div>
          <dt>Habitat</dt>
          <dd>{bird.habitat}</dd>
        </div>
        <div>
          <dt>Region</dt>
          <dd>{bird.region}</dd>
        </div>
        <div>
          <dt>Conservation</dt>
          <dd>{bird.conservationStatus}</dd>
        </div>
        <div>
          <dt>Arrived</dt>
          <dd>{formatDate(bird.publishedAt)}</dd>
        </div>
      </dl>

      <details className="provenance">
        <summary>
          <span>
            <i aria-hidden="true">◇</i>
            Model provenance
          </span>
          <span aria-hidden="true">＋</span>
        </summary>
        <div className="provenance-body">
          <p>{bird.provenance.promptSummary}</p>
          <dl>
            <div>
              <dt>Provider</dt>
              <dd>{bird.provenance.provider}</dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd>{bird.provenance.modelVersion}</dd>
            </div>
            <div>
              <dt>Generated</dt>
              <dd>{formatDate(bird.generatedAt)}</dd>
            </div>
            <div>
              <dt>Asset</dt>
              <dd>
                {bird.provenance.sha256
                  ? `${bird.provenance.sha256.slice(0, 10)}…`
                  : "Local fallback"}
              </dd>
            </div>
            <div>
              <dt>Geometry</dt>
              <dd>
                {bird.provenance.triangles
                  ? `${bird.provenance.triangles.toLocaleString()} tris`
                  : "Procedural"}
              </dd>
            </div>
            <div>
              <dt>Download</dt>
              <dd>{formatBytes(bird.provenance.bytes)}</dd>
            </div>
          </dl>
        </div>
      </details>
    </div>
  );
}

function Archive({
  birds,
  selectedId,
  onSelect,
}: {
  birds: readonly BirdRecord[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="archive-view" role="tabpanel">
      <div className="archive-intro">
        <p>Season one · 2026</p>
        <h2>A growing field index</h2>
        <span>
          Approved residents remain cached, traceable, and available between
          weekly arrivals.
        </span>
      </div>
      <div className="archive-list">
        {birds.map((bird) => (
          <button
            type="button"
            className={bird.id === selectedId ? "selected" : ""}
            key={bird.id}
            onClick={() => onSelect(bird.id)}
            data-testid={`archive-bird-${bird.slug}`}
          >
            <span
              className="archive-swatch"
              style={{
                background: `linear-gradient(145deg, ${bird.palette.accent}, ${bird.palette.back})`,
              }}
            />
            <span>
              <small>№ {String(bird.issue).padStart(2, "0")}</small>
              <strong>{bird.commonName}</strong>
              <em>{formatDate(bird.publishedAt)}</em>
            </span>
            <i aria-hidden="true">↗</i>
          </button>
        ))}
      </div>
    </div>
  );
}

function BirdRailCard({
  bird,
  selected,
  onSelect,
}: {
  bird: BirdRecord;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className={`rail-card ${selected ? "selected" : ""}`}
      aria-pressed={selected}
      data-testid={`bird-card-${bird.slug}`}
      onClick={() => onSelect(bird.id)}
    >
      <span className="rail-number">{String(bird.issue).padStart(2, "0")}</span>
      <span
        className="rail-avatar"
        style={
          {
            "--avatar-back": bird.palette.back,
            "--avatar-breast": bird.palette.breast,
            "--avatar-accent": bird.palette.accent,
          } as React.CSSProperties
        }
        aria-hidden="true"
      >
        <i />
      </span>
      <span className="rail-copy">
        <strong>{bird.commonName}</strong>
        <em>{bird.scientificName}</em>
      </span>
      <span className="rail-date">
        {formatDate(bird.publishedAt).split(",")[0]}
      </span>
    </button>
  );
}

function SceneUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      className="scene-unavailable"
      data-testid="scene-fallback"
      role="alert"
    >
      <div className="fallback-canopy" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div>
        <p>Quiet mode</p>
        <h2>The 3D glasshouse could not open.</h2>
        <span>
          Your browser may have paused WebGL. The complete field guide is still
          available.
        </span>
        <button type="button" onClick={onRetry}>
          Try the glasshouse again
        </button>
      </div>
    </div>
  );
}

class ViewerBoundary extends Component<
  {
    children: ReactNode;
    fallback: ReactNode;
    onError: () => void;
    resetKey: number;
  },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onError();
  }

  componentDidUpdate(previous: Readonly<{ resetKey: number }>) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}
