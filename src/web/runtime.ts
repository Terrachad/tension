import { CameraSource } from '../input/cameraSource';
import { setAssetBase, setHandCount } from '../input/detector';
import { GestureEngine } from '../gesture/engine';
import { configureReach, fitReach, isHandheld } from '../gesture/space';
import { HandPage } from './handPage';
import { PageDriver } from './pageDriver';
import type { Runtime, RuntimeOptions } from './sdk';

/**
 * The heavy half of Tension Hands, loaded on the first "use your hands":
 * camera, hand model (in a worker), gesture engine, and the page driver.
 */
export async function boot(o: RuntimeOptions, onModel: () => void): Promise<Runtime> {
  setAssetBase(o.assets);
  setHandCount(o.hands);
  configureReach(isHandheld());
  fitReach(undefined, innerWidth / innerHeight);
  const onResize = () => fitReach(undefined, innerWidth / innerHeight);
  addEventListener('resize', onResize);

  const engine = new GestureEngine();
  const driver = new PageDriver(document, o.driver);
  const mirror = o.mirrorHover ? mirrorHover(document, o.driver.hoverClass ?? 'hand-hover', o.driver.activeClass ?? 'hand-active') : null;
  const cam = new CameraSource({ frameRate: o.frameRate });
  cam.onStage = (s) => s === 'model' && onModel();
  cam.onSample = (s) => engine.ingest(s);

  const page = new HandPage(engine, driver, {
    map: (cx, cy) => ({ x: cx * innerWidth, y: cy * innerHeight }),
    size: () => ({ w: innerWidth, h: innerHeight }),
    onSweep: (dir) => {
      const back = dir > 0;
      if (typeof o.sweep === 'function') o.sweep(back ? 'back' : 'forward');
      else if (o.sweep === 'history') goHistory(back);
    },
    onHold: typeof o.hold === 'function' ? o.hold : o.hold === 'none' ? () => {} : undefined,
    onActivity: o.onActivity,
  });

  try {
    await cam.start();
  } catch (e) {
    removeEventListener('resize', onResize);
    driver.destroy();
    page.destroy();
    throw e;
  }
  cam.onLost = () => o.onLost?.();

  let raf = 0;
  let last = performance.now();
  let hands = -1;
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    engine.screenAspect = innerWidth / innerHeight;
    engine.tick(now);
    page.update(engine.frame, dt);
    const n = engine.frame.hands.filter((h) => !h.stale).length;
    if (n !== hands) {
      hands = n;
      o.onHands?.(n);
    }
  };
  raf = requestAnimationFrame(frame);

  // a hidden tab needs no tracking: the camera rests until it is back
  const onVisible = () => {
    cam.paused = document.hidden;
    if (document.hidden) page.reset();
  };
  document.addEventListener('visibilitychange', onVisible);

  return {
    page,
    stats: () => cam.stats(),
    stop() {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('resize', onResize);
      cam.stop();
      page.destroy();
      driver.destroy();
      mirror?.remove();
    },
  };
}

/**
 * Script-made pointer events never match :hover or :active, so the page's
 * own hover styles would stay dark under a hand. Each rule that uses them is
 * copied once with the hand's classes in their place.
 */
function mirrorHover(doc: Document, hover: string, active: string): HTMLStyleElement | null {
  const swap = (sel: string) => sel.replace(/:hover\b/g, `.${hover}`).replace(/:active\b/g, `.${active}`);
  const walk = (rules: CSSRuleList): string => {
    let out = '';
    for (const r of Array.from(rules)) {
      if (r instanceof CSSStyleRule) {
        if (/:(hover|active)\b/.test(r.selectorText) && r.style.cssText) out += `${swap(r.selectorText)}{${r.style.cssText}}`;
      } else if (r instanceof CSSMediaRule) {
        const inner = walk(r.cssRules);
        if (inner) out += `@media ${r.conditionText}{${inner}}`;
      } else if (r instanceof CSSSupportsRule) {
        const inner = walk(r.cssRules);
        if (inner) out += `@supports ${r.conditionText}{${inner}}`;
      }
    }
    return out;
  };
  let css = '';
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      css += walk(sheet.cssRules);
    } catch {
      /* a stylesheet from another origin cannot be read */
    }
  }
  if (!css) return null;
  const style = doc.createElement('style');
  style.dataset.tensionHands = 'hover';
  style.textContent = css;
  doc.head.appendChild(style);
  return style;
}

/**
 * Back and forward, but never off the site: with the Navigation API the
 * browser says whether there is a page of ours to go to; without it, only
 * a visit that arrived from this site goes back.
 */
function goHistory(back: boolean): void {
  const nav = (window as unknown as { navigation?: { canGoBack: boolean; canGoForward: boolean; back(): void; forward(): void } }).navigation;
  if (nav) {
    if (back && nav.canGoBack) nav.back();
    else if (!back && nav.canGoForward) nav.forward();
    return;
  }
  if (back) {
    try {
      if (document.referrer && new URL(document.referrer).origin === location.origin) history.back();
    } catch {
      /* no referrer */
    }
  } else history.forward();
}
