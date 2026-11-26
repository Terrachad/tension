import * as THREE from 'three';
import { REACH } from '../gesture/space';

/**
 * The matter. A signed-distance field of one core mass, a few slow
 * satellites, fingertip "reach" blobs and the drops a pinch pulls out, all
 * merged with a smooth minimum and ray-marched on a full-screen quad.
 *
 * The march runs at a fraction of the screen's resolution and writes two
 * things: what the surface shows itself, and how it bends the world behind
 * it. The backdrop (giant type, and the visitor when the camera is on) is then
 * looked up through that bend at full resolution, so the liquid refracts it
 * for real and the word behind the glass stays sharp at any quality.
 */

export const MATERIALS = [
  { id: 'glass', name: 'Glass' },
  { id: 'chrome', name: 'Chrome' },
  { id: 'oil', name: 'Oil' },
  { id: 'ink', name: 'Ink' },
] as const;

/** the shapes the matter can hold; each morphs into the next */
export const FORMS = [
  { id: 'drop', name: 'Drop', word: 'DROP', note: 'Matter at rest. Pinch its edge and pull, and a drop comes away on a strand that thins and snaps.' },
  { id: 'ring', name: 'Ring', word: 'RING', note: 'A torus with nothing inside. Turn it edge-on and it all but disappears.' },
  { id: 'knot', name: 'Knot', word: 'KNOT', note: 'A ribbon that twists three half-turns on its way around. Follow one edge and you meet the other.' },
  { id: 'cube', name: 'Cube', word: 'CUBE', note: 'Six faces, softened. Turn it slowly and watch the type fold across its edges.' },
  { id: 'gyroid', name: 'Gyroid', word: 'GYROID', note: 'A sphere carved by a minimal surface that never meets itself. Look through it.' },
  { id: 'jellyfish', name: 'Jellyfish', word: 'JELLYFISH', note: 'A bell that beats on its own, trailing eight tentacles. Turn it and watch them drift.' },
] as const;

const MAX_BLOBS = 9;

/** camera, shared with the three.js camera so hands line up with the liquid */
export const CAM_Z = 3.2;
export const FOV = 40;
const TAN_HALF = Math.tan(THREE.MathUtils.degToRad(FOV / 2));

const VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const FRAG = /* glsl */ `
#define MAX_BLOBS ${MAX_BLOBS}
uniform vec2 uRes;
uniform float uAspect, uTime, uTanHalf, uCamZ, uWobble, uPresence;
uniform vec4 uCore;
uniform vec4 uBound;
uniform mat3 uRot;
uniform float uFormA, uFormB, uFormMix, uWarp;
uniform vec4 uBlobs[MAX_BLOBS];
uniform float uBlobK[MAX_BLOBS];
uniform float uMatA, uMatB, uMatMix;
varying vec2 vUv;
// two outputs: what the matter shows itself, and how it bends the world
// behind it (both premultiplied)
layout(location = 0) out highp vec4 gColor;
layout(location = 1) out highp vec4 gBend;
#define gl_FragColor gColor

float smin(float a, float b, float k){
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * h * k * (1.0 / 6.0);
}

float sdEllipsoid(vec3 p, vec3 r){
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-6);
}

// n copies around the vertical axis: the point in the nearest copy's frame,
// and which copy it is (so each can move to its own phase)
vec3 aroundY(vec3 q, float n, out float id){
  float an = 6.2831853 / n;
  float r = length(q.xz);
  float a = (r > 1e-5 ? atan(q.z, q.x) : 0.0) + an * 0.5;
  id = floor(a / an);
  a = mod(a, an) - an * 0.5;
  return vec3(cos(a) * r, q.y, sin(a) * r);
}

// a jellyfish: a bell that beats (a quick squeeze, a slow release), four
// frilled arms from its heart and eight tentacles trailing from the rim,
// each swaying to its own phase
float sdJelly(vec3 q){
  q.y -= 0.1; // the bell rides high; the tentacles trail below
  float beat = pow(0.5 + 0.5 * sin(uTime * 1.7), 3.0);
  vec3 bc = vec3(0.0, 0.3, 0.0);
  vec3 br = vec3(0.68 * (1.0 - 0.09 * beat), 0.46 * (1.0 + 0.07 * beat), 0.68 * (1.0 - 0.09 * beat));
  float bell = max(sdEllipsoid(q - bc, br), -sdEllipsoid(q - bc + vec3(0.0, 0.17, 0.0), br * vec3(0.84, 0.72, 0.84)));
  float rimAngle = length(q.xz) > 1e-5 ? atan(q.z, q.x) : 0.0;
  bell += 0.018 * sin(rimAngle * 16.0) * (1.0 - smoothstep(-0.12, 0.15, q.y - bc.y)); // scalloped rim
  float id;
  vec3 c = aroundY(q, 4.0, id);
  float h = clamp(0.2 - c.y, 0.0, 1.0);                 // 0 at the root, 1 at the tip
  float y = 0.2 - h;
  vec2 sway = vec2(sin(y * 3.1 + uTime * 1.2 + id * 1.9), cos(y * 2.4 + uTime * 0.9 + id * 2.3)) * 0.07 * h;
  float frill = 0.01 * sin(y * 18.0 - uTime * 2.0 + id) * h;
  float arms = length(c - vec3(0.1 + 0.05 * h + sway.x, y, sway.y)) - (mix(0.1, 0.045, h) + frill);
  float d = smin(bell, arms, 0.12);
  c = aroundY(q, 8.0, id);
  h = clamp((0.12 - c.y) / 1.12, 0.0, 1.0);
  y = 0.12 - 1.12 * h;
  sway = vec2(sin(y * 2.6 + uTime * 1.4 + id * 1.3), cos(y * 2.1 + uTime * 1.05 + id * 2.1)) * 0.1 * h;
  float tentacles = length(c - vec3(br.x * 0.82 - 0.12 * h + sway.x, y, sway.y)) - mix(0.05, 0.024, h);
  d = smin(d, tentacles, 0.06);
  return d * 0.7; // swaying bends space a little: step shorter
}

// every form lives in a unit space (about radius 1) around the core
float sdForm(float f, vec3 q){
  if (f < 0.5) return length(q) - 1.0;                                   // drop
  if (f < 1.5) {                                                          // ring
    vec2 t = vec2(length(q.xy) - 0.72, q.z);
    return length(t) - 0.28;
  }
  if (f < 2.5) {                                                          // knot: a twisted ribbon torus
    float a = atan(q.y, q.x);
    vec2 t = vec2(length(q.xy) - 0.7, q.z);
    float c = cos(a * 1.5), s = sin(a * 1.5);
    t = mat2(c, -s, s, c) * t;
    return (length(t * vec2(1.0, 2.6)) - 0.33) * 0.38;                  // inexact, so step shorter
  }
  if (f < 3.5) {                                                          // cube, softened
    vec3 b = abs(q) - vec3(0.6);
    return length(max(b, 0.0)) + min(max(b.x, max(b.y, b.z)), 0.0) - 0.17;
  }
  if (f < 4.5) {                                                          // gyroid: a sphere carved by a minimal surface
    float g = abs(dot(sin(q * 4.0), cos(q.zxy * 4.0))) / 4.0 - 0.06;
    return max(length(q) - 1.0, g * 0.75);
  }
  return sdJelly(q);
}

float map(vec3 p){
  float S = uCore.w;
  vec3 u = (uRot * (p - uCore.xyz)) / max(S, 1e-3);
  // a slow warp of the body (strong for the drop, a breath for the solids),
  // then a finer shiver on top
  u += uWarp * 0.11 * sin(u.yzx * 1.9 + uTime * vec3(0.37, 0.29, 0.43));
  float w = sin(u.x * 3.1 + uTime * 0.9) * sin(u.y * 2.7 + uTime * 1.13) * sin(u.z * 3.3 + uTime * 0.71);
  float d = sdForm(uFormA, u);
  if (uFormMix > 0.001) d = mix(d, sdForm(uFormB, u), uFormMix);         // a morph, not a cut
  // the shiver is as deep as a tentacle is thick: the jellyfish barely takes it
  float jelly = (uFormA > 4.5 ? 1.0 - uFormMix : 0.0) + (uFormB > 4.5 ? uFormMix : 0.0);
  d = d * S + w * 0.045 * uWobble * S * (0.25 + 0.75 * uWarp) * (1.0 - 0.9 * jelly);
  for (int i = 0; i < MAX_BLOBS; i++) {
    vec4 b = uBlobs[i];
    if (b.w < 0.002) continue;
    d = smin(d, length(p - b.xyz) - b.w, max(uBlobK[i], 0.0005));
  }
  return d;
}

vec3 normalAt(vec3 p){
  const vec2 k = vec2(1.0, -1.0);
  const float h = 0.0015;
  return normalize(k.xyy * map(p + k.xyy * h) + k.yyx * map(p + k.yyx * h) +
                   k.yxy * map(p + k.yxy * h) + k.xxx * map(p + k.xxx * h));
}

// a photographer's studio, as seen in reflections
vec3 env(vec3 d){
  vec3 c = vec3(0.004);
  c += vec3(1.0) * 2.4 * smoothstep(0.78, 0.97, d.y);                                     // overhead softbox
  c += vec3(0.92, 0.95, 1.0) * 3.0 * smoothstep(0.06, 0.0, abs(d.x + 0.62)) * smoothstep(-0.5, 0.2, d.y) * step(0.0, d.z + 0.4); // left strip
  c += vec3(1.0) * 1.8 * smoothstep(0.05, 0.0, abs(d.x - 0.7)) * smoothstep(-0.2, 0.5, d.y);                                   // right strip
  c += vec3(1.0) * 1.2 * smoothstep(0.93, 0.99, dot(d, normalize(vec3(0.35, 0.25, 1.0))));                                     // key card
  c += vec3(0.6) * smoothstep(0.03, 0.0, abs(d.y + 0.08)) * smoothstep(0.2, 1.0, d.z);                                         // horizon line
  c += vec3(0.02, 0.022, 0.026) * (d.y * 0.5 + 0.5);
  return c;
}

/*
 * What the surface shows of itself (reflections, rims, films), and how it
 * bends the world behind: an offset to look the backdrop up at, a spread
 * between colour channels (glass splits light), and how much of the backdrop
 * comes through. The backdrop itself is looked up later, at full resolution,
 * so type and camera stay sharp through the glass however coarse this pass.
 */
struct Shade { vec3 own; vec2 off; float spread; float w; };

Shade shade(float m, vec3 p, vec3 n, vec3 rd){
  Shade s;
  s.own = vec3(0.0);
  s.off = vec2(0.0);
  s.spread = 0.0;
  s.w = 0.0;
  vec3 v = -rd;
  float ndv = clamp(dot(n, v), 0.0, 1.0);
  vec3 r = reflect(rd, n);
  vec3 refl = env(r);
  float F = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
  if (m < 0.5) {                        // glass
    // strong enough to turn the world upside down, as a real glass ball does
    float thick = 0.62;
    vec2 oR = (refract(rd, n, 1.0 / 1.45).xy - rd.xy) * thick;
    vec2 oG = (refract(rd, n, 1.0 / 1.465).xy - rd.xy) * thick;
    vec2 oB = (refract(rd, n, 1.0 / 1.485).xy - rd.xy) * thick;
    s.off = oG;
    s.spread = (length(oB) - length(oR)) * 0.5 / max(length(oG), 1e-4);
    s.w = (1.0 - F) * mix(0.7, 1.45, ndv); // a lens: brighter through the middle
    vec3 edge = vec3(0.6, 0.66, 0.8) * pow(1.0 - ndv, 2.5) * 0.12;
    s.own = (1.0 - F) * edge + F * refl + refl * 0.05;
  } else if (m < 1.5) {                        // chrome
    float Fc = mix(0.82, 1.0, pow(1.0 - ndv, 5.0));
    s.own = (refl * 1.15 + 0.015) * Fc * vec3(0.97, 0.98, 1.0);
    s.off = r.xy * 0.22;
    s.w = 2.6 * Fc * 0.98;
  } else if (m < 2.5) {                        // oil: thin-film interference on black
    // a slick on black water: colour lives only where the light glances off
    float film = ndv * 1.3 + p.y * 0.25 + dot(n, vec3(0.3, 0.5, 0.2)) * 0.4 + uTime * 0.015;
    vec3 iri = 0.5 + 0.5 * cos(6.2831 * (film + vec3(0.0, 0.33, 0.67)));
    iri = mix(vec3(dot(iri, vec3(0.333))), iri, 0.62);
    float glance = pow(1.0 - ndv, 1.6);
    s.own = refl * mix(vec3(0.85), iri * 1.3, glance) * (0.08 + 0.92 * F) + iri * glance * 0.035;
  } else {                              // ink: black lacquer
    s.own = refl * F;
    s.off = n.xy * 0.05;
    s.w = 0.06;
  }
  return s;
}

void main(){
  vec2 uv = vUv;
  vec2 sp = uv * 2.0 - 1.0;
  sp.x *= uAspect;
  vec3 ro = vec3(0.0, 0.0, uCamZ);
  vec3 rd = normalize(vec3(sp * uTanHalf, -1.0));
  // this buffer holds only the matter; the backdrop is drawn at full
  // resolution underneath, so the type stays sharp
  gBend = vec4(0.0);
  if (uPresence < 0.002) { gl_FragColor = vec4(0.0); return; }

  // only rays that can meet the matter are marched: most of the screen is void
  vec3 oc = ro - uBound.xyz;
  float b = dot(oc, rd);
  float h = b * b - (dot(oc, oc) - uBound.w * uBound.w);
  if (h < 0.0) { gl_FragColor = vec4(0.0); return; }
  h = sqrt(h);
  float t = max(-b - h, 0.05), tEnd = -b + h;
  float minA = 1e9, tAtMin = t;
  bool hit = false;
  for (int i = 0; i < 64; i++) {
    vec3 p = ro + rd * t;
    float d = map(p);
    float a = d / t;
    if (a < minA) { minA = a; tAtMin = t; }
    if (d < 0.0006 * t) { hit = true; break; }
    t += d * 0.95;
    if (t > tEnd) break;
  }
  float px = 2.0 * uTanHalf / uRes.y;
  float coverage = hit ? 1.0 : 1.0 - smoothstep(0.0, px * 1.6, minA);
  if (coverage <= 0.0) { gl_FragColor = vec4(0.0); return; }
  vec3 p = ro + rd * (hit ? t : tAtMin);
  vec3 n = normalAt(p);
  // shade twice only while one matter is turning into another
  Shade s = shade(uMatA, p, n, rd);
  if (uMatMix > 0.001) {
    Shade o = shade(uMatB, p, n, rd);
    float wa = s.w * (1.0 - uMatMix), wb = o.w * uMatMix;
    float ws = max(wa + wb, 1e-5);
    s.off = (s.off * wa + o.off * wb) / ws;
    s.spread = (s.spread * wa + o.spread * wb) / ws;
    s.w = wa + wb;
    s.own = mix(s.own, o.own, uMatMix);
  }
  float a = coverage * uPresence;
  gl_FragColor = vec4(s.own * a, a); // premultiplied
  gBend = vec4(s.off * a, s.spread * a, s.w * a);
}`;

