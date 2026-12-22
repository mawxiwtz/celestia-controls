import test from 'node:test';
import assert from 'node:assert/strict';
import { surface } from './surface.js';
import { CelestiaControlsCore, InputResult as CoreInputResult } from '../src/core.js';
import {
    CelestiaCamera,
    CelestiaControls,
    CelestiaOrthographicCamera,
    CelestiaPerspectiveCamera,
    InputResult,
    type CelestiaControlsOptions,
    type CelestiaInputHandler,
    type Vec3,
} from '../src/webgpu.js';

function close(actual: number[], expected: number[], epsilon = 1e-4) {
    assert.ok(Math.hypot(...actual.map((x, i) => x - expected[i])) < epsilon, actual + ' vs ' + expected);
}
for (const projection of ['perspective', 'orthographic'] as const) {
    test(projection + ' uses WebGPU depth and column-major WGSL matrices', () => {
        const camera =
            projection === 'perspective'
                ? new CelestiaPerspectiveCamera(90, 1, 1, 11)
                : new CelestiaOrthographicCamera(-2, 2, 1, -1, 1, 11);
        camera.setViewport(800, 400);
        close(camera.project([0, 0, 4]), [0, 0, 0]);
        close(camera.project([0, 0, -6]), [0, 0, 1]);
        close(camera.project([2, 1, 4]), [1, 1, 0]);
        for (let i = 0; i < 16; i++) {
            let product = 0;
            for (let k = 0; k < 4; k++)
                product += camera.projectionMatrix[(i % 4) + 4 * k] * camera.viewMatrix[4 * Math.floor(i / 4) + k];
            close([product], [camera.viewProjectionMatrix[i]]);
        }
        assert.throws(() => camera.setViewport(0, 1), RangeError);
    });
    test(projection + ' ray and unprojection agree after orbit, roll, pan and zoom', () => {
        const camera =
            projection === 'perspective'
                ? new CelestiaPerspectiveCamera()
                : new CelestiaOrthographicCamera(-3, 2, 1, -2);
        camera.position = [3, 4, 6];
        camera.target = [1, 1, -1];
        camera.up = [0, 0, 1];
        camera.near = 0.5;
        const c = new CelestiaControls(camera);
        camera.setViewport(800, 500);
        c.rotateLeft(0.4);
        c.rotateUp(0.2);
        c.roll(-0.6);
        c.pan(12, -17);
        c.dollyIn(0.75);
        const point: Vec3 = [0.5, 1, -1];
        const ndc = camera.project(point);
        close(camera.unproject(ndc), point);
        const { origin, direction } = camera.getRay(ndc[0], ndc[1]);
        const d = Math.hypot(...point.map((x, i) => x - origin[i]));
        close(
            origin.map((x, i) => x + d * direction[i]),
            point,
        );
        if (projection === 'orthographic') close(direction, camera.getRay(0, 0).direction);
        else close(origin, camera.position);
        assert.equal(c.update(), false);
    });
}
for (const handedness of ['right', 'left'] as const) {
    test(`limited yaw remains independent of pitch through both poles (${handedness})`, () => {
        const camera = new CelestiaPerspectiveCamera();
        const c = new CelestiaControls(camera, null, { handedness });
        for (const degrees of [1, 150]) {
            const limit = (degrees * Math.PI) / 180;
            c.minAzimuthAngle = -limit;
            c.maxAzimuthAngle = limit;
            c.reset();
            c.rotateUp(Math.PI);
            close(camera.position, [0, 0, -5 * camera.zSign]);
            close(camera.up, [0, -1, 0]);
            c.rotateLeft(limit + 0.1);
            close(camera.position, [-5 * Math.sin(limit), 0, -5 * camera.zSign * Math.cos(limit)]);
            c.rotateUp(Math.PI);
            close([c.getAzimuthalAngle()], [limit]);
            close(camera.up, [0, 1, 0]);
        }
    });

    test(`fixed yaw keeps pitch continuous through both poles (${handedness})`, () => {
        const camera = new CelestiaPerspectiveCamera();
        const c = new CelestiaControls(camera, null, { handedness });
        const yaw = Math.PI / 3;
        c.minAzimuthAngle = c.maxAzimuthAngle = yaw;
        const x = Math.sin(yaw);
        const z = camera.zSign * Math.cos(yaw);
        for (let i = 1; i <= 40; i++) {
            c.rotateUp(Math.PI / 20);
            c.rotateLeft(0.1);
            const pitch = (i * Math.PI) / 20;
            const s = Math.sin(pitch);
            const t = Math.cos(pitch);
            close(camera.position, [5 * t * x, 5 * s, 5 * t * z]);
            close(camera.up, [-s * x, t, -s * z]);
        }
    });
}

