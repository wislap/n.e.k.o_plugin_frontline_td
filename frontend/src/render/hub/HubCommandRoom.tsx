// V1 Golden-Blue Low-Orbit Command Bridge (22m x 16m x 5.6m):
// composes the deep-space terminator planet vista, swappable Route-A/Route-B
// bridge architectural shell, sculpted octagonal War Table hologram, 4 backlit
// aerospace consoles, Foundry showcase bay, Academy doctrine columns, Contracts
// orbital comms beacon, and Wardrobe dais.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isCaptureMode, renderNowMs } from '../../client/capture-mode';
import { useHubStageStore } from '../../client/hub-stage-store';
import { useOverlayStore } from '../../client/overlay-store';
import { usePreloadStore } from '../../client/preload-store';
import { isSoftwareRenderer } from '../theme/software-gl';
import {
  freezeLightsShadowAutoUpdate,
  requestShadowRefresh,
  setLightsShadowRefresh,
} from '../stage-renderer';
import { useGpuResource } from '../use-gpu-resource';
import {
  buildBridgeConsole,
  buildStationArchitectureAssembly,
  buildStationRingsAssembly,
  buildWarTableFallbackChassis,
  buildWardrobeDais,
} from './orbital-bridge-furniture';
import { createProceduralBridgeShell } from './orbital-bridge-shell';
import { createOrbitalSpaceVista } from './orbital-space-vista';
import { loadHoloPropsGlb, type HoloPropsLibrary } from './holo-props-glb';
import { WAR_TABLE_CENTER, type HubStationId } from './room-layout';
import { loadWarTableGlb, type LoadedWarTableModel } from './war-table-glb';
import { createWarTableDeployPad } from './war-table-deploy-pad';
import { createWarTableGalaxySystem } from './war-table-galaxy';
import { createWarTableHologramSystem } from './war-table-hologram';
import type { HubTerrainData } from './war-table-hologram-geo';
import { bindWarTablePointerHandlers, stepWarTableFrame } from './war-table-interaction';
import { createWarTableSpatialHudSystem } from './war-table-spatial-hud';

export type { HubTerrainData } from './war-table-hologram-geo';

export interface FoundryShowcaseItem {
  readonly id: string;
  readonly unlocked: boolean;
  readonly geometry: THREE.BufferGeometry;
}

export interface EquippedCorpsCounts {
  readonly aero: number;
  readonly combat: number;
  readonly logistics: number;
}

export interface HubCommandRoomProps {
  readonly active?: boolean | undefined;
  readonly terrainData: HubTerrainData | null;
  readonly foundryShowcase: readonly FoundryShowcaseItem[];
  readonly equippedCorpsCounts?: EquippedCorpsCounts | undefined;
  readonly doctrinesEquippedCount?: number | undefined;
  readonly unreadMailCount?: number | undefined;
  readonly activeStation?: HubStationId | null | undefined;
  readonly nearbyStation?: HubStationId | null | undefined;
}

const C = {
  hull: '#1b2433',
  accent: '#5ce1ff',
  hazard: '#ffb347',
  holo: '#54f0ff',
  sun: '#ffcca0',
  foundry: '#ffaa58',
  academy: '#68c8ff',
  wardrobe: '#ffe3c2',
  aftCenter: '#a8d2ff',
  aftWarm: '#ffc57a',
} as const;
const HEMI_ARGS: [string, string, number] = ['#6c8ec0', '#273040', 0.82];
const BRIDGE_LIGHTS: readonly (readonly [
  readonly [number, number, number],
  number,
  number,
  number,
  string,
])[] = [
  [[WAR_TABLE_CENTER[0], 1.56, WAR_TABLE_CENTER[2]], 0.75, 6.0, 1.6, C.holo],
  [[WAR_TABLE_CENTER[0] - 2.2, 1.85, WAR_TABLE_CENTER[2] + 2.1], 0.62, 6.4, 1.7, C.sun],
  [[-6.8, 2.7, -1.1], 0.95, 9.8, 2, C.foundry],
  [[6.8, 2.7, -1.1], 0.9, 9.8, 2, C.academy],
  [[-6.8, 2.9, 4.8], 0.92, 8.8, 2, C.wardrobe],
  [[0, 3.9, 6.2], 1.2, 15, 1.5, C.aftCenter],
  [[-6.8, 3.2, 6.5], 0.95, 12, 1.5, C.aftWarm],
  [[6.8, 3.2, 6.5], 0.95, 12, 1.5, C.aftWarm],
];

