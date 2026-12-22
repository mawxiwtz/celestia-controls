/** SPDX-License-Identifier: MIT. Usage: npm test. */
import { surface, mockAnimationFrame } from './surface.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOUSE, TOUCH, PerspectiveCamera, OrthographicCamera, Quaternion, Vector3 } from 'three';
import { OrbitControls as Reference } from 'three/addons/controls/OrbitControls.js';
import { CelestiaControlsCore, InputResult } from '../src/core.js';
import * as adapter from '../src/three.js';
import { CelestiaControls, OrbitControls, type CelestiaControlsOptions } from '../src/three.js';

/** Check the entire public instance and constructor surface against the installed declarations. */
const CompatibleOrbitControls: typeof Reference = OrbitControls;

/** Create a standard camera at the equator. */
function camera() {
    const c = new PerspectiveCamera(60, 2, 0.1, 1000);
    c.position.z = 10;
    return c;
}

/** Compare with a tolerance that covers accumulated floating-point roundoff. */
function near(actual: number, expected: number, tolerance = 1e-8) {
    assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
}

test('public exports, typed interface, defaults and programmatic commands match r183', () => {
    assert.equal(adapter.CelestiaControls, CelestiaControls);
    assert.equal(CompatibleOrbitControls, adapter.OrbitControls);
    assert.equal(adapter.CelestiaControls, adapter.OrbitControls);
    assert.deepEqual(Object.keys(adapter), ['CelestiaControls', 'InputResult', 'OrbitControls']);
    assert.equal(adapter.InputResult, InputResult);
    const a = new OrbitControls(camera());
    assert.ok(a instanceof CelestiaControlsCore);
    const b = new Reference(camera());
    assert.equal(a.cursorStyle, b.cursorStyle);
    for (const key of Object.keys(b) as (keyof Reference)[]) {
        if (key === 'object' || String(key).startsWith('_')) continue;
        assert.deepEqual(a[key], b[key], String(key));
    }
    for (const controls of [a, b]) {
        controls.rotateLeft(0.3);
        controls.rotateUp(0.5);
        controls.dollyIn(0.8);
        controls.dollyOut(0.9);
        controls.minPolarAngle = 0.4;
        controls.maxPolarAngle = 2.4;
        controls.minAzimuthAngle = -0.7;
        controls.maxAzimuthAngle = 0.6;
        controls.rotateLeft(1);
        controls.rotateUp(1);
    }
    near(a.getDistance(), b.getDistance());
    near(a.getPolarAngle(), b.getPolarAngle());
    near(a.getAzimuthalAngle(), b.getAzimuthalAngle());
    near(a.object.position.distanceTo(b.object.position), 0);
});

test('the optional third argument preserves the OrbitControls constructor and default bindings', () => {
    const { canvas, pointer } = surface();
    const legacy = new CompatibleOrbitControls(camera(), canvas);
    assert.equal(legacy.domElement, canvas);
    assert.equal(legacy.screenSpacePanning, true);
    legacy.dispose();
    const options: CelestiaControlsOptions = {
        enableRoll: true,
        rollModifier: ['Shift', 'Alt'],
        panModifier: null,
        screenSpacePanning: false,
        cursorStyle: 'grab',
        keys: { UP: 'KeyW' },
        mouseButtons: { LEFT: MOUSE.PAN, MIDDLE: null },
        touches: { ONE: TOUCH.PAN },
        rotateSpeed: undefined,
    };
    const controls = new OrbitControls(camera(), canvas, options);
    assert.equal(controls.screenSpacePanning, false);
    assert.equal(controls.enableRoll, true);
    assert.deepEqual(controls.rollModifier, ['Shift', 'Alt']);
    assert.equal(controls.panModifier, null);
    assert.equal(controls.rotateSpeed, 1);
    assert.equal(controls.keys.UP, 'KeyW');
    assert.equal(controls.keys.BOTTOM, 'ArrowDown');
    assert.deepEqual(controls.mouseButtons, { LEFT: MOUSE.PAN, MIDDLE: null, RIGHT: MOUSE.PAN });
    assert.deepEqual(controls.touches, { ONE: TOUCH.PAN, TWO: TOUCH.DOLLY_PAN });
    assert.equal(canvas.style.cursor, 'grab');
    pointer('pointerdown', 0, 0);
    pointer('pointermove', 10, 0);
    pointer('pointerup', 10, 0);
    assert.ok(controls.target.x < 0);
    controls.dispose();
    assert.equal(canvas.style.cursor, 'pointer');
});