test('fixed distance zoom, angle limits and reset preserve the saved view', () => {
    const camera = new CelestiaPerspectiveCamera();
    camera.zoomMode = 'zoom';
    const c = new CelestiaControls(camera);
    c.minPolarAngle = 0.02;
    c.maxPolarAngle = Math.PI - 0.02;
    c.minZoom = 0.45;
    c.maxZoom = 3;
    c.rotateLeft(0.7);
    c.rotateUp(0.3);
    close([c.getAzimuthalAngle(), c.getPolarAngle()], [-0.7, Math.PI / 2 - 0.3]);
    c.saveState();
    c.dollyIn(0.01);
    c.rotateUp(4);
    close([camera.zoom, c.getDistance(), c.getPolarAngle()], [3, 5, 0.02]);
    c.dollyOut(0.01);
    close([camera.zoom], [0.45]);
    c.reset();
    close([camera.zoom, c.getAzimuthalAngle(), c.getPolarAngle()], [1, -0.7, Math.PI / 2 - 0.3]);
});
test('changing zoom mode rebuilds the camera matrices', () => {
    const camera = new CelestiaPerspectiveCamera();
    camera.position = [0, 0, 10];
    const c = new CelestiaControls(camera);
    const distance = c.getDistance();
    camera.zoomMode = 'zoom';
    const x = camera.projectionMatrix[0];
    c.dollyIn(0.8);
    close([camera.projectionMatrix[0]], [x / 0.8]);
    assert.equal(c.getDistance(), distance);
    assert.notEqual(camera.zoom, 1);
});
for (const handedness of ['right', 'left'] as const) {
    const sign = handedness === 'right' ? 1 : -1;
    for (const projection of ['perspective', 'perspective zoom', 'orthographic'] as const) {
        const makeCamera = () => {
            const camera =
                projection === 'orthographic'
                    ? new CelestiaOrthographicCamera(-10, 10, 5, -5)
                    : new CelestiaPerspectiveCamera(90);
            if (camera instanceof CelestiaPerspectiveCamera && projection === 'perspective zoom')
                camera.zoomMode = 'zoom';
            camera.position = [0, 3, 4 * sign];
            return camera;
        };
        test(`${projection} ${handedness} switches between screen and ground panning`, () => {
            const camera = makeCamera();
            const controls = new CelestiaControls(camera, surface().canvas, { handedness });
            assert.equal(controls.screenSpacePanning, true);
            controls.pan(40, 40);
            close(camera.target, [-1, 0.8, -0.6 * sign]);
            controls.reset();
            controls.screenSpacePanning = false;
            controls.pan(40, 40);
            close(camera.target, [-1, 0, -sign]);
            close(camera.position, [-1, 3, 3 * sign]);
            controls.screenSpacePanning = true;
            controls.pan(0, 40);
            close(camera.target, [-1, 0.8, -1.6 * sign]);
        });

        test(`${projection} ${handedness} cursor zoom keeps the target on the ground`, () => {
            const { canvas, emit } = surface();
            const camera = makeCamera();
            const controls = new CelestiaControls(camera, canvas, {
                handedness,
                screenSpacePanning: false,
                zoomToCursor: true,
            });
            const ray = camera.getRay(0.3, 0.2);
            const point = ray.origin.map((v, i) => v - (ray.direction[i] * ray.origin[1]) / ray.direction[1]) as Vec3;
            emit('wheel', { clientX: 520, clientY: 160, deltaY: -100, deltaMode: 0 });
            close([camera.target[1]], [0]);
            assert.ok(camera.target[0] > 0);
            if (camera.zoomMode === 'zoom') close([controls.getDistance()], [5]);
            close(camera.project(point).slice(0, 2), [0.3, 0.2]);
            assert.equal(controls.update(0), false);
        });
    }
}

