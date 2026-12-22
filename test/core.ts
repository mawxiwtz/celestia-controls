/** SPDX-License-Identifier: MIT. Usage: npm test. */
import * as core from '../src/core.js';
import { CelestiaControlsCore, InputResult, type CelestiaFrame } from '../src/core.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { surface, mockAnimationFrame } from './surface.js';
/** Compare with a tolerance that covers accumulated floating-point roundoff. */
function near(actual: number, expected: number, tolerance = 1e-8) {
    assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
}

test('the core module exposes only the shared controls base and input results at runtime', () => {
    assert.deepEqual(Object.keys(core), ['CelestiaControlsCore', 'InputResult']);
    assert.equal(core.CelestiaControlsCore, CelestiaControlsCore);
});

class Controls extends CelestiaControlsCore {
    distance = 10;
    angle = 0;
    bank = 0;
    constructor(canvas?: HTMLCanvasElement) {
        super();
        if (canvas) this.connect(canvas);
    }
    protected get zoomMetric() {
        return this.distance;
    }
    protected applyFrame(f: CelestiaFrame) {
        this.distance *= f.scale;
        this.angle -= f.left;
        this.bank += f.roll ?? 0;
        return !!(f.left || f.up || f.panX || f.panY || f.roll || f.scale !== 1);
    }
    reset() {
        this.cancelInput();
        this.distance = 10;
        this.angle = this.bank = 0;
    }
}
test('auto-rotation integrates seconds and pauses during pointer capture', () => {
    const { canvas, pointer } = surface();
    const controls = new Controls(canvas);
    controls.autoRotate = true;
    controls.update(1);
    near(controls.angle, -Math.PI / 15);
    pointer('pointerdown', 0, 0);
    assert.equal(controls.update(1), false);
    pointer('pointerup', 0, 0);
    assert.equal(controls.update(1), true);
});

test('resetting cursorStyle clears the inline cursor until disconnect', () => {
    const { canvas } = surface();
    const controls = new Controls(canvas);
    assert.equal(controls.cursorStyle, '');
    controls.cursorStyle = 'grab';
    assert.equal(canvas.style.cursor, 'grab');
    controls.cursorStyle = '';
    assert.equal(canvas.style.cursor, '');
    controls.dispose();
    assert.equal(canvas.style.cursor, 'pointer');
});

test('events, cancellation, capture, reconnect and DOM cleanup', () => {
    const { canvas, emit, pointer, captures } = surface();
    const controls = new Controls();
    controls.cursorStyle = 'grab';
    controls.connect(canvas);
    controls.connect(canvas);
    const calls: string[] = [];
    for (const phase of ['start', 'change', 'end'] as const) {
        controls.addEventListener(phase, (e) => {
            assert.equal(e.target, controls);
            calls.push(e.type);
        });
    }
    pointer('pointerdown', 0, 0);
    assert.equal(canvas.style.cursor, 'grabbing');
    pointer('pointermove', 10, 0);
    pointer('pointercancel', 10, 0);
    pointer('lostpointercapture', 10, 0);
    assert.deepEqual(calls, ['start', 'change', 'end']);
    controls.disconnect();
    controls.connect(canvas);
    pointer('pointerdown', 0, 0);
    controls.dispose();
    controls.dispose();
    assert.equal(captures.size, 0);
    assert.equal(canvas.style.cursor, 'pointer');
    assert.equal(canvas.style.touchAction, 'pan-y');
    const count = calls.length;
    emit('wheel', { deltaY: 100 });
    assert.equal(calls.length, count);
});

test('disabled input and listener removal do not affect another control', () => {
    const first = surface();
    const second = surface();
    const a = new Controls(first.canvas);
    const b = new Controls(second.canvas);
    let changes = 0;
    const count = () => changes++;
    a.addEventListener('change', count);
    a.addEventListener('change', count);
    a.enabled = false;
    first.emit('wheel', { deltaY: 100 });
    a.enabled = true;
    a.enableRotate = false;
    first.pointer('pointerdown', 10, 20);
    first.pointer('pointermove', 110, 120);
    assert.equal(changes, 0);
    first.emit('wheel', { deltaY: -100 });
    assert.equal(changes, 1);
    near(a.distance, 9.5);
    near(b.distance, 10);
    assert.ok(a.hasEventListener('change', count));
    a.removeEventListener('change', count);
    assert.ok(!a.hasEventListener('change', count));
    a.rotateLeft(0.1);
    assert.equal(changes, 1);
});

