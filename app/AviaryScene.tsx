"use client";

import { Html, PerspectiveCamera, useGLTF } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  Component,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as THREE from "three";
import { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import {
  MAX_SCENE_BIRDS,
  assignBirdToSceneSlot,
  type BirdPalette,
  type BirdRecord,
} from "./birds";
import { LivingHabitat } from "./scene/LivingHabitat";
import { RiggedBirdModel, type BirdRigReport } from "./scene/RiggedBirdModel";

export type SceneQuality = "high" | "balanced" | "lite";

type AviarySceneProps = {
  birds: readonly BirdRecord[];
  focusedId: string | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  resetKey: number;
  reducedMotion: boolean;
  quality: SceneQuality;
  onReady?: () => void;
};

const OVERVIEW_POSITION = new THREE.Vector3(10.8, 7.6, 12.6);
const OVERVIEW_TARGET = new THREE.Vector3(0, 3.15, 0);
const ZERO_PERCH_OFFSET = [0, 0, 0] as const;

function createSceneBirdWindow(
  birds: readonly BirdRecord[],
  selectedId: string | null,
  focusedId: string | null,
): BirdRecord[] {
  const birdsById = new Map(birds.map((bird) => [bird.id, bird]));
  const pinnedIds = [...new Set([selectedId, focusedId])]
    .filter((id): id is string => Boolean(id))
    .filter((id) => birdsById.has(id));
  const pinnedSet = new Set(pinnedIds);
  const window = birds.slice(0, MAX_SCENE_BIRDS);

  for (const pinnedId of pinnedIds) {
    if (window.some((bird) => bird.id === pinnedId)) continue;
    const pinnedBird = birdsById.get(pinnedId);
    if (!pinnedBird) continue;
    if (window.length < MAX_SCENE_BIRDS) {
      window.push(pinnedBird);
      continue;
    }
    for (let index = window.length - 1; index >= 0; index -= 1) {
      if (pinnedSet.has(window[index].id)) continue;
      window[index] = pinnedBird;
      break;
    }
  }

  return window.map(assignBirdToSceneSlot);
}

export function AviaryScene({
  birds,
  focusedId,
  selectedId,
  onSelect,
  resetKey,
  reducedMotion,
  quality,
  onReady,
}: AviarySceneProps) {
  const [failedModelUrls, setFailedModelUrls] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [rigReports, setRigReports] = useState<
    ReadonlyMap<string, BirdRigReport>
  >(() => new Map());
  const sceneBirds = useMemo(
    () => createSceneBirdWindow(birds, selectedId, focusedId),
    [birds, focusedId, selectedId],
  );
  const sceneBirdIds = useMemo(
    () => sceneBirds.map((bird) => bird.id).join(","),
    [sceneBirds],
  );
  const sceneSlotMap = useMemo(
    () => sceneBirds.map((bird, index) => `${index}:${bird.id}`).join(","),
    [sceneBirds],
  );
  const focusedSceneSlot = focusedId
    ? sceneBirds.findIndex((bird) => bird.id === focusedId)
    : -1;
  const focusedBird =
    focusedSceneSlot >= 0 ? sceneBirds[focusedSceneSlot] : null;

  const handleModelError = (modelUrl: string) => {
    setFailedModelUrls((current) => {
      if (current.has(modelUrl)) return current;
      const next = new Set(current);
      next.add(modelUrl);
      return next;
    });
  };
  const handleRigReady = useCallback((report: BirdRigReport) => {
    setRigReports((current) => {
      const previous = current.get(report.slug);
      if (
        previous &&
        previous.skinCount === report.skinCount &&
        previous.boneCount === report.boneCount &&
        previous.headBones === report.headBones &&
        previous.spineBones === report.spineBones &&
        previous.leftLimbBones === report.leftLimbBones &&
        previous.rightLimbBones === report.rightLimbBones &&
        previous.profileComplete === report.profileComplete
      ) {
        return current;
      }
      const next = new Map(current);
      next.set(report.slug, report);
      return next;
    });
  }, []);

  const fallbackCount = sceneBirds.filter((bird) => {
    const sources = modelCandidates(bird, quality);
    return (
      sources.length === 0 ||
      sources.every((source) => failedModelUrls.has(source))
    );
  }).length;
  const catalogRiggedCount = birds.filter((bird) => bird.riggedModelUrl).length;
  const activeRigReports =
    quality === "lite"
      ? []
      : sceneBirds
          .filter(
            (bird) =>
              bird.riggedModelUrl && !failedModelUrls.has(bird.riggedModelUrl),
          )
          .map((bird) => rigReports.get(bird.slug))
          .filter((report): report is BirdRigReport => Boolean(report));
  const activeRiggedCount = activeRigReports.length;
  const profiledRiggedCount = activeRigReports.filter(
    (report) => report.profileComplete,
  ).length;
  const rigChannelCount = activeRigReports.reduce(
    (total, report) =>
      total +
      report.headBones +
      report.spineBones +
      report.leftLimbBones +
      report.rightLimbBones,
    0,
  );

  return (
    <div
      className="scene-shell"
      data-testid="aviary-scene"
      aria-label="Interactive three-dimensional glasshouse aviary"
    >
      <Canvas
        data-testid="aviary-canvas"
        dpr={
          quality === "high"
            ? [1, 1.75]
            : quality === "balanced"
              ? [0.9, 1.35]
              : [0.75, 1]
        }
        frameloop={reducedMotion ? "demand" : "always"}
        gl={{
          antialias: quality !== "lite",
          alpha: false,
          powerPreference: "high-performance",
        }}
        onCreated={({ gl }) => {
          gl.domElement.dataset.testid = "aviary-webgl";
          gl.domElement.dataset.renderReady = "true";
          gl.domElement.dataset.birdRoots = String(sceneBirds.length);
          gl.domElement.dataset.catalogBirds = String(birds.length);
          gl.domElement.dataset.sceneBirds = sceneBirdIds;
          gl.domElement.dataset.sceneSlots = sceneSlotMap;
          gl.domElement.dataset.focusedSceneSlot = String(focusedSceneSlot);
          gl.domElement.dataset.fallbackBirds = String(fallbackCount);
          gl.domElement.dataset.catalogRiggedBirds = String(catalogRiggedCount);
          gl.domElement.dataset.riggedBirds = "0";
          gl.domElement.dataset.rigProfiledBirds = "0";
          gl.domElement.dataset.rigChannels = "0";
          gl.domElement.dataset.animationSystem = "static-lod";
          gl.domElement.dataset.selectedBird = selectedId ?? "overview";
          gl.domElement.dataset.cameraMode = focusedId ? "focus" : "overview";
          gl.domElement.dataset.quality = quality;
          gl.domElement.dataset.lodLevel =
            quality === "high" ? "0" : quality === "balanced" ? "1" : "2";
          gl.domElement.dataset.touchControls = "orbit-dolly";
          gl.domElement.style.touchAction = "none";
          gl.domElement.setAttribute(
            "aria-label",
            "Canopy Slice 3D aviary canvas",
          );
          onReady?.();
        }}
        onPointerMissed={(event) => {
          if (event.type === "click") onSelect("");
        }}
        performance={{ min: 0.55 }}
        shadows={quality === "lite" ? false : "percentage"}
      >
        <color attach="background" args={["#c9d0b8"]} />
        <fog attach="fog" args={["#c9d0b8", 15, 34]} />
        <PerspectiveCamera
          makeDefault
          position={OVERVIEW_POSITION.toArray()}
          fov={44}
          near={0.1}
          far={80}
        />
        <CameraRig
          resetKey={resetKey}
          selectedBird={focusedBird}
          reducedMotion={reducedMotion}
        />
        <SceneProbe
          catalogBirdCount={birds.length}
          fallbackCount={fallbackCount}
          focusedId={focusedId}
          focusedSceneSlot={focusedSceneSlot}
          catalogRiggedCount={catalogRiggedCount}
          rigChannelCount={rigChannelCount}
          rigProfiledCount={profiledRiggedCount}
          riggedCount={activeRiggedCount}
          quality={quality}
          sceneBirdCount={sceneBirds.length}
          sceneBirdIds={sceneBirdIds}
          sceneSlotMap={sceneSlotMap}
          selectedId={selectedId}
        />
        <hemisphereLight
          color="#fff9df"
          groundColor="#334c37"
          intensity={1.35}
        />
        <ambientLight color="#fff6d4" intensity={0.54} />
        <directionalLight
          castShadow={quality !== "lite"}
          color="#fff0bd"
          intensity={2.8}
          position={[-7, 13, 8]}
          shadow-bias={-0.0005}
          shadow-camera-bottom={-10}
          shadow-camera-far={38}
          shadow-camera-left={-12}
          shadow-camera-right={12}
          shadow-camera-top={12}
          shadow-mapSize={quality === "high" ? [1536, 1536] : [768, 768]}
        />
        <pointLight
          color="#e5bd72"
          distance={16}
          intensity={5.8}
          position={[5.5, 5.2, -5]}
        />
        <Suspense fallback={<LoadingPerch />}>
          <Glasshouse quality={quality} />
          <LivingHabitat
            birds={sceneBirds}
            quality={quality}
            reducedMotion={reducedMotion}
          />
          <BirdCollection
            birds={sceneBirds}
            failedModelUrls={failedModelUrls}
            onModelError={handleModelError}
            onRigReady={handleRigReady}
            onSelect={onSelect}
            quality={quality}
            reducedMotion={reducedMotion}
            selectedId={selectedId}
          />
          <Pollen
            count={
              reducedMotion
                ? 34
                : quality === "high"
                  ? 170
                  : quality === "lite"
                    ? 48
                    : 96
            }
            reducedMotion={reducedMotion}
          />
        </Suspense>
      </Canvas>
      <div className="scene-vignette" aria-hidden="true" />
      <div className="scene-grain" aria-hidden="true" />
    </div>
  );
}

function SceneProbe({
  catalogBirdCount,
  catalogRiggedCount,
  fallbackCount,
  focusedId,
  focusedSceneSlot,
  rigChannelCount,
  rigProfiledCount,
  riggedCount,
  quality,
  sceneBirdCount,
  sceneBirdIds,
  sceneSlotMap,
  selectedId,
}: {
  catalogBirdCount: number;
  catalogRiggedCount: number;
  fallbackCount: number;
  focusedId: string | null;
  focusedSceneSlot: number;
  rigChannelCount: number;
  rigProfiledCount: number;
  riggedCount: number;
  quality: SceneQuality;
  sceneBirdCount: number;
  sceneBirdIds: string;
  sceneSlotMap: string;
  selectedId: string | null;
}) {
  useEffect(() => {
    const canvas = aviaryCanvasElement();
    if (!canvas) return;
    canvas.dataset.birdRoots = String(sceneBirdCount);
    canvas.dataset.catalogBirds = String(catalogBirdCount);
    canvas.dataset.sceneBirds = sceneBirdIds;
    canvas.dataset.sceneSlots = sceneSlotMap;
    canvas.dataset.focusedSceneSlot = String(focusedSceneSlot);
    canvas.dataset.catalogRiggedBirds = String(catalogRiggedCount);
    canvas.dataset.fallbackBirds = String(fallbackCount);
    canvas.dataset.riggedBirds = String(riggedCount);
    canvas.dataset.rigProfiledBirds = String(rigProfiledCount);
    canvas.dataset.rigChannels = String(rigChannelCount);
    canvas.dataset.animationSystem =
      riggedCount > 0 ? "avian-skeletal-v1" : "static-lod";
    canvas.dataset.selectedBird = selectedId ?? "overview";
    canvas.dataset.cameraMode = focusedId ? "focus" : "overview";
    canvas.dataset.quality = quality;
    canvas.dataset.lodLevel =
      quality === "high" ? "0" : quality === "balanced" ? "1" : "2";
    canvas.dataset.touchControls = "orbit-dolly";
  }, [
    catalogBirdCount,
    catalogRiggedCount,
    fallbackCount,
    focusedId,
    focusedSceneSlot,
    quality,
    rigChannelCount,
    rigProfiledCount,
    riggedCount,
    sceneBirdCount,
    sceneBirdIds,
    sceneSlotMap,
    selectedId,
  ]);
  return null;
}

function CameraRig({
  resetKey,
  selectedBird,
  reducedMotion,
}: {
  resetKey: number;
  selectedBird: BirdRecord | null;
  reducedMotion: boolean;
}) {
  const controls = useRef<OrbitControlsImpl | null>(null);
  const { camera, gl, invalidate } = useThree();
  const desiredPosition = useRef(OVERVIEW_POSITION.clone());
  const desiredTarget = useRef(OVERVIEW_TARGET.clone());
  const isTransitioning = useRef(true);
  const publishCameraPosition = useCallback(() => {
    const canvas = aviaryCanvasElement();
    if (!canvas) return;
    canvas.dataset.cameraPosition = camera.position
      .toArray()
      .map((value) => value.toFixed(3))
      .join(",");
  }, [camera]);
  const redraw = useCallback(() => {
    publishCameraPosition();
    invalidate();
  }, [invalidate, publishCameraPosition]);

  useEffect(() => {
    publishCameraPosition();
  }, [publishCameraPosition]);

  useEffect(() => {
    const canvas = gl.domElement;
    const activeControls = new OrbitControlsImpl(camera, canvas);
    activeControls.enableDamping = true;
    activeControls.dampingFactor = 0.075;
    activeControls.enablePan = false;
    activeControls.minDistance = 3.4;
    activeControls.maxDistance = 24;
    activeControls.minPolarAngle = 0.28;
    activeControls.maxPolarAngle = Math.PI * 0.485;
    activeControls.target.copy(OVERVIEW_TARGET);
    activeControls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    activeControls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    const stopTransition = () => {
      isTransitioning.current = false;
    };
    activeControls.addEventListener("start", stopTransition);
    activeControls.addEventListener("change", redraw);
    activeControls.addEventListener("end", redraw);
    canvas.style.setProperty("touch-action", "none", "important");
    controls.current = activeControls;
    activeControls.update();

    return () => {
      activeControls.dispose();
      if (controls.current === activeControls) controls.current = null;
    };
  }, [camera, gl, redraw]);

  useEffect(() => {
    if (controls.current) {
      controls.current.enableDamping = !reducedMotion;
      invalidate();
    }
  }, [invalidate, reducedMotion]);

  useEffect(() => {
    desiredPosition.current.copy(OVERVIEW_POSITION);
    desiredTarget.current.copy(OVERVIEW_TARGET);
    isTransitioning.current = true;
    invalidate();
  }, [invalidate, resetKey]);

  useEffect(() => {
    if (!selectedBird) {
      desiredPosition.current.copy(OVERVIEW_POSITION);
      desiredTarget.current.copy(OVERVIEW_TARGET);
      isTransitioning.current = true;
      invalidate();
      return;
    }
    const [x, y, z] =
      selectedBird.motion === "flight"
        ? ([0, 4.5, -0.25] as const)
        : selectedBird.perch;
    desiredTarget.current.set(x, y + 0.48, z);
    const angle = selectedBird.facing + 0.42;
    const radius = selectedBird.motion === "flight" ? 8.6 : 5.4;
    desiredPosition.current.set(
      x + Math.cos(angle) * radius,
      y + (selectedBird.motion === "flight" ? 3.1 : 2.05),
      z + Math.sin(angle) * radius,
    );
    isTransitioning.current = true;
    invalidate();
  }, [invalidate, selectedBird]);

  useEffect(() => {
    const offset = new THREE.Vector3();
    const spherical = new THREE.Spherical();
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable ||
        !controls.current
      ) {
        return;
      }

      offset.copy(camera.position).sub(controls.current.target);
      spherical.setFromVector3(offset);
      let handled = true;
      if (event.key === "ArrowLeft") spherical.theta -= 0.1;
      else if (event.key === "ArrowRight") spherical.theta += 0.1;
      else if (event.key === "ArrowUp") spherical.phi -= 0.075;
      else if (event.key === "ArrowDown") spherical.phi += 0.075;
      else if (event.key === "+" || event.key === "=") spherical.radius *= 0.9;
      else if (event.key === "-" || event.key === "_") spherical.radius *= 1.1;
      else handled = false;

      if (!handled) return;
      event.preventDefault();
      isTransitioning.current = false;
      spherical.radius = THREE.MathUtils.clamp(spherical.radius, 3.4, 24);
      spherical.phi = THREE.MathUtils.clamp(
        spherical.phi,
        0.28,
        Math.PI * 0.485,
      );
      offset.setFromSpherical(spherical);
      camera.position.copy(controls.current.target).add(offset);
      controls.current.update();
      invalidate();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [camera, invalidate]);

  useFrame((_, delta) => {
    if (!isTransitioning.current || !controls.current) return;
    const damping = reducedMotion
      ? 1
      : 1 - Math.pow(0.0025, Math.min(delta, 0.05));
    camera.position.lerp(desiredPosition.current, damping);
    controls.current.target.lerp(desiredTarget.current, damping);
    controls.current.update();
    if (
      camera.position.distanceToSquared(desiredPosition.current) < 0.002 &&
      controls.current.target.distanceToSquared(desiredTarget.current) < 0.002
    ) {
      camera.position.copy(desiredPosition.current);
      controls.current.target.copy(desiredTarget.current);
      controls.current.update();
      isTransitioning.current = false;
    } else {
      // Demand rendering needs one explicit request per eased transition
      // frame. Continuous mode ignores the extra request.
      invalidate();
    }
  });

  return null;
}

function aviaryCanvasElement(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>(
    'canvas[data-testid="aviary-webgl"]',
  );
}

function LoadingPerch() {
  return (
    <Html center>
      <div className="scene-loader" role="status">
        <span className="scene-loader-mark" />
        Opening the glasshouse…
      </div>
    </Html>
  );
}

function Glasshouse({ quality }: { quality: SceneQuality }) {
  const posts = useMemo(
    () =>
      Array.from({ length: 12 }, (_, index) => {
        const angle = (index / 12) * Math.PI * 2;
        return {
          angle,
          bottom: new THREE.Vector3(
            Math.cos(angle) * 8.1,
            0,
            Math.sin(angle) * 8.1,
          ),
          top: new THREE.Vector3(
            Math.cos(angle) * 8.1,
            6.75,
            Math.sin(angle) * 8.1,
          ),
        };
      }),
    [],
  );

  return (
    <group name="glasshouse">
      <mesh
        receiveShadow
        position={[0, -0.14, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <circleGeometry args={[10.7, 64]} />
        <meshStandardMaterial color="#51624a" roughness={0.94} />
      </mesh>
      <mesh
        receiveShadow
        position={[0, -0.08, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <ringGeometry args={[4.55, 8.05, 64]} />
        <meshStandardMaterial color="#9c9273" roughness={0.9} />
      </mesh>
      <mesh
        receiveShadow
        position={[0, -0.045, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <circleGeometry args={[4.55, 64]} />
        <meshStandardMaterial color="#62745a" roughness={1} />
      </mesh>

      {posts.map((post, index) => (
        <group key={index}>
          <Beam
            color="#3e4a42"
            end={post.top}
            radius={0.075}
            start={post.bottom}
          />
          <Beam
            color="#465148"
            end={new THREE.Vector3(0, 9.05, 0)}
            radius={0.065}
            start={post.top}
          />
        </group>
      ))}
      <mesh position={[0, 6.75, 0]}>
        <torusGeometry args={[8.1, 0.09, 8, 96]} />
        <meshStandardMaterial
          color="#35443b"
          metalness={0.55}
          roughness={0.48}
        />
      </mesh>
      <mesh position={[0, 3.35, 0]}>
        <torusGeometry args={[8.1, 0.055, 8, 96]} />
        <meshStandardMaterial
          color="#4a574e"
          metalness={0.5}
          roughness={0.55}
        />
      </mesh>

      {quality !== "lite" ? (
        <>
          <mesh position={[0, 3.36, 0]}>
            <cylinderGeometry args={[8.08, 8.08, 6.7, 48, 1, true]} />
            <meshPhysicalMaterial
              color="#dbe6d4"
              depthWrite={false}
              opacity={0.085}
              roughness={0.22}
              side={THREE.DoubleSide}
              transparent
              transmission={0.22}
            />
          </mesh>
          <mesh position={[0, 7.9, 0]}>
            <coneGeometry args={[8.08, 2.3, 48, 1, true]} />
            <meshPhysicalMaterial
              color="#edf1d8"
              depthWrite={false}
              opacity={0.08}
              roughness={0.18}
              side={THREE.DoubleSide}
              transparent
              transmission={0.28}
            />
          </mesh>
        </>
      ) : null}

      <mesh
        position={[-4.5, 8.5, 3.9]}
        rotation={[0.17, 0, 0.44]}
        renderOrder={-1}
      >
        <coneGeometry args={[2.4, 15, 32, 1, true]} />
        <meshBasicMaterial
          blending={THREE.AdditiveBlending}
          color="#ffecc2"
          depthWrite={false}
          opacity={quality === "lite" ? 0.035 : 0.08}
          side={THREE.DoubleSide}
          transparent
        />
      </mesh>
    </group>
  );
}

function Beam({
  start,
  end,
  radius,
  color,
}: {
  start: THREE.Vector3;
  end: THREE.Vector3;
  radius: number;
  color: string;
}) {
  const geometry = useMemo(() => {
    const direction = new THREE.Vector3().subVectors(end, start);
    const midpoint = new THREE.Vector3()
      .addVectors(start, end)
      .multiplyScalar(0.5);
    const quaternion = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      direction.clone().normalize(),
    );
    return { length: direction.length(), midpoint, quaternion };
  }, [end, start]);

  return (
    <mesh position={geometry.midpoint} quaternion={geometry.quaternion}>
      <cylinderGeometry args={[radius, radius, geometry.length, 8]} />
      <meshStandardMaterial color={color} metalness={0.42} roughness={0.6} />
    </mesh>
  );
}

function modelCandidates(bird: BirdRecord, quality: SceneQuality): string[] {
  const staticModel =
    quality === "high"
      ? (bird.modelLods?.[0] ?? bird.modelUrl)
      : quality === "balanced"
        ? (bird.modelLods?.[1] ?? bird.modelUrl)
        : (bird.modelLods?.[2] ?? bird.modelUrl);
  return [
    ...(quality !== "lite" && bird.riggedModelUrl ? [bird.riggedModelUrl] : []),
    ...(staticModel ? [staticModel] : []),
  ].filter((source, index, sources) => sources.indexOf(source) === index);
}

function BirdCollection({
  birds,
  selectedId,
  onSelect,
  reducedMotion,
  failedModelUrls,
  onModelError,
  onRigReady,
  quality,
}: {
  birds: readonly BirdRecord[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  reducedMotion: boolean;
  failedModelUrls: ReadonlySet<string>;
  onModelError: (modelUrl: string) => void;
  onRigReady: (report: BirdRigReport) => void;
  quality: SceneQuality;
}) {
  return (
    <group name="bird-collection">
      {birds.map((bird, index) => (
        <BirdActor
          bird={bird}
          failedModelUrls={failedModelUrls}
          index={index}
          key={bird.id}
          onModelError={onModelError}
          onRigReady={onRigReady}
          onSelect={onSelect}
          quality={quality}
          reducedMotion={reducedMotion}
          selected={bird.id === selectedId}
        />
      ))}
    </group>
  );
}

function BirdActor({
  bird,
  index,
  selected,
  onSelect,
  reducedMotion,
  failedModelUrls,
  onModelError,
  onRigReady,
  quality,
}: {
  bird: BirdRecord;
  index: number;
  selected: boolean;
  onSelect: (id: string) => void;
  reducedMotion: boolean;
  failedModelUrls: ReadonlySet<string>;
  onModelError: (modelUrl: string) => void;
  onRigReady: (report: BirdRigReport) => void;
  quality: SceneQuality;
}) {
  const root = useRef<THREE.Group>(null);
  const model = useRef<THREE.Group>(null);
  const phase = index * 1.734 + 0.4;
  const flightCurve = useMemo(
    () =>
      new THREE.CatmullRomCurve3(
        [
          new THREE.Vector3(-5.3, 4.3, -2.5),
          new THREE.Vector3(-2.2, 6.25, -4.6),
          new THREE.Vector3(2.75, 5.8, -4),
          new THREE.Vector3(5.2, 4.15, 0.4),
          new THREE.Vector3(2.7, 5.15, 4.4),
          new THREE.Vector3(-2.8, 5.6, 4.1),
        ],
        true,
        "catmullrom",
        0.45,
      ),
    [],
  );
  const point = useRef(new THREE.Vector3());
  const tangent = useRef(new THREE.Vector3());
  const activeModelUrl = modelCandidates(bird, quality).find(
    (source) => !failedModelUrls.has(source),
  );
  const usesSkeletalRig =
    Boolean(bird.riggedModelUrl) &&
    activeModelUrl === bird.riggedModelUrl &&
    quality !== "lite";

  useFrame(({ clock }, rawDelta) => {
    if (!root.current || !model.current) return;
    const delta = Math.min(rawDelta, 0.04);
    const time = clock.elapsedTime;
    if (bird.motion === "flight") {
      const travel = reducedMotion
        ? 0.14 + index * 0.13
        : (time * 0.028 + phase) % 1;
      flightCurve.getPointAt(travel % 1, point.current);
      flightCurve.getTangentAt(travel % 1, tangent.current);
      root.current.position.copy(point.current);
      root.current.rotation.y = Math.atan2(
        -tangent.current.z,
        tangent.current.x,
      );
      root.current.rotation.z = reducedMotion
        ? 0
        : THREE.MathUtils.lerp(
            root.current.rotation.z,
            -tangent.current.y * 0.7,
            delta * 2.5,
          );
      root.current.rotation.x = reducedMotion
        ? 0
        : Math.sin(time * 1.1 + phase) * 0.035;
    } else {
      root.current.position.set(...bird.perch);
      root.current.rotation.y = bird.facing;
      const hop =
        bird.motion === "hop" && !reducedMotion
          ? Math.pow(Math.max(0, Math.sin(time * 1.12 + phase)), 18) * 0.22
          : 0;
      root.current.position.y += hop;
      root.current.rotation.z =
        reducedMotion || hop === 0 ? 0 : Math.sin(time * 1.12 + phase) * 0.035;
    }
    const breath = reducedMotion
      ? 1
      : 1 + Math.sin(time * 2.05 + phase) * (usesSkeletalRig ? 0.004 : 0.018);
    model.current.scale.setScalar(bird.scale * breath);
    const attentiveTurn =
      bird.personality === "curious"
        ? 0.075
        : bird.personality === "lively"
          ? 0.052
          : 0.032;
    model.current.rotation.y = reducedMotion
      ? 0
      : Math.sin(time * 0.68 + phase) *
        attentiveTurn *
        (usesSkeletalRig ? 0.2 : 1);
    model.current.rotation.x = reducedMotion
      ? 0
      : Math.sin(time * 0.43 + phase * 0.7) * (usesSkeletalRig ? 0.004 : 0.012);
  });

  return (
    <group
      name="canopy-bird-root"
      ref={root}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(bird.id);
      }}
      onPointerOver={(event) => {
        event.stopPropagation();
        document.body.style.cursor = "pointer";
      }}
      onPointerOut={() => {
        document.body.style.cursor = "";
      }}
    >
      <group ref={model}>
        {activeModelUrl ? (
          <ModelBoundary
            fallback={
              <ProceduralBird
                palette={bird.palette}
                personality={bird.personality}
                reducedMotion={reducedMotion}
              />
            }
            onError={() => onModelError(activeModelUrl)}
            resetKey={activeModelUrl}
          >
            <Suspense
              fallback={
                <ProceduralBird
                  palette={bird.palette}
                  personality={bird.personality}
                  reducedMotion={reducedMotion}
                  wire
                />
              }
            >
              <GeneratedBirdModel
                bird={bird}
                flight={bird.motion === "flight"}
                phase={phase}
                modelUrl={activeModelUrl}
                onRigReady={onRigReady}
                reducedMotion={reducedMotion}
                rigged={usesSkeletalRig}
              />
            </Suspense>
          </ModelBoundary>
        ) : (
          <ProceduralBird
            palette={bird.palette}
            personality={bird.personality}
            reducedMotion={reducedMotion}
          />
        )}
      </group>
      {selected ? (
        <group position={[0, 0.1, 0]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.72 * bird.scale, 0.78 * bird.scale, 48]} />
            <meshBasicMaterial
              color="#f4d88b"
              opacity={0.82}
              side={THREE.DoubleSide}
              transparent
            />
          </mesh>
          <pointLight color="#f4d88b" distance={2.5} intensity={1.1} />
        </group>
      ) : null}
    </group>
  );
}

function GeneratedBirdModel({
  bird,
  modelUrl,
  flight,
  phase,
  onRigReady,
  reducedMotion,
  rigged,
}: {
  bird: BirdRecord;
  modelUrl: string;
  flight: boolean;
  phase: number;
  onRigReady: (report: BirdRigReport) => void;
  reducedMotion: boolean;
  rigged: boolean;
}) {
  return rigged ? (
    <RiggedBirdModel
      channelMap={bird.rigProfile?.channels}
      flight={flight}
      modelUrl={modelUrl}
      motion={bird.motion}
      onRigReady={onRigReady}
      personality={bird.personality}
      phase={phase}
      perchAnchor={bird.rigProfile?.perchAnchor ?? 0.03}
      perchOffset={bird.rigProfile?.perchOffset ?? ZERO_PERCH_OFFSET}
      reducedMotion={reducedMotion}
      restYaw={bird.rigProfile?.restYaw ?? -Math.PI / 2}
      slug={bird.slug}
    />
  ) : (
    <StaticBirdModel
      flight={flight}
      modelUrl={modelUrl}
      perchAnchor={bird.rigProfile?.perchAnchor ?? 0}
      perchOffset={bird.rigProfile?.perchOffset ?? ZERO_PERCH_OFFSET}
      restYaw={bird.rigProfile?.restYaw ?? -Math.PI / 2}
    />
  );
}

function StaticBirdModel({
  modelUrl,
  flight,
  restYaw,
  perchAnchor,
  perchOffset,
}: {
  modelUrl: string;
  flight: boolean;
  restYaw: number;
  perchAnchor: number;
  perchOffset: readonly [number, number, number];
}) {
  const gltf = useGLTF(modelUrl);
  const scene = useMemo(() => {
    const clone = gltf.scene.clone(true);
    clone.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(clone, true);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const maxAxis = Math.max(size.x, size.y, size.z, 0.001);
    const scale = 1.35 / maxAxis;
    const contactY =
      box.min.y + size.y * THREE.MathUtils.clamp(perchAnchor, -0.5, 1);
    clone.scale.setScalar(scale);
    const basis = new THREE.Vector3(
      center.x,
      flight ? center.y : contactY,
      center.z,
    )
      .multiplyScalar(scale)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), restYaw);
    clone.position
      .copy(basis)
      .multiplyScalar(-1)
      .add(new THREE.Vector3(...perchOffset));
    clone.rotation.y = restYaw;
    clone.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.castShadow = true;
        object.receiveShadow = true;
      }
    });
    return clone;
  }, [flight, gltf.scene, perchAnchor, perchOffset, restYaw]);
  return <primitive object={scene} />;
}