test('ground panning follows a custom up axis and cursor zoom stays finite near the horizon', () => {
    const { canvas, emit } = surface();
    const camera = new CelestiaPerspectiveCamera(90);
    camera.up = [0, 0, 1];
    camera.position = [0, -5, 0];
    const controls = new CelestiaControls(camera, canvas, { screenSpacePanning: false, zoomToCursor: true });
    controls.pan(0, 40);
    close(camera.target, [0, 1, 0]);
    emit('wheel', { clientX: 560, clientY: 140, deltaY: -100, deltaMode: 0 });
    close(camera.target, [0, 1, 0]);
    assert.ok(controls.getDistance() < 5);
    assert.ok(camera.viewProjectionMatrix.every(Number.isFinite));
});

test('ground pan preserves height looking straight down and after a bounded orbit', () => {
    const camera = new CelestiaPerspectiveCamera(90);
    camera.position = [0, 5, 0];
    const controls = new CelestiaControls(camera, surface().canvas, { screenSpacePanning: false });
    controls.pan(20, 40);
    close([camera.position[1], camera.target[1], Math.hypot(...camera.target)], [5, 0, Math.hypot(0.5, 1)]);
    controls.reset();
    controls.minPolarAngle = 0.1;
    controls.rotateUp(-Math.PI / 3);
    controls.saveState();
    controls.roll(Math.PI / 4);
    controls.reset();
    controls.pan(0, 40);
    close([camera.position[1], camera.target[1]], [2.5, 0]);
});

test('cursor zoom and roll pivot preserve a point on the target plane', () => {
    class Adapter extends CelestiaControls {
        move() {
            this.applyFrame({
                left: 0,
                up: 0,
                panX: 0,
                panY: 0,
                scale: 0.7,
                roll: 0.4,
                pivot: { from: { x: 0.3, y: -0.4 }, to: { x: -0.2, y: 0.1 } },
            });
        }
    }
    for (const camera of [new CelestiaPerspectiveCamera(), new CelestiaOrthographicCamera(-2, 4, 3, -1)]) {
        const c = new Adapter(camera);
        const point = camera.unproject([0.3, -0.4, camera.project(camera.target)[2]]);
        c.move();
        close(camera.project(point).slice(0, 2), [-0.2, 0.1]);
    }
});
test('idle frames emit no change, damping stops on reset', () => {
    const camera = new CelestiaPerspectiveCamera();
    const c = new CelestiaControls(camera);
    let changes = 0;
    c.addEventListener('change', () => changes++);
    c.enableDamping = true;
    c.rotateLeft(1);
    assert.ok(c.update(1 / 60));
    c.reset();
    assert.equal(c.update(), false);
    assert.equal(changes, 3);
    close(camera.position, [0, 0, 5]);
});
test('world picking retains precision with a distant eye and a small near plane', () => {
    const camera = new CelestiaPerspectiveCamera(45, 1, 0.01);
    camera.position = [5, 20, 150];
    camera.updateMatrices();
    const point: Vec3 = [10, 10, 0];
    close(camera.unproject(camera.project(point)), point, 1e-7);
});
test('viewport changes preserve vertical FOV and update horizontal scale', () => {
    const camera = new CelestiaPerspectiveCamera();
    const c = new CelestiaControls(camera);
    const before = camera.project([1, 1, 0]);
    const matrix = camera.viewProjectionMatrix;
    camera.setViewport(800, 400);
    assert.equal(matrix, camera.viewProjectionMatrix);
    close(camera.project([1, 1, 0]), [before[0] / 2, before[1], before[2]]);
    c.pan(10, 20);
    close(camera.project([0, 0, 0]).slice(0, 2), [0.025, -0.1]);
});