test('priority, consumption, unmapped buttons and captured pointer coordinates', () => {
    const { canvas, pointer, emit, captures } = surface();

    const controls = new Controls(canvas);
    const calls: string[] = [];
    controls.addInputHandler({
        onPointerDown() {
            calls.push('fallback');
        },
    });
    const remove = controls.addInputHandler(
        {
            onPointerDown(e) {
                calls.push('first');
                return e.button === 4 ? InputResult.Capture : InputResult.Consume;
            },
            onPointerMove(e) {
                assert.equal(e.captured, true);
                assert.deepEqual([e.startX, e.startY, e.ndcX, e.ndcY, e.deltaX, e.deltaY], [10, 20, 0.5, 0.5, 590, 80]);
                assert.equal(e.pointers[0].x, e.x);
                calls.push('move');
            },
            onPointerRawUpdate() {
                calls.push('raw');
            },
            onPointerUp() {
                calls.push('up');
            },
            onGestureEnd() {
                calls.push('end');
            },
        },
        { priority: 10 },
    );
    pointer('pointerdown', 10, 20);
    assert.equal(captures.size, 0);
    pointer('pointerdown', 10, 20, 0, 4);
    assert.equal(captures.size, 1);
    pointer('pointerrawupdate', 300, 90);
    pointer('pointermove', 600, 100);
    emit('wheel', { deltaY: 100 });
    controls.autoRotate = true;
    controls.update(1);
    assert.equal(controls.angle, 0);
    assert.equal(controls.distance, 10);
    pointer('pointerup', 600, 100);
    pointer('lostpointercapture', 600, 100);
    assert.deepEqual(calls, ['first', 'first', 'raw', 'move', 'up', 'end']);
    remove();
    pointer('pointerdown', 0, 0);
    pointer('pointermove', 100, 50);
    assert.equal(calls.at(-1), 'fallback');
    assert.notEqual(controls.angle, 0);
    controls.dispose();
});

test('gesture policy retains all fingers and releases capture on the final up', () => {
    const { canvas, pointer } = surface();

    const controls = new Controls(canvas);
    const counts: number[] = [];
    controls.addInputHandler(
        {
            onPointerDown: () => InputResult.Capture,
            onGestureStart: (e) => counts.push(e.pointerCount),
            onGestureChange: (e) => counts.push(e.pointerCount),
            onGestureEnd: (e) => counts.push(e.pointerCount),
        },
        { capturePolicy: 'gesture' },
    );
    pointer('pointerdown', 10, 10, 1);
    pointer('pointerdown', 20, 10, 2);
    pointer('pointermove', 100, 100, 2);
    pointer('pointerup', 10, 10, 1);
    pointer('pointermove', 50, 100, 2);
    pointer('pointerup', 50, 100, 2);
    assert.deepEqual(counts, [1, 2, 1, 0]);
    assert.equal(controls.angle, 0);
    assert.equal(controls.distance, 10);
    controls.dispose();
});

test('each cancellation path releases capture and reports a single reason', () => {
    for (const reason of [
        'pointercancel',
        'lostpointercapture',
        'disconnect',
        'blur',
        'disabled',
        'reset',
        'handler-removed',
        'manual',
    ]) {
        const { canvas, pointer, captures } = surface();
        const win = new EventTarget();
        Object.assign(canvas.ownerDocument, { defaultView: win });
        const controls = new Controls(canvas);
        const reasons: string[] = [];
        const remove = controls.addInputHandler({
            onPointerDown: () => InputResult.Capture,
            onGestureCancel: (e) => reasons.push(e.reason),
        });
        pointer('pointerdown', 10, 10);
        switch (reason) {
            case 'disconnect':
                controls.disconnect();
                break;
            case 'disabled':
                controls.enabled = false;
                break;
            case 'blur':
                win.dispatchEvent(new Event('blur'));
                break;
            case 'reset':
                controls.reset();
                break;
            case 'handler-removed':
                remove();
                break;
            case 'manual':
                controls.cancelGesture();
                break;
            default:
                pointer(reason, 10, 10);
        }
        pointer('lostpointercapture', 10, 10);
        controls.dispose();
        assert.deepEqual(reasons, [reason]);
        assert.equal(captures.size, 0);
    }
});

