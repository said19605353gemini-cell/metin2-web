import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { CLASSES, EMPIRES, MAPS, MOB_TEMPLATES } from './constants';
import { AssetLoader, LoadedClassRig } from './AssetLoader';
import {
  ClassId,
  MapId,
  NetDropItem,
  NetEffectEvent,
  NetMobState,
  NetPlayerState
} from '../types';

type ClipKey = 'idle' | 'run' | 'combo1' | 'combo2' | 'combo3' | 'combo4' | 'skill1' | 'skill2' | 'skill3' | 'skill4';

interface VisualPlayer {
  id: string;
  classId: ClassId;
  root: THREE.Group;
  modelWrap: THREE.Group;
  fallbackMesh: THREE.Group;
  fbxLoaded: boolean;
  fbxPending: boolean;
  mixer: THREE.AnimationMixer | null;
  actions: Record<ClipKey, THREE.AnimationAction | null>;
  currentClip: ClipKey;
  empireRing: THREE.Mesh;
  auraRing: THREE.Mesh;
  weaponGlow: THREE.Mesh;
  targetX: number;
  targetZ: number;
  targetYaw: number;
  lastAnimSeq: number;
  attackFlashUntil: number;
  state: NetPlayerState;
}

interface VisualMob {
  id: string;
  kind: NetMobState['kind'];
  root: THREE.Group;
  bodyGroup: THREE.Group;
  selectRing: THREE.Mesh;
  state: NetMobState;
  targetX: number;
  targetZ: number;
  targetYaw: number;
}

interface VisualDrop {
  id: string;
  root: THREE.Group;
  data: NetDropItem;
}

interface ActiveVfx {
  mesh: THREE.Object3D;
  kind: NetEffectEvent['type'];
  age: number;
  maxAge: number;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  maxScale: number;
}

interface FloatingDamage {
  el: HTMLDivElement;
  worldX: number;
  worldY: number;
  worldZ: number;
  age: number;
  maxAge: number;
}

interface NameplateEntry {
  el: HTMLDivElement;
}

export class SceneRenderer {
  private canvas: HTMLCanvasElement;
  private labelsLayer: HTMLElement;
  private minimapCanvas: HTMLCanvasElement;
  private minimapCtx: CanvasRenderingContext2D | null;
  private assets: AssetLoader;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private mapGroup = new THREE.Group();
  private entitiesGroup = new THREE.Group();
  private vfxGroup = new THREE.Group();

  private groundMesh: THREE.Mesh | null = null;
  private moveMarker: THREE.Mesh;
  private moveMarkerUntil = 0;

  private visualPlayers = new Map<string, VisualPlayer>();
  private visualMobs = new Map<string, VisualMob>();
  private visualDrops = new Map<string, VisualDrop>();
  private activeVfx: ActiveVfx[] = [];
  private floatingDamages: FloatingDamage[] = [];
  private nameplates = new Map<string, NameplateEntry>();

  private currentMapId: MapId = 'jinno_village';
  private buildingsPlaced = false;
  private camYaw = 0;
  private camPitch = 0.58;
  private camDist = 17;
  private raycaster = new THREE.Raycaster();
  private tmpVec = new THREE.Vector3();

  constructor(
    canvas: HTMLCanvasElement,
    labelsLayer: HTMLElement,
    minimapCanvas: HTMLCanvasElement,
    assets: AssetLoader
  ) {
    this.canvas = canvas;
    this.labelsLayer = labelsLayer;
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas.getContext('2d');
    this.assets = assets;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.4, 300);

