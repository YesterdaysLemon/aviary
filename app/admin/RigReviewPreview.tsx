"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { Component, Suspense, useCallback, type ReactNode } from "react";
import type { BirdPersonality, BirdRigChannels } from "../birds";
import { RiggedBirdModel } from "../scene/RiggedBirdModel";

export type RigReviewPlacement = {
  restYaw: number;
  perchAnchor: number;
  perchOffset: [number, number, number];
  gripRadius: number;
};

export function RigReviewPreview({
  modelUrl,
  slug,
  personality,
  displayScale,
  channels,
  placement,
  onReady,
  onError,
}: {
  modelUrl: string;
  slug: string;
  personality: BirdPersonality;
  displayScale: number;
  channels: BirdRigChannels;
  placement: RigReviewPlacement;
  onReady: () => void;
  onError: () => void;
}) {
  const handleRigReady = useCallback(
    (report: {
      skinCount: number;
      boneCount: number;
      profileComplete: boolean;
    }) => {
      if (
        report.skinCount >= 1 &&
        report.boneCount >= 1 &&
        report.profileComplete
      ) {
        onReady();
      } else {
        onError();
      }
    },
    [onError, onReady],
  );
  return (
    <div
      className="rig-review-preview"
      data-testid="rig-review-preview"
      aria-label="Interactive rig and perch calibration preview"
    >
      <Canvas
        camera={{ position: [2.65, 1.65, 3.15], fov: 38, near: 0.05, far: 30 }}
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: "high-performance" }}
        shadows="basic"
      >
        <color attach="background" args={["#c8d0b8"]} />
        <fog attach="fog" args={["#c8d0b8", 8, 18]} />
        <ambientLight intensity={1.2} color="#fff4d5" />
        <directionalLight
          castShadow
          color="#fff0bc"
          intensity={3.1}
          position={[-3.5, 6, 4]}
        />
        <ReviewModelBoundary
          key={`${modelUrl}:${JSON.stringify(channels)}:${JSON.stringify(
            placement,
          )}`}
          onError={onError}
        >
          <Suspense fallback={<ReviewLoadingBird />}>
            <group scale={displayScale}>
              <RiggedBirdModel
                channelMap={channels}
                flight={false}
                modelUrl={modelUrl}
                motion="hop"
                onRigReady={handleRigReady}
                perchAnchor={placement.perchAnchor}
                perchOffset={placement.perchOffset}
                personality={personality}
                phase={0.73}
                reducedMotion={false}
                restYaw={placement.restYaw}
                slug={slug}
              />
            </group>
          </Suspense>
        </ReviewModelBoundary>
        <mesh
          castShadow
          position={[0, -placement.gripRadius * 0.88, 0]}
          receiveShadow
          rotation={[0, 0, Math.PI / 2]}
        >
          <cylinderGeometry
            args={[placement.gripRadius * 0.8, placement.gripRadius, 3.2, 12]}
          />
          <meshStandardMaterial color="#51422f" roughness={0.98} />
        </mesh>
        <mesh
          position={[0, -0.45, 0]}
          receiveShadow
          rotation={[-Math.PI / 2, 0, 0]}
        >
          <circleGeometry args={[2.4, 48]} />
          <meshStandardMaterial color="#738261" roughness={1} />
        </mesh>
        <gridHelper
          args={[4.8, 16, "#72806a", "#94a184"]}
          position={[0, -0.445, 0]}
        />
        <axesHelper args={[0.72]} position={[-1.45, -0.38, -0.75]} />
        <OrbitControls
          enablePan={false}
          makeDefault
          maxDistance={7}
          maxPolarAngle={Math.PI * 0.5}
          minDistance={2.1}
          minPolarAngle={0.25}
          target={[0, 0.5, 0]}
        />
      </Canvas>
      <span className="rig-review-hint">
        Drag to orbit · scroll to zoom · colored axes show model orientation
      </span>
    </div>
  );
}

class ReviewModelBoundary extends Component<
  { children: ReactNode; onError: () => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onError();
  }

  render() {
    return this.state.failed ? <ReviewFailedBird /> : this.props.children;
  }
}

function ReviewLoadingBird() {
  return (
    <mesh position={[0, 0.5, 0]}>
      <sphereGeometry args={[0.42, 16, 12]} />
      <meshStandardMaterial color="#71836c" roughness={0.8} wireframe />
    </mesh>
  );
}

function ReviewFailedBird() {
  return (
    <group position={[0, 0.48, 0]}>
      <mesh>
        <octahedronGeometry args={[0.42, 0]} />
        <meshStandardMaterial color="#8d493d" roughness={0.85} wireframe />
      </mesh>
    </group>
  );
}