test('optional surface, keyboard and wheel hooks respect consumption and disconnect', () => {
    const { canvas, emit, pointer } = surface();

    const controls = new Controls(canvas);
    const events: string[] = [];
    const consume = (e: Event): InputResult.Consume => {
        events.push(e.type);
        return InputResult.Consume;
    };
    controls.addInputHandler({
        onHover: () => events.push('hover'),
        onPointerEnter: () => events.push('enter'),
        onPointerLeave: () => events.push('leave'),
        onClick: consume,
        onDoubleClick: consume,
        onContextMenu: consume,
        onWheel: consume,
        onKeyDown: consume,
        onKeyUp: consume,
    });
    controls.listenToKeyEvents(canvas);
    pointer('pointerenter', 10, 10);
    pointer('pointermove', 10, 10);
    pointer('pointerleave', 10, 10);
    const types = ['click', 'dblclick', 'contextmenu', 'wheel', 'keydown', 'keyup'];
    for (const type of types) assert.equal(emit(type, { deltaY: 100, code: 'ArrowUp' }), false);
    controls.disconnect();
    for (const type of types) emit(type, {});
    assert.deepEqual(events, ['enter', 'hover', 'leave', ...types]);
    assert.equal(controls.angle, 0);
    assert.equal(controls.distance, 10);
    controls.dispose();
});

test('transform handlers can consume touch and receive cancellation once', () => {
    const { canvas, pointer } = surface();

    const controls = new Controls(canvas);
    controls.enableRoll = controls.enableTouchRoll = true;
    const log: string[] = [];
    controls.addInputHandler({
        onTransform() {
            log.push('transform');
            return InputResult.Consume;
        },
        onTransformCancel(e) {
            log.push(e.reason);
        },
    });
    pointer('pointerdown', 300, 200, 1);
    pointer('pointerdown', 500, 200, 2);
    pointer('pointermove', 300, 300, 2);
    pointer('pointercancel', 300, 300, 2);
    controls.dispose();
    assert.deepEqual(log, ['transform', 'pointercancel']);
    near(controls.bank, 0);
    near(controls.distance, 10);
});

test('mouse orbit retains momentum when capture loss reports release before pointerup', () => {
    for (const [first, buttons, continues] of [
        ['pointerup', 0, true],
        ['lostpointercapture', 0, true],
        ['lostpointercapture', 1, false],
        ['pointercancel', 0, false],
    ] as const) {
        const { canvas, pointer, emit } = surface();
        const controls = new Controls(canvas);
        controls.enableDamping = true;
        const phases: string[] = [];
        controls.addInputHandler({
            onGestureEnd() {
                phases.push('end');
            },
            onGestureCancel() {
                phases.push('cancel');
            },
        });
        pointer('pointerdown', 10, 10);
        pointer('pointermove', 110, 10);
        const release = { pointerId: 0, pointerType: 'mouse', buttons, clientX: 110, clientY: 10 };
        emit(first, release);
        emit('pointerup', release);
        emit('lostpointercapture', release);
        assert.equal(controls.update(1 / 60), continues, first + ' buttons=' + buttons);
        assert.deepEqual(phases, [continues ? 'end' : 'cancel']);
        controls.dispose();
    }
});

test('Alt roll coasts on mouse release but stops on interruption', () => {
    for (const [first, buttons, continues] of [
        ['pointerup', 0, true],
        ['lostpointercapture', 0, true],
        ['lostpointercapture', 1, false],
        ['pointercancel', 0, false],
    ] as const) {
        const { canvas, pointer, emit } = surface();
        const controls = new Controls(canvas);
        controls.enableRoll = controls.enableDamping = true;
        const phases: string[] = [];
        controls.addInputHandler({
            onTransformEnd() {
                phases.push('end');
            },
            onTransformCancel() {
                phases.push('cancel');
            },
        });
        const mouse = { pointerId: 0, pointerType: 'mouse', button: 0 };
        emit('pointerdown', { ...mouse, altKey: true, clientX: 500, clientY: 200 });
        pointer('pointermove', 400, 300);
        const release = { ...mouse, buttons, clientX: 400, clientY: 300 };
        emit(first, release);
        emit('pointerup', release);
        emit('lostpointercapture', release);
        assert.equal(controls.update(1 / 60), continues, first + ' buttons=' + buttons);
        assert.deepEqual(phases, [continues ? 'end' : 'cancel']);
        controls.dispose();
    }
});

