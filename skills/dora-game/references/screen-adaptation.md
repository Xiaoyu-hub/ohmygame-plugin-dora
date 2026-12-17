# Screen adaptation in OhMyGame

This reference summarizes Dora's game-side adaptation guidance from
[screen-adaptation](https://github.com/IppClub/Dora-SSR/blob/ad08460153/Assets/Doc/skills/screen-adaptation/SKILL.md).
Use `omg dora docs` to check APIs against the installed engine before writing code.

## Inspect the coordinate spaces

Read the actual `init.*` source, camera, HUD and input handlers. Preserve an
existing design resolution and orientation. Check whether the project already
uses `View.size`, `View.scale`, `App.bufferSize`, `App.visualSize`, `App.safeArea`,
`onAppChange` or `AlignNode` before adding another adapter.

Check the scene root's `size` and `anchor` as well: they can shift its child
coordinate origin. Drawing around `(0, 0)` does not by itself put the design
at the center of a sized root. Verify the content origin and the matching
touch coordinates before changing camera zoom to compensate for an offset.

`View.size` describes the scaled game view; `App.bufferSize` describes the
framebuffer used by `Director.ui`; `App.visualSize` is logical size. Do not
substitute one for another, especially when `View.scale` differs from one.
Read `View.size` and `App.bufferSize` again on subsequent frames after a resize,
because a size event may arrive before the final dimensions are available.

## Apply one policy

For a fixed design surface, contain it with a uniform scale that fits both
axes. Preserve the gameplay camera's position and world origin. Stretching X
and Y separately distorts graphics and can break input mapping. Cropping needs
an explicit project decision. UI-heavy games can instead reflow within a
responsive content rectangle while keeping sprites and text proportional.

The plugin's Web player already contains the canvas within its stage. If the
engine's `View.size` already represents the intended content viewport, do not
apply a second fit or duplicate its bars. Change game source for game layout;
generated `.ohmygame/build/web/index.html` is replaced on the next build.

Keep HUD layout in the appropriate UI coordinate space and map safe-area
insets into that space. `AlignNode(true)` fills the window, including bars;
use a content-sized child or adjust its layout when the HUD must stay inside
the game rectangle. For a 3D scene, adapt its projection or render target
rather than applying a 2D camera recipe.

Match input coordinates to their target space. Inspect `Touch.location`,
`Touch.viewLocation` and `Touch.worldLocation` through the real API; do not
guess a conversion or apply the display scale twice. Keep the transformation
in one place so rendering and hit testing agree.

## Verify layout and input

In the Web game panel, capture the normal landscape view, a narrow/portrait
view and a wide view. Resize during play and check all edges, HUD text, safe
areas and any bars. When the project uses non-default `View.scale`, verify
that configuration too. For native-window changes, repeat in Dora itself.

Click or tap controls near every edge and confirm the intended action. Check
keyboard down/up, focus after a canvas click or touch, text entry when used,
and key release after focus leaves the game. Compare screenshot dimensions
with the actual preview viewport; do not infer success from file dimensions
or a successful export alone. Report untested devices separately.

Dora's December 2026 keyboard and touch-focus fixes live in its Web runtime.
Update the local official Dora package and rebuild with `omg dora export` to use
them. A version label alone cannot distinguish refreshed release assets.