for (const projection of ['perspective', 'orthographic'] as const) {
    for (const handedness of ['right', 'left'] as const) {
        for (const reversedZ of [false, true]) {
            test(`${projection} ${handedness} reversedZ=${reversedZ} matrices, clipping and rays`, () => {
                const camera =
                    projection === 'perspective'
                        ? new CelestiaPerspectiveCamera(90, 1, 1, 11)
                        : new CelestiaOrthographicCamera(-1, 1, 1, -1, 1, 11);
                const c = new CelestiaControls(camera, null, { handedness, reversedZ });
                const sign = handedness === 'right' ? 1 : -1;
                const near = reversedZ ? 1 : 0;
                close(camera.position, [0, 0, 5 * sign]);
                close([camera.viewMatrix[14]], [-5 * sign]);
                close(camera.project([1, 1, 4 * sign]), [1, 1, near]);
                close(camera.project([0, 0, -6 * sign]), [0, 0, 1 - near]);
                close(camera.unproject([1, 1, near]), [1, 1, 4 * sign]);
                const ray = camera.getRay(0, 0);
                close(ray.origin, [0, 0, (projection === 'perspective' ? 5 : 4) * sign]);
                close(ray.direction, [0, 0, -sign]);
                camera.setViewport(800, 600);
                c.rotateLeft(0.3);
                c.rotateUp(0.15);
                c.roll(0.6);
                c.pan(10, 12);
                const point: Vec3 = [0.3, 0.2, 0.7 * sign];
                const ndc = camera.project(point);
                close(camera.unproject(ndc), point);
                const { origin, direction } = camera.getRay(ndc[0], ndc[1]);
                const distance = Math.hypot(...point.map((v, i) => v - origin[i]));
                close(
                    origin.map((v, i) => v + distance * direction[i]),
                    point,
                );
                const product = (a: Float32Array, b: Float32Array) =>
                    Array.from({ length: 16 }, (_, i) => {
                        let x = 0;
                        for (let k = 0; k < 4; k++) x += a[(i % 4) + 4 * k] * b[4 * Math.floor(i / 4) + k];
                        return x;
                    });
                close(product(camera.projectionMatrix, camera.viewMatrix), Array.from(camera.viewProjectionMatrix));
                close(
                    product(camera.viewProjectionMatrix, camera.inverseViewProjectionMatrix),
                    Array.from({ length: 16 }, (_, i) => +(i % 5 === 0)),
                );
                camera.reversedZ = !reversedZ;
                assert.ok(c.update(0));
                close(camera.project(point), [ndc[0], ndc[1], 1 - ndc[2]]);
            });
        }
    }
}
for (const bounded of [false, true]) {
    test(`left and right cameras match on mirrored geometry, bounded=${bounded}`, () => {
        const right = new CelestiaControls(new CelestiaPerspectiveCamera());
        const left = new CelestiaControls(new CelestiaPerspectiveCamera(), null, { handedness: 'left' });
        for (const c of [right, left]) {
            if (bounded) c.minPolarAngle = 0.1;
            c.camera.setViewport(500, 400);
            c.rotateLeft(0.35);
            c.rotateUp(0.4);
            c.roll(0.25);
            c.pan(30, -12);
            c.dollyIn(0.8);
        }
        close(left.camera.project([0.4, 1, -0.7]), right.camera.project([0.4, 1, 0.7]));
        close([left.getAzimuthalAngle(), left.getPolarAngle()], [right.getAzimuthalAngle(), right.getPolarAngle()]);
    });
}