for (const failure of ['NotFoundError', 'InvalidStateError', 'silent']) {
    for (const id of [1, 2])
        test('capture failure on pointer ' + id + ' ' + failure, () => {
            const { canvas, pointer, captures } = surface();
            const c = new Controls(canvas);
            const reasons: string[] = [];
            c.addInputHandler(
                { onPointerDown: () => InputResult.Capture, onGestureCancel: (e) => reasons.push(e.reason) },
                { capturePolicy: 'gesture' },
            );
            if (id === 2) pointer('pointerdown', 0, 0, 1);
            const capture = canvas.setPointerCapture;
            canvas.setPointerCapture = () => {
                if (failure !== 'silent') throw new DOMException('', failure);
            };
            pointer('pointerdown', 100, 0, id);
            assert.deepEqual(reasons, ['capture-failed']);
            assert.equal(captures.size, 0);
            assert.equal(c.state, -1);
            canvas.setPointerCapture = capture;
            pointer('pointerdown', 0, 0, 1);
            assert.ok(captures.has(1));
            pointer('pointerup', 0, 0, 1);
            assert.equal(captures.size, 0);
        });
}
for (const event of ['pointercancel', 'lostpointercapture'])
    for (const observe of [false, true]) {
        test(event + ' stops all contacts and damping, observer=' + observe, () => {
            const { canvas, pointer, captures } = surface();
            const c = new Controls(canvas);
            c.enableDamping = true;
            if (observe) c.addInputHandler({});
            const phases: string[] = [];
            for (const phase of ['start', 'end'] as const) c.addEventListener(phase, () => phases.push(phase));
            pointer('pointerdown', 0, 0, 1);
            pointer('pointermove', 10, 0, 1);
            pointer('pointerdown', 100, 0, 2);
            pointer('pointermove', 110, 0, 2);
            pointer(event, 110, 0, 2);
            assert.equal(captures.size, 0);
            assert.equal(c.state, -1);
            const angle = c.angle;
            pointer('pointermove', 50, 0, 1);
            pointer('pointercancel', 50, 0, 1);
            pointer('lostpointercapture', 50, 0, 1);
            pointer('lostpointercapture', 110, 0, 2);
            assert.equal(c.update(), false);
            assert.equal(c.angle, angle);
            assert.deepEqual(phases, ['start', 'end']);
            pointer('pointerdown', 0, 0, 1);
            pointer('pointermove', 10, 0, 1);
            assert.notEqual(c.angle, angle);
        });
    }
for (const id of [1, 2])
    test('third finger pauses and either remaining finger resumes from its own position ' + id, () => {
        const { canvas, pointer } = surface();
        const c = new Controls(canvas);
        const phases: string[] = [];
        for (const phase of ['start', 'end'] as const) c.addEventListener(phase, () => phases.push(phase));
        pointer('pointerdown', 0, 0, 1);
        pointer('pointerdown', 100, 0, 2);
        pointer('pointerdown', 200, 0, 3);
        pointer('pointermove', 50, 0, 1);
        pointer('pointerup', 200, 0, 3);
        pointer('pointermove', 150, 0, 2);
        near(c.distance, 5);
        pointer('pointerup', id === 1 ? 150 : 50, 0, 3 - id);
        pointer('pointermove', id === 1 ? 51 : 151, 0, id);
        near(c.angle, -Math.PI / 200);
        near(c.distance, 5);
        pointer('pointerup', 0, 0, id);
        assert.deepEqual(phases, ['start', 'end']);
    });
