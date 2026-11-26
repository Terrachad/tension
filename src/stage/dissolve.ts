import * as THREE from 'three';

/**
 * The vanishing act. Any lit material can burn away along a 3D noise field
 * with a hot edge; one shared uniform object per specimen drives all its parts.
 */
export interface DissolveUniforms {
  uDissolve: { value: number };
  uEdge: { value: THREE.Color };
  uNoiseScale: { value: number };
}

export function dissolveUniforms(edge = '#ffb36b', scale = 2.4): DissolveUniforms {
  return {
    uDissolve: { value: 0 },
    uEdge: { value: new THREE.Color(edge) },
    uNoiseScale: { value: scale },
  };
}

const NOISE = /* glsl */ `
float dsHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float dsNoise(vec3 x){
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(dsHash(i), dsHash(i + vec3(1,0,0)), f.x), mix(dsHash(i + vec3(0,1,0)), dsHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(dsHash(i + vec3(0,0,1)), dsHash(i + vec3(1,0,1)), f.x), mix(dsHash(i + vec3(0,1,1)), dsHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float dsField(vec3 p){ return dsNoise(p) * 0.6 + dsNoise(p * 2.03 + 7.1) * 0.3 + dsNoise(p * 4.1 + 1.7) * 0.1; }
`;

let variant = 0;

export function applyDissolve(
  material: THREE.Material,
  u: DissolveUniforms,
  extra?: (shader: THREE.WebGLProgramParametersWithUniforms) => void,
): void {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer);
    Object.assign(shader.uniforms, u);
    extra?.(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDsPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDsPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vDsPos;\nuniform float uDissolve;\nuniform vec3 uEdge;\nuniform float uNoiseScale;\n${NOISE}`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
float dsN = dsField(vDsPos * uNoiseScale);
float dsT = uDissolve * 1.12 - 0.06;
if (dsN < dsT) discard;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float dsBand = 1.0 - smoothstep(0.0, 0.07, dsN - dsT);
totalEmissiveRadiance += uEdge * dsBand * step(0.001, uDissolve) * 6.0;`,
      );
  };
  // every extra vertex program is its own variant; plain dissolve is shared
  const key = extra ? `dissolve-x${++variant}` : 'dissolve';
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
}