test('constructor constraints and copied vectors define the initial reset view without an auto-rotation step', () => {
    const target = new Vector3(0, 0, 2);
    const cursor = new Vector3(0, 0, 1);
    const controls = new CelestiaControls(camera(), null, {
        target,
        cursor,
        minDistance: 2,
        maxDistance: 6,
        maxPolarAngle: Math.PI / 3,
        minAzimuthAngle: -0.2,
        maxAzimuthAngle: 0.2,
        autoRotate: true,
    });
    near(controls.getDistance(), 6);
    near(controls.getPolarAngle(), Math.PI / 3);
    near(controls.getAzimuthalAngle(), 0);
    target.setScalar(5);
    cursor.setScalar(6);
    assert.equal(controls.target.z, 2);
    assert.equal(controls.cursor.z, 1);
    const initial = controls.object.position.clone();
    controls.update(1);
    near(controls.getAzimuthalAngle(), -0.2);
    controls.maxDistance = 100;
    controls.reset();
    near(controls.object.position.distanceTo(initial), 0);
});

test('constructor ignores unknown fields instead of replacing methods or camera state', () => {
    const c = camera();
    const options = { enableZoom: false, object: null, update: false, handedness: 'left', reversedZ: true };
    const controls = new CelestiaControls(c, null, options);
    assert.equal(controls.object, c);
    assert.equal(controls.enableZoom, false);
    assert.equal(controls.update(), false);
    assert.ok(!('handedness' in controls) && !('reversedZ' in controls));
});

for (const direction of [1, -1]) {
    test(`locked yaw ignores horizontal drag through both poles, direction ${direction}`, () => {
        const c = camera();
        const { canvas, pointer } = surface();
        const controls = new OrbitControls(c, canvas);
        controls.minAzimuthAngle = controls.maxAzimuthAngle = 0;
        controls.update();
        pointer('pointerdown', 0, 0);
        for (let i = 1; i <= 40; i++) {
            pointer('pointermove', i % 2, direction * i * 10);
            const angle = (direction * Math.PI * i) / 20;
            near(c.position.distanceTo(new Vector3(0, 10 * Math.sin(angle), 10 * Math.cos(angle))), 0);
            near(c.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -angle)), 0, 1e-7);
        }
        pointer('pointerup', 0, direction * 400);
        controls.dispose();
    });

    test(`continuous pole crossings, direction ${direction}, with nonzero target`, () => {
        const c = camera();
        const { canvas, pointer } = surface();
        const controls = new OrbitControls(c, canvas);
        controls.target.set(2, 3, -1);
        c.position.add(controls.target);
        controls.update();
        pointer('pointerdown', 0, 0);
        for (let i = 1; i <= 120; i++) {
            pointer('pointermove', 0, direction * i * 10);
            const angle = (direction * Math.PI * i) / 20;
            near(c.position.y, 3 + 10 * Math.sin(angle));
            near(c.position.z, -1 + 10 * Math.cos(angle));
            near(c.up.y, Math.cos(angle));
            near(c.up.z, -Math.sin(angle));
            near(controls.getDistance(), 10);
            near(c.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -angle)), 0, 1e-7);
        }
        pointer('pointerup', 0, 0);
        assert.equal(controls.update(), false);
    });
}

for (const degrees of [1, 150]) {
    test(`yaw ±${degrees}° stays at its limit during vertical drags through both poles`, () => {
        const c = camera();
        const { canvas, pointer } = surface();
        const controls = new OrbitControls(c, canvas);
        const limit = (degrees * Math.PI) / 180;
        controls.minAzimuthAngle = -limit;
        controls.maxAzimuthAngle = limit;
        for (const direction of [1, -1]) {
            controls.reset();
            controls.rotateLeft(-direction * (limit + 0.1));
            near(controls.getAzimuthalAngle(), direction * limit);
            const start = c.quaternion.clone();
            pointer('pointerdown', 0, 0);
            for (let i = 1; i <= 40; i++) {
                pointer('pointermove', 0, direction * i * 10);
                const pitch = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (-direction * Math.PI * i) / 20);
                near(c.quaternion.angleTo(start.clone().multiply(pitch)), 0, 1e-7);
            }
            pointer('pointerup', 0, direction * 400);
        }
        controls.dispose();
    });
}

test('changing yaw bounds after crossing a pole preserves pitch and saved roll', () => {
    const c = camera();
    const controls = new OrbitControls(c);
    controls.minAzimuthAngle = -0.5;
    controls.maxAzimuthAngle = 0.5;
    controls.rotateUp(Math.PI);
    controls.rotateLeft(0.8);
    near(c.position.x, -10 * Math.sin(0.5));
    controls.roll(2);
    controls.saveState();
    const saved = c.quaternion.clone();
    controls.rotateLeft(-0.6);
    controls.reset();
    near(c.quaternion.angleTo(saved), 0, 1e-7);
    controls.maxAzimuthAngle = 0.2;
    controls.update();
    near(c.position.x, -10 * Math.sin(0.2));
    near(c.position.z, -10 * Math.cos(0.2));
    near(c.quaternion.angleTo(saved), 0.3);
});