for (const method of ['dispose', 'cancelGesture', 'reset', 'disconnect'] as const) {
    test('wheel stops after ' + method, () => {
        const { canvas, emit } = surface();
        const c = new Controls(canvas);
        c.addInputHandler({
            onWheel() {
                c[method]();
            },
        });
        emit('wheel', { deltaY: 100 });
        near(c.distance, 10);
    });
    test('flushing a pending touch cannot restart after ' + method, () => {
        const { canvas, pointer, captures } = surface();
        const tick = mockAnimationFrame(canvas);
        const c = new Controls(canvas);
        c.enableRoll = c.enableTouchRoll = true;
        let runs = 0;
        c.addInputHandler({
            onTransform() {
                runs++;
                c[method]();
            },
        });
        pointer('pointerdown', 0, 0, 1);
        pointer('pointerdown', 100, 0, 2);
        pointer('pointermove', 120, 0, 2);
        pointer('pointerdown', 200, 0, 3);
        tick();
        assert.equal(runs, 1);
        assert.equal(c.state, -1);
        assert.equal(captures.size, 0);
    });
}
test('reconnect in cancellation restores old styles and retains only the new connection', () => {
    const a = surface(),
        b = surface();
    const c = new Controls(a.canvas);
    c.addInputHandler({
        onGestureCancel() {
            c.connect(b.canvas);
        },
    });
    a.pointer('pointerdown', 0, 0);
    c.disconnect();
    assert.equal(c.domElement, b.canvas);
    assert.equal(a.canvas.style.touchAction, 'pan-y');
    assert.equal(a.captures.size, 0);
    assert.equal(b.canvas.style.touchAction, 'none');
    a.pointer('pointerdown', 0, 0);
    assert.equal(c.state, -1);
    b.pointer('pointerdown', 0, 0);
    assert.ok(b.captures.has(0));
    b.pointer('pointerup', 0, 0);
    c.dispose();
    assert.equal(b.canvas.style.touchAction, 'pan-y');
});
test('release failure does not prevent other releases or cleanup', () => {
    const { canvas, pointer, captures } = surface();
    const c = new Controls(canvas);
    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 20, 0, 2);
    canvas.releasePointerCapture = (id) => {
        captures.delete(id);
        if (id === 1) throw new DOMException('', 'NotFoundError');
    };
    c.cancelGesture();
    assert.equal(captures.size, 0);
    assert.equal(c.state, -1);
});
test('a throwing cancellation observer cannot prevent cleanup or other notifications', () => {
    const { canvas, pointer, captures } = surface();
    const c = new Controls(canvas);
    let notified = false;
    c.addInputHandler({
        onGestureCancel() {
            throw Error('tool');
        },
    });
    c.addInputHandler({
        onGestureCancel() {
            notified = true;
        },
    });
    pointer('pointerdown', 0, 0, 1);
    assert.throws(() => c.disconnect(), /tool/);
    assert.ok(notified);
    assert.equal(c.domElement, null);
    assert.equal(captures.size, 0);
    assert.equal(canvas.style.touchAction, 'pan-y');
});
// Call the registered listener directly so Node's EventTarget cannot defer the exception.
test('a throwing tool aborts its capture and propagates the original exception', () => {
    const { canvas, pointer, captures } = surface();
    let move!: EventListener;
    const add = canvas.addEventListener.bind(canvas);
    canvas.addEventListener = ((name: string, fn: EventListener, options: AddEventListenerOptions) => {
        if (name === 'pointermove') move = fn;
        add(name, fn, options);
    }) as typeof canvas.addEventListener;
    const c = new Controls(canvas);
    const error = Error('drag');
    const reasons: string[] = [];
    const remove = c.addInputHandler({
        onPointerDown: () => InputResult.Capture,
        onPointerMove() {
            throw error;
        },
        onGestureCancel: (e) => reasons.push(e.reason),
    });
    pointer('pointerdown', 0, 0, 1);
    assert.throws(
        () => move(Object.assign(new Event('pointermove'), { pointerId: 1, clientX: 10, clientY: 0 })),
        (e) => e === error,
    );
    assert.deepEqual(reasons, ['error']);
    assert.equal(captures.size, 0);
    remove();
    pointer('pointerdown', 0, 0, 1);
    pointer('pointermove', 10, 0, 1);
    assert.notEqual(c.angle, 0);
});