const makePillarMat = (color: string, active: boolean): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: active ? 1.35 : 0.26,
    transparent: true,
    opacity: active ? 0.92 : 0.42,
    roughness: 0.22,
  });

const makeStdMat = (
  color: string,
  roughness: number,
  metalness: number,
  emissive?: string,
  emissiveIntensity = 0,
): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial(
    emissive !== undefined
      ? { color, roughness, metalness, emissive, emissiveIntensity }
      : { color, roughness, metalness },
  );

const makeBasicMat = (color: string, opacity: number, wireframe = false): THREE.MeshBasicMaterial =>
  new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    wireframe,
    blending: wireframe ? THREE.NormalBlending : THREE.AdditiveBlending,
  });

function createStationAccentMaterials() {
  const mats = {
    pedestalMetal: makeStdMat('#202a38', 0.42, 0.72),
    brushedBrass: makeStdMat('#c99b52', 0.36, 0.68),
    foundryUnlocked: makeStdMat('#d4dce6', 0.42, 0.35),
    foundryLocked: makeBasicMat('#5ce1ff', 0.65, true),
    beaconUnread: makeStdMat('#ffb347', 0.22, 0, '#ffb347', 1.65),
    beaconIdle: makeStdMat('#5ce1ff', 0.25, 0, '#38b6de', 0.75),
    ringActive: makeBasicMat('#ffb347', 0.88),
    ringIdle: makeBasicMat('#5ce1ff', 0.34),
    pillarActive: [
      makePillarMat('#5ce1ff', true),
      makePillarMat('#ffb347', true),
      makePillarMat('#5ef0b4', true),
    ] as const,
    pillarDim: [
      makePillarMat('#5ce1ff', false),
      makePillarMat('#ffb347', false),
      makePillarMat('#5ef0b4', false),
    ] as const,
  };
  return {
    ...mats,
    dispose(): void {
      for (const m of Object.values(mats)) {
        if (Array.isArray(m)) {
          for (const item of m as readonly THREE.Material[]) {
            item.dispose();
          }
        } else {
          (m as THREE.Material).dispose();
        }
      }
    },
  };
}

