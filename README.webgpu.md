# CelestiaControls for WebGPU

[日本語](README.webgpu.ja.md) · [Celestia Controls](README.md)

The cameras in `webgpu.ts` can compute view and projection matrices, transform coordinates, and perform picking on their own.
`CelestiaControls` receives input from `CelestiaControlsCore` in `core.ts`, the same input system used by the three.js version.
It applies the configured limits and updates the camera and its matrices.

These two files are all you need. The WebGPU version has no dependency on three.js or an external matrix library.
Your application manages the GPU device, buffers, and render loop.

## Minimal setup

Install the package with `npm install @moonglow/celestia-controls`.
If TypeScript cannot find WebGPU types such as `GPUBufferUsage`, install `@webgpu/types` as a development dependency and add `"@webgpu/types"` to `compilerOptions.types` in `tsconfig.json`.
This example assumes that you have already created `canvas` and `device`.

```ts
import { CelestiaControls, CelestiaPerspectiveCamera } from '@moonglow/celestia-controls/webgpu';

const camera = new CelestiaPerspectiveCamera(50, 1, 0.01, 100);
camera.position = [0, 2, 8];
camera.up = [0, 1, 0];
const controls = new CelestiaControls(camera, canvas, {
    target: [0, 0, 0],
    screenSpacePanning: false,
    enableDamping: true,
    minDistance: 1,
    maxDistance: 100,
    handedness: 'right',
    reversedZ: false,
});

const cameraBuffer = device.createBuffer({
    size: 64,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
});
const observer = new ResizeObserver(() => {
    if (canvas.clientWidth && canvas.clientHeight) {
        camera.setViewport(canvas.clientWidth, canvas.clientHeight);
    }
});
observer.observe(canvas);

let last = performance.now();
function render(now: number) {
    controls.update((now - last) / 1000);
    last = now;
    device.queue.writeBuffer(cameraBuffer, 0, camera.viewProjectionMatrix);
    // Bind cameraBuffer and draw the scene.
    requestAnimationFrame(render);
}
requestAnimationFrame(render);
```

In WGSL, multiply the world position by the matrix, placing the matrix on the left.

```wgsl
@group(0) @binding(0) var<uniform> viewProjection: mat4x4<f32>;

@vertex fn vertex(@location(0) world: vec3f) -> @builtin(position) vec4f {
    return viewProjection * vec4f(world, 1.);
}
```

When you're done, stop the render loop and call `observer.disconnect()`, `controls.dispose()`, and `cameraBuffer.destroy()`.

## Cameras and controls

Choose a subclass of the abstract `CelestiaCamera` class and pass an instance to `new CelestiaControls(camera, element, options)`.
`controls.camera` refers to that same instance. The second argument accepts an `HTMLElement`, an `SVGElement`, or `null`.
Omit the element to work without the DOM. You can connect input later with `controls.connect(element)`.