    const hemi = new THREE.HemisphereLight(0xcbe4ff, 0x3b3528, 1.15);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1d6, 1.85);
    sun.position.set(42, 65, 38);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 180;
    const d = 65;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    this.scene.add(sun);

    const plazaLight = new THREE.PointLight(0xffb347, 1.4, 36);
    plazaLight.position.set(0, 5.5, 0);
    this.scene.add(plazaLight);

    this.scene.add(this.mapGroup);
    this.scene.add(this.entitiesGroup);
    this.scene.add(this.vfxGroup);

    const markerGeo = new THREE.RingGeometry(0.35, 0.58, 24);
    markerGeo.rotateX(-Math.PI / 2);
    const markerMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.88 });
    this.moveMarker = new THREE.Mesh(markerGeo, markerMat);
    this.moveMarker.visible = false;
    this.scene.add(this.moveMarker);

    this.resize();
    this.buildMap('jinno_village');
  }

  resize(): void {
    const parent = this.canvas.parentElement;
    const w = parent ? parent.clientWidth : window.innerWidth;
    const h = parent ? parent.clientHeight : window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  adjustCamera(dYaw: number, dPitch: number, dZoom: number): void {
    this.camYaw += dYaw;
    this.camPitch = Math.max(0.24, Math.min(1.22, this.camPitch + dPitch));
    this.camDist = Math.max(8, Math.min(34, this.camDist + dZoom));
  }

  getCameraYaw(): number {
    return this.camYaw;
  }

  showMoveMarker(x: number, z: number): void {
    this.moveMarker.position.set(x, 0.08, z);
    this.moveMarker.visible = true;
    this.moveMarkerUntil = performance.now() + 900;
  }

  pickWorld(
    clientX: number,
    clientY: number
  ): { kind: 'player' | 'mob' | 'drop' | 'ground'; id?: string; x: number; z: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    const entityTargets: THREE.Object3D[] = [];
    this.visualMobs.forEach((m) => {
      if (m.root.visible) entityTargets.push(m.root);
    });
    this.visualPlayers.forEach((p) => {
      if (p.root.visible) entityTargets.push(p.root);
    });
    this.visualDrops.forEach((d) => {
      entityTargets.push(d.root);
    });

    const hits = this.raycaster.intersectObjects(entityTargets, true);
    if (hits.length > 0) {
      let cur: THREE.Object3D | null = hits[0].object;
      while (cur) {
        if (cur.userData && cur.userData.pickKind) {
          return {
            kind: cur.userData.pickKind,
            id: cur.userData.pickId,
            x: hits[0].point.x,
            z: hits[0].point.z
          };
        }
        cur = cur.parent;
      }
    }

    if (this.groundMesh) {
      const groundHits = this.raycaster.intersectObject(this.groundMesh, false);
      if (groundHits.length > 0) {
        return { kind: 'ground', x: groundHits[0].point.x, z: groundHits[0].point.z };
      }
    }
    return null;
  }

  buildMap(mapId: MapId): void {
    this.currentMapId = mapId;
    this.buildingsPlaced = false;
    while (this.mapGroup.children.length > 0) {
      this.mapGroup.remove(this.mapGroup.children[0]);
    }

    const meta = MAPS[mapId];
    this.scene.background = new THREE.Color(meta.skyColor);
    this.scene.fog = new THREE.FogExp2(meta.fogColor, 0.0085);

    const groundTex = this.assets.loadTerrainTexture(meta.groundTexture, 22);
    const groundGeo = new THREE.PlaneGeometry(meta.size, meta.size);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshStandardMaterial({
      map: groundTex,
      roughness: 0.92,
      metalness: 0.05
    });
    this.groundMesh = new THREE.Mesh(groundGeo, groundMat);
    this.groundMesh.receiveShadow = true;
    this.mapGroup.add(this.groundMesh);

    // Central safe plaza
    const stoneTex = this.assets.loadTerrainTexture(meta.stoneTexture, 6);
    const plazaGeo = new THREE.CylinderGeometry(13.5, 14.2, 0.14, 16);
    const plazaMat = new THREE.MeshStandardMaterial({ map: stoneTex, roughness: 0.85 });
    const plaza = new THREE.Mesh(plazaGeo, plazaMat);
    plaza.position.y = 0.02;
    plaza.receiveShadow = true;
    this.mapGroup.add(plaza);

    // Cross stone roads
    const roadMat = new THREE.MeshStandardMaterial({ map: stoneTex, roughness: 0.88 });
    const roadNS = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.06, meta.size * 0.72), roadMat);
    roadNS.position.y = 0.015;
    roadNS.receiveShadow = true;
    this.mapGroup.add(roadNS);

    const roadEW = new THREE.Mesh(new THREE.BoxGeometry(meta.size * 0.72, 0.06, 5.5), roadMat);
    roadEW.position.y = 0.015;
    roadEW.receiveShadow = true;
    this.mapGroup.add(roadEW);

    // Central Metin2 Monument / Flag Pedestal
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(1.4, 2.0, 1.1, 8),
      new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.8 })
    );
    pedestal.position.set(0, 0.55, 0);
    pedestal.castShadow = true;
    this.mapGroup.add(pedestal);

    const obelisk = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.9, 0),
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: 0.6,
        metalness: 0.7,
        roughness: 0.25
      })
    );
    obelisk.position.set(0, 2.3, 0);
    this.mapGroup.add(obelisk);

    // Perimeter trees & rocks
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.9 });
    const leafMat = new THREE.MeshStandardMaterial({
      color: mapId === 'valley' ? 0x1e4d3b : mapId === 'arena' ? 0x713f12 : 0x265c2e,
      roughness: 0.85
    });
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.9 });

    for (let i = 0; i < 34; i++) {
      const ang = (i / 34) * Math.PI * 2;
      const r = meta.size * 0.42 + (i % 3) * 3.5;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      if (Math.abs(x) < 6 || Math.abs(z) < 6) continue;

      const tree = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.48, 3.2, 7), trunkMat);
      trunk.position.y = 1.6;
      trunk.castShadow = true;
      tree.add(trunk);

      const cone1 = new THREE.Mesh(new THREE.ConeGeometry(2.3, 3.6, 8), leafMat);
      cone1.position.y = 4.0;
      cone1.castShadow = true;
      tree.add(cone1);

      const cone2 = new THREE.Mesh(new THREE.ConeGeometry(1.7, 3.0, 8), leafMat);
      cone2.position.y = 5.6;
      cone2.castShadow = true;
      tree.add(cone2);

      tree.position.set(x, 0, z);
      tree.scale.setScalar(0.85 + (i % 4) * 0.18);
      this.mapGroup.add(tree);
    }

    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2 + 0.2;
      const r = 20 + (i % 5) * 9;
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(1.1 + (i % 3) * 0.45, 0), rockMat);
      rock.position.set(Math.cos(ang) * r, 0.5, Math.sin(ang) * r);
      rock.scale.y = 0.65;
      rock.castShadow = true;
      rock.receiveShadow = true;
      this.mapGroup.add(rock);
    }

    void this.tryPlaceRealBuildings(mapId);
  }

  private async tryPlaceRealBuildings(mapId: MapId): Promise<void> {
    const b = await this.assets.getBuildings();
    if (this.currentMapId !== mapId || this.buildingsPlaced) return;
    this.buildingsPlaced = true;

    const place = (proto: THREE.Group | null, x: number, z: number, rotY: number) => {
      if (!proto) return;
      const inst = SkeletonUtils.clone(proto) as THREE.Group;
      inst.position.set(x, inst.position.y, z);
      inst.rotation.y = rotY;
      this.mapGroup.add(inst);
    };

    if (mapId === 'jinno_village') {
      place(b.house, -17, -14, Math.PI * 0.25);
      place(b.itemshop, 17, -14, -Math.PI * 0.25);
      place(b.house, -18, 13, Math.PI * 0.75);
      place(b.tower, 0, -24, 0);
    } else if (mapId === 'valley') {
      place(b.tower, -26, -24, 0.4);
      place(b.tower, 26, -24, -0.4);
    } else {
      place(b.tower, -22, 0, Math.PI * 0.5);
      place(b.tower, 22, 0, -Math.PI * 0.5);
    }
  }

  // -------------------- ENTITIES SYNC --------------------

  syncState(
    players: NetPlayerState[],
    mobs: NetMobState[],
    drops: NetDropItem[],
    effects: NetEffectEvent[],
    localPlayerId: string,
    selectedTargetId: string | null
  ): void {
    const activePlayerIds = new Set<string>();
    for (const p of players) {
      activePlayerIds.add(p.id);
      let vp = this.visualPlayers.get(p.id);
      if (!vp) {
        vp = this.createVisualPlayer(p);
        this.visualPlayers.set(p.id, vp);
        this.entitiesGroup.add(vp.root);
      }
      vp.state = p;
      vp.targetX = p.x;
      vp.targetZ = p.z;
      vp.targetYaw = p.yaw;

      if (p.id === localPlayerId) {
        // Local player updates instantaneously for zero lag
        vp.root.position.set(p.x, 0, p.z);
        vp.modelWrap.rotation.y = p.yaw;
      }

      if (p.anim !== 'idle' && p.anim !== 'run' && p.anim !== 'dead') {
        if (p.animSeq !== vp.lastAnimSeq) {
          vp.lastAnimSeq = p.animSeq;
          const act = vp.actions[p.anim] || vp.actions.combo1;
          const durMs = act ? Math.min(1800, Math.max(420, act.getClip().duration * 880)) : 500;
          vp.attackFlashUntil = performance.now() + durMs;
          this.playPlayerClip(vp, p.anim, true);
        }
      } else if (p.anim === 'run') {
        if (performance.now() > vp.attackFlashUntil) {
          this.playPlayerClip(vp, 'run', false);
        }
      } else {
        if (performance.now() > vp.attackFlashUntil) {
          this.playPlayerClip(vp, 'idle', false);
        }
      }

      vp.root.visible = p.anim !== 'dead' && p.hp > 0;
      const auraActive = p.auraUntil > Date.now();
      vp.auraRing.visible = auraActive;
      if (auraActive && p.auraColor) {
        (vp.auraRing.material as THREE.MeshBasicMaterial).color.set(p.auraColor);
      }
      const wMat = vp.weaponGlow.material as THREE.MeshBasicMaterial;
      if (p.weaponPlus >= 7) {
        wMat.color.setHex(0xfacc15);
        vp.weaponGlow.visible = true;
      } else if (p.weaponPlus >= 4) {
        wMat.color.setHex(0x38bdf8);
        vp.weaponGlow.visible = true;
      } else {
        vp.weaponGlow.visible = false;
      }
    }

    for (const [id, vp] of this.visualPlayers.entries()) {
      if (!activePlayerIds.has(id)) {
        this.entitiesGroup.remove(vp.root);
        this.visualPlayers.delete(id);
        this.removeNameplate(`p_${id}`);
      }
    }

    // Sync Mobs
    const activeMobIds = new Set<string>();
    for (const m of mobs) {
      activeMobIds.add(m.id);
      let vm = this.visualMobs.get(m.id);
      if (!vm) {
        vm = this.createVisualMob(m);
        this.visualMobs.set(m.id, vm);
        this.entitiesGroup.add(vm.root);
      }
      vm.state = m;
      vm.targetX = m.x;
      vm.targetZ = m.z;
      vm.targetYaw = m.yaw;
      vm.root.visible = m.hp > 0;
      vm.selectRing.visible = m.id === selectedTargetId;
    }

    for (const [id, vm] of this.visualMobs.entries()) {
      if (!activeMobIds.has(id)) {
        this.entitiesGroup.remove(vm.root);
        this.visualMobs.delete(id);
        this.removeNameplate(`m_${id}`);
      }
    }

    // Sync Drops
    const activeDropIds = new Set<string>();
    for (const d of drops) {
      activeDropIds.add(d.id);
      if (!this.visualDrops.has(d.id)) {
        const vd = this.createVisualDrop(d);
        this.visualDrops.set(d.id, vd);
        this.entitiesGroup.add(vd.root);
      }
    }
    for (const [id, vd] of this.visualDrops.entries()) {
      if (!activeDropIds.has(id)) {
        this.entitiesGroup.remove(vd.root);
        this.visualDrops.delete(id);
        this.removeNameplate(`d_${id}`);
      }
    }

    // Spawn VFX events
    for (const fx of effects) {
      this.spawnEffect(fx);
    }
  }

  private createVisualPlayer(p: NetPlayerState): VisualPlayer {
    const root = new THREE.Group();
    root.position.set(p.x, 0, p.z);
    root.userData = { pickKind: 'player', pickId: p.id };

    const modelWrap = new THREE.Group();
    root.add(modelWrap);

    const fallbackMesh = this.createFallbackHero(p.classId);
    modelWrap.add(fallbackMesh);

    const empHex = new THREE.Color(EMPIRES[p.empire].color);
    const empireRing = new THREE.Mesh(
      new THREE.RingGeometry(0.75, 0.95, 24),
      new THREE.MeshBasicMaterial({ color: empHex, side: THREE.DoubleSide, transparent: true, opacity: 0.72 })
    );
    empireRing.rotation.x = -Math.PI / 2;
    empireRing.position.y = 0.04;
    root.add(empireRing);

    const auraRing = new THREE.Mesh(
      new THREE.RingGeometry(1.05, 1.38, 28),
      new THREE.MeshBasicMaterial({ color: 0xf59e0b, side: THREE.DoubleSide, transparent: true, opacity: 0.75 })
    );
    auraRing.rotation.x = -Math.PI / 2;
    auraRing.position.y = 0.06;
    auraRing.visible = false;
    root.add(auraRing);

    const weaponGlow = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.28, 0),
      new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.78 })
    );
    weaponGlow.position.set(0.6, 1.45, 0.4);
    weaponGlow.visible = false;
    modelWrap.add(weaponGlow);

    const vp: VisualPlayer = {
      id: p.id,
      classId: p.classId,
      root,
      modelWrap,
      fallbackMesh,
      fbxLoaded: false,
      fbxPending: true,
      mixer: null,
      actions: {
        idle: null,
        run: null,
        combo1: null,
        combo2: null,
        combo3: null,
        combo4: null,
        skill1: null,
        skill2: null,
        skill3: null,
        skill4: null
      },
      currentClip: 'idle',
      empireRing,
      auraRing,
      weaponGlow,
      targetX: p.x,
      targetZ: p.z,
      targetYaw: p.yaw,
      lastAnimSeq: p.animSeq,
      attackFlashUntil: 0,
      state: p
    };

    void this.attachRealClassModel(vp);
    return vp;
  }

  private async attachRealClassModel(vp: VisualPlayer): Promise<void> {
    const rig: LoadedClassRig | null = await this.assets.getClassRig(vp.classId);
    vp.fbxPending = false;
    if (!rig || !this.visualPlayers.has(vp.id)) return;

    const { root: fbxInstance, mixer } = this.assets.cloneClassInstance(rig);
    fbxInstance.traverse((o) => {
      o.userData = { pickKind: 'player', pickId: vp.id };
    });

    vp.fallbackMesh.visible = false;
    vp.modelWrap.add(fbxInstance);
    vp.mixer = mixer;
    vp.fbxLoaded = true;

    if (rig.clips.idle) {
      vp.actions.idle = mixer.clipAction(rig.clips.idle);
      vp.actions.idle.play();
    }
    if (rig.clips.run) {
      vp.actions.run = mixer.clipAction(rig.clips.run);
    }
    const oneShotKeys: ClipKey[] = ['combo1', 'combo2', 'combo3', 'combo4', 'skill1', 'skill2', 'skill3', 'skill4'];
    for (const k of oneShotKeys) {
      const clip = rig.clips[k];
      if (clip) {
        const act = mixer.clipAction(clip);
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = false;
        vp.actions[k] = act;
      }
    }

    // Attach real Metin2 sword to equip_right_hand / equip_right bone if available
    const b = await this.assets.getBuildings();
    if (b.swordRaw && this.visualPlayers.has(vp.id)) {
      let handBone: THREE.Object3D | null = null;
      fbxInstance.traverse((o) => {
        if (!handBone && /equip_right/i.test(o.name)) {
          handBone = o;
        }
      });
      if (handBone) {
        const swordClone = SkeletonUtils.clone(b.swordRaw) as THREE.Group;
        swordClone.rotation.set(Math.PI * 0.5, 0, 0);
        (handBone as THREE.Object3D).add(swordClone);
      }
    }
  }

  private playPlayerClip(vp: VisualPlayer, target: ClipKey, forceRestart: boolean): void {
    if (!vp.mixer || !vp.fbxLoaded) return;
    if (vp.currentClip === target && !forceRestart) return;

    const nextAct = vp.actions[target] || vp.actions.combo1 || vp.actions.idle;
    const prevAct = vp.actions[vp.currentClip];
    if (!nextAct) return;

    if (prevAct && prevAct !== nextAct) {
      prevAct.fadeOut(0.1);
    }
    nextAct.reset().fadeIn(0.08).play();
    vp.currentClip = target;
  }

  private createFallbackHero(classId: ClassId): THREE.Group {
    const g = new THREE.Group();
    const cls = CLASSES[classId];
    const bodyMat = new THREE.MeshStandardMaterial({ color: cls.accentHex, roughness: 0.55 });
    const armorMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.45, roughness: 0.4 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf1c27d, roughness: 0.7 });

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.75, 1.05, 0.42), bodyMat);
    torso.position.y = 1.25;
    torso.castShadow = true;
    g.add(torso);

    const shoulders = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.28, 0.48), armorMat);
    shoulders.position.y = 1.68;
    shoulders.castShadow = true;
    g.add(shoulders);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.27, 12, 12), skinMat);
    head.position.y = 2.02;
    head.castShadow = true;
    g.add(head);

    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.75, 0.36), armorMat);
    legs.position.y = 0.4;
    legs.castShadow = true;
    g.add(legs);

    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 1.35, 0.16),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.85, roughness: 0.2 })
    );
    blade.position.set(0.55, 1.35, 0.38);
    blade.rotation.x = 0.65;
    blade.castShadow = true;
    g.add(blade);

    g.traverse((o) => {
      o.userData = { pickKind: 'player' };
    });
    return g;
  }

  private createVisualMob(m: NetMobState): VisualMob {
    const tpl = MOB_TEMPLATES[m.kind];
    const root = new THREE.Group();
    root.position.set(m.x, 0, m.z);
    root.userData = { pickKind: 'mob', pickId: m.id };

    const bodyGroup = new THREE.Group();
    root.add(bodyGroup);

    if (m.isMetin) {
      const rockMat = new THREE.MeshStandardMaterial({
        color: 0x1e1b2e,
        emissive: tpl.color,
        emissiveIntensity: 0.55,
        roughness: 0.45,
        metalness: 0.3
      });
      const mainStone = new THREE.Mesh(new THREE.DodecahedronGeometry(1.15 * tpl.scale * 0.75, 0), rockMat);
      mainStone.scale.set(0.95, 1.85, 0.95);
      mainStone.position.y = 1.65 * tpl.scale * 0.75;
      mainStone.castShadow = true;
      bodyGroup.add(mainStone);

      const coreRing = new THREE.Mesh(
        new THREE.TorusGeometry(1.35 * tpl.scale * 0.7, 0.08, 8, 28),
        new THREE.MeshBasicMaterial({ color: tpl.color })
      );
      coreRing.rotation.x = Math.PI / 2;
      coreRing.position.y = 1.2;
      bodyGroup.add(coreRing);

      const glow = new THREE.PointLight(tpl.color, 2.2, 12);
      glow.position.y = 2.0;
      bodyGroup.add(glow);
    } else if (m.kind === 'wild_dog' || m.kind === 'hungry_wolf' || m.kind === 'alpha_wolf') {
      const furMat = new THREE.MeshStandardMaterial({ color: tpl.color, roughness: 0.8 });
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.62, 1.45), furMat);
      body.position.y = 0.65;
      body.castShadow = true;
      bodyGroup.add(body);

      const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.48, 0.6), furMat);
      head.position.set(0, 0.92, 0.82);
      head.castShadow = true;
      bodyGroup.add(head);

      const eyeMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
      const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 6), eyeMat);
      eyeL.position.set(-0.14, 1.0, 1.1);
      const eyeR = eyeL.clone();
      eyeR.position.x = 0.14;
      bodyGroup.add(eyeL, eyeR);

      bodyGroup.scale.setScalar(tpl.scale);
    } else {
      // Humanoid monsters (Archer, Black Orc, Orc Chief)
      const skinMat = new THREE.MeshStandardMaterial({ color: tpl.color, roughness: 0.7 });
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.15, 0.55), skinMat);
      torso.position.y = 1.25;
      torso.castShadow = true;
      bodyGroup.add(torso);

      const head = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), skinMat);
      head.position.y = 2.08;
      head.castShadow = true;
      bodyGroup.add(head);

      const club = new THREE.Mesh(
        new THREE.CylinderGeometry(0.1, 0.18, 1.35, 8),
        new THREE.MeshStandardMaterial({ color: m.isBoss ? 0xf59e0b : 0x78350f, roughness: 0.6 })
      );
      club.position.set(0.68, 1.35, 0.4);
      club.rotation.x = 0.7;
      bodyGroup.add(club);

      bodyGroup.scale.setScalar(tpl.scale);
    }

    bodyGroup.traverse((o) => {
      o.userData = { pickKind: 'mob', pickId: m.id };
    });

    const ringRadius = m.isMetin ? 1.9 : 1.05 * tpl.scale;
    const selectRing = new THREE.Mesh(
      new THREE.RingGeometry(ringRadius, ringRadius + 0.25, 24),
      new THREE.MeshBasicMaterial({ color: 0xef4444, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
    );
    selectRing.rotation.x = -Math.PI / 2;
    selectRing.position.y = 0.05;
    selectRing.visible = false;
    root.add(selectRing);

    return {
      id: m.id,
      kind: m.kind,
      root,
      bodyGroup,
      selectRing,
      state: m,
      targetX: m.x,
      targetZ: m.z,
      targetYaw: m.yaw
    };
  }

  private createVisualDrop(d: NetDropItem): VisualDrop {
    const root = new THREE.Group();
    root.position.set(d.x, 0.45, d.z);
    root.userData = { pickKind: 'drop', pickId: d.id };

    const color =
      d.kind === 'yang'
        ? 0xfacc15
        : d.kind === 'potion_red'
          ? 0xef4444
          : d.kind === 'potion_blue'
            ? 0x3b82f6
            : 0xc084fc;

    const geo =
      d.kind === 'yang'
        ? new THREE.CylinderGeometry(0.32, 0.32, 0.09, 12)
        : d.kind === 'gear'
          ? new THREE.BoxGeometry(0.55, 0.42, 0.42)
          : new THREE.SphereGeometry(0.28, 10, 10);

    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.45,
        metalness: 0.4,
        roughness: 0.25
      })
    );
    mesh.userData = { pickKind: 'drop', pickId: d.id };
    root.add(mesh);

    return { id: d.id, root, data: d };
  }

  spawnLocalLevelUp(x: number, z: number): void {
    this.spawnEffect({
      id: 'lvl_' + Math.random(),
      type: 'level_up',
      x,
      z,
      color: '#facc15',
      radius: 4.5
    });
  }

  private spawnEffect(fx: NetEffectEvent): void {
    if (fx.type === 'hit' && typeof fx.damage === 'number') {
      this.spawnFloatingText(
        fx.x,
        2.3,
        fx.z,
        fx.isCrit ? `KRİTİK -${fx.damage}!` : `-${fx.damage}`,
        fx.isCrit ? '#facc15' : fx.color,
        Boolean(fx.isCrit)
      );
      return;
    }

    const col = new THREE.Color(fx.color || '#f59e0b');
    if (fx.type === 'skill_orb') {
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.45, 14, 14),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.92 })
      );
      orb.position.set(fx.x, 1.35, fx.z);
      this.vfxGroup.add(orb);
      this.activeVfx.push({
        mesh: orb,
        kind: fx.type,
        age: 0,
        maxAge: 0.38,
        startX: fx.x,
        startZ: fx.z,
        endX: fx.targetX ?? fx.x,
        endZ: fx.targetZ ?? fx.z,
        maxScale: 2.2
      });
      return;
    }

    if (fx.type === 'level_up') {
      const pillar = new THREE.Mesh(
        new THREE.CylinderGeometry(1.1, 1.4, 9, 18, 1, true),
        new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.65 })
      );
      pillar.position.set(fx.x, 4.5, fx.z);
      this.vfxGroup.add(pillar);
      this.activeVfx.push({
        mesh: pillar,
        kind: fx.type,
        age: 0,
        maxAge: 1.15,
        startX: fx.x,
        startZ: fx.z,
        endX: fx.x,
        endZ: fx.z,
        maxScale: 1.8
      });
      this.spawnFloatingText(fx.x, 3.0, fx.z, 'SEVİYE ATLADIN!', '#fde047', true);
      return;
    }

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.45, 0.95, 28),
      new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.88 })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(fx.x, 0.25, fx.z);
    this.vfxGroup.add(ring);
    this.activeVfx.push({
      mesh: ring,
      kind: fx.type,
      age: 0,
      maxAge: fx.type === 'slash' ? 0.24 : 0.55,
      startX: fx.x,
      startZ: fx.z,
      endX: fx.x,
      endZ: fx.z,
      maxScale: (fx.radius || 3.5) * 0.95
    });
  }

  spawnFloatingText(x: number, y: number, z: number, text: string, color: string, big = false): void {
    const el = document.createElement('div');
    el.className = 'float-dmg' + (big ? ' crit' : '');
    el.textContent = text;
    el.style.color = color;
    this.labelsLayer.appendChild(el);
    this.floatingDamages.push({
      el,
      worldX: x + (Math.random() - 0.5) * 0.6,
      worldY: y,
      worldZ: z + (Math.random() - 0.5) * 0.6,
      age: 0,
      maxAge: big ? 1.25 : 0.95
    });
  }

  private removeNameplate(key: string): void {
    const n = this.nameplates.get(key);
    if (n) {
      n.el.remove();
      this.nameplates.delete(key);
    }
  }

  clearAllOverlays(): void {
    this.nameplates.forEach((n) => n.el.remove());
    this.nameplates.clear();
    this.floatingDamages.forEach((f) => f.el.remove());
    this.floatingDamages = [];
  }

  // -------------------- FRAME RENDER --------------------

  render(dtSec: number, localPlayerId: string, selectedTargetId: string | null): void {
    const now = performance.now();
    if (this.moveMarker.visible) {
      if (now > this.moveMarkerUntil) {
        this.moveMarker.visible = false;
      } else {
        const s = 1 + Math.sin(now * 0.015) * 0.16;
        this.moveMarker.scale.setScalar(s);
      }
    }

    // Interpolate remote players + advance FBX mixers
    const lerpAlpha = Math.min(1, dtSec * 14);
    for (const vp of this.visualPlayers.values()) {
      if (vp.id !== localPlayerId) {
        vp.root.position.x += (vp.targetX - vp.root.position.x) * lerpAlpha;
        vp.root.position.z += (vp.targetZ - vp.root.position.z) * lerpAlpha;
        vp.modelWrap.rotation.y = vp.targetYaw;
      }
      if (vp.mixer) {
        vp.mixer.update(dtSec);
      }
      if (vp.auraRing.visible) {
        vp.auraRing.rotation.z += dtSec * 2.5;
      }
      if (vp.weaponGlow.visible) {
        vp.weaponGlow.rotation.y += dtSec * 3.5;
      }
    }

    // Interpolate mobs + animate Metins
    for (const vm of this.visualMobs.values()) {
      vm.root.position.x += (vm.targetX - vm.root.position.x) * Math.min(1, dtSec * 10);
      vm.root.position.z += (vm.targetZ - vm.root.position.z) * Math.min(1, dtSec * 10);
      if (vm.state.isMetin) {
        vm.bodyGroup.rotation.y += dtSec * 0.85;
        vm.bodyGroup.position.y = Math.sin(now * 0.003) * 0.22;
      } else {
        vm.bodyGroup.rotation.y = vm.targetYaw;
        if (vm.state.anim === 'move') {
          vm.bodyGroup.position.y = Math.abs(Math.sin(now * 0.014)) * 0.18;
        } else {
          vm.bodyGroup.position.y = 0;
        }
      }
    }

    // Animate ground drops
    for (const vd of this.visualDrops.values()) {
      vd.root.rotation.y += dtSec * 2.4;
      vd.root.position.y = 0.42 + Math.sin(now * 0.004 + vd.root.position.x) * 0.1;
    }

    // Animate active VFX
    for (let i = this.activeVfx.length - 1; i >= 0; i--) {
      const v = this.activeVfx[i];
      v.age += dtSec;
      const t = Math.min(1, v.age / v.maxAge);
      if (v.kind === 'skill_orb') {
        v.mesh.position.x = v.startX + (v.endX - v.startX) * t;
        v.mesh.position.z = v.startZ + (v.endZ - v.startZ) * t;
        v.mesh.scale.setScalar(1 + t * v.maxScale);
      } else if (v.kind === 'level_up') {
        v.mesh.rotation.y += dtSec * 3;
        v.mesh.scale.set(1 + t * 0.6, 1, 1 + t * 0.6);
      } else {
        v.mesh.scale.setScalar(0.5 + t * v.maxScale);
      }
      if (v.mesh instanceof THREE.Mesh && v.mesh.material instanceof THREE.Material) {
        v.mesh.material.opacity = Math.max(0, (1 - t) * 0.9);
      }
      if (v.age >= v.maxAge) {
        this.vfxGroup.remove(v.mesh);
        this.activeVfx.splice(i, 1);
      }
    }

    // Camera follow local player
    const localVp = this.visualPlayers.get(localPlayerId);
    const focusX = localVp ? localVp.root.position.x : 0;
    const focusZ = localVp ? localVp.root.position.z : 0;
    const horizDist = Math.cos(this.camPitch) * this.camDist;
    const camY = Math.sin(this.camPitch) * this.camDist + 1.4;
    this.camera.position.set(
      focusX - Math.sin(this.camYaw) * horizDist,
      camY,
      focusZ - Math.cos(this.camYaw) * horizDist
    );
    this.camera.lookAt(focusX, 1.5, focusZ);

    this.renderer.render(this.scene, this.camera);
    this.updateOverlays(dtSec, focusX, focusZ, selectedTargetId);
    this.drawMinimap(focusX, focusZ, localPlayerId);
  }

  private projectToScreen(wx: number, wy: number, wz: number): { x: number; y: number; visible: boolean } {
    this.tmpVec.set(wx, wy, wz).project(this.camera);
    if (this.tmpVec.z > 1 || this.tmpVec.z < -1) {
      return { x: 0, y: 0, visible: false };
    }
    const w = this.labelsLayer.clientWidth || this.canvas.clientWidth;
    const h = this.labelsLayer.clientHeight || this.canvas.clientHeight;
    return {
      x: (this.tmpVec.x * 0.5 + 0.5) * w,
      y: (-this.tmpVec.y * 0.5 + 0.5) * h,
      visible: true
    };
  }

  private updateOverlays(dtSec: number, focusX: number, focusZ: number, selectedTargetId: string | null): void {
    // 1. Player Nameplates
    for (const vp of this.visualPlayers.values()) {
      const key = `p_${vp.id}`;
      if (!vp.root.visible) {
        this.removeNameplate(key);
        continue;
      }
      const proj = this.projectToScreen(vp.root.position.x, 2.75, vp.root.position.z);
      if (!proj.visible) {
        this.removeNameplate(key);
        continue;
      }
      let entry = this.nameplates.get(key);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'nameplate player';
        this.labelsLayer.appendChild(el);
        entry = { el };
        this.nameplates.set(key, entry);
      }
      const emp = EMPIRES[vp.state.empire];
      const hpPct = Math.max(0, Math.min(100, (vp.state.hp / Math.max(1, vp.state.maxHp)) * 100));
      entry.el.innerHTML = `<span class="np-tag" style="color:${emp.color}">[${emp.tag}] Lv.${vp.state.level}</span> <span class="np-name">${vp.state.name}</span><div class="np-hp"><i style="width:${hpPct}%"></i></div>`;
      entry.el.style.transform = `translate3d(${proj.x}px, ${proj.y}px, 0) translate(-50%, -100%)`;
    }

    // 2. Mob & Metin Nameplates (within 32m)
    for (const vm of this.visualMobs.values()) {
      const key = `m_${vm.id}`;
      const dist = Math.hypot(vm.root.position.x - focusX, vm.root.position.z - focusZ);
      if (!vm.root.visible || (dist > 30 && vm.id !== selectedTargetId)) {
        this.removeNameplate(key);
        continue;
      }
      const yOff = vm.state.isMetin ? 3.9 : vm.state.isBoss ? 3.5 : 2.3;
      const proj = this.projectToScreen(vm.root.position.x, yOff, vm.root.position.z);
      if (!proj.visible) {
        this.removeNameplate(key);
        continue;
      }
      let entry = this.nameplates.get(key);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'nameplate mob' + (vm.state.isMetin ? ' metin' : vm.state.isBoss ? ' boss' : '');
        this.labelsLayer.appendChild(el);
        entry = { el };
        this.nameplates.set(key, entry);
      }
      const hpPct = Math.max(0, Math.min(100, (vm.state.hp / Math.max(1, vm.state.maxHp)) * 100));
      entry.el.innerHTML = `<span class="np-mob-name">Lv.${vm.state.level} ${vm.state.name}</span><div class="np-hp mob"><i style="width:${hpPct}%"></i></div>`;
      entry.el.style.transform = `translate3d(${proj.x}px, ${proj.y}px, 0) translate(-50%, -100%)`;
    }

    // 3. Drop Labels (within 22m)
    for (const vd of this.visualDrops.values()) {
      const key = `d_${vd.id}`;
      const dist = Math.hypot(vd.root.position.x - focusX, vd.root.position.z - focusZ);
      if (dist > 22) {
        this.removeNameplate(key);
        continue;
      }
      const proj = this.projectToScreen(vd.root.position.x, 1.05, vd.root.position.z);
      if (!proj.visible) {
        this.removeNameplate(key);
        continue;
      }
      let entry = this.nameplates.get(key);
      if (!entry) {
        const el = document.createElement('div');
        el.className = `nameplate drop ${vd.data.kind}`;
        this.labelsLayer.appendChild(el);
        entry = { el };
        this.nameplates.set(key, entry);
      }
      entry.el.textContent = vd.data.label;
      entry.el.style.transform = `translate3d(${proj.x}px, ${proj.y}px, 0) translate(-50%, -100%)`;
    }

    // 4. Floating damage numbers
    for (let i = this.floatingDamages.length - 1; i >= 0; i--) {
      const f = this.floatingDamages[i];
      f.age += dtSec;
      f.worldY += dtSec * 1.8;
      const proj = this.projectToScreen(f.worldX, f.worldY, f.worldZ);
      if (!proj.visible || f.age >= f.maxAge) {
        f.el.remove();
        this.floatingDamages.splice(i, 1);
        continue;
      }
      const opacity = Math.max(0, 1 - Math.pow(f.age / f.maxAge, 1.5));
      f.el.style.opacity = String(opacity);
      f.el.style.transform = `translate3d(${proj.x}px, ${proj.y}px, 0) translate(-50%, -50%)`;
    }
  }

  private drawMinimap(focusX: number, focusZ: number, localPlayerId: string): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;
    const w = this.minimapCanvas.width;
    const h = this.minimapCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const mapSize = MAPS[this.currentMapId].size;
    const scale = (w * 0.45) / (mapSize * 0.5);

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090e16';
    ctx.fillRect(0, 0, w, h);

    // Safe plaza circle
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 13.5 * scale, 0, Math.PI * 2);
    ctx.stroke();

    // Mobs
    for (const vm of this.visualMobs.values()) {
      if (!vm.root.visible) continue;
      const mx = cx + vm.root.position.x * scale;
      const my = cy + vm.root.position.z * scale;
      ctx.fillStyle = vm.state.isMetin ? '#d946ef' : vm.state.isBoss ? '#f59e0b' : '#ef4444';
      ctx.beginPath();
      ctx.arc(mx, my, vm.state.isMetin || vm.state.isBoss ? 4 : 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Players
    for (const vp of this.visualPlayers.values()) {
      if (!vp.root.visible) continue;
      const px = cx + vp.root.position.x * scale;
      const py = cy + vp.root.position.z * scale;
      ctx.fillStyle = vp.id === localPlayerId ? '#4ade80' : EMPIRES[vp.state.empire].color;
      ctx.beginPath();
      ctx.arc(px, py, vp.id === localPlayerId ? 4.2 : 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Camera view wedge from local player
    const lx = cx + focusX * scale;
    const ly = cy + focusZ * scale;
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.45)';
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(lx + Math.sin(this.camYaw - 0.4) * 14, ly + Math.cos(this.camYaw - 0.4) * 14);
    ctx.moveTo(lx, ly);
    ctx.lineTo(lx + Math.sin(this.camYaw + 0.4) * 14, ly + Math.cos(this.camYaw + 0.4) * 14);
    ctx.stroke();
  }
}