test('fixed nonzero yaw preserves roll and pitch through a pole with damping', () => {
    const c = camera();
    const controls = new OrbitControls(c);
    const yaw = Math.PI / 3;
    controls.minAzimuthAngle = controls.maxAzimuthAngle = yaw;
    controls.update();
    near(controls.getAzimuthalAngle(), yaw);
    controls.roll(0.3);
    const start = c.quaternion.clone();
    controls.enableDamping = true;
    controls.rotateUp(Math.PI);
    controls.update(30);
    const axis = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    near(c.quaternion.angleTo(start.premultiply(new Quaternion().setFromAxisAngle(axis, -Math.PI))), 0, 1e-7);
    controls.saveState();
    controls.rotateLeft(1);
    controls.reset();
    near(c.quaternion.angleTo(start), 0, 1e-7);
});

test('initial poles, alternative up vectors and repeated rotations remain finite', () => {
    for (const z of [1, -1, 0]) {
        const c = camera();
        c.up.set(0, 0, 1);
        c.position.set(0, 0, z);
        const controls = new OrbitControls(c);
        for (let i = 0; i < 10000; i++) controls.rotateUp(0.013);
        near(c.up.length(), 1);
        near(c.quaternion.length(), 1);
        near(c.position.length(), Math.abs(z));
        near(c.getWorldDirection(new Vector3()).dot(c.position.clone().normalize()), -1);
    }
});

test('idle update, inverted horizontal motion, save/reset and inertia cancellation', () => {
    const c = camera();
    const controls = new OrbitControls(c);
    controls.rotateUp(Math.PI);
    controls.saveState();
    const pose = c.quaternion.clone();
    controls.rotateLeft(Math.PI / 2);
    near(c.position.x, -10);
    controls.enableDamping = true;
    controls.rotateUp(0.6);
    controls.dollyIn(0.5);
    controls.reset();
    near(c.quaternion.angleTo(pose), 0);
    near(c.up.y, -1);
    assert.equal(controls.update(), false);
});

test('damping crosses poles, is time based and can be stopped immediately', () => {
    const poses = [30, 60, 120].map((fps) => {
        const controls = new OrbitControls(camera());
        controls.enableDamping = true;
        controls.rotateUp(Math.PI);
        for (let i = 0; i < fps; i++) controls.update(1 / fps);
        assert.ok(controls.object.position.z < 0);
        controls.enableDamping = false;
        assert.equal(controls.update(), false);
        return controls.object.position;
    });
    near(poses[0].distanceTo(poses[1]), 0);
    near(poses[0].distanceTo(poses[2]), 0);
});

test('two contacts retain a pinch reference through overlap and clamping', () => {
    const { canvas, pointer } = surface();
    const controls = new OrbitControls(camera(), canvas);
    controls.minDistance = 3;
    controls.maxDistance = 15;
    controls.enablePan = false;
    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 100, 0, 2);
    for (const [x, d] of [
        [200, 5],
        [500, 3],
        [1, 15],
        [0, 15],
        [100, 10],
    ]) {
        pointer('pointermove', x, 0, 2);
        near(controls.getDistance(), d);
    }
    pointer('pointerup', 100, 0, 2);
    pointer('pointermove', 10, 0, 1);
    near(controls.getAzimuthalAngle(), -Math.PI / 20);
});

test('remapped gestures, pan, keyboard and enable flags', () => {
    const { canvas, pointer, emit } = surface();
    const controls = new OrbitControls(camera(), canvas);
    controls.mouseButtons.LEFT = MOUSE.PAN;
    pointer('pointerdown', 0, 0);
    pointer('pointermove', 10, 0);
    pointer('pointerup', 10, 0);
    assert.ok(controls.target.x < 0);
    near(controls.getDistance(), 10);
    controls.touches.TWO = TOUCH.DOLLY_ROTATE;
    controls.enableZoom = false;
    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 100, 0, 2);
    pointer('pointermove', 120, 0, 2);
    near(controls.getAzimuthalAngle(), -Math.PI / 20);
    near(controls.getDistance(), 10);
    pointer('pointerup', 120, 0, 2);
    pointer('pointerup', 0, 0, 1);
    controls.listenToKeyEvents(canvas);
    const before = controls.target.clone();
    emit('keydown', { code: 'ArrowUp' });
    assert.ok(controls.target.y > before.y);
    controls.stopListenToKeyEvents();
    before.copy(controls.target);
    emit('keydown', { code: 'ArrowDown' });
    near(controls.target.distanceTo(before), 0);
});

