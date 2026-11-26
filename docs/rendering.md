# Rendering

The matter is not a mesh. It is a signed-distance field, ray-marched on a full-screen quad, shaded as one of four materials and refracting the world behind it. The code is in `src/stage/liquid.ts`; the renderer, post-processing and quality ladder are in `src/stage/stage.ts`.

## The field

Each form (Drop, Ring, Knot, Cube, Gyroid, Jellyfish) is a distance function. The live scene merges it with smaller bodies using a smooth minimum, so they flow together like liquid:

- **Satellites.** Three small masses drift slowly around the core.
- **Reach.** A blob for each fingertip that comes close, so the surface reaches toward the hand.
- **Drops.** A body for each pinch that pulls one away. It hangs on a spring and borrows its volume from the core. The blend radius of its strand shrinks with distance, so the strand thins and then snaps.

A form morphs into the next by blending the two fields. The Jellyfish is a beating ellipsoid bell with arms and tentacles repeated around its axis, and the tentacles drift on their own.

## The march

- **Bounding sphere.** Only rays that can meet the matter are marched; most of the screen is void.
- **Steps.** Up to 64 per ray. Each step tracks the smallest ratio of distance to depth, so a ray that grazes the surface still gives a soft, pixel-accurate edge instead of a hard stair-step.
- **Normals** come from the field's gradient. They give a Fresnel term and a reflection into a procedural studio environment: a key light card, a horizon line, a faint gradient.

## Materials

| Material | What it does |
| --- | --- |
| Glass | Refracts the world behind it strongly enough to invert it, as a real glass ball does, with a slightly different index for each colour channel, so edges split into colour. |
| Chrome | Mirrors the environment and the giant type. |
| Oil | Black, with a thin-film colour that appears only where light glances off. |
| Ink | Black lacquer: almost no body, a sharp highlight. |

Changing material crossfades the two shadings for a moment, rather than cutting.

## Sharp at any resolution

On a phone the march has to run at a fraction of screen resolution to leave the GPU to the hand model. Rendering the liquid that small and scaling it up would blur everything seen through it, including the giant type, which is most of the picture.

So the march writes two targets at once (multiple render targets, WebGL 2):

1. **What the surface shows of itself:** reflection, rim, film, and coverage.
2. **How it bends the world behind it:** a screen-space offset, a spread between colour channels, and how much of the backdrop comes through.

A second pass at full resolution:
- scales the first target up with a Catmull-Rom filter (nine bilinear taps), which keeps edges crisper than plain bilinear scaling;
- draws the backdrop (the giant word and, with the camera on, the visitor in monochrome), looking it up through the bend offset per colour channel.

The type seen through the glass is therefore sampled at full resolution, even when the liquid itself is rendered at a third of it.

## The backdrop and the camera

The giant word is drawn into a canvas sized from CSS pixels and redrawn when the page resizes or its font finishes loading. Each change of form crossfades two such canvases.

The camera image uses the same camera-to-screen mapping as the hands: one window with the screen's own shape, never stretched along one axis. So the visitor's mirrored image sits exactly under the drawn hand.

## Quality

Without the camera, nothing competes for the GPU, and the page renders at full quality, easing its resolution only if its own frame rate drops.

With the camera on, a phone's rendering and the hand model share one GPU, and every millisecond the page spends rendering adds to the model's time. A quality ladder handles this:

- **Six steps**, from pixel ratio 1.6 with the liquid at 62% resolution down to pixel ratio 1.0 with the liquid at 40%.
- **Starting point.** A phone starts the camera at the lightest step and learns the model's floor: the lowest model time it sees.
- **Climbing.** It steps up while the model stays close to that floor (within 10 to 15%), and steps back down when it doesn't.

## Post-processing

Bloom and film grain come from [postprocessing](https://github.com/pmndrs/postprocessing). Fine dust drifts in front of the matter; it is uploaded to the GPU only while particles are alive.
