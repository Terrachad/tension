import * as THREE from 'three';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  NoiseEffect,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
  BlendFunction,
} from 'postprocessing';
import { bakeStudio } from './studio';
import { Dust } from './dust';
import { HandRig } from './handRig';
import { Liquid, CAM_Z, FOV } from './liquid';
import type { Specimen } from './specimens';

/**
 * The void. A fixed camera looks at the liquid; hands are drawn between the
 * lens and the matter; an imported model, when there is one, takes the
 * liquid's place. Post: bloom, a neutral tone curve, a little grain.
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 40);
  readonly holder = new THREE.Group();
  readonly dust = new Dust();
  readonly hands: HandRig;
  readonly liquid = new Liquid();
  private composer: EffectComposer;

  /** an imported model, shown instead of the liquid */
  current: Specimen | null = null;
  private modelFade = 0;
  private modelTarget = 0;

  // adaptive resolution
  private readonly handheld = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900;
  // phones start sharp; with the camera on, tracking load sets the level
  private dprMax = Math.min(window.devicePixelRatio || 1, this.handheld ? 1.6 : 1.5);
  dpr = this.dprMax;
  private ftAvg = 16;
  private ftFrames = 0;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      stencil: false,
      depth: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // only applied when drawing straight to the screen (the lite path); the
    // post chain renders into buffers, where three leaves colours linear
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.setClearColor('#000000', 1);
    container.appendChild(this.renderer.domElement);

    this.camera.position.set(0, 0, CAM_Z);
    this.camera.lookAt(0, 0, 0);

    // reflections for imported models: the same cold studio the liquid sees
    this.scene.environment = bakeStudio(this.renderer);
    this.scene.environmentIntensity = 1;
    const key = new THREE.DirectionalLight('#ffffff', 1.4);
    key.position.set(1.5, 3, 2.5);
    this.scene.add(key);

    this.scene.add(this.liquid.mesh);
    this.scene.add(this.holder);
    this.scene.add(this.dust.points);
    this.hands = new HandRig(this.camera, this.dust, CAM_Z - 0.35);
    this.scene.add(this.hands.group);

    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: Math.min(this.handheld ? 2 : 4, this.renderer.capabilities.maxSamples),
    });
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    const bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 0.9, luminanceSmoothing: 0.15, intensity: 0.7, radius: 0.68 });
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.NEUTRAL });
    const vignette = new VignetteEffect({ offset: 0.35, darkness: 0.55 });
    const grain = new NoiseEffect({ premultiply: true, blendFunction: BlendFunction.SCREEN });
    grain.blendMode.opacity.value = 0.1;
    this.composer.addPass(new EffectPass(this.camera, bloom, tone));
    this.composer.addPass(new EffectPass(this.camera, vignette, grain));

    // phones draw without the post chain, which frees room for a sharper liquid
    this.liquid.scale = this.handheld ? 0.62 : 0.7;
    this.liquid.onSnap = (at) => this.dust.emit(at, 26, { spread: 0.7, life: 0.9, size: 0.9, color: WHITE });

    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize(): void {
    const w = innerWidth, h = innerHeight;
    this.renderer.setPixelRatio(this.dpr);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.hands.setResolution(w * this.dpr, h * this.dpr);
    this.dust.setPixelRatio(this.dpr);
    this.liquid.setResolution(Math.round(w * this.dpr), Math.round(h * this.dpr));
  }

  /** put an imported model on stage (or null to give it back to the liquid) */
  showModel(s: Specimen | null): void {
    if (s) {
      if (this.current) {
        this.holder.remove(this.current.root);
        this.current.dispose();
      }
      this.current = s;
      this.holder.add(s.root);
      s.dissolve.uDissolve.value = 1;
      this.modelTarget = 1;
      this.modelFade = 0;
      this.liquid.presenceTarget = 0;
    } else {
      this.modelTarget = 0;
    }
  }

  get showingModel(): boolean {
    return this.modelTarget === 1;
  }

  /**
   * Hold the frame rate, because hand tracking shares this GPU. The liquid's
   * own resolution gives way first (it is soft and forgiving), the page's
   * resolution only after that.
   */
  private liquidMax = this.handheld ? 0.62 : 0.85;
  private adapt(frameMs: number): void {
    if (document.hidden) return; // a background tab is throttled, not slow
    this.ftAvg += (Math.min(frameMs, 100) - this.ftAvg) * 0.08;
    if (++this.ftFrames < 45) return;
    this.ftFrames = 0;
    const l = this.liquid;
    if (this.ftAvg > 24) {
      if (l.scale > 0.46) l.scale = Math.max(0.45, l.scale - 0.06);
      else if (this.dpr > 0.6) {
        this.dpr = Math.max(0.6, this.dpr - 0.15);
        this.resize();
      }
    } else if (this.ftAvg < 14) {
      if (this.dpr < this.dprMax) {
        this.dpr = Math.min(this.dprMax, this.dpr + 0.1);
        this.resize();
      } else if (l.scale < this.liquidMax) l.scale = Math.min(this.liquidMax, l.scale + 0.05);
    }
  }

  /**
   * Hand tracking shares this GPU, and on a phone it loses: drawn at full
   * quality, the page pushed the hand model from ~46 ms to ~65 ms per frame,
   * halving the tracking rate. So while the camera runs, the model's own
   * timing steers the page's quality: the page learns what the model costs
   * when unhindered, steps down when the model runs well above that, and
   * climbs back up while it stays close.
   *
   * Nearly all the cost is the marched liquid, which grows with
   * (dpr × liquid)²; the full-resolution pass (type, camera, upscale) is a
   * few texture reads a pixel. So the steps mostly lower the liquid and keep
   * the type and hand lines sharp: the march still drops ~6× from the top
   * step to the bottom.
   */
  private static readonly LEVELS = [
    { dpr: 1.6, liquid: 0.62 },
    { dpr: 1.6, liquid: 0.5 },
    { dpr: 1.5, liquid: 0.43 },
    { dpr: 1.4, liquid: 0.37 },
    { dpr: 1.25, liquid: 0.32 },
    // the floor measured on a flagship phone at 20.5 detections a second
    { dpr: 1.0, liquid: 0.4 },
  ];
  private level = 0;
  private levelAt = 0;
  private loadSince = -1;
  /** this device's model time with the page out of its way (learned) */
  private baseline = Infinity;
  /** a level that overloaded the model is not retried for a while */
  private blockedUntil: number[] = Stage.LEVELS.map(() => 0);
  private overloads: number[] = Stage.LEVELS.map(() => 0);

  private setLevel(next: number, now: number): void {
    this.level = next;
    this.levelAt = now;
    const L = Stage.LEVELS[next];
    this.dprMax = Math.min(window.devicePixelRatio || 1, L.dpr);
    this.dpr = this.dprMax;
    this.liquidMax = L.liquid;
    this.liquid.scale = L.liquid;
    this.resize();
  }

  /**
   * Camera on: start at the lightest level, so tracking is fast from the first
   * second and the model's real floor can be learned; the page then sharpens
   * step by step. Camera off: nothing competes for the GPU, full quality.
   */
  trackingStarted(): void {
    if (!this.handheld) return;
    this.loadSince = -1;
    this.baseline = Infinity;
    this.blockedUntil.fill(0);
    this.overloads.fill(0);
    this.setLevel(Stage.LEVELS.length - 1, performance.now());
  }

  trackingStopped(): void {
    if (!this.handheld) return;
    this.loadSince = -1;
    this.setLevel(0, performance.now());
  }

  trackingLoad(modelMs: number, now: number): void {
    if (!this.handheld || modelMs <= 0) return;
    // the first seconds include the model compiling its shaders: ignore them
    if (this.loadSince < 0) this.loadSince = now;
    if (now - this.loadSince < 3000) return;
    // learn the floor: the lowest model time seen, drifting up very slowly in
    // case the phone warms and its floor rises
    if (modelMs < this.baseline) this.baseline = modelMs;
    else this.baseline += (modelMs - this.baseline) * 0.0002;
    if (now - this.levelAt < 2000) return;
    // as sharp as possible while the model stays within ~10% of its floor;
    // a level that pushed it past ~15% waits before another try: a minute,
    // then two, then four (each try costs ~2 s of slower tracking)
    if (modelMs > this.baseline * 1.15 && this.level < Stage.LEVELS.length - 1) {
      this.blockedUntil[this.level] = now + 60000 * 2 ** this.overloads[this.level]++;
      this.setLevel(this.level + 1, now);
    } else if (modelMs < this.baseline * 1.06 && this.level > 0 && now > this.blockedUntil[this.level - 1]) {
      this.setLevel(this.level - 1, now);
    }
  }

  /** diagnostics: 'paused' draws nothing at all, 'plain' skips post-processing */
  mode: 'full' | 'plain' | 'paused' = 'full';
  /**
   * Phones draw without the post chain (bloom, grain, vignette): measured on
   * a flagship, that chain alone cost the hand model ~20 ms per frame, since
   * both share one GPU. ?lite / ?full override.
   */
  lite = new URLSearchParams(location.search).has('full')
    ? false
    : new URLSearchParams(location.search).has('lite') || this.handheld;

  render(dt: number, t: number, frameMs: number): void {
    if (this.mode === 'paused') return;
    // a model burns in or out through its dissolve
    if (this.current) {
      this.modelFade += (this.modelTarget - this.modelFade) * Math.min(1, dt * 2.2);
      this.current.dissolve.uDissolve.value = 1 - this.modelFade;
      this.current.update(dt, t, { reach: null, reachK: 0, spin: 0 });
      if (this.modelTarget === 0 && this.modelFade < 0.02) {
        this.holder.remove(this.current.root);
        this.current.dispose();
        this.current = null;
      }
    }
    this.liquid.update(dt, t);
    this.dust.update(dt, t);
    // the liquid also draws the backdrop, so it always renders (cheaply, when away)
    this.liquid.render(this.renderer);
    if (this.mode === 'plain' || this.lite) this.renderer.render(this.scene, this.camera);
    else this.composer.render(dt);
    this.adapt(frameMs);
  }
}

export const WHITE = new THREE.Color('#f4f6ff');
