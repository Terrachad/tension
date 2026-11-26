// Copies the MediaPipe wasm runtime and fetches the hand landmarker model into public/,
// so the app never depends on a third-party CDN at runtime.
import { cp, mkdir, writeFile, access } from 'node:fs/promises';
const out = new URL('../public/mediapipe/', import.meta.url);
await mkdir(new URL('wasm/', out), { recursive: true });
await cp(new URL('../node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url), new URL('wasm/', out), { recursive: true });
const model = new URL('hand_landmarker.task', out);
try { await access(model); console.log('model present'); }
catch {
  const url = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
  const res = await fetch(url);
  if (!res.ok) throw new Error(`model fetch ${res.status}`);
  await writeFile(model, Buffer.from(await res.arrayBuffer()));
  console.log('model fetched');
}