The optional third argument, `CelestiaControlsOptions`, accepts the same [input settings and angle limits](README.md#options) as the three.js version.
Pass `target` and `cursor` as `[x, y, z]`. The controls update the camera's `target`, `handedness`, and `reversedZ` only when you specify those options.
You can change properties such as `controls.enableDamping` and `controls.minDistance` after construction.

| Camera property | Default | Description |
| --- | --- | --- |
| `position` | `[0, 0, 5]` | Camera position. The default in a left-handed system is `[0, 0, -5]`. |
| `target` | `[0, 0, 0]` | Point the camera looks at. It must differ from the camera position. |
| `up` | `[0, 1, 0]` | Camera up vector. Its initial direction defines the reference for the polar angle. |
| `zoom` | `1` | Positive magnification factor. |
| `near` / `far` | `0.1` / `1000` | Finite clipping distances. Perspective requires `0 < near < far`. Orthographic requires `0 ≤ near < far`. |
| `handedness` | `'right'` | Use `'right'` for a right-handed system or `'left'` for a left-handed system. |
| `reversedZ` | `false` | Set to `true` to map the near plane to 1 and the far plane to 0. |

`position`, `target`, and `up` are tuples of three numbers. Read these properties again after a gesture to get their latest values.
The camera updates its matrices on construction and when you call `setViewport()`.
After changing properties directly, call `camera.updateMatrices()` or `camera.updateProjectionMatrix()` to refresh all matrices.
Use `controls.update(0)` to apply the control limits as well.

### Perspective projection

With `new CelestiaPerspectiveCamera(fov = 45, aspect = 1, near = 0.1, far = 1000)`, objects appear smaller as they move farther away.
`fov` is the vertical field of view in degrees at a zoom factor of 1. It must be greater than 0 and less than 180. `aspect` is the width divided by the height.
The default `camera.zoomMode`, `'dolly'`, changes the distance to the target. Set it to `'zoom'` to change magnification while keeping the distance fixed.

```ts
const camera = new CelestiaPerspectiveCamera(50, 10, 0.01, 100);
camera.zoomMode = 'zoom';
camera.setViewport(800, 400); // Keep the vertical field of view and update aspect from 10 to 2.
```

### Orthographic projection

With `new CelestiaOrthographicCamera(left, right, top, bottom, near, far)`, objects keep the same apparent size at any distance.
The default bounds are −1 on the left, 1 on the right, 1 at the top, and −1 at the bottom. You can also use asymmetric bounds.
Zooming always changes `camera.zoom` and preserves the center of the visible region.

```ts
import { CelestiaOrthographicCamera } from '@moonglow/celestia-controls/webgpu';

const camera = new CelestiaOrthographicCamera(-2, 2, 1, -1, 0, 100);
function resize(width: number, height: number) {
    // Keep the visible height fixed and fit the width to the viewport.
    const halfWidth = ((camera.top - camera.bottom) / 2) * (width / height);
    camera.left = -halfWidth;
    camera.right = halfWidth;
    camera.setViewport(width, height);
}
```

### Viewport

If you pass an element with positive width and height to the controls constructor, it uses `clientWidth` and `clientHeight` for the initial viewport.
When the element resizes or you connect it later, call `camera.setViewport(width, height)` with dimensions in CSS pixels.
For perspective cameras, this also updates `aspect`. For orthographic cameras, it updates the conversion from pixels to pan distance while preserving all four bounds.
Your application handles resizing the drawing buffer.

## Coordinate systems and depth

In a right-handed system, the camera looks along its local −Z axis. In a left-handed system, it looks along +Z.
In both systems, +X points right and +Y points up when looking at the origin from the default camera position. The camera interprets explicit `position`, `target`, and `up` values in the selected coordinate system.

Model vertices, normals, and winding order stay unchanged. When converting an existing right-handed scene to a left-handed system, align the axes throughout the scene, including the camera. If you use face culling, check which faces count as front-facing.

```ts
const camera = new CelestiaPerspectiveCamera(45, 1, 0.1, 1000);
camera.position = [0, 0, -5];
const controls = new CelestiaControls(camera, canvas, {
    handedness: 'left',
    reversedZ: true,
});
```

You can choose handedness and depth direction independently for both perspective and orthographic projections.
Keep the same `near` and `far` values when enabling reversed Z.

| `reversedZ` | Near NDC Z | Far NDC Z | `depthCompare` | `depthClearValue` |
| --- | --- | --- | --- | --- |
| `false` | `0` | `1` | `'less'` | `1` |
| `true` | `1` | `0` | `'greater'` | `0` |

The table shows typical depth settings for opaque rendering. Your application manages the GPU pipeline and render pass.
Set `depthStencil.depthCompare` and `depthStencilAttachment.depthClearValue` to match the depth convention.
When changing `camera.reversedZ` at runtime, call `controls.update(0)` and switch to the corresponding pipeline and clear value.

## Coordinate transforms and picking

In normalized device coordinates (NDC), positive X points right and positive Y points up. Both axes span −1 to 1 on screen. Depth ranges from 0 to 1 and is nonlinear with distance in perspective projection.
`project()` and `unproject()` follow the selected depth convention. The ray from `getRay()` points from near to far even with reversed Z.

| Method | Behavior |
| --- | --- |
| `setViewport(width, height)` | Takes positive dimensions in CSS pixels. Updates the perspective aspect ratio and the conversion from pixels to pan distance for both camera types. Leaves the drawing buffer size unchanged. |
| `project([x, y, z])` | Converts a world point to NDC after the perspective divide. The result can lie outside the viewport, so check visibility in your application. |
| `unproject([x, y, depth])` | Converts an NDC point back to world coordinates. |
| `getRay(ndcX, ndcY)` | Returns a world-space `origin` and a unit vector `direction`. The ray starts at the camera position for perspective projection and on the near plane for orthographic projection. |

`viewMatrix`, `projectionMatrix`, `viewProjectionMatrix` (P × V), and `inverseViewProjectionMatrix` are column-major `Float32Array` instances with 16 elements each.
The camera reuses these arrays and performs CPU coordinate transforms with double-precision versions of the same matrices.
A point with a homogeneous coordinate of `w = 0` cannot be converted and causes a `RangeError`.

```ts
canvas.addEventListener('click', (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = (2 * (event.clientX - rect.left)) / rect.width - 1;
    const y = 1 - (2 * (event.clientY - rect.top)) / rect.height;
    const { origin, direction } = camera.getRay(x, y);
    // Points on the ray have the form origin + t * direction (t >= 0).
    const depth = camera.project(camera.target)[2];
    const pointOnTargetPlane = camera.unproject([x, y, depth]);
});
```

The center of the viewport is the origin in NDC. If you use a custom projection or a viewport offset, apply the same transform to pointer coordinates and rendering.

## Controls and limits

- Rotate with a left drag or a one-finger drag. Zoom with the mouse wheel, a middle-button drag, or a pinch. Pan with a right drag. With two fingers, you can pan and zoom at the same time.
- `enabled`, `enableRotate`, `enablePan`, and `enableZoom` default to `true`. Adjust sensitivity with `rotateSpeed`, `panSpeed`, and `zoomSpeed`.
- `screenSpacePanning` defaults to `true`, so the camera pans parallel to the screen. Set it to `false` to pan along a plane that passes through the target and is perpendicular to the camera's up vector. Set this option in the third constructor argument or change `controls.screenSpacePanning` later.
- With `zoomToCursor` enabled, zooming keeps the point under the cursor on the panning plane in place. When `screenSpacePanning` is `false` and the viewing direction is nearly parallel to that plane, the controls limit the correction to avoid large shifts in the target.
- `enableRoll` enables roll with Option (Alt) + left drag. Change the mouse modifiers with [`panModifier` and `rollModifier`](README.md#mouse-modifiers). For touch or trackpad rotation, also enable `enableTouchRoll` or `enableTrackpadRoll`, respectively.
- `minDistance` / `maxDistance` limit distance, and `minZoom` / `maxZoom` limit magnification. Both ranges default to 0 through `Infinity`, with safeguards to keep the actual values above zero.
- `minTargetRadius` / `maxTargetRadius` limit how far the target can move from `cursor`.
- `minPolarAngle` / `maxPolarAngle` default to 0 and π, allowing free rotation through the poles. Narrowing this range limits the polar angle while preserving the reference up direction.
- `minAzimuthAngle` / `maxAzimuthAngle` leave yaw unrestricted by default. To limit it, specify a continuous interval within −π to π.
- With the default polar angle range, the camera can still rotate vertically through the poles when yaw is limited. The yaw limits apply to horizontal input. Because `getAzimuthalAngle()` returns the longitude of the camera position, crossing a pole changes the result by π and may put it outside the configured yaw range.
- Read the distance and angles with `getDistance()`, `getPolarAngle()`, and `getAzimuthalAngle()`. All angles except `fov` use radians.
- `rotateLeft(angle)`, `rotateUp(angle)`, `roll(angle)`, `pan(dx, dy)` (in CSS pixels), `dollyIn(scale)`, and `dollyOut(scale)` update the camera immediately. For example, `dollyIn(0.5)` halves the distance in dolly mode or doubles the magnification in zoom mode.
- `enableDamping` and `autoRotate` are off by default. When either is enabled, call `update(deltaSeconds)` every frame. Adjust damping with `dampingFactor` and automatic rotation with `autoRotateSpeed` in revolutions per minute.
- `saveState()` saves the camera position, target, orientation, and zoom. `reset()` stops the current gesture and any residual motion, then restores the saved state. Before the first save, it restores the initial state. Settings and viewport dimensions stay unchanged.

## Events and custom input

Use `addEventListener` and `removeEventListener` to subscribe to and unsubscribe from `start`, `change`, and `end`.
Each built-in gesture emits `start` and `end` once each, even when the number of fingers changes.

Updates can occur inside input events. The return value of `update()` reflects only changes made during that call.
If you render on demand, listen for `change`. When you edit the camera directly, the next call to `controls.update(0)` reports the change.

```ts
import { InputResult } from '@moonglow/celestia-controls/webgpu';

const remove = controls.addInputHandler({
    onPointerDown(e) {
        if (e.button === 0 && e.originalEvent.shiftKey) return InputResult.Capture;
    },
    onPointerMove(e) {
        if (e.captured) console.log(camera.getRay(e.ndcX, e.ndcY));
    },
    onGestureCancel() {
        // Discard any in-progress gesture state.
    },
});
// Call remove() when you no longer need the handler.
```

Return `InputResult.Capture` on the first pointer down to take control of the gesture. `InputResult.Consume` suppresses built-in handling for that event alone.
Returning nothing lets built-in handling proceed. Call `listenToKeyEvents(window)` to enable keyboard input.

See [Input events and custom handlers](README.md#input-events-and-custom-handlers) for cancellation reasons and how the controls handle capture failures.