class ModelBoundary extends Component<
  {
    children: ReactNode;
    fallback: ReactNode;
    onError: () => void;
    resetKey: string;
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

  componentDidUpdate(previous: Readonly<{ resetKey: string }>) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function ProceduralBird({
  palette,
  personality,
  reducedMotion,
  wire = false,
}: {
  palette: BirdPalette;
  personality: BirdRecord["personality"];
  reducedMotion: boolean;
  wire?: boolean;
}) {
  const head = useRef<THREE.Group>(null);
  const wings = useRef<THREE.Group>(null);
  const phase =
    personality === "calm" ? 0.4 : personality === "curious" ? 1.7 : 2.9;

  useFrame(({ clock }) => {
    if (reducedMotion) return;
    const time = clock.elapsedTime;
    if (head.current) {
      const curiosity = personality === "curious" ? 0.28 : 0.15;
      head.current.rotation.y =
        Math.sin(time * (personality === "lively" ? 1.2 : 0.62) + phase) *
        curiosity;
      head.current.rotation.z =
        Math.sin(time * 0.83 + phase * 2) *
        (personality === "curious" ? 0.12 : 0.055);
    }
    if (wings.current) {
      wings.current.rotation.x =
        Math.sin(time * 1.4 + phase) *
        (personality === "lively" ? 0.045 : 0.018);
    }
  });

  const materialProps = wire
    ? { transparent: true, opacity: 0.32, wireframe: true }
    : {};
  return (
    <group
      name="procedural-bird"
      rotation={[0, -0.12, 0]}
      position={[0, 0.13, 0]}
    >
      <mesh castShadow scale={[0.78, 0.54, 0.52]} rotation={[0, 0, -0.08]}>
        <sphereGeometry args={[0.58, 18, 12]} />
        <meshStandardMaterial
          color={palette.back}
          roughness={0.78}
          {...materialProps}
        />
      </mesh>
      <mesh
        castShadow
        position={[0.18, -0.09, 0]}
        scale={[0.56, 0.46, 0.48]}
        rotation={[0, 0, -0.15]}
      >
        <sphereGeometry args={[0.51, 16, 10]} />
        <meshStandardMaterial
          color={palette.breast}
          roughness={0.85}
          {...materialProps}
        />
      </mesh>
      <group ref={wings}>
        <mesh
          castShadow
          position={[-0.09, 0.04, 0.38]}
          rotation={[0.08, 0.12, -0.18]}
          scale={[0.62, 0.16, 0.52]}
        >
          <sphereGeometry args={[0.54, 14, 8]} />
          <meshStandardMaterial
            color={palette.wing}
            roughness={0.8}
            {...materialProps}
          />
        </mesh>
        <mesh
          castShadow
          position={[-0.09, 0.04, -0.38]}
          rotation={[-0.08, -0.12, -0.18]}
          scale={[0.62, 0.16, 0.52]}
        >
          <sphereGeometry args={[0.54, 14, 8]} />
          <meshStandardMaterial
            color={palette.wing}
            roughness={0.8}
            {...materialProps}
          />
        </mesh>
      </group>
      <group ref={head} position={[0.49, 0.36, 0]}>
        <mesh castShadow scale={[0.36, 0.37, 0.36]}>
          <sphereGeometry args={[0.62, 16, 12]} />
          <meshStandardMaterial
            color={palette.back}
            roughness={0.76}
            {...materialProps}
          />
        </mesh>
        <mesh
          castShadow
          position={[0.37, -0.03, 0]}
          rotation={[0, 0, -Math.PI / 2]}
        >
          <coneGeometry args={[0.115, 0.46, 10]} />
          <meshStandardMaterial
            color={palette.beak}
            roughness={0.68}
            {...materialProps}
          />
        </mesh>
        <mesh position={[0.12, 0.1, 0.205]}>
          <sphereGeometry args={[0.044, 10, 8]} />
          <meshStandardMaterial color="#111512" roughness={0.25} />
        </mesh>
        <mesh position={[0.12, 0.1, -0.205]}>
          <sphereGeometry args={[0.044, 10, 8]} />
          <meshStandardMaterial color="#111512" roughness={0.25} />
        </mesh>
      </group>
      {[0.16, -0.16].map((z) => (
        <group key={z}>
          <mesh
            castShadow
            position={[-0.58, 0, z]}
            rotation={[0, 0, Math.PI / 2]}
            scale={[1, 1.2, 1]}
          >
            <coneGeometry args={[0.12, 0.78, 8]} />
            <meshStandardMaterial
              color={palette.accent}
              roughness={0.82}
              {...materialProps}
            />
          </mesh>
          <mesh position={[0.08, -0.43, z]}>
            <cylinderGeometry args={[0.018, 0.022, 0.28, 7]} />
            <meshStandardMaterial color="#7b5d43" roughness={0.9} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Pollen({
  count,
  reducedMotion,
}: {
  count: number;
  reducedMotion: boolean;
}) {
  const points = useRef<THREE.Points>(null);
  const positions = useMemo(() => {
    const values = new Float32Array(count * 3);
    let seed = 1931;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let index = 0; index < count; index += 1) {
      values[index * 3] = (random() - 0.5) * 16;
      values[index * 3 + 1] = random() * 8.5 + 0.3;
      values[index * 3 + 2] = (random() - 0.5) * 16;
    }
    return values;
  }, [count]);

  useFrame(({ clock }, rawDelta) => {
    if (!points.current || reducedMotion) return;
    const delta = Math.min(rawDelta, 0.04);
    const attribute = points.current.geometry.getAttribute(
      "position",
    ) as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    for (let index = 0; index < count; index += 1) {
      const offset = index * 3;
      array[offset + 1] += delta * (0.025 + (index % 7) * 0.006);
      array[offset] +=
        Math.sin(clock.elapsedTime * 0.22 + index) * delta * 0.006;
      if (array[offset + 1] > 9) array[offset + 1] = 0.28;
    }
    attribute.needsUpdate = true;
  });

  return (
    <points ref={points}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      <pointsMaterial
        color="#f8df9a"
        depthWrite={false}
        opacity={0.58}
        size={0.035}
        sizeAttenuation
        transparent
      />
    </points>
  );
}