test('single-pointer owner hands off to pinch and gets one rollback', () => {
    const { canvas, pointer, captures } = surface();
    const c = new Controls(canvas);
    const reasons: string[] = [];
    c.addInputHandler({
        onPointerDown: (e) => (e.pointerCount === 1 ? InputResult.Capture : InputResult.Pass),
        onGestureCancel: (e) => reasons.push(e.reason),
    });
    pointer('pointerdown', 10, 0, 1);
    pointer('pointermove', 30, 0, 1);
    near(c.angle, 0);
    pointer('pointerdown', 130, 0, 2);
    pointer('pointermove', 230, 0, 2);
    near(c.distance, 5);
    pointer('pointerup', 230, 0, 2);
    pointer('pointerup', 30, 0, 1);
    assert.deepEqual(reasons, ['additional-pointer']);
    assert.equal(captures.size, 0);
});
test('a removed handler is skipped and its replacement starts with the next event', () => {
    const { canvas, pointer } = surface();
    const c = new Controls(canvas);
    const calls: string[] = [];
    const remove = c.addInputHandler({
        onPointerDown() {
            calls.push('removed');
        },
    });
    const first = c.addInputHandler(
        {
            onPointerDown() {
                first();
                remove();
                c.addInputHandler({
                    onPointerDown() {
                        calls.push('added');
                    },
                });
                return InputResult.Capture;
            },
        },
        { priority: 10 },
    );
    pointer('pointerdown', 0, 0, 1);
    pointer('pointermove', 10, 0, 1);
    assert.notEqual(c.angle, 0);
    pointer('pointerup', 10, 0, 1);
    pointer('pointerdown', 10, 0, 1);
    assert.deepEqual(calls, ['added']);
});
test('cancellation inside pointerdown stops later handlers even after re-enabling', () => {
    const { canvas, pointer, captures } = surface();
    const c = new Controls(canvas);
    let calls = 0;
    c.addInputHandler({
        onPointerDown() {
            c.enabled = false;
            c.enabled = true;
            return InputResult.Capture;
        },
    });
    c.addInputHandler({
        onPointerDown() {
            calls++;
        },
    });
    pointer('pointerdown', 0, 0, 1);
    assert.equal(calls, 0);
    assert.equal(captures.size, 0);
    assert.equal(c.state, -1);
});
test('detached element receives capture loss via its document', () => {
    const { canvas, pointer, captures } = surface();
    Object.assign(canvas, { isConnected: true });
    const c = new Controls(canvas);
    const reasons: string[] = [];
    c.addInputHandler({ onGestureCancel: (e) => reasons.push(e.reason) });
    pointer('pointerdown', 0, 0, 1);
    const lost = () =>
        canvas.ownerDocument.dispatchEvent(Object.assign(new Event('lostpointercapture'), { pointerId: 1 }));
    lost();
    assert.ok(captures.has(1));
    Object.assign(canvas, { isConnected: false });
    lost();
    lost();
    assert.deepEqual(reasons, ['lostpointercapture']);
    assert.equal(captures.size, 0);
    assert.equal(c.state, -1);
});
test('throwing transform and gesture handlers preserve both failures and discard pending frame', () => {
    const { canvas, pointer, captures } = surface();
    const tick = mockAnimationFrame(canvas);
    const c = new Controls(canvas);
    c.enableRoll = c.enableTouchRoll = true;
    const failures = [Error('twist'), Error('gesture')];
    const log: string[] = [];
    c.addInputHandler({
        onTransformCancel() {
            throw failures[0];
        },
        onGestureCancel() {
            throw failures[1];
        },
    });
    c.addInputHandler({
        onTransformCancel() {
            log.push('cancel');
        },
        onTransform() {
            log.push('stale');
        },
    });
    pointer('pointerdown', 10, 0, 1);
    pointer('pointerdown', 110, 0, 2);
    pointer('pointermove', 120, 0, 2);
    assert.throws(
        () => c.cancelGesture(),
        (e) => {
            assert.ok(e instanceof AggregateError);
            assert.deepEqual(e.errors, failures);
            return true;
        },
    );
    tick();
    assert.deepEqual(log, ['cancel']);
    assert.equal(c.state, -1);
    assert.equal(captures.size, 0);
});
test('unexpected release errors propagate after remaining pointers and styles are cleaned up', () => {
    const { canvas, pointer, captures } = surface();
    const c = new Controls(canvas);
    const failure = new TypeError('host release');
    pointer('pointerdown', 10, 0, 1);
    pointer('pointerdown', 110, 0, 2);
    canvas.releasePointerCapture = (id) => {
        captures.delete(id);
        if (id === 1) throw failure;
    };
    assert.throws(
        () => c.dispose(),
        (e) => e === failure,
    );
    assert.equal(captures.size, 0);
    assert.equal(c.state, -1);
    assert.equal(canvas.style.touchAction, 'pan-y');
    assert.equal(c.domElement, null);
});
test('a captured tool can be removed while processing a move', () => {
    const { canvas, pointer, captures } = surface();
    const c = new Controls(canvas);
    const reasons: string[] = [];
    const remove = c.addInputHandler({
        onPointerDown: () => InputResult.Capture,
        onPointerMove() {
            remove();
        },
        onGestureCancel: (e) => reasons.push(e.reason),
    });
    pointer('pointerdown', 0, 0, 1);
    pointer('pointermove', 10, 0, 1);
    pointer('pointerup', 10, 0, 1);
    near(c.angle, 0);
    assert.deepEqual(reasons, ['handler-removed']);
    assert.equal(captures.size, 0);
});