for (const ortho of [false, true]) {
    test(`cursor zoom matches the reference, orthographic=${ortho}`, () => {
        const results = [OrbitControls, Reference].map((Control) => {
            const { canvas, emit } = surface();
            const c = ortho ? new OrthographicCamera(-2, 2, 1, -1) : camera();
            c.position.z = 10;
            c.updateMatrixWorld();
            const controls = new Control(c, canvas);
            controls.zoomToCursor = true;
            emit('wheel', { clientX: 600, clientY: 120, deltaY: -100, deltaMode: 0 });
            return { c, controls };
        });
        const [a, b] = results;
        near(a.c.zoom, b.c.zoom);
        near(a.c.position.distanceTo(b.c.position), 0);
        near(a.controls.target.distanceTo(b.controls.target), 0);
    });
}

test('orthographic pan, zoom limits, target bounds and reset', () => {
    const c = new OrthographicCamera(-2, 2, 1, -1);
    c.position.z = 10;
    const controls = new OrbitControls(c, surface().canvas);
    controls.minZoom = 0.5;
    controls.maxZoom = 2;
    controls.dollyIn(0.1);
    near(c.zoom, 2);
    controls.pan(100, 100);
    near(controls.target.x, -0.25);
    near(controls.target.y, 0.25);
    controls.maxTargetRadius = 1;
    controls.pan(800, 0);
    near(controls.target.length(), 1);
    controls.dollyOut(0.01);
    near(c.zoom, 0.5);
    controls.reset();
    near(c.zoom, 1);
    near(controls.target.length(), 0);
});

test('damping converges and does not move during a zero-length time step', () => {
    const controls = new OrbitControls(camera());
    controls.enableDamping = true;
    controls.rotateLeft(1);
    const start = controls.getAzimuthalAngle();
    controls.update(0);
    near(controls.getAzimuthalAngle(), start);
    for (let i = 0; i < 700; i++) controls.update(1 / 60);
    near(controls.getAzimuthalAngle(), -1);
    assert.equal(controls.update(), false);
});

test('Alt circular drag unwraps multiple turns, retains the click and ignores the central dead zone', () => {
    const { canvas, emit, pointer } = surface();
    const c = camera();
    const controls = new OrbitControls(c, canvas);
    controls.enableRoll = true;
    const rotations: number[] = [];
    controls.addInputHandler({
        onTransform(e) {
            assert.deepEqual(e.startCenter, { x: 500, y: 200 });
            rotations.push(e.rotation);
        },
    });
    emit('pointerdown', { clientX: 500, clientY: 200, pointerId: 0, pointerType: 'mouse', button: 0, altKey: true });
    for (let i = 0; i < 2; i++) {
        pointer('pointermove', 400, 300);
        near(c.up.x, -1);
        pointer('pointermove', 300, 200);
        pointer('pointermove', 400, 100);
        pointer('pointermove', 500, 200);
    }
    pointer('pointermove', 400, 200);
    pointer('pointermove', 300, 200);
    pointer('pointerup', 300, 200);
    near(rotations.at(-1)!, 4 * Math.PI);
    near(c.up.y, 1);
    near(c.position.z, 10);
    controls.dispose();
});

test('follow holds the original map point at the moving midpoint during simultaneous twist, pinch and drag', () => {
    for (const c of [camera(), new OrthographicCamera(-4, 4, 2, -2, 0.1, 100)]) {
        c.position.z = 10;
        const { canvas, pointer } = surface();
        const runFrame = mockAnimationFrame(canvas);
        const controls = new OrbitControls(c, canvas);
        controls.enableRoll = controls.enableTouchRoll = true;
        controls.touchRollPivot = 'follow';
        const calls: string[] = [];
        controls.addInputHandler({
            onTransformStart(e) {
                calls.push('start');
                assert.deepEqual(e.center, { x: 300, y: 200 });
            },
            onTransform(e) {
                calls.push('move');
                near(e.rotation, Math.PI / 2);
                near(e.scale, 2);
                assert.deepEqual(e.translation, { x: 100, y: 50 });
                assert.equal(e.startDiameter, 100);
                assert.equal(e.diameter, 200);
            },
            onTransformEnd() {
                calls.push('end');
            },
        });
        controls.touches.ONE = null;
        pointer('pointerdown', 200, 200, 1);
        pointer('pointermove', 250, 200, 1);
        pointer('pointerdown', 350, 200, 2);
        c.updateMatrixWorld();
        const anchor = new Vector3(-0.25, 0, new Vector3().project(c).z).unproject(c);
        pointer('pointermove', 400, 150, 1);
        pointer('pointermove', 400, 350, 2);
        runFrame();
        pointer('pointerup', 400, 350, 2);
        assert.deepEqual(calls, ['start', 'move', 'end']);
        const result = anchor.project(c);
        near(result.x, 0);
        near(result.y, -0.25);
        near(c.up.x, -1);
        if (c instanceof PerspectiveCamera) near(controls.getDistance(), 5);
        else near(c.zoom, 2);
        controls.dispose();
    }
});