test('constructor combines input, orbit and WebGPU options before saving the initial view', () => {
    const camera = new CelestiaPerspectiveCamera();
    const target: Vec3 = [0, 0, -1];
    const cursor: Vec3 = [0, 0, -2];
    const options: CelestiaControlsOptions = {
        handedness: 'left',
        reversedZ: true,
        target,
        cursor,
        maxDistance: 3,
        enableDamping: true,
        dampingFactor: 0.2,
        enableRoll: true,
        enableTouchRoll: true,
        touchRollPivot: 'custom',
        customRollPivot: { x: 10, y: 15 },
        mouseButtons: { LEFT: null },
        touches: { TWO: 3 },
        minAzimuthAngle: 0,
        maxAzimuthAngle: 0,
    };
    const controls = new CelestiaControls(camera, null, options);
    assert.equal(camera.handedness, 'left');
    assert.equal(camera.reversedZ, true);
    assert.equal(controls.enableDamping, true);
    assert.equal(controls.dampingFactor, 0.2);
    assert.equal(controls.touchRollPivot, 'custom');
    assert.deepEqual(controls.customRollPivot, { x: 10, y: 15 });
    assert.deepEqual(controls.mouseButtons, { LEFT: null, MIDDLE: 1, RIGHT: 2 });
    assert.deepEqual(controls.touches, { ONE: 0, TWO: 3 });
    target[2] = cursor[2] = 0;
    close(camera.target, [0, 0, -1]);
    close(controls.cursor, [0, 0, -2]);
    close(camera.position, [0, 0, -4]);
    controls.rotateLeft(1);
    close([controls.getAzimuthalAngle()], [0]);
    controls.dollyIn(0.5);
    controls.reset();
    close(camera.position, [0, 0, -4]);
});

test('WebGPU controls share the core and apply DOM input directly to the supplied camera', () => {
    assert.equal(InputResult, CoreInputResult);
    for (const camera of [new CelestiaPerspectiveCamera(), new CelestiaOrthographicCamera()]) {
        const { canvas, pointer } = surface();
        const controls = new CelestiaControls(camera, canvas, { handedness: 'right', reversedZ: false });
        assert.ok(controls instanceof CelestiaControlsCore);
        assert.ok(camera instanceof CelestiaCamera);
        assert.equal(controls.camera, camera);
        assert.deepEqual([camera.viewportWidth, camera.viewportHeight], [800, 400]);
        const handler: CelestiaInputHandler = { onPointerDown: () => InputResult.Pass };
        controls.addInputHandler(handler);
        const events: string[] = [];
        for (const phase of ['start', 'change', 'end'] as const) {
            controls.addEventListener(phase, (e) => events.push(e.type));
        }
        pointer('pointerdown', 0, 0);
        pointer('pointermove', 100, 0);
        pointer('pointerup', 100, 0);
        assert.deepEqual(events, ['start', 'change', 'end']);
        close(camera.position, [-5, 0, 0]);
        controls.roll(Math.PI / 2);
        close(camera.up, [0, 0, -1]);
        controls.saveState();
        controls.dollyIn(0.5);
        const perspective = camera.projection === 'perspective';
        close([controls.getDistance(), camera.zoom], perspective ? [2.5, 1] : [5, 2]);
        controls.pan(80, 40);
        close(camera.project([0, 0, 0]).slice(0, 2), [0.2, -0.2]);
        controls.reset();
        close(camera.target, [0, 0, 0]);
        close(camera.position, [-5, 0, 0]);
        close(camera.up, [0, 0, -1]);
        assert.equal(camera.zoom, 1);
        controls.dispose();
    }
});

