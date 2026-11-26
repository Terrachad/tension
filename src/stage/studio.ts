import * as THREE from 'three';

/**
 * A photographer's light tent, baked into a PMREM once at start: a long
 * softbox overhead, narrow strips either side, a scatter of small cards.
 * It lights imported models the way the liquid's own studio lights it.
 */
export function bakeStudio(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#020203');

  const panel = (w: number, h: number, color: string, intensity: number) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide });
    return new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
  };

  const key = panel(9, 3.2, '#ffffff', 5.5);
  key.position.set(0, 6, 1.5);
  key.lookAt(0, 0, 0);
  scene.add(key);

  const rim = panel(0.6, 7, '#c9dcff', 3.2);
  rim.position.set(-5.5, 1.5, -4);
  rim.lookAt(0, 0, 0);
  scene.add(rim);

  const rim2 = panel(0.45, 6, '#ffffff', 2.4);
  rim2.position.set(6, 1, -3);
  rim2.lookAt(0, 0, 0);
  scene.add(rim2);

  // a constellation of small cards: each one a possible sparkle in a facet
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + (i % 2) * 0.2;
    const y = -1.5 + ((i * 37) % 11) * 0.55;
    const card = panel(0.5 + (i % 3) * 0.25, 0.35, '#ffffff', 6);
    card.position.set(Math.cos(a) * 7, y, Math.sin(a) * 7);
    card.lookAt(0, 0, 0);
    scene.add(card);
  }

  const bounce = panel(14, 4, '#1a1c22', 0.35);
  bounce.position.set(0, -4, 0);
  bounce.rotation.x = -Math.PI / 2;
  scene.add(bounce);

  const front = panel(3, 1.2, '#ffffff', 1.4);
  front.position.set(2.5, 0.5, 7);
  front.lookAt(0, 0, 0);
  scene.add(front);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(scene, 0.035).texture;
  pmrem.dispose();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  });
  return tex;
}