/** full-resolution pass: the backdrop, then the matter's buffer laid over it */
const DISPLAY = /* glsl */ `
uniform sampler2D uTex, uBend;
uniform vec2 uRes;
uniform float uAspect, uPresence, uWord;
uniform sampler2D uTextA, uTextB;
uniform float uTextMix;
uniform sampler2D uVideo;
uniform float uVideoOn;
uniform vec4 uReach;
varying vec2 vUv;
// screen → camera with the very mapping the hands use, so the ghost of the
// visitor sits exactly under the drawn hand
vec2 videoUv(vec2 uv){
  vec2 s = vec2(uv.x, 1.0 - uv.y);
  vec2 c = vec2((s.x - 0.5) * uReach.y + uReach.x, (s.y - 0.5) * uReach.w + uReach.z);
  return vec2(1.0 - c.x, 1.0 - c.y); // mirrored; texture rows run bottom-up
}
vec3 backdrop(vec2 uv){
  vec2 r = (uv - 0.5) * vec2(uAspect, 1.0);
  vec3 c = vec3(0.006, 0.0065, 0.008) + vec3(0.016, 0.017, 0.02) * smoothstep(1.1, 0.0, length(r));
  if (uVideoOn > 0.002) {
    vec2 v = videoUv(uv);
    float l = dot(texture2D(uVideo, v).rgb, vec3(0.299, 0.587, 0.114));
    float edge = smoothstep(0.0, 0.06, v.x) * smoothstep(1.0, 0.94, v.x) * smoothstep(0.0, 0.06, v.y) * smoothstep(1.0, 0.94, v.y);
    c += vec3(l * l * 0.065) * uVideoOn * edge;
  }
  float t = mix(texture2D(uTextA, uv).r, texture2D(uTextB, uv).r, uTextMix);
  return c + vec3(t) * 0.22 * smoothstep(0.0, 0.6, uPresence) * uWord;
}
// the matter is marched at a fraction of the screen's resolution; a
// Catmull-Rom filter (nine bilinear taps) scales it up with crisp edges
// where plain bilinear filtering would blur them
vec4 upscale(vec2 uv){
  vec2 p = uv * uRes;
  vec2 t1 = floor(p - 0.5) + 0.5;
  vec2 f = p - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (t1 - 1.0) / uRes;
  vec2 t3 = (t1 + 2.0) / uRes;
  vec2 t12 = (t1 + w2 / w12) / uRes;
  vec4 r = texture2D(uTex, vec2(t0.x, t0.y)) * w0.x * w0.y
         + texture2D(uTex, vec2(t12.x, t0.y)) * w12.x * w0.y
         + texture2D(uTex, vec2(t3.x, t0.y)) * w3.x * w0.y
         + texture2D(uTex, vec2(t0.x, t12.y)) * w0.x * w12.y
         + texture2D(uTex, vec2(t12.x, t12.y)) * w12.x * w12.y
         + texture2D(uTex, vec2(t3.x, t12.y)) * w3.x * w12.y
         + texture2D(uTex, vec2(t0.x, t3.y)) * w0.x * w3.y
         + texture2D(uTex, vec2(t12.x, t3.y)) * w12.x * w3.y
         + texture2D(uTex, vec2(t3.x, t3.y)) * w3.x * w3.y;
  // the filter overshoots a little at hard edges: no negative light, and
  // never more than fully covered
  r = max(r, vec4(0.0));
  r.a = min(r.a, 1.0);
  return r;
}
void main(){
  vec4 m = upscale(vUv);
  vec3 c = backdrop(vUv) * (1.0 - m.a) + m.rgb;
  // the world seen through the matter, looked up here at full resolution
  vec4 bend = texture2D(uBend, vUv);
  if (bend.w > 0.0005) {
    float a = max(texture2D(uTex, vUv).a, 0.002); // filtered like bend
    vec2 o = bend.xy / a;
    float sp = bend.z / a;
    c += vec3(backdrop(vUv + o * (1.0 - sp)).r, backdrop(vUv + o).g, backdrop(vUv + o * (1.0 + sp)).b) * bend.w;
  }
  gl_FragColor = vec4(c, 1.0);
  // straight to the screen (phones), three applies the tone curve and sRGB
  // here; into the post chain's buffer, both are skipped and done later
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

interface Drop {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  r: number;
  k: number;
  /** pinch that holds it, or null once released */
  holder: number | null;
  target: THREE.Vector3;
  snapped: boolean;
  dying: number;
}

export class Liquid {
  /** what the main scene draws: the liquid's own buffer, upscaled */
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  // the liquid is ray-marched into its own, smaller buffer; its resolution is
  // the first thing to give way when frames get slow, before hand tracking does
  private rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, count: 2 });
  private rtScene = new THREE.Scene();
  private rtCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private full = new THREE.Vector2(1, 1);
  private scaleValue = 0.7;
  private u: Record<string, THREE.IUniform>;
  private textA: THREE.CanvasTexture;
  private textB: THREE.CanvasTexture;
  private canvases: [HTMLCanvasElement, HTMLCanvasElement];
  private videoTex: THREE.VideoTexture | null = null;

  /** where the mass rests, and how big; acts move it */
  home = new THREE.Vector3(0, 0.02, 0);
  homeR = 0.6;
  private core = new THREE.Vector3(0, 0.02, 0);
  private coreVel = new THREE.Vector3();
  private coreR = 0;
  private drops = new Map<number, Drop>();
  private loose: Drop[] = [];
  private reach = new Map<number, { pos: THREE.Vector3; r: number }>();
  private wobble = 1;
  private presence = 0;
  presenceTarget = 1;
  /** the giant word behind the matter: 1 shown, 0 gone (eased) */
  wordTarget = 1;
  private word = 1;
  private matTarget = 0;
  private matFrom = 0;
  private matT = 1;
  private textT = 1;
  /** sparks, wired to the dust system */
  onSnap: ((at: THREE.Vector3) => void) | null = null;

  constructor() {
    this.canvases = [document.createElement('canvas'), document.createElement('canvas')];
    this.textA = new THREE.CanvasTexture(this.canvases[0]);
    this.textB = new THREE.CanvasTexture(this.canvases[1]);
    for (const t of [this.textA, this.textB]) {
      t.minFilter = THREE.LinearFilter;
      t.generateMipmaps = false;
    }
    const blobs = Array.from({ length: MAX_BLOBS }, () => new THREE.Vector4());
    this.u = {
      uRes: { value: new THREE.Vector2(1, 1) },
      uAspect: { value: 1 },
      uTime: { value: 0 },
      uTanHalf: { value: TAN_HALF },
      uCamZ: { value: CAM_Z },
      uWobble: { value: 1 },
      uPresence: { value: 0 },
      uWord: { value: 1 },
      uCore: { value: new THREE.Vector4(0, 0, 0, 0) },
      uBound: { value: new THREE.Vector4(0, 0, 0, 1) },
      uRot: { value: new THREE.Matrix3() },
      uFormA: { value: 0 },
      uFormB: { value: 0 },
      uFormMix: { value: 0 },
      uWarp: { value: 1 },
      uBlobs: { value: blobs },
      uBlobK: { value: new Array(MAX_BLOBS).fill(0.3) },
      uTextA: { value: this.textA },
      uTextB: { value: this.textB },
      uTextMix: { value: 0 },
      uVideo: { value: null },
      uVideoOn: { value: 0 },
      uReach: { value: new THREE.Vector4(REACH.cx, REACH.sx, REACH.cy, REACH.sy) },
      uMatA: { value: 0 },
      uMatB: { value: 0 },
      uMatMix: { value: 0 },
    };
    this.mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: this.u,
      depthTest: false,
      depthWrite: false,
    });
    const march = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    march.frustumCulled = false;
    this.rtScene.add(march);

    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: { ...this.u, uTex: { value: this.rt.textures[0] }, uBend: { value: this.rt.textures[1] } },
        vertexShader: VERT,
        fragmentShader: DISPLAY,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -100;
  }

  /** fraction of the device resolution the liquid is ray-marched at */
  get scale(): number {
    return this.scaleValue;
  }
  set scale(v: number) {
    this.scaleValue = v;
    this.sizeTarget();
  }

  private sizeTarget(): void {
    const w = Math.max(64, Math.round(this.full.x * this.scaleValue));
    const h = Math.max(64, Math.round(this.full.y * this.scaleValue));
    this.rt.setSize(w, h);
    this.u.uRes.value.set(w, h);
  }

  /** march the liquid into its buffer; call before the main scene renders */
  render(renderer: THREE.WebGLRenderer): void {
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    renderer.render(this.rtScene, this.rtCam);
    renderer.setRenderTarget(prev);
  }

  /* ------------------------------------------------------------ backdrop */

  private drawWord(canvas: HTMLCanvasElement, word: string): void {
    const w = canvas.width, h = canvas.height;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    if (!word) return;
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    // as wide as the screen allows, in the widest cut of the face
    let size = h * 0.42;
    const font = (s: number) => `800 ${s}px "Mona Sans Variable", "Helvetica Neue", sans-serif`;
    g.font = font(size);
    (g as CanvasRenderingContext2D & { fontStretch?: string }).fontStretch = 'ultra-expanded';
    const width = g.measureText(word).width;
    size *= Math.min(1, (w * 0.92) / width);
    g.font = font(size);
    // on a portrait phone the matter rests in the upper half, clear of the
    // text below it, and its word sits behind it there
    g.fillText(word, w / 2, h * (w / h < 0.8 ? PORTRAIT_REST : 0.5) + size * 0.36);
  }

  private wordIndex = -1;

  /** draw the word again (once the type face has loaded) */
  redrawWord(): void {
    const word = this.wordIndex >= 0 ? FORMS[this.wordIndex].word : '';
    this.drawWord(this.canvases[0], word);
    this.drawWord(this.canvases[1], word);
    this.textA.needsUpdate = this.textB.needsUpdate = true;
  }
  setResolution(w: number, h: number): void {
    this.full.set(w, h);
    this.sizeTarget();
    this.u.uAspect.value = w / h;
    // the type follows the screen, not the render quality: redrawing and
    // re-uploading it whenever the quality steps would hitch a frame. It
    // never needs more than ~1600px across.
    const d = Math.min(devicePixelRatio, 2);
    const k = Math.min(1, 1600 / (innerWidth * d));
    const tw = Math.round(innerWidth * d * k), th = Math.round(innerHeight * d * k);
    if (this.canvases[0].width === tw && this.canvases[0].height === th) return;
    for (const c of this.canvases) {
      c.width = tw;
      c.height = th;
    }
    const word = this.wordIndex >= 0 ? FORMS[this.wordIndex].word : '';
    this.drawWord(this.canvases[0], word);
    this.drawWord(this.canvases[1], word);
    // three keeps a texture's first size for good: a canvas of a new size
    // needs fresh storage, or the upload fails and the old word stays
    this.textA.dispose();
    this.textB.dispose();
    this.textA.needsUpdate = this.textB.needsUpdate = true;
  }

  /** change what the matter is made of */
  setMaterial(i: number): void {
    if (i === this.matTarget && this.matT >= 1) return;
    this.matFrom = this.matTarget;
    this.u.uMatA.value = this.matFrom;
    this.matTarget = i;
    this.u.uMatB.value = i;
    this.matT = 0;
    this.wobble = Math.max(this.wobble, 2.2);
  }

  /** change the shape it holds (and the word behind it): a morph */
  setForm(i: number): void {
    if (i === this.formTarget && this.formT >= 1 && this.wordIndex === i) return;
    this.u.uFormA.value = this.formT < 1 ? this.u.uFormB.value : this.formTarget;
    this.formTarget = i;
    this.u.uFormB.value = i;
    this.formT = 0;
    if (i !== 0) this.settle(); // drops belong to the drop
    const prev = this.wordIndex;
    this.wordIndex = i;
    this.drawWord(this.canvases[0], prev >= 0 ? FORMS[prev].word : '');
    this.drawWord(this.canvases[1], FORMS[i].word);
    this.textA.needsUpdate = this.textB.needsUpdate = true;
    this.textT = 0;
    this.wobble = Math.max(this.wobble, 3.2);
  }

  /* ----------------------------------------------------- the transform */

  /** orientation of the form (applied in the shader as its inverse) */
  readonly rotation = new THREE.Quaternion();
  /** zoom, as a multiple of the resting size */
  zoom = 1;
  private zoomNow = 1;
  private formTarget = 0;
  private formT = 1;
  private warp = 1;
  private m4 = new THREE.Matrix4();
  private qInv = new THREE.Quaternion();
  /** reused every frame, so the physics allocates nothing */
  private scratch = new THREE.Vector3();

  attachVideo(video: HTMLVideoElement): void {
    this.videoTex?.dispose();
    this.videoTex = new THREE.VideoTexture(video);
    this.videoTex.colorSpace = THREE.SRGBColorSpace;
    this.u.uVideo.value = this.videoTex;
    this.videoTarget = 1;
  }
  private videoTarget = 0;
  detachVideo(): void {
    this.videoTarget = 0;
  }

  /* ---------------------------------------------------------- interaction */

  get radius(): number {
    return this.coreR;
  }
  get center(): THREE.Vector3 {
    return this.core;
  }

  /** a fingertip near the surface draws it out */
  setReach(id: number, pos: THREE.Vector3 | null): void {
    if (!pos) {
      const r = this.reach.get(id);
      if (r) r.pos.set(1e3, 1e3, 1e3);
      this.reach.delete(id);
      return;
    }
    const r = this.reach.get(id) ?? { pos: pos.clone(), r: 0 };
    r.pos.copy(pos);
    this.reach.set(id, r);
  }

  /** a pinch pulls a drop out of the nearest point of the surface */
  grab(id: number, at: THREE.Vector3): void {
    if (this.drops.has(id) || this.presence < 0.5) return;
    const dir = at.clone().sub(this.core);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    dir.normalize();
    const start = this.core.clone().addScaledVector(dir, this.coreR * 0.75);
    this.drops.set(id, {
      pos: start, vel: new THREE.Vector3(), r: 0.05, k: 0.55, holder: id,
      target: at.clone(), snapped: false, dying: 0,
    });
    this.wobble = Math.max(this.wobble, 1.8);
  }

  move(id: number, to: THREE.Vector3): void {
    const d = this.drops.get(id);
    if (d) d.target.copy(to);
  }

  release(id: number, vel?: THREE.Vector3): void {
    const d = this.drops.get(id);
    if (!d) return;
    this.drops.delete(id);
    d.holder = null;
    if (vel) d.vel.copy(vel).clampLength(0, 4);
    this.loose.push(d);
  }

  /** let everything settle back into one body */
  settle(): void {
    for (const id of [...this.drops.keys()]) this.release(id);
    for (const d of this.loose) d.vel.multiplyScalar(0.2);
    this.coreVel.set(0, 0, 0);
    this.wobble = Math.max(this.wobble, 2.4);
  }

  /** a jolt, e.g. when a sweep passes through */
  shake(amount: number): void {
    this.wobble = Math.max(this.wobble, amount);
  }

  get busy(): boolean {
    return this.matT < 1 || this.formT < 1;
  }

  get form(): number {
    return this.formTarget;
  }

  /** anything pulled out or still finding its way home? */
  get disturbed(): boolean {
    return this.drops.size > 0 || this.loose.length > 0;
  }

  get material(): number {
    return this.matTarget;
  }

  /* --------------------------------------------------------------- frame */

  update(dt: number, t: number): void {
    const u = this.u;
    u.uTime.value = t;
    this.presence += (this.presenceTarget - this.presence) * Math.min(1, dt * (this.presenceTarget > this.presence ? 1.4 : 2.5));
    u.uPresence.value = this.presence;
    this.word += (this.wordTarget - this.word) * Math.min(1, dt * 3);
    u.uWord.value = this.word;

    // material and word crossfades
    if (this.matT < 1) {
      this.matT = Math.min(1, this.matT + dt / 0.9);
      u.uMatMix.value = this.matT * this.matT * (3 - 2 * this.matT);
      if (this.matT >= 1) {
        u.uMatA.value = this.matTarget;
        u.uMatMix.value = 0;
      }
    }
    if (this.textT < 1) {
      this.textT = Math.min(1, this.textT + dt / 1.1);
      u.uTextMix.value = this.textT * this.textT * (3 - 2 * this.textT);
      if (this.textT >= 1) {
        // fold B into A so the next change starts clean
        this.drawWord(this.canvases[0], FORMS[this.wordIndex].word);
        this.textA.needsUpdate = true;
        u.uTextMix.value = 0;
      }
    }
    u.uVideoOn.value += (this.videoTarget - u.uVideoOn.value) * Math.min(1, dt * 1.2);
    // the window follows rotation and resizing, exactly as the hands do
    u.uReach.value.set(REACH.cx, REACH.sx, REACH.cy, REACH.sy);

    // form morph, warp (the drop is liquid, the solids only breathe), transform
    if (this.formT < 1) {
      this.formT = Math.min(1, this.formT + dt / 1.1);
      const e = this.formT * this.formT * (3 - 2 * this.formT);
      u.uFormMix.value = e;
      if (this.formT >= 1) {
        u.uFormA.value = this.formTarget;
        u.uFormMix.value = 0;
      }
    }
    this.warp += ((this.formTarget === 0 ? 1 : 0.18) - this.warp) * Math.min(1, dt * 2);
    u.uWarp.value = this.warp;
    this.zoomNow += (this.zoom - this.zoomNow) * Math.min(1, dt * 9);
    this.qInv.copy(this.rotation).invert();
    (u.uRot.value as THREE.Matrix3).setFromMatrix4(this.m4.makeRotationFromQuaternion(this.qInv));

    this.wobble += (1 - this.wobble) * Math.min(1, dt * 1.4);
    u.uWobble.value = this.wobble;

    // the core: a spring toward home, giving back volume it lent to drops
    let lent = 0;
    for (const d of this.drops.values()) lent += d.r * d.r * d.r;
    for (const d of this.loose) lent += d.r * d.r * d.r;
    const size = this.homeR * this.zoomNow;
    const targetR = Math.cbrt(Math.max(0.05 * size, size ** 3 - lent)) * (0.15 + 0.85 * this.presence);
    this.coreR += (targetR - this.coreR) * Math.min(1, dt * 6);
    this.coreVel.addScaledVector(this.scratch.subVectors(this.home, this.core), dt * 28);
    this.coreVel.multiplyScalar(Math.exp(-dt * 7));
    this.core.addScaledVector(this.coreVel, dt);
    u.uCore.value.set(this.core.x, this.core.y, this.core.z, this.coreR);

    const blobs = u.uBlobs.value as THREE.Vector4[];
    const ks = u.uBlobK.value as number[];
    let n = 0;
    // a sphere around everything, so the shader can skip rays that miss it
    let bound = this.coreR * (this.formTarget === 0 && this.formT >= 1 ? 1.12 + 0.05 * this.wobble : 1.32) + 0.04;
    const put = (p: THREE.Vector3, r: number, k: number) => {
      if (n >= MAX_BLOBS || r < 0.003) return;
      blobs[n].set(p.x, p.y, p.z, r);
      ks[n] = k;
      n++;
      bound = Math.max(bound, p.distanceTo(this.core) + r + k * 0.2 + 0.04);
    };

    // held drops: they chase the pinch; the strand thins with distance and snaps
    for (const d of this.drops.values()) {
      // a stiff, nearly critically damped spring: the drop stays under the
      // fingers (~60 ms behind) instead of trailing them
      const f = this.scratch.subVectors(d.target, d.pos);
      const step = Math.min(dt, 1 / 30);
      d.vel.addScaledVector(f, step * 280);
      d.vel.multiplyScalar(Math.exp(-step * 30));
      d.pos.addScaledVector(d.vel, step);
      d.r += (0.2 * this.homeR / 0.6 - d.r) * Math.min(1, dt * 3);
      const dist = d.pos.distanceTo(this.core) - this.coreR;
      const k = 0.62 * (1 - THREE.MathUtils.smoothstep(dist, 0.25, 1.15));
      if (!d.snapped && k < 0.03) {
        d.snapped = true;
        this.wobble = Math.max(this.wobble, 2.6);
        this.onSnap?.(d.pos.clone().lerp(this.core, 0.4));
      }
      if (d.snapped && k > 0.2) d.snapped = false;
      d.k = Math.max(0.01, k);
      put(d.pos, d.r, d.k);
    }

    // released drops: thrown, then drawn home and swallowed
    this.loose = this.loose.filter((d) => {
      const toCore = this.scratch.subVectors(this.core, d.pos);
      const dist = toCore.length();
      d.vel.addScaledVector(toCore, dt * (dist > 0.01 ? 7 : 0));
      d.vel.multiplyScalar(Math.exp(-dt * 2.4));
      d.pos.addScaledVector(d.vel, dt);
      const surface = dist - this.coreR;
      d.k += (0.5 * (1 - THREE.MathUtils.smoothstep(surface, 0.1, 1.0)) - d.k) * Math.min(1, dt * 6);
      if (surface < d.r * 0.4) d.dying += dt * 2.5;
      d.r *= d.dying > 0 ? Math.exp(-dt * 6) : 1;
      if (d.r < 0.01) return false;
      put(d.pos, d.r, Math.max(0.02, d.k));
      return true;
    });

    // fingertips: the surface leans toward a finger that comes close
    for (const r of this.reach.values()) {
      const dist = r.pos.distanceTo(this.core) - this.coreR;
      const want = (1 - THREE.MathUtils.smoothstep(dist, 0.05, 0.75)) * 0.085 * (this.homeR / 0.6);
      r.r += (want - r.r) * Math.min(1, dt * 14);
      put(r.pos, r.r, 0.38);
    }

    // three slow satellites keep it alive when nobody touches it
    for (let i = 0; i < 3; i++) {
      const a = t * (0.21 + i * 0.07) + i * 2.1;
      const orbit = this.coreR * (1.05 + 0.3 * Math.sin(t * 0.37 + i * 1.7));
      const p = new THREE.Vector3(Math.cos(a) * orbit, Math.sin(a * 1.3 + i) * orbit * 0.55, Math.sin(a) * orbit * 0.6).add(this.core);
      put(p, this.coreR * (0.2 - i * 0.03) * this.presence * Math.max(0, (this.warp - 0.18) / 0.82), 0.32);
    }

    for (let i = n; i < MAX_BLOBS; i++) blobs[i].w = 0;
    u.uBound.value.set(this.core.x, this.core.y, this.core.z, bound);
  }
}

/** screen point (0..1) → world point on the plane at depth z */
/** where the matter rests on a portrait screen, as a fraction from the top */
export const PORTRAIT_REST = 0.39;

export function screenToWorld(x: number, y: number, aspect: number, z: number, out: THREE.Vector3): THREE.Vector3 {
  const half = (CAM_Z - z) * TAN_HALF;
  return out.set((x * 2 - 1) * half * aspect, -(y * 2 - 1) * half, z);
}