test('failed second capture stops built-in rotation and a fresh pinch starts cleanly', () => {
    const { canvas, pointer, captures } = surface();
    const c = new Controls(canvas);
    const capture = canvas.setPointerCapture;
    pointer('pointerdown', 0, 0, 1);
    canvas.setPointerCapture = () => {
        throw new DOMException('', 'InvalidStateError');
    };
    pointer('pointerdown', 100, 0, 2);
    pointer('pointermove', 150, 0, 2);
    pointer('pointermove', 10, 0, 1);
    assert.equal(c.state, -1);
    assert.equal(captures.size, 0);
    near(c.angle, 0);
    near(c.distance, 10);
    canvas.setPointerCapture = capture;
    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 100, 0, 2);
    pointer('pointermove', 200, 0, 2);
    near(c.distance, 5);
});
test('cancelling on transform start during three-to-two transition does not restart input', () => {
    const { canvas, pointer, captures } = surface();
    const c = new Controls(canvas);
    c.enableRoll = c.enableTouchRoll = true;
    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 100, 0, 2);
    pointer('pointerdown', 200, 0, 3);
    c.addInputHandler({
        onTransformStart() {
            c.reset();
        },
    });
    pointer('pointerup', 200, 0, 3);
    assert.equal(c.state, -1);
    assert.equal(captures.size, 0);
    assert.equal(c.update(), false);
});

test('mouse modifiers match exact chords and leave unbound input uncaptured', (t) => {
    const { canvas, emit, captures } = surface();
    const controls = new Controls(canvas);
    controls.enableRoll = true;
    let action: string | undefined;
    controls.addInputHandler({
        onPointerDown(e) {
            action = e.action;
        },
    });
    function check(keys: Partial<PointerEvent>, expected?: string) {
        const mouse = { pointerId: 0, pointerType: 'mouse', button: 0, clientX: 500, clientY: 200, ...keys };
        action = undefined;
        emit('pointerdown', mouse);
        assert.equal(action, expected);
        assert.equal(captures.has(0), expected !== undefined);
        emit('pointerup', mouse);
    }
    check({}, 'rotate');
    check({ button: 2 }, 'pan');
    check({ shiftKey: true }, 'pan');
    check({ ctrlKey: true }, 'pan');
    check({ metaKey: true }, 'pan');
    check({ shiftKey: true, button: 2 }, 'rotate');
    check({ altKey: true }, 'roll');
    check({ altKey: true, button: 2 });
    check({ shiftKey: true, ctrlKey: true });
    controls.panModifier = 'Shift';
    controls.rollModifier = ['Alt', 'Shift'];
    check({ ctrlKey: true });
    check({ shiftKey: true }, 'pan');
    check({ altKey: true });
    check({ shiftKey: true, altKey: true }, 'roll');
    check({ shiftKey: true, altKey: true, metaKey: true });
    controls.panModifier = [
        ['Control', 'Alt'],
        ['Shift', 'Alt'],
    ];
    check({ ctrlKey: true, altKey: true }, 'pan');
    const warn = t.mock.method(console, 'warn', () => {});
    check({ shiftKey: true, altKey: true }, 'roll');
    assert.equal(warn.mock.callCount(), 1);
    controls.enableRoll = false;
    check({ shiftKey: true, altKey: true }, 'pan');
    controls.enableRoll = true;
    controls.rollModifier = null;
    check({ shiftKey: true, altKey: true }, 'pan');
    controls.panModifier = null;
    check({ shiftKey: true, altKey: true });
    check({ button: 2 }, 'pan');
    controls.dispose();
});
