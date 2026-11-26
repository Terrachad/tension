import { PageDriver, type ScrollMode } from './pageDriver';

/*!
 * tension-bridge.js: lets Tension steer this page by hand when it is shown
 * inside Tension's frame. Include it on any site you want to play:
 *
 *   <script src="https://YOUR-TENSION-HOST/tension-bridge.js"
 *           data-origins="https://YOUR-TENSION-HOST" defer></script>
 *
 * Optional: data-scroll="native|wheel" (default auto: wheel events for pages
 * that run their own smooth scrolling, native scrolling elsewhere).
 *
 * It does nothing unless the page is framed, and it only obeys the origins
 * listed in data-origins (plus its own origin).
 */
(() => {
  const w = window as unknown as { __tensionBridgeLive?: boolean };
  if (w.__tensionBridgeLive || window.top === window) return;
  w.__tensionBridgeLive = true;

  const me = document.currentScript as HTMLScriptElement | null;
  const allowed = [location.origin].concat(
    (me?.getAttribute('data-origins') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const scroll = (me?.getAttribute('data-scroll') as ScrollMode | null) ?? 'auto';
  let driver: PageDriver | null = null;
  const get = () => (driver ??= new PageDriver(document, { scroll }));

  // a thrown scroll carries on in this page's own frames
  let raf = 0;
  let last = 0;
  const loop = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    driver?.tick(dt);
    raf = driver?.flinging ? requestAnimationFrame(loop) : 0;
  };
  const kick = () => {
    if (raf) return;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  };

  try {
    window.parent.postMessage({ tension: 2, type: 'hello' }, '*');
  } catch {
    /* no parent to greet */
  }

  addEventListener('message', (ev: MessageEvent) => {
    const m = ev.data as { tension?: number; type?: string; x?: number; y?: number; vx?: number; vy?: number; key?: string; why?: string };
    if (!m || m.tension !== 2 || ev.source !== window.parent || allowed.indexOf(ev.origin) === -1) return;
    const d = get();
    const x = m.x ?? 0, y = m.y ?? 0;
    switch (m.type) {
      case 'hover':
        d.hover(x, y);
        break;
      case 'press':
        d.press(x, y);
        break;
      case 'move':
        d.move(x, y);
        break;
      case 'release':
        d.release(x, y, m.vx ?? 0, m.vy ?? 0);
        kick();
        break;
      case 'cancel':
        d.cancel();
        break;
      case 'leave':
        d.leave();
        break;
      case 'key':
        if (m.key) d.key(m.key, m.why === 'hold' ? 'hold' : undefined);
        break;
      case 'back':
        history.back();
        break;
      case 'forward':
        history.forward();
        break;
    }
  });
})();
