import * as THREE from 'three';
import { applyDissolve, dissolveUniforms, type DissolveUniforms } from './dissolve';

export interface SpecimenContext {
  /** nearest fingertip in the specimen's local space, or null */
  reach: THREE.Vector3 | null;
  /** 0..1 how close that fingertip is */
  reachK: number;
  /** angular speed of the holder, rad/s (lets parts react to a throw) */
  spin: number;
}

export interface Specimen {
  id: string;
  title: string;
  note: string;
  root: THREE.Group;
  dissolve: DissolveUniforms;
  update(dt: number, t: number, ctx: SpecimenContext): void;
  dispose(): void;
}

/* ------------------------------------------------------------------ shared */

/** frees a model's geometry, materials and the textures they hold */
function disposeTree(root: THREE.Object3D): void {
  const material = (x: THREE.Material) => {
    for (const v of Object.values(x)) if ((v as THREE.Texture | null)?.isTexture) (v as THREE.Texture).dispose();
    x.dispose();
  };
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach(material);
    else if (mat) material(mat);
  });
}

/* ---------------------------------------------------------- your model */

export function wrapImported(scene: THREE.Object3D, name: string): Specimen {
  const dissolve = dissolveUniforms('#ffd2a0', 2.6);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = 2.1 / Math.max(size.x, size.y, size.z, 1e-6);
  scene.position.sub(center);
  const fit = new THREE.Group();
  fit.add(scene);
  fit.scale.setScalar(scale);
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = true;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    const fresh = mats.map((x) => {
      const c = x.clone();
      applyDissolve(c, dissolve);
      return c;
    });
    m.material = Array.isArray(m.material) ? fresh : fresh[0];
  });
  const root = new THREE.Group();
  root.add(fit);
  const clean = name.replace(/\.(glb|gltf)$/i, '').replace(/[-_]+/g, ' ').trim() || 'Your object';
  return {
    id: 'imported',
    title: clean.length > 28 ? clean.slice(0, 27) + '…' : clean,
    note: 'Your model, in the void. Lit, measured and centred, and it answers to the same hands.',
    root,
    dissolve,
    update() {},
    dispose: () => disposeTree(root),
  };
}
