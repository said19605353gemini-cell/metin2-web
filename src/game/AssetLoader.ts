import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { ClassId } from '../types';

export interface LoadedClassRig {
  baseModel: THREE.Group;
  scaleFactor: number;
  clips: {
    idle: THREE.AnimationClip | null;
    run: THREE.AnimationClip | null;
    combo1: THREE.AnimationClip | null;
    combo2: THREE.AnimationClip | null;
    combo3: THREE.AnimationClip | null;
    combo4: THREE.AnimationClip | null;
    skill1: THREE.AnimationClip | null;
    skill2: THREE.AnimationClip | null;
    skill3: THREE.AnimationClip | null;
    skill4: THREE.AnimationClip | null;
  };
}

export interface LoadedBuildings {
  house: THREE.Group | null;
  itemshop: THREE.Group | null;
  tower: THREE.Group | null;
  sword: THREE.Group | null;
  swordRaw: THREE.Group | null;
}

const TEXTURE_MAP: Record<string, string> = {
  't_warrior_4_1.png': './assets/models/warrior/T_Warrior_4_1.png',
  't_warrior_face.png': './assets/models/warrior/T_Warrior_Face.png',
  't_assassin_4_1.png': './assets/models/assassin/T_Assassin_4_1.png',
  't_assassin_face.png': './assets/models/assassin/T_Assassin_Face.png',
  't_sura_4_1.png': './assets/models/sura/T_Sura_4_1.png',
  't_sura_face.png': './assets/models/sura/T_Sura_Face.png',
  't_shaman_4_1.png': './assets/models/shaman/T_Shaman_4_1.png',
  't_shaman_face.png': './assets/models/shaman/T_Shaman_Face.png',
  'weapon_choegogeup01_06.png': './assets/models/weapon/weapon_choegogeup01_06.png',
  'a1_001_house3.png': './assets/models/zone/a1_001_house3.png',
  'a1_007_itemshop_01.png': './assets/models/zone/a1_007_itemshop_01.png',
  'a1_007_itemshop_02.png': './assets/models/zone/a1_007_itemshop_02.png',
  'a1_013_6tower_01.png': './assets/models/zone/a1_013_6tower_01.png',
  'a1_013_6tower_02.png': './assets/models/zone/a1_013_6tower_02.png'
};

function createMappedFbxLoader(): FBXLoader {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    const clean = url.replace(/\\/g, '/');
    const base = (clean.split('/').pop() || '').toLowerCase();
    if (TEXTURE_MAP[base]) {
      return TEXTURE_MAP[base];
    }
    return url;
  });
  return new FBXLoader(manager);
}

function normalizeModelMaterials(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat) continue;
      if (mat instanceof THREE.MeshPhongMaterial || mat instanceof THREE.MeshStandardMaterial) {
        mat.side = THREE.DoubleSide;
        if (mat instanceof THREE.MeshPhongMaterial) {
          mat.shininess = 18;
        }
        mat.needsUpdate = true;
      }
    }
  });
}

function computeNormalizedScale(root: THREE.Object3D, targetHeight: number): number {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  if (!Number.isFinite(size.y) || size.y <= 0.001) return 0.015;
  return targetHeight / size.y;
}

export class AssetLoader {
  private loader = createMappedFbxLoader();
  private texLoader = new THREE.TextureLoader();
  private classRigs = new Map<ClassId, LoadedClassRig>();
  private classPromises = new Map<ClassId, Promise<LoadedClassRig | null>>();
  private buildings: LoadedBuildings = { house: null, itemshop: null, tower: null, sword: null, swordRaw: null };
  private buildingsPromise: Promise<LoadedBuildings> | null = null;
  private textureCache = new Map<string, THREE.Texture>();

  loadTerrainTexture(path: string, repeat = 24): THREE.Texture {
    const key = `${path}:${repeat}`;
    const existing = this.textureCache.get(key);
    if (existing) return existing;
    const tex = this.texLoader.load(path);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.textureCache.set(key, tex);
    return tex;
  }

  private async loadFbx(url: string): Promise<THREE.Group | null> {
    try {
      return await this.loader.loadAsync(url);
    } catch {
      return null;
    }
  }