test('programmatic roll supports inertia, bounded orbits and save/reset', () => {
    const c = camera();
    const controls = new OrbitControls(c);
    controls.minPolarAngle = 0.1;
    controls.enableDamping = true;
    controls.roll(Math.PI / 2);
    assert.ok(c.up.x < 0 && c.up.x > -1);
    controls.update(30);
    near(c.up.x, -1);
    controls.saveState();
    controls.roll(-Math.PI / 2);
    controls.update(30);
    near(c.up.y, 1);
    controls.reset();
    controls.update();
    near(c.up.x, -1);
    near(controls.getDistance(), 10);
});

test('WebKit rotation is opt-in and direct touch takes priority over duplicate gestures', () => {
    const { canvas, pointer, emit } = surface();
    const c = camera();
    const controls = new OrbitControls(c, canvas);
    const data = { rotation: 90, scale: 2, clientX: 400, clientY: 200 };
    assert.equal(emit('gesturestart', data), true);
    controls.enableRoll = controls.enableTrackpadRoll = true;
    assert.equal(emit('gesturestart', data), false);
    emit('gesturechange', data);
    emit('gesturechange', data);
    emit('gestureend', data);
    near(c.up.x, -1);
    near(controls.getDistance(), 5);
    pointer('pointerdown', 200, 200, 1);
    pointer('pointerdown', 400, 200, 2);
    emit('gesturestart', data);
    emit('gesturechange', data);
    near(c.up.x, -1);
    near(controls.getDistance(), 5);
    controls.dispose();
});

test('mouse start pivot survives damping, rapid center crossings and a previous orbit', () => {
    const { canvas, emit, pointer } = surface();
    const c = camera();
    const controls = new OrbitControls(c, canvas);
    controls.enableRoll = true;
    controls.enableDamping = true;
    controls.mouseRollPivot = 'start';
    controls.rotateLeft(1);
    c.updateMatrixWorld();
    const anchor = new Vector3(0.25, 0, new Vector3().project(c).z).unproject(c);
    const direction = c.getWorldDirection(new Vector3());
    emit('pointerdown', { clientX: 500, clientY: 200, pointerId: 0, pointerType: 'mouse', button: 0, altKey: true });
    pointer('pointermove', 300, 200);
    near(c.up.y, 1);
    pointer('pointermove', 400, 100);
    pointer('pointerup', 400, 100);
    controls.update(30);
    near(c.up.y, 0);
    near(c.getWorldDirection(new Vector3()).distanceTo(direction), 0);
    const projected = anchor.project(c);
    near(projected.x, 0.25);
    near(projected.y, 0);
    controls.dispose();
});

test('mouse orbit includes the final displacement delivered only on pointerup', () => {
    const { canvas, pointer } = surface();
    const controls = new OrbitControls(camera(), canvas);
    controls.enableDamping = true;
    pointer('pointerdown', 10, 10);
    pointer('pointermove', 30, 10);
    pointer('pointerup', 110, 10);
    controls.update(30);
    near(controls.getAzimuthalAngle(), -Math.PI / 2);
    controls.dispose();
});

test('Alt roll includes the last arc on pointerup before ending the transform', () => {
    const { canvas, pointer, emit } = surface();
    const c = camera();
    const controls = new OrbitControls(c, canvas);
    controls.enableRoll = controls.enableDamping = true;
    const angles: number[] = [];
    controls.addInputHandler({
        onTransformEnd(e) {
            angles.push(e.rotation);
        },
    });
    emit('pointerdown', { pointerId: 0, pointerType: 'mouse', button: 0, altKey: true, clientX: 500, clientY: 200 });
    pointer('pointermove', 500, 300);
    pointer('pointerup', 400, 300);
    controls.update(30);
    near(c.up.x, -1);
    assert.deepEqual(angles, [Math.PI / 2]);
    controls.dispose();
});