test('perspective projection uses the constructor aspect and vertical FOV before a viewport is supplied', () => {
    const camera = new CelestiaPerspectiveCamera(50, 10, 0.01, 100);
    const y = 1 / Math.tan((25 * Math.PI) / 180);
    const a = -100 / 99.99;
    close(Array.from(camera.projectionMatrix), [y / 10, 0, 0, 0, 0, y, 0, 0, 0, 0, a, -1, 0, 0, 0.01 * a, 0], 1e-6);
    camera.fov = 90;
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    close(camera.project([5, 0.5, 4]).slice(0, 2), [1, 1]);
    camera.setViewport(300, 600);
    assert.equal(camera.aspect, 0.5);
    close(camera.project([0.25, 0.5, 4]).slice(0, 2), [1, 1]);
});

test('orthographic projection keeps explicit off-center bounds, including with zoom and a zero near plane', () => {
    const camera = new CelestiaOrthographicCamera(-2, 6, 4, -2, 0, 10);
    camera.setViewport(1200, 300);
    close(
        Array.from(camera.projectionMatrix),
        [0.25, 0, 0, 0, 0, 1 / 3, 0, 0, 0, 0, -0.1, 0, -0.5, -1 / 3, 0, 1],
        1e-6,
    );
    close(camera.project([-2, -2, 5]), [-1, -1, 0]);
    close(camera.project([6, 4, -5]), [1, 1, 1]);
    close(camera.getRay(0, 0).origin, [2, 1, 5]);
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    close(camera.unproject([1, 1, 1]), [4, 2.5, -5]);
    camera.left = -6;
    camera.updateProjectionMatrix();
    close(camera.getRay(0, 0).origin, [0, 1, 5]);
});

test('controls observe direct camera changes once and enforce distance and target limits', () => {
    const camera = new CelestiaPerspectiveCamera();
    const controls = new CelestiaControls(camera);
    camera.setViewport(800, 400);
    assert.equal(controls.update(0), true);
    assert.equal(controls.update(0), false);
    camera.position[2] = 10;
    camera.fov = 90;
    assert.equal(controls.update(0), true);
    close(camera.project([20, 10, 0]).slice(0, 2), [1, 1]);
    controls.minDistance = 4;
    controls.maxDistance = 8;
    controls.maxTargetRadius = 2;
    controls.pan(800, 0);
    close(camera.target, [-2, 0, 0]);
    close([controls.getDistance()], [8]);
    controls.dollyIn(0.1);
    close([controls.getDistance()], [4]);
    controls.maxTargetRadius = 1;
    assert.ok(controls.update(0));
    close(camera.target, [-1, 0, 0]);
    assert.equal(controls.update(0), false);
    controls.cursor = [-1, 0, 0];
    controls.minTargetRadius = 0.5;
    assert.ok(controls.update(0));
    close(camera.target, [-0.5, 0, 0]);
});

test('invalid clip planes, field of view, aspect and bounds are rejected', () => {
    assert.throws(() => new CelestiaPerspectiveCamera(50, 1, 0), RangeError);
    assert.throws(() => new CelestiaPerspectiveCamera(180), RangeError);
    assert.throws(() => new CelestiaPerspectiveCamera(50, 0), RangeError);
    assert.throws(() => new CelestiaOrthographicCamera(-1, 1, 0, 0), RangeError);
    assert.throws(() => new CelestiaOrthographicCamera(-1, 1, 1, -1, 10, 10), RangeError);
});

test('left-handed controls preserve an explicitly assigned eye and the camera depth convention', () => {
    const camera = new CelestiaPerspectiveCamera();
    camera.position = [0, 0, 5];
    camera.reversedZ = true;
    const controls = new CelestiaControls(camera, null, { handedness: 'left' });
    close(camera.position, [0, 0, 5]);
    close(camera.project([0, 0, 4.9]), [0, 0, 1]);
    close(camera.getRay(0, 0).direction, [0, 0, -1]);
    controls.minAzimuthAngle = -0.2;
    controls.maxAzimuthAngle = 0.2;
    controls.rotateLeft(0.5);
    close([controls.getAzimuthalAngle()], [0.2]);
});