  private async loadAnimClip(url: string, baseRootQuat: THREE.Quaternion): Promise<THREE.AnimationClip | null> {
    const fbx = await this.loadFbx(url);
    if (!fbx || !fbx.animations || fbx.animations.length === 0) return null;
    const clip = fbx.animations[0].clone();
    const qFix = baseRootQuat.clone().invert().multiply(fbx.quaternion);
    const needsRootFix = Math.abs(qFix.w) < 0.999;

    for (const tr of clip.tracks) {
      if (needsRootFix && tr.name === 'Bip01.quaternion') {
        const q = new THREE.Quaternion();
        for (let i = 0; i < tr.values.length; i += 4) {
          q.set(tr.values[i], tr.values[i + 1], tr.values[i + 2], tr.values[i + 3]).premultiply(qFix);
          tr.values[i] = q.x;
          tr.values[i + 1] = q.y;
          tr.values[i + 2] = q.z;
          tr.values[i + 3] = q.w;
        }
      } else if (tr.name === 'Bip01.position') {
        if (needsRootFix) {
          const v = new THREE.Vector3();
          for (let i = 0; i < tr.values.length; i += 3) {
            v.set(tr.values[i], tr.values[i + 1], tr.values[i + 2]).applyQuaternion(qFix);
            tr.values[i] = v.x;
            tr.values[i + 1] = v.y;
            tr.values[i + 2] = v.z;
          }
        }
        // Keep vertical pelvis bounce (Z in Bip01 bone space) while locking horizontal root-motion drift
        if (tr.values.length >= 3) {
          const x0 = tr.values[0];
          const y0 = tr.values[1];
          for (let i = 0; i < tr.values.length; i += 3) {
            tr.values[i] = x0;
            tr.values[i + 1] = y0;
          }
        }
      }
    }
    return clip;
  }

  async getClassRig(classId: ClassId): Promise<LoadedClassRig | null> {
    const cached = this.classRigs.get(classId);
    if (cached) return cached;

    let pending = this.classPromises.get(classId);
    if (!pending) {
      pending = (async () => {
        const folder = `./assets/models/${classId}`;
        const modelFile = `${folder}/${classId}.fbx`;
        const baseModel = await this.loadFbx(modelFile);
        if (!baseModel) return null;

        normalizeModelMaterials(baseModel);
        const scaleFactor = computeNormalizedScale(baseModel, 2.35);
        const baseRootQuat = baseModel.quaternion.clone();

        const [idle, run, combo1, combo2, combo3, combo4, skill1, skill2, skill3, skill4] = await Promise.all([
          this.loadAnimClip(`${folder}/wait.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/run.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/combo1.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/combo2.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/combo3.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/combo4.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/skill1.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/skill2.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/skill3.fbx`, baseRootQuat),
          this.loadAnimClip(`${folder}/skill4.fbx`, baseRootQuat)
        ]);

        const rig: LoadedClassRig = {
          baseModel,
          scaleFactor,
          clips: {
            idle: idle || (baseModel.animations[0] ?? null),
            run,
            combo1,
            combo2,
            combo3,
            combo4,
            skill1,
            skill2,
            skill3,
            skill4
          }
        };
        this.classRigs.set(classId, rig);
        return rig;
      })();
      this.classPromises.set(classId, pending);
    }
    return pending;
  }

  cloneClassInstance(rig: LoadedClassRig): { root: THREE.Group; mixer: THREE.AnimationMixer } {
    const cloned = SkeletonUtils.clone(rig.baseModel) as THREE.Group;
    cloned.scale.setScalar(rig.scaleFactor);
    cloned.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(cloned);
    if (Number.isFinite(box.min.y)) {
      cloned.position.y -= box.min.y;
    }
    const mixer = new THREE.AnimationMixer(cloned);
    return { root: cloned, mixer };
  }

  async getBuildings(): Promise<LoadedBuildings> {
    if (this.buildingsPromise) return this.buildingsPromise;
    this.buildingsPromise = (async () => {
      const [house, itemshop, tower, sword] = await Promise.all([
        this.loadFbx('./assets/models/zone/house3.fbx'),
        this.loadFbx('./assets/models/zone/itemshop.fbx'),
        this.loadFbx('./assets/models/zone/tower.fbx'),
        this.loadFbx('./assets/models/weapon/sword.fbx')
      ]);

      const prepBuilding = (grp: THREE.Group | null, targetH: number): THREE.Group | null => {
        if (!grp) return null;
        normalizeModelMaterials(grp);
        const s = computeNormalizedScale(grp, targetH);
        grp.scale.setScalar(s);
        grp.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(grp);
        if (Number.isFinite(box.min.y)) {
          grp.position.y -= box.min.y;
        }
        // Wrap in a clean Y-up Group so rotating around Y never tilts Z-up FBX roots
        const wrapper = new THREE.Group();
        wrapper.add(grp);
        return wrapper;
      };

      let swordRaw: THREE.Group | null = null;
      if (sword) {
        normalizeModelMaterials(sword);
        swordRaw = new THREE.Group();
        swordRaw.add(SkeletonUtils.clone(sword) as THREE.Group);
      }

      this.buildings = {
        house: prepBuilding(house, 9.5),
        itemshop: prepBuilding(itemshop, 8.0),
        tower: prepBuilding(tower, 16.5),
        sword: prepBuilding(sword, 1.8),
        swordRaw
      };
      return this.buildings;
    })();
    return this.buildingsPromise;
  }

  preloadAll(): void {
    void this.getBuildings();
    void this.getClassRig('warrior');
    void this.getClassRig('assassin');
    void this.getClassRig('sura');
    void this.getClassRig('shaman');
  }
}
