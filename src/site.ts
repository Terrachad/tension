import { createHands } from './web/sdk';

/**
 * The sample site: every control a page usually has, wired so each one shows
 * that it answered. Opened on its own it carries Tension Hands itself;
 * inside Tension's frame, Tension steers it through the bridge.
 */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const p = params.get('p');
if (p === 'two') $('where').textContent = 'Page two · sweep back to return';
if (p === 'notes') $('where').textContent = 'Notes · sweep back to return';

let n = 0;
$('count').addEventListener('click', () => {
  n++;
  $('count').textContent = `Pressed ${n} time${n === 1 ? '' : 's'}`;
});

const dialog = $<HTMLDialogElement>('dialog');
$('open-dialog').addEventListener('click', () => dialog.showModal());
$('close-dialog').addEventListener('click', () => dialog.close());

const vol = $<HTMLInputElement>('vol');
vol.addEventListener('input', () => ($('vol-out').textContent = vol.value));
const pick = $<HTMLSelectElement>('pick');
pick.addEventListener('change', () => ($('pick-out').textContent = pick.value));
$('sw').addEventListener('change', (e) => document.body.classList.toggle('is-night', (e.target as HTMLInputElement).checked));

$('note-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>('name').value.trim();
  $('form-out').textContent = name ? `Thank you, ${name}.` : 'Sent, without a name.';
});

// a widget that drags itself with pointer capture, as maps and canvases do
const pad = $('pad'), puck = $('puck');
let dragging = false;
const place = (e: PointerEvent) => {
  const r = pad.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
  puck.style.left = `${x * 100}%`;
  puck.style.top = `${y * 100}%`;
  pad.dataset.x = x.toFixed(2);
  pad.dataset.y = y.toFixed(2);
};
pad.addEventListener('pointerdown', (e) => {
  dragging = true;
  pad.setPointerCapture(e.pointerId);
  place(e);
});
pad.addEventListener('pointermove', (e) => dragging && place(e));
pad.addEventListener('pointerup', () => (dragging = false));
pad.addEventListener('pointercancel', () => (dragging = false));

let toastTimer = 0;
export function toast(text: string): void {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('is-on'), 3200);
}

// on its own, the page carries its own hands; framed by Tension, it is steered
if (window.top === window && !params.has('nohands')) {
  const hands = createHands({ assets: new URL('./', location.href).href });
  (window as unknown as { __hands?: unknown }).__hands = hands;
}