export function HubCommandRoom({
  active = true,
  terrainData,
  foundryShowcase,
  equippedCorpsCounts,
  doctrinesEquippedCount = 0,
  unreadMailCount = 0,
  activeStation = null,
  nearbyStation = null,
}: HubCommandRoomProps) {
  const { t } = useTranslation();
  const translate = t as unknown as (
    key: string,
    params?: Readonly<Record<string, string | number>>,
  ) => string;
  const gl = useThree((s) => s.gl);
  const size = useThree((s) => s.size);
  const cameraRef = useRef<THREE.Camera | null>(null);
  const dirLightRef = useRef<THREE.DirectionalLight | null>(null);
  const lastFrameSecRef = useRef<number | null>(null);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);

  const vista = useMemo(() => createOrbitalSpaceVista(software), [software]);
  const bridgeShell = useMemo(
    () =>
      createProceduralBridgeShell(
        { hullHex: C.hull, accentHex: C.accent, hazardHex: C.hazard },
        software,
      ),
    [software],
  );
  const warTableFallback = useMemo(
    () => buildWarTableFallbackChassis(bridgeShell.darkMetalMat, bridgeShell.hullMat, software),
    [bridgeShell, software],
  );
  const warTableHolo = useMemo(() => createWarTableHologramSystem(software), [software]);
  const warTableGalaxy = useMemo(() => createWarTableGalaxySystem(software), [software]);
  const warTableSpatialHud = useMemo(() => createWarTableSpatialHudSystem(), []);
  const warTableDeployPad = useMemo(() => createWarTableDeployPad(), []);
  const [warTableGlb, setWarTableGlb] = useState<LoadedWarTableModel | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loadedModel: LoadedWarTableModel | null = null;
    const preload = usePreloadStore.getState();
    const bootSessionId =
      preload.mode === 'boot' && preload.phase === 'loading' ? preload.sessionId : null;
    if (bootSessionId !== null) {
      preload.setTaskProgress('war_table_glb', 0.15, bootSessionId);
    }
    void loadWarTableGlb(software)
      .then((model) => {
        if (cancelled) {
          model.dispose();
          return;
        }
        loadedModel = model;
        setWarTableGlb(model);
        if (bootSessionId !== null) {
          usePreloadStore.getState().completeTask('war_table_glb', false, bootSessionId);
        }
      })
      .catch(() => {
        // Retain procedural fallback chassis if GLB fails to decode in constrained environments.
        if (bootSessionId !== null) {
          usePreloadStore.getState().completeTask('war_table_glb', true, bootSessionId);
        }
      });
    return () => {
      cancelled = true;
      setWarTableGlb(null);
      if (loadedModel !== null) {
        loadedModel.dispose();
      }
    };
  }, [software]);

  useEffect(() => {
    let cancelled = false;
    let loadedProps: HoloPropsLibrary | null = null;
    const preload = usePreloadStore.getState();
    const bootSessionId =
      preload.mode === 'boot' && preload.phase === 'loading' ? preload.sessionId : null;
    if (bootSessionId !== null) {
      preload.setTaskProgress('holo_props_glb', 0.15, bootSessionId);
    }
    void loadHoloPropsGlb()
      .then((lib) => {
        if (cancelled) {
          lib.dispose();
          return;
        }
        loadedProps = lib;
        warTableHolo.setPropsLibrary(lib);
        if (bootSessionId !== null) {
          usePreloadStore.getState().completeTask('holo_props_glb', false, bootSessionId);
        }
      })
      .catch(() => {
        // Fallback procedural spire markers remain active if holo-props.glb is unavailable.
        if (bootSessionId !== null) {
          usePreloadStore.getState().completeTask('holo_props_glb', true, bootSessionId);
        }
      });
    return () => {
      cancelled = true;
      warTableHolo.setPropsLibrary(null);
      if (loadedProps !== null) {
        loadedProps.dispose();
      }
    };
  }, [warTableHolo]);

  useEffect(() => {
    warTableHolo.setTerrainData(terrainData);
    const preload = usePreloadStore.getState();
    if (preload.mode === 'boot' && preload.phase === 'loading') {
      preload.completeTask('bridge_scene', false, preload.sessionId);
    }
  }, [terrainData, warTableHolo]);
  const portConsole = useMemo(
    () =>
      buildBridgeConsole(
        -1,
        'fleet-radar',
        'sector-brief',
        C.accent,
        C.hazard,
        C.holo,
        bridgeShell.darkMetalMat,
        bridgeShell.hullMat,
        bridgeShell.coolAccentMat,
        software,
      ),
    [bridgeShell, software],
  );
  const starboardConsole = useMemo(
    () =>
      buildBridgeConsole(
        1,
        'orbital-telemetry',
        'sector-brief',
        C.accent,
        C.hazard,
        C.holo,
        bridgeShell.darkMetalMat,
        bridgeShell.hullMat,
        bridgeShell.coolAccentMat,
        software,
      ),
    [bridgeShell, software],
  );
  const contractsConsole = useMemo(
    () =>
      buildBridgeConsole(
        1,
        'sector-brief',
        'orbital-telemetry',
        C.accent,
        C.hazard,
        C.holo,
        bridgeShell.darkMetalMat,
        bridgeShell.hullMat,
        bridgeShell.warmAccentMat,
        software,
      ),
    [bridgeShell, software],
  );
  const navConsole = useMemo(
    () =>
      buildBridgeConsole(
        -1,
        'orbital-telemetry',
        'fleet-radar',
        C.accent,
        C.hazard,
        C.holo,
        bridgeShell.darkMetalMat,
        bridgeShell.hullMat,
        bridgeShell.coolAccentMat,
        software,
      ),
    [bridgeShell, software],
  );
  const wardrobeDais = useMemo(
    () =>
      buildWardrobeDais(
        C.accent,
        bridgeShell.darkMetalMat,
        bridgeShell.hullMat,
        bridgeShell.coolAccentMat,
        software,
      ),
    [bridgeShell, software],
  );
  const stationMats = useMemo(() => createStationAccentMaterials(), []);
  const aeroCount = equippedCorpsCounts?.aero ?? (doctrinesEquippedCount > 0 ? 1 : 0);
  const combatCount = equippedCorpsCounts?.combat ?? (doctrinesEquippedCount > 1 ? 1 : 0);
  const logisticsCount = equippedCorpsCounts?.logistics ?? (doctrinesEquippedCount > 2 ? 1 : 0);
  const visibleShowcase = useMemo(() => foundryShowcase.slice(0, 6), [foundryShowcase]);
  const stationArch = useMemo(
    () =>
      buildStationArchitectureAssembly(
        visibleShowcase,
        [aeroCount, combatCount, logisticsCount],
        {
          darkMetalMat: bridgeShell.darkMetalMat,
          warmAccentMat: bridgeShell.warmAccentMat,
          pedestalMetal: stationMats.pedestalMetal,
          brushedBrass: stationMats.brushedBrass,
          foundryUnlocked: stationMats.foundryUnlocked,
          pillarActive: stationMats.pillarActive,
          pillarDim: stationMats.pillarDim,
        },
        software,
      ),
    [visibleShowcase, aeroCount, combatCount, logisticsCount, bridgeShell, stationMats, software],
  );
  const stationRings = useMemo(
    () =>
      buildStationRingsAssembly(
        stationMats.ringActive,
        stationMats.ringIdle,
        activeStation,
        nearbyStation,
      ),
    [stationMats, activeStation, nearbyStation],
  );

  useGpuResource(vista);
  useGpuResource(bridgeShell);
  useGpuResource(warTableFallback);
  useGpuResource(warTableHolo);
  useGpuResource(warTableGalaxy);
  useGpuResource(warTableSpatialHud);
  useGpuResource(warTableDeployPad);

  useEffect(() => {
    const systems = {
      galaxy: warTableGalaxy,
      holo: warTableHolo,
      deployPad: warTableDeployPad,
      spatialHud: warTableSpatialHud,
    };
    const isFocusActive = (): boolean => {
      const s = useHubStageStore.getState();
      return (
        active &&
        s.screen === 'hub' &&
        s.transition.kind === 'idle' &&
        s.activeStation === 'war-table' &&
        !useOverlayStore.getState().hasInputBlocker()
      );
    };
    return bindWarTablePointerHandlers(gl.domElement, cameraRef, systems, isFocusActive);
  }, [active, gl.domElement, warTableDeployPad, warTableGalaxy, warTableHolo, warTableSpatialHud]);
  useGpuResource(portConsole);
  useGpuResource(starboardConsole);
  useGpuResource(contractsConsole);
  useGpuResource(navConsole);
  useGpuResource(wardrobeDais);
  useGpuResource(stationMats);
  useGpuResource(stationArch);
  useGpuResource(stationRings);

  const lockedRefs = useRef<(THREE.Mesh | null)[]>([]);
  const beaconRef = useRef<THREE.Mesh>(null);

  useEffect(() => {
    bridgeShell.setReflectionActive(active && activeStation !== 'war-table');
  }, [active, activeStation, bridgeShell]);

  useEffect(() => {
    const light = dirLightRef.current;
    if (light === null) {
      return;
    }
    if (active && !software) {
      setLightsShadowRefresh(light, { autoUpdate: true, needsUpdate: true });
      requestShadowRefresh(gl, light);
      return;
    }
    return freezeLightsShadowAutoUpdate(light);
  }, [active, gl, software]);

  useFrame((state) => {
    if (!active) {
      return;
    }
    cameraRef.current = state.camera;
    const timeSec = renderNowMs() * 0.001;
    const dt =
      lastFrameSecRef.current === null
        ? 0.016
        : Math.min(0.05, Math.max(0.001, timeSec - lastFrameSecRef.current));
    lastFrameSecRef.current = timeSec;

    vista.update(timeSec);
    stepWarTableFrame(
      {
        galaxy: warTableGalaxy,
        holo: warTableHolo,
        deployPad: warTableDeployPad,
        spatialHud: warTableSpatialHud,
      },
      state.camera,
      size.width,
      size.height,
      timeSec,
      dt,
      translate,
    );

    for (let i = 0; i < lockedRefs.current.length; i += 1) {
      const mesh = lockedRefs.current[i];
      if (mesh !== null && mesh !== undefined) {
        mesh.rotation.y = timeSec * 0.65 + i * 0.9;
      }
    }
    if (beaconRef.current !== null) {
      beaconRef.current.rotation.y = timeSec * 1.4;
      beaconRef.current.scale.setScalar(1 + 0.14 * Math.sin(timeSec * 3.4));
    }
  });

  const hasUnread = unreadMailCount > 0;

  return (
    <group visible={active}>
      {/* Exterior deep-space terminator planet & escort frigates */}
      <primitive object={vista.group} />

      {/* Swappable static architectural shell slot (Route A procedural now; Route B .glb later) */}
      <primitive object={bridgeShell.shell.group} />

      {/* V1 Golden-Blue Terminator lighting rig (calibrated for NoToneMapping) */}
      <hemisphereLight args={HEMI_ARGS} />
      <directionalLight
        ref={dirLightRef}
        position={[13, 6.2, -16]}
        intensity={0.85}
        color={C.sun}
        castShadow={!software}
        shadow-mapSize={[software ? 512 : 2048, software ? 512 : 2048]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
        shadow-radius={1}
        shadow-camera-left={-13}
        shadow-camera-right={13}
        shadow-camera-top={11}
        shadow-camera-bottom={-11}
        shadow-camera-near={1}
        shadow-camera-far={40}
      />
      {BRIDGE_LIGHTS.map(([pos, intensity, distance, decay, color], idx) => (
        <pointLight
          key={idx}
          position={pos}
          intensity={intensity}
          distance={distance}
          decay={decay}
          color={color}
        />
      ))}

      {/* Cycles-baked Blender Hero War Table (.glb) + 3D Galaxy Orrery + Spatial Holo-HUD + Deploy Pad */}
      <group position={[WAR_TABLE_CENTER[0], 0, WAR_TABLE_CENTER[2]]}>
        <primitive object={warTableGlb !== null ? warTableGlb.group : warTableFallback.group} />
        <primitive object={warTableHolo.group} />
      </group>
      <primitive object={warTableGalaxy.group} />
      <primitive object={warTableSpatialHud.group} />
      <primitive object={warTableDeployPad.group} />

      {/* Merged Foundry & Academy pedestals, gantry, brass bases, doctrine pillars & unlocked models */}
      <primitive object={stationArch.group} />

      {/* Port Engineering Foundry Bay console + animated locked holograms */}
      <group position={[-7.8, 0, -1.1]}>
        <primitive object={portConsole.group} position={[0.95, 0, 0]} />
        {visibleShowcase.map((item, idx) =>
          item.unlocked ? null : (
            <mesh
              key={item.id}
              ref={(el) => {
                lockedRefs.current[idx] = el;
              }}
              geometry={item.geometry}
              material={stationMats.foundryLocked}
              position={[-0.8 + (idx % 2) * 0.85, 0.7, (Math.floor(idx / 2) - 1) * 1.28]}
              scale={0.22}
            />
          ),
        )}
      </group>

      {/* Starboard Command Academy console */}
      <group position={[7.8, 0, -1.1]}>
        <primitive object={starboardConsole.group} position={[-0.88, 0, 0]} />
      </group>

      {/* Forward-Starboard Orbital Comms & Contracts Terminal + unread beacon */}
      <group position={[4.5, 0, -5.7]} rotation={[0, Math.PI / 2 - 0.24, 0]}>
        <primitive object={contractsConsole.group} />
      </group>
      <mesh
        ref={beaconRef}
        position={[4.5, 1.88, -5.7]}
        material={hasUnread ? stationMats.beaconUnread : stationMats.beaconIdle}
      >
        <octahedronGeometry args={[0.17, 0]} />
      </mesh>

      {/* Forward-Port Orbital Navigation Console (faces inward toward bridge) */}
      <group position={[-4.5, 0, -5.7]} rotation={[0, -Math.PI / 2 + 0.24, 0]}>
        <primitive object={navConsole.group} />
      </group>

      {/* Aft-Port Commander Wardrobe Dais & Holographic Mirror */}
      <group position={[-7.2, 0, 5.0]}>
        <primitive object={wardrobeDais.group} />
      </group>

      {/* Merged diegetic hairline floor station interaction rings */}
      <primitive object={stationRings.group} />
    </group>
  );
}
