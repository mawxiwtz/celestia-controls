/**
 * SPDX-License-Identifier: MIT
 * Licensed under the MIT License.
 * Usage: extend CelestiaControlsCore with a camera adapter implementing applyFrame()
 * and zoomMetric, then call connect(element). For three.js use the concrete
 * OrbitControls exported by three.ts instead.
 *
 * Input: PointerEvent for mouse, pen and touch, WheelEvent for wheel/trackpad,
 * and optional KeyboardEvent via listenToKeyEvents(). Output: start/change/end.
 * Call update(seconds) in the render loop for damping or automatic rotation.
 * Tune rotateSpeed, zoomSpeed, panSpeed, keyRotateSpeed, keyPanSpeed,
 * dampingFactor (fraction applied per 60 Hz step) and autoRotateSpeed per instance.
 * mouseButtons and touches accept the numeric r183 MOUSE and TOUCH mappings.
 * Defaults: left/one finger rotate, middle/wheel dolly, right pan, two fingers
 * dolly and pan. Set enabled, enableRotate, enablePan or enableZoom to false
 * to suppress input. Inertia defaults to off and affects rotation and pan.
 */

/** Wheel distance conversion and zoom multiplier per 100 CSS pixels. */
const LINE = 16,
    PAGE = 100,
    PINCH_GAIN = 10,
    ZOOM_STEP = 0.95;
/** One drag covering the viewport height turns through a full circle. */
const TURN = 2 * Math.PI;
/** Nominal damping cadence and residual cutoffs (radians and CSS pixels). */
const FPS = 60;
const ANGLE_EPSILON = 1e-12,
    PAN_EPSILON = 1e-10;
/** Ignore a pinch span smaller than one CSS pixel until the contacts separate. */
const MIN_SPAN = 1;
/** Numeric mappings are local so the input engine has no runtime imports. */
const MOUSE = { ROTATE: 0, DOLLY: 1, PAN: 2 };
const TOUCH = { ROTATE: 0, PAN: 1, DOLLY_PAN: 2, DOLLY_ROTATE: 3 };

// Complete all terminal notifications before surfacing failures to the host.
function attempt(errors: unknown[], fn: () => void) {
    try {
        fn();
    } catch (error) {
        errors.push(error);
    }
}
function reportErrors(errors: unknown[]) {
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Input cleanup failed');
}

type Surface = HTMLElement | SVGElement;
type Point = { x: number; y: number };
export type Action = 'roll' | 'rotate' | 'pan' | 'dolly' | 'dollyPan' | 'dollyRotate';
const MOUSE_STATE = { rotate: 0, dolly: 1, pan: 2 };
const TOUCH_STATE = { rotate: 3, pan: 4, dollyPan: 5, dollyRotate: 6 };
type Phase = 'start' | 'change' | 'end';
type Listener<T, K extends Phase> = (event: { type: K; target: T }) => void;
const modifierBits = { Shift: 1, Control: 2, Alt: 4, Meta: 8 };
export type ModifierKey = keyof typeof modifierBits;
type Chord = readonly ModifierKey[];
/** A single key, simultaneous keys, alternative chords, or null to disable. */
export type ModifierBinding = ModifierKey | Chord | readonly Chord[] | null;

function matchesModifier(binding: ModifierBinding, pressed: number): boolean {
    if (!pressed || !binding) return false;
    if (typeof binding === 'string') return modifierBits[binding] === pressed;
    let mask = 0;
    for (const key of binding) {
        if (typeof key === 'string') mask |= modifierBits[key];
        else if (matchesModifier(key, pressed)) return true;
    }
    return mask === pressed;
}

type Bindings<K extends string> = Partial<Record<K, number | null | undefined>>;

// Only these properties can be initialized by the 3D constructors. Keep the
// public option types and runtime allowlists together, including for JS callers.
const inputKeys = [
    'enabled',
    'enableRotate',
    'enablePan',
    'enableZoom',
    'zoomToCursor',
    'enableRoll',
    'enableTouchRoll',
    'enableTrackpadRoll',
    'enableDamping',
    'autoRotate',
    'rotateSpeed',
    'panSpeed',
    'zoomSpeed',
    'rollSpeed',
    'keyRotateSpeed',
    'keyPanSpeed',
    'dampingFactor',
    'autoRotateSpeed',
    'cursorStyle',
    'panModifier',
    'rollModifier',
    'mouseRollMode',
    'rollThreshold',
    'rollDeadZone',
    'rollPivot',
    'mouseRollPivot',
    'touchRollPivot',
    'trackpadRollPivot',
] as const;
const limitKeys = [
    'minDistance',
    'maxDistance',
    'minZoom',
    'maxZoom',
    'minTargetRadius',
    'maxTargetRadius',
    'minPolarAngle',
    'maxPolarAngle',
    'minAzimuthAngle',
    'maxAzimuthAngle',
] as const;
type OrbitSettings = { screenSpacePanning: boolean } & Record<(typeof limitKeys)[number], number> &
    Pick<CelestiaControlsCore, (typeof inputKeys)[number] | 'keys' | 'mouseButtons' | 'touches' | 'customRollPivot'>;

/** Constructor settings shared by both camera adapters. */
export interface CelestiaOrbitOptions extends Partial<Omit<OrbitSettings, 'keys'>> {
    keys?: Partial<CelestiaControlsCore['keys']>;
}

function copyDefined<T, K extends keyof T>(target: T, source: Partial<Pick<T, K>>, keys: readonly K[]) {
    for (const key of keys) {
        const value = source[key];
        if (value !== undefined) target[key] = value;
    }
}

/** Pass (or void) continues dispatch. Consume skips later handlers and built-in
 * handling for this event. Capture is accepted only on the first pointerdown.
 * Both handled results prevent the browser default when cancelable. */
export enum InputResult {
    Pass = 'pass',
    Consume = 'consume',
    Capture = 'capture',
}
type Reply = InputResult.Pass | InputResult.Consume | void;
export type GestureCancelReason =
    | 'pointercancel'
    | 'lostpointercapture'
    | 'additional-pointer'
    | 'blur'
    | 'disabled'
    | 'disconnect'
    | 'reset'
    | 'handler-removed'
    | 'capture-failed'
    | 'error'
    | 'manual';
export interface PointerState {
    readonly pointerId: number;
    readonly pointerType: string;
    /** Surface-relative CSS pixels, measured from the top left. */
    readonly x: number;
    readonly y: number;
    readonly startX: number;
    readonly startY: number;
    readonly pressure: number;
}
export interface GestureInput {
    /** Contacts including the current down/up pointer during pointer callbacks. */
    readonly pointers: readonly PointerState[];
    readonly pointerCount: number;
    readonly captured: boolean;
}
export interface GestureCancelInput extends GestureInput {
    readonly reason: GestureCancelReason;
}
export interface PointerInput extends GestureInput, PointerState {
    readonly action?: Action;
    readonly originalEvent: PointerEvent;
    readonly button: number;
    readonly buttons: number;
    readonly timeStamp: number;
    /** Normalized device coordinates, positive Y up. */
    readonly ndcX: number;
    readonly ndcY: number;
    /** CSS pixels since the previous pointermove. Raw samples never advance this baseline. */
    readonly deltaX: number;
    readonly deltaY: number;
}

export type GesturePoint = Readonly<Point>;
export type RollPivot = 'target' | 'start' | 'follow' | 'custom';
/** Local CSS pixels, positive Y down. Rotation accumulates clockwise radians
 * across full turns. Scale is a ratio, deltaScale multiplies the previous scale.
 * Touch starts when contact two arrives, independent of the first finger's down.
 * Trackpads supply cursor coordinates and no physical diameter. */
export interface TransformGesture {
    readonly source: 'mouse' | 'touch' | 'trackpad';
    readonly centerSource: 'contacts' | 'cursor';
    readonly startCenter: GesturePoint;
    readonly previousCenter: GesturePoint;
    readonly center: GesturePoint;
    readonly translation: GesturePoint;
    readonly deltaTranslation: GesturePoint;
    readonly rotation: number;
    readonly deltaRotation: number;
    readonly scale: number;
    readonly deltaScale: number;
    readonly startDiameter?: number;
    readonly diameter?: number;
}

/** Optional hooks. Keyboard hooks use listenToKeyEvents(). Click and double click
 * follow native DOM semantics. Raw samples may overlap coalesced pointer moves.
 * Gesture notifications describe contact groups, independent of camera events. */
export interface CelestiaInputHandler {
    /** Enabled roll gestures expose raw values before sensitivity and damping.
     * Consume onTransform to draw your own 2D transform, e.g. for each start point
     * p draw center + scale * rotate(p - startCenter, rotation). */
    onTransformStart?(e: TransformGesture): void;
    onTransform?(e: TransformGesture): Reply;
    onTransformEnd?(e: TransformGesture): void;
    onTransformCancel?(e: TransformGesture & { reason: GestureCancelReason }): void;
    onPointerDown?(e: PointerInput): InputResult | void;
    onPointerMove?(e: PointerInput): Reply;
    onPointerUp?(e: PointerInput): Reply;
    onPointerCancel?(e: PointerInput): void;
    onPointerRawUpdate?(e: PointerInput): void;
    onPointerEnter?(e: PointerInput): void;
    onPointerLeave?(e: PointerInput): void;
    onHover?(e: PointerInput): void;
    onWheel?(e: WheelEvent): Reply;
    onKeyDown?(e: KeyboardEvent): Reply;
    onKeyUp?(e: KeyboardEvent): Reply;
    onContextMenu?(e: MouseEvent): Reply;
    onClick?(e: MouseEvent): Reply;
    onDoubleClick?(e: MouseEvent): Reply;
    onGestureStart?(e: GestureInput): void;
    onGestureChange?(e: GestureInput): void;
    onGestureEnd?(e: GestureInput): void;
    onGestureCancel?(e: GestureCancelInput): void;
    onBlur?(): void;
}
export interface InputOptions {
    /** Higher values run first, ties retain registration order. Default 0. */
    priority?: number;
    /** single-pointer (default) hands off to built-in gestures on a second
     * contact. gesture retains the entire group until the last release. */
    capturePolicy?: 'single-pointer' | 'gesture';
}
type Registration = Required<InputOptions> & { handler: CelestiaInputHandler };
type Contact = Point & { startX: number; startY: number; pointerType: string; pressure: number };

/** Public event payloads have no extra fields beyond type and target. */
export type CelestiaControlsEventMap = Record<Phase, Record<never, never>>;

/** Increment requested from the camera adapter. Angles are radians, pan is in pixels. */
export interface CelestiaFrame {
    left: number;
    up: number;
    panX: number;
    panY: number;
    scale: number;
    anchor?: Point;
    /** Clockwise scene rotation. Pivot points are normalized device coordinates. */
    roll?: number;
    pivot?: { from: Point; to: Point };
}

/** Camera-independent gesture recognition and time integration. */
export abstract class CelestiaControlsCore {
    domElement: Surface | null = null;
    private active = true;
    get enabled() {
        return this.active;
    }
    set enabled(value: boolean) {
        this.active = value;
        if (!value) this.cancelInput('disabled');
    }
    enableRotate = true;
    /** Opt in to roll. Touch and WebKit trackpad rotation also require their own switches. */
    enableRoll = false;
    /** Exact modifiers that swap mouse rotate and pan. */
    panModifier: ModifierBinding = [['Shift'], ['Control'], ['Meta']];
    /** Exact modifiers for left-drag roll, taking priority over pan. */
    rollModifier: ModifierBinding = 'Alt';
    private warnedModifierConflict = false;
    enableTouchRoll = false;
    enableTrackpadRoll = false;
    /** Multiplier for angular input. Horizontal mode turns once per surface height. */
    rollSpeed = 1;
    mouseRollMode: 'circular' | 'horizontal' = 'circular';
    /** Touch twist activation in radians, and circular mouse exclusion radius in CSS pixels. */
    rollThreshold = 0.035;
    rollDeadZone = 12;
    /** target keeps the orbit center. start fixes the initial screen point.
     * follow tracks the midpoint (requires enablePan), replacing normal pan.
     * custom uses customRollPivot in surface CSS pixels. Source overrides inherit by default. */
    rollPivot: RollPivot = 'target';
    mouseRollPivot?: RollPivot;
    touchRollPivot?: RollPivot;
    trackpadRollPivot?: RollPivot;
    customRollPivot: GesturePoint = { x: 0, y: 0 };
    private pendingRoll = 0;
    private pivot?: CelestiaFrame['pivot'];
    private touchFrame?: number;
    private transform?: {
        data: TransformGesture;
        vector?: Point;
        rolling: boolean;
        thresholdOrigin: number;
        metric: number;
    };
    enableZoom = true;
    enablePan = true;
    /** Revolutions per surface height dragged. */
    rotateSpeed = 1;
    /** Exponent applied to pinch ratios and wheel scaling. */
    zoomSpeed = 1;
    /** Multiplier for drag displacement in CSS pixels. */
    panSpeed = 1;
    /** Modified arrow-key rotation, in equivalent drag pixels. */
    keyRotateSpeed = 1;
    /** CSS pixels per arrow-key press. */
    keyPanSpeed = 7;
    /** Anchor zoom at the pointer or pinch midpoint. */
    zoomToCursor = false;
    autoRotate = false;
    /** Revolutions per minute during idle updates. */
    autoRotateSpeed = 2;
    dampingFactor = 0.05;
    keys = { LEFT: 'ArrowLeft', UP: 'ArrowUp', RIGHT: 'ArrowRight', BOTTOM: 'ArrowDown' };
    mouseButtons: Bindings<'LEFT' | 'MIDDLE' | 'RIGHT'> = {
        LEFT: MOUSE.ROTATE,
        MIDDLE: MOUSE.DOLLY,
        RIGHT: MOUSE.PAN,
    };
    touches: Bindings<'ONE' | 'TWO'> = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };

    /** Apply settings after adapter field initialization, before the first update and DOM connection. */
    protected applyOrbitOptions(this: OrbitSettings, options: CelestiaOrbitOptions) {
        copyDefined(this, options, inputKeys);
        copyDefined(this, options, limitKeys);
        if (options.screenSpacePanning !== undefined) this.screenSpacePanning = options.screenSpacePanning;
        if (options.keys) copyDefined(this.keys, options.keys, ['LEFT', 'UP', 'RIGHT', 'BOTTOM']);
        if (options.mouseButtons) copyDefined(this.mouseButtons, options.mouseButtons, ['LEFT', 'MIDDLE', 'RIGHT']);
        if (options.touches) copyDefined(this.touches, options.touches, ['ONE', 'TWO']);
        if (options.customRollPivot) this.customRollPivot = { ...options.customRollPivot };
    }

    /** The adapter reports distance or reciprocal zoom for absolute pinch tracking. */
    protected abstract get zoomMetric(): number;
    /** Apply one integrated step and report whether the view changed. */
    protected abstract applyFrame(frame: CelestiaFrame): boolean;

    /** Remaining motion is expressed in screen coordinates, independent of the poles. */
    private left = 0;
    private up = 0;
    private panX = 0;
    private panY = 0;
    private scale = 1;
    private anchor?: Point;
    private damping = false;
    private readonly frame: CelestiaFrame = { left: 0, up: 0, panX: 0, panY: 0, scale: 1 };
    /** Active contacts and the reference distance at the last contact-count change. */
    private readonly contacts = new Map<number, Contact>();
    private action?: Action;
    /** Numeric interaction code exposed by the r183 runtime. */
    state = -1;
    private pinchSpan = 0;
    private pinchMetric = 1;
    private gesture = false;
    private controlPressed = false;
    /** DOM styles belong to the host and must survive disconnect/reconnect. */
    private style: '' | 'grab' = '';
    private originalCursor = '';
    private originalTouchAction = '';
    private connection?: AbortController;
    private keyboard?: AbortController;
    /** Instance-local subscriptions survive disconnect and reconnect. */
    private readonly listeners = new Map<Phase, Set<Listener<this, Phase>>>();

    private handlers: Registration[] = [];
    private owner?: Registration;
    private cancelling = false;
    // An input callback can cancel and reconnect to the very same element.
    private revision = 0;

    /** Wrap once at registration, including the deferred touch callback. */
    private guard<T>(run: (event: T) => void) {
        return (event: T) => {
            if (this.cancelling) return;
            const revision = this.revision;
            try {
                run(event);
            } catch (error) {
                if (revision === this.revision) {
                    try {
                        this.cancelInput('error');
                    } catch (cleanup) {
                        throw new AggregateError([error, cleanup], 'Input and cancellation failed');
                    }
                }
                throw error;
            }
        };
    }

    /**
     * Register a tool before camera controls. The returned function unregisters
     * it and cancels any capture it owns. Registrations survive reconnect.
     * Capture stops inertia and auto-rotation and routes subsequent pointer
     * events exclusively to this tool. Commit on up, roll back on gesture cancel.
     *
     * const remove = controls.addInputHandler({
     *   onPointerDown: e => hitTest(e.ndcX, e.ndcY) ? InputResult.Capture : InputResult.Pass,
     *   onPointerMove(e) { if (e.captured) drag(e.x, e.y); },
     *   onPointerUp(e) { if (e.captured) commit(); },
     *   onGestureCancel() { rollback(); },
     * }, { priority: 10, capturePolicy: 'single-pointer' });
     * // When the tool is removed: remove();
     */
    addInputHandler(
        handler: CelestiaInputHandler,
        { priority = 0, capturePolicy = 'single-pointer' }: InputOptions = {},
    ) {
        const entry = { handler, priority, capturePolicy };
        this.handlers = [...this.handlers, entry].sort((a, b) => b.priority - a.priority);
        this.syncRaw();
        return () => {
            this.handlers = this.handlers.filter((h) => h !== entry);
            this.syncRaw();
            if (this.owner === entry) this.cancelInput('handler-removed');
        };
    }

    private syncRaw() {
        const el: Element | null = this.domElement;
        if (!el || !this.connection) return;
        el.removeEventListener('pointerrawupdate', this.raw);
        if (this.handlers.some((h) => h.handler.onPointerRawUpdate))
            el.addEventListener('pointerrawupdate', this.raw, { signal: this.connection.signal });
    }
    private raw = this.guard((e: Event) => {
        this.pointer('onPointerRawUpdate', e as PointerEvent);
    });

    private dispatchInput(event: Event, invoke: (h: CelestiaInputHandler) => InputResult | void) {
        const revision = this.revision;
        const registrations = this.handlers;
        for (const entry of this.owner ? [this.owner] : registrations) {
            if (registrations !== this.handlers && !this.handlers.includes(entry)) continue;
            const result = invoke(entry.handler);
            if (revision !== this.revision) return true;
            if (
                result === InputResult.Capture &&
                event.type === 'pointerdown' &&
                this.contacts.size === 1 &&
                this.handlers.includes(entry)
            ) {
                this.owner = entry;
                this.clearMotion();
                event.preventDefault();
                return true;
            }
            if (result === InputResult.Consume) {
                event.preventDefault();
                return true;
            }
        }
        return false;
    }

    private snapshot(rect = this.domElement!.getBoundingClientRect()) {
        const pointers: PointerState[] = [];
        for (const [pointerId, p] of this.contacts) {
            pointers.push({
                ...p,
                pointerId,
                x: p.x - rect.left,
                y: p.y - rect.top,
                startX: p.startX - rect.left,
                startY: p.startY - rect.top,
            });
        }
        return { pointers, pointerCount: pointers.length, captured: !!this.owner };
    }

    private pointer(
        key:
            | 'onPointerDown'
            | 'onPointerMove'
            | 'onPointerUp'
            | 'onPointerCancel'
            | 'onPointerRawUpdate'
            | 'onPointerEnter'
            | 'onPointerLeave'
            | 'onHover',
        event: PointerEvent,
    ) {
        if (!this.enabled || !this.handlers.length || !this.domElement) return false;
        if (this.owner ? !this.owner.handler[key] : !this.handlers.some((entry) => entry.handler[key])) return false;
        const p = this.contacts.get(event.pointerId);
        const rect = this.domElement.getBoundingClientRect();
        const x = event.clientX - rect.left,
            y = event.clientY - rect.top;
        const snapshot = this.snapshot(rect);
        const data: PointerInput = {
            ...snapshot,
            action: key === 'onPointerDown' && event.pointerType !== 'touch' ? this.button(event) : this.action,
            originalEvent: event,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            button: event.button,
            buttons: event.buttons,
            timeStamp: event.timeStamp,
            pressure: event.pressure,
            x,
            y,
            startX: p ? p.startX - rect.left : x,
            startY: p ? p.startY - rect.top : y,
            deltaX: p ? event.clientX - p.x : 0,
            deltaY: p ? event.clientY - p.y : 0,
            ndcX: rect.width ? (2 * x) / rect.width - 1 : 0,
            ndcY: rect.height ? 1 - (2 * y) / rect.height : 0,
        };
        const current = snapshot.pointers.findIndex((point) => point.pointerId === event.pointerId);
        if (current >= 0)
            snapshot.pointers[current] = { ...snapshot.pointers[current], x, y, pressure: event.pressure };
        return this.dispatchInput(event, (h) => h[key]?.(data));
    }

    private notify(key: 'onGestureStart' | 'onGestureChange' | 'onGestureEnd') {
        if ((!this.handlers.length && !this.owner) || !this.domElement) return;
        const revision = this.revision;
        const data = this.snapshot();
        if (key === 'onGestureEnd') {
            const errors: unknown[] = [];
            for (const { handler } of this.handlers) attempt(errors, () => handler.onGestureEnd?.(data));
            reportErrors(errors);
            return;
        }
        for (const entry of this.owner ? [this.owner] : this.handlers) {
            if (this.handlers.includes(entry)) entry.handler[key]?.(data);
            if (revision !== this.revision) return;
        }
    }

    /** Release all contacts and stop pending movement without resetting the camera. */
    cancelGesture() {
        this.cancelInput('manual');
    }

    /** Report whether input is applied progressively. */
    get enableDamping() {
        return this.damping;
    }
    /** Stop residual motion immediately when inertia is turned off. */
    set enableDamping(value: boolean) {
        if (!value && this.damping) this.clearMotion();
        this.damping = value;
    }

    /** Read the cursor policy independently of the transient grabbing cursor. */
    get cursorStyle() {
        return this.style;
    }
    /** Change the cursor policy even before connecting an element. */
    set cursorStyle(value: '' | 'grab') {
        this.style = value;
        this.refreshCursor();
    }

    /** Reflect active capture when the grab cursor is requested. */
    private refreshCursor() {
        if (this.domElement) {
            this.domElement.style.cursor = this.style === 'grab' && this.gesture ? 'grabbing' : this.style;
        }
    }

    /** Register a listener once for this phase. */
    addEventListener<K extends Phase>(type: K, fn: Listener<this, K>) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn as Listener<this, Phase>);
    }

    /** Check for the exact callback identity. */
    hasEventListener<K extends Phase>(type: K, fn: Listener<this, K>) {
        return this.listeners.get(type)?.has(fn as Listener<this, Phase>) ?? false;
    }

    /** Remove one callback without disturbing other subscriptions. */
    removeEventListener<K extends Phase>(type: K, fn: Listener<this, K>) {
        this.listeners.get(type)?.delete(fn as Listener<this, Phase>);
    }

    /** Snapshot callbacks so a listener can safely unsubscribe during dispatch. */
    dispatchEvent<K extends Phase>(event: { type: K }) {
        const callbacks = this.listeners.get(event.type);
        if (!callbacks?.size) return;
        const payload = { ...event, target: this };
        let errors: unknown[] | undefined;
        for (const fn of Array.from(callbacks)) {
            try {
                fn.call(this, payload);
            } catch (error) {
                (errors ??= []).push(error);
            }
        }
        if (errors) reportErrors(errors);
    }

    /** Attach a single set of listeners and preserve the host's inline styles. */
    connect(element: Surface) {
        if (this.domElement === element && this.connection) return;
        if (this.connection) {
            this.disconnect();
            // A cancellation listener may already have selected a replacement.
            if (this.connection) return;
        }
        this.domElement = element;
        this.originalCursor = element.style.cursor;
        this.originalTouchAction = element.style.touchAction;
        element.style.touchAction = 'none';
        if (this.style === 'grab') this.refreshCursor();
        this.connection = new AbortController();
        const { signal } = this.connection;
        const surface: Element = element;
        this.syncRaw();
        surface.addEventListener(
            'pointerenter',
            this.guard((e: Event) => this.pointer('onPointerEnter', e as PointerEvent)),
            { signal },
        );
        surface.addEventListener(
            'pointerleave',
            this.guard((e: Event) => this.pointer('onPointerLeave', e as PointerEvent)),
            { signal },
        );
        surface.addEventListener(
            'click',
            this.guard((e: Event) => {
                if (this.enabled) this.dispatchInput(e, (h) => h.onClick?.(e as MouseEvent));
            }),
            { signal },
        );
        surface.addEventListener(
            'dblclick',
            this.guard((e: Event) => {
                if (this.enabled) this.dispatchInput(e, (h) => h.onDoubleClick?.(e as MouseEvent));
            }),
            { signal },
        );
        surface.addEventListener('pointerdown', this.guard(this.onDown) as EventListener, { signal });
        for (const type of ['gesturestart', 'gesturechange', 'gestureend'])
            surface.addEventListener(type, this.guard(this.webkitGesture), { signal, passive: false });
        surface.addEventListener('pointermove', this.guard(this.onMove) as EventListener, { signal });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            surface.addEventListener(type, this.guard(this.onEnd) as EventListener, { signal });
        }
        surface.addEventListener('wheel', this.guard(this.onWheel) as EventListener, {
            signal,
            passive: false,
        });
        surface.addEventListener(
            'contextmenu',
            this.guard((e: Event) => {
                if (this.enabled) {
                    this.dispatchInput(e, (h) => h.onContextMenu?.(e as MouseEvent));
                    e.preventDefault();
                }
            }),
            { signal },
        );
        // A detached capture target can receive its loss notification on Document.
        element.ownerDocument?.addEventListener?.(
            'lostpointercapture',
            this.guard((event: Event) => {
                if (
                    event.target === element.ownerDocument &&
                    !element.isConnected &&
                    this.contacts.has((event as PointerEvent).pointerId)
                )
                    this.cancelInput('lostpointercapture');
            }),
            { signal },
        );
        const root = element.getRootNode();
        root.addEventListener('keydown', this.trackControl as EventListener, {
            signal,
            capture: true,
        });
        root.addEventListener('keyup', this.trackControl as EventListener, {
            signal,
            capture: true,
        });
        element.ownerDocument?.defaultView?.addEventListener('blur', this.guard(this.onBlur), { signal });
    }

    /** Detach all input sources and release captures without touching the camera. */
    disconnect() {
        this.connection?.abort();
        this.connection = undefined;
        this.stopListenToKeyEvents();
        this.controlPressed = false;
        const element = this.domElement;
        if (element) {
            element.style.touchAction = this.originalTouchAction;
            element.style.cursor = this.originalCursor;
        }
        try {
            this.cancelInput('disconnect');
        } finally {
            if (!this.connection) this.domElement = null;
        }
    }

    /** Release DOM resources. The same instance can be connected again. */
    dispose() {
        this.disconnect();
    }

    /** Start handling the configured arrow keys on a specific input source. */
    listenToKeyEvents(element: HTMLElement | Window) {
        this.stopListenToKeyEvents();
        this.keyboard = new AbortController();
        element.addEventListener(
            'keyup',
            this.guard((e: Event) => {
                if (this.enabled) this.dispatchInput(e, (h) => h.onKeyUp?.(e as KeyboardEvent));
            }),
            { signal: this.keyboard.signal },
        );
        element.addEventListener('keydown', this.guard(this.onKey) as EventListener, {
            signal: this.keyboard.signal,
        });
    }

    /** Detach the optional keyboard source. */
    stopListenToKeyEvents() {
        this.keyboard?.abort();
        this.keyboard = undefined;
    }

    /** Distinguish a physical Ctrl key from a trackpad's synthetic Ctrl+wheel. */
    private trackControl = (event: KeyboardEvent) => {
        if (event.key === 'Control') this.controlPressed = event.type === 'keydown';
    };

    /** Convert arrow keys to the same screen-space motion used by pointer input. */
    private onKey = (event: KeyboardEvent) => {
        if (!this.enabled || !this.domElement) return;
        if (this.dispatchInput(event, (h) => h.onKeyDown?.(event)) || this.owner) return;
        const x = Number(event.code === this.keys.LEFT) - Number(event.code === this.keys.RIGHT);
        const y = Number(event.code === this.keys.UP) - Number(event.code === this.keys.BOTTOM);
        if (!x && !y) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey) {
            if (!this.enableRotate) return;
            this.turn(x, y, this.keyRotateSpeed);
        } else {
            if (!this.enablePan) return;
            this.panX += x * this.keyPanSpeed;
            this.panY += y * this.keyPanSpeed;
        }
        event.preventDefault();
        this.update();
    };

    /** Resolve remapped mouse buttons and the standard rotate/pan modifier swap. */
    private button(event: PointerEvent): Action | undefined {
        const pressed =
            (event.shiftKey ? modifierBits.Shift : 0) |
            (event.ctrlKey ? modifierBits.Control : 0) |
            (event.altKey ? modifierBits.Alt : 0) |
            (event.metaKey ? modifierBits.Meta : 0);
        const swap = matchesModifier(this.panModifier, pressed);
        if (event.button === 0 && this.enableRoll && matchesModifier(this.rollModifier, pressed)) {
            if (swap && !this.warnedModifierConflict) {
                this.warnedModifierConflict = true;
                console.warn('CelestiaControls: panModifier and rollModifier overlap. Roll takes priority.');
            }
            return 'roll';
        }
        if (pressed && !swap) return;
        const code = [this.mouseButtons.LEFT, this.mouseButtons.MIDDLE, this.mouseButtons.RIGHT][event.button];
        if (code === MOUSE.DOLLY) return this.enableZoom ? 'dolly' : undefined;
        if (code !== MOUSE.ROTATE && code !== MOUSE.PAN) return;
        if ((code === MOUSE.ROTATE) !== swap) return this.enableRotate ? 'rotate' : undefined;
        return this.enablePan ? 'pan' : undefined;
    }

    /** Rebase pinch and translation whenever the touch count changes. */
    private touchAction(): Action | undefined {
        if (this.contacts.size === 1) {
            if (this.touches.ONE === TOUCH.ROTATE && this.enableRotate) return 'rotate';
            if (this.touches.ONE === TOUCH.PAN && this.enablePan) return 'pan';
        }
        if (this.contacts.size === 2) {
            const [a, b] = this.contacts.values();
            this.pinchSpan = Math.hypot(a.x - b.x, a.y - b.y);
            this.pinchMetric = this.zoomMetric;
            if (this.enableRoll && this.enableTouchRoll) {
                const { center, vector, diameter } = this.geometry();
                this.startTransform('touch', center, vector, diameter);
            }
            if (this.touches.TWO === TOUCH.DOLLY_PAN && (this.enableZoom || this.enablePan)) return 'dollyPan';
            if (this.touches.TWO === TOUCH.DOLLY_ROTATE && (this.enableZoom || this.enableRotate)) return 'dollyRotate';
            if (this.transform) return 'roll';
        }
    }

    /** Begin or transition an interaction, retaining the first touch for a later pinch. */
    private onDown = (event: PointerEvent) => {
        if (!this.enabled || this.contacts.has(event.pointerId)) return;
        const revision = this.revision;
        if (this.transform?.data.source === 'trackpad') {
            this.endTransform('additional-pointer');
            if (this.revision !== revision) return;
            this.finish();
            if (this.revision !== revision) return;
        }
        this.flushTouch();
        if (revision !== this.revision) return;
        const touch = event.pointerType === 'touch';
        const button = touch ? undefined : this.button(event);
        if (touch && !this.owner && this.contacts.size && this.contacts.values().next().value?.pointerType !== 'touch')
            return;
        if (!touch && (this.contacts.size || (!button && !this.handlers.length))) return;
        const contact = {
            x: event.clientX,
            y: event.clientY,
            startX: event.clientX,
            startY: event.clientY,
            pointerType: event.pointerType,
            pressure: event.pressure,
        };
        const handoff = this.owner?.capturePolicy === 'single-pointer';
        if (handoff) {
            const previous = this.owner;
            this.owner = undefined;
            previous?.handler.onGestureCancel?.({ ...this.snapshot(), captured: true, reason: 'additional-pointer' });
            if (revision !== this.revision || !this.contacts.size) return;
        }
        this.contacts.set(event.pointerId, contact);
        const handled = this.pointer('onPointerDown', event);
        if (revision !== this.revision || !this.contacts.has(event.pointerId)) return;
        if (!this.owner && (handled || (!touch && !button))) {
            this.contacts.delete(event.pointerId);
            if (handoff) {
                this.notify('onGestureStart');
                if (revision === this.revision) this.beginTouch();
            }
            return;
        }
        if (!this.capture(this.domElement!, event.pointerId)) {
            this.cancelInput('capture-failed');
            return;
        }
        this.notify(this.contacts.size === 1 || handoff ? 'onGestureStart' : 'onGestureChange');
        if (revision !== this.revision || this.owner || !this.contacts.size) return;
        if (this.transform) this.endTransform('additional-pointer');
        if (revision !== this.revision) return;
        if (touch) return this.beginTouch();
        this.action = button;
        if (button === 'roll') {
            const { center, vector } = this.geometry();
            this.startTransform('mouse', center, vector);
        }
        if (revision !== this.revision || !this.contacts.size) return;
        if (this.action === 'dolly') this.setAnchor(event.clientX, event.clientY);
        this.begin(false);
    };

    private beginTouch() {
        // Starting a two-finger transform can call a tool that cancels the gesture.
        const revision = this.revision;
        const action = this.touchAction();
        if (revision !== this.revision) return;
        this.action = action;
        this.begin(true);
    }

    /** Contact count changes update the mode without opening another gesture. */
    private begin(touch: boolean) {
        if (!this.action) {
            this.state = -1;
            return;
        }
        if (this.action === 'roll') this.state = 7;
        else if (this.action === 'dolly') this.state = MOUSE_STATE.dolly;
        else if (touch) this.state = TOUCH_STATE[this.action];
        else this.state = this.action === 'pan' ? MOUSE_STATE.pan : MOUSE_STATE.rotate;
        if (this.gesture) return;
        this.gesture = true;
        if (this.style === 'grab') this.refreshCursor();
        this.dispatchEvent({ type: 'start' });
    }

    /** Convert screen displacement to angular displacement with equal X and Y gain. */
    private turn(dx: number, dy: number, speed: number) {
        const height = this.domElement?.clientHeight;
        if (!height) return;
        this.left += (TURN * speed * dx) / height;
        this.up += (TURN * speed * dy) / height;
    }

    /** Read the ordered diameter from stable contact IDs, or the radial vector
     * from the surface center for a mouse. Anchors always use local CSS pixels. */
    private geometry() {
        const rect = this.domElement!.getBoundingClientRect();
        const [a, b] = this.contacts.values();
        if (b) {
            const vector = { x: b.x - a.x, y: b.y - a.y };
            return {
                center: { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top },
                vector,
                diameter: Math.hypot(vector.x, vector.y),
            };
        }
        const center = { x: a.x - rect.left, y: a.y - rect.top };
        return { center, vector: { x: center.x - rect.width / 2, y: center.y - rect.height / 2 }, diameter: undefined };
    }

    private startTransform(source: TransformGesture['source'], center: Point, vector?: Point, diameter?: number) {
        const data: TransformGesture = {
            source,
            centerSource: source === 'touch' ? 'contacts' : 'cursor',
            startCenter: center,
            previousCenter: center,
            center,
            translation: { x: 0, y: 0 },
            deltaTranslation: { x: 0, y: 0 },
            rotation: 0,
            deltaRotation: 0,
            scale: 1,
            deltaScale: 1,
            startDiameter: diameter,
            diameter,
        };
        this.transform = { data, vector, rolling: source !== 'touch', metric: this.zoomMetric, thresholdOrigin: 0 };
        // A new anchor must not inherit movement from a previous drag.
        this.clearMotion();
        for (const entry of this.handlers) {
            if (this.handlers.includes(entry)) entry.handler.onTransformStart?.(data);
            if (this.transform?.data !== data) break;
        }
    }

    private endTransform(reason?: GestureCancelReason, pendingErrors?: unknown[]) {
        const transform = this.transform;
        if (!transform) return;
        const errors = pendingErrors ?? [];
        this.transform = undefined;
        if (this.touchFrame !== undefined) {
            const id = this.touchFrame;
            this.touchFrame = undefined;
            attempt(errors, () => this.domElement?.ownerDocument.defaultView?.cancelAnimationFrame(id));
        }
        for (const { handler } of this.handlers) {
            attempt(errors, () => {
                if (reason) handler.onTransformCancel?.({ ...transform.data, reason });
                else handler.onTransformEnd?.(transform.data);
            });
        }
        if (!pendingErrors) reportErrors(errors);
    }

    /** Coalesce both contacts before measuring twist. Flush a final pending pair on release. */
    private flushTouch = this.guard<number | void>(() => {
        if (this.touchFrame === undefined) return;
        this.domElement?.ownerDocument.defaultView?.cancelAnimationFrame(this.touchFrame);
        this.touchFrame = undefined;
        if (this.transform?.data.source === 'touch') this.measureTransform();
    });

    private measureTransform() {
        const state = this.transform!;
        const { center, vector, diameter } = this.geometry();
        const last = state.vector!;
        let delta = 0;
        if (diameter === undefined && this.mouseRollMode === 'horizontal') {
            delta = (TURN * (center.x - state.data.center.x)) / (this.domElement?.clientHeight || 1);
        } else {
            const min = diameter === undefined ? this.rollDeadZone : MIN_SPAN;
            // Test the whole segment: a fast drag can cross the center between samples.
            const dx = vector.x - last.x,
                dy = vector.y - last.y;
            const t = Math.max(0, Math.min(1, -(last.x * dx + last.y * dy) / (dx * dx + dy * dy || 1)));
            if (Math.hypot(last.x + t * dx, last.y + t * dy) > min) {
                delta = Math.atan2(last.x * vector.y - last.y * vector.x, last.x * vector.x + last.y * vector.y);
            }
        }
        state.vector = vector;
        const start = state.data.startDiameter;
        const scale =
            diameter !== undefined && start && start >= MIN_SPAN && diameter >= MIN_SPAN
                ? diameter / start
                : state.data.scale;
        this.applyTransform(center, delta, scale, diameter);
    }

    private applyTransform(center: Point, deltaRotation: number, scale: number, diameter?: number) {
        const state = this.transform!;
        const prev = state.data;
        const deltaTranslation = { x: center.x - prev.center.x, y: center.y - prev.center.y };
        const data: TransformGesture = {
            ...prev,
            previousCenter: prev.center,
            center,
            diameter,
            translation: { x: center.x - prev.startCenter.x, y: center.y - prev.startCenter.y },
            deltaTranslation,
            rotation: prev.rotation + deltaRotation,
            deltaRotation,
            scale,
            deltaScale: scale / prev.scale,
        };
        state.data = data;
        const registrations = this.handlers;
        for (const entry of registrations) {
            if (registrations !== this.handlers && !this.handlers.includes(entry)) continue;
            const result = entry.handler.onTransform?.(data);
            if (this.transform !== state) return;
            if (result === InputResult.Consume) {
                state.thresholdOrigin = data.rotation;
                state.metric = this.zoomMetric * scale ** this.zoomSpeed;
                if (diameter !== undefined) {
                    this.pinchMetric = this.zoomMetric;
                    this.pinchSpan = diameter;
                }
                return;
            }
        }
        const { source } = data;
        const dx = deltaTranslation.x,
            dy = deltaTranslation.y;
        if (!state.rolling && Math.abs(data.rotation - state.thresholdOrigin) >= this.rollThreshold) {
            state.rolling = true;
            deltaRotation = data.rotation - state.thresholdOrigin;
        }
        if (state.rolling && this.enableRoll) this.pendingRoll += deltaRotation * this.rollSpeed;
        const policy =
            (source === 'touch'
                ? this.touchRollPivot
                : source === 'mouse'
                  ? this.mouseRollPivot
                  : this.trackpadRollPivot) ?? this.rollPivot;
        const rect = this.domElement!.getBoundingClientRect();
        const ndc = (p: Point) => ({ x: (2 * p.x) / (rect.width || 1) - 1, y: 1 - (2 * p.y) / (rect.height || 1) });
        if (policy !== 'target') {
            const fixed = policy === 'custom' ? this.customRollPivot : data.startCenter;
            const follow = policy === 'follow' && this.enablePan;
            this.pivot = { from: ndc(follow ? prev.center : fixed), to: ndc(follow ? center : fixed) };
        }
        if (source === 'touch') {
            if (this.enableZoom && (this.action === 'dollyPan' || this.action === 'dollyRotate')) this.pinch();
            if (this.action === 'dollyRotate' && this.enableRotate) this.turn(dx, dy, this.rotateSpeed);
            if (this.action === 'dollyPan' && this.enablePan && policy !== 'follow') {
                this.panX += dx * this.panSpeed;
                this.panY += dy * this.panSpeed;
            }
        } else if (source === 'trackpad' && this.enableZoom) {
            this.scale = state.metric / this.zoomMetric / scale ** this.zoomSpeed;
            this.setAnchor(center.x + rect.left, center.y + rect.top);
        }
        this.update();
    }

    /** WebKit exposes cumulative clockwise degrees and scale, not physical contacts.
     * Direct touch owns the gesture whenever Pointer Events are present. */
    private webkitGesture = (event: Event) => {
        if (!this.enabled || this.contacts.size || !this.domElement) return;
        const e = event as Event & { rotation: number; scale: number; clientX: number; clientY: number };
        const rect = this.domElement.getBoundingClientRect();
        const center = {
            x: Number.isFinite(e.clientX) ? e.clientX - rect.left : rect.width / 2,
            y: Number.isFinite(e.clientY) ? e.clientY - rect.top : rect.height / 2,
        };
        if (event.type === 'gesturestart') {
            if (!this.enableRoll || !this.enableTrackpadRoll || this.transform) return;
            event.preventDefault();
            this.startTransform('trackpad', center);
            if (!this.transform) return;
            this.action = 'roll';
            this.begin(false);
        } else if (this.transform?.data.source === 'trackpad') {
            event.preventDefault();
            if (event.type === 'gestureend') {
                this.endTransform();
                this.finish();
            } else {
                const angle = ((e.rotation || 0) * Math.PI) / 180;
                const diff = angle - this.transform.data.rotation;
                this.applyTransform(center, Math.atan2(Math.sin(diff), Math.cos(diff)), e.scale > 0 ? e.scale : 1);
            }
        }
    };

    /** Use an absolute pinch ratio so crossing a zoom limit does not lose the baseline. */
    private pinch() {
        const [a, b] = this.contacts.values();
        const span = Math.hypot(a.x - b.x, a.y - b.y);
        if (span < MIN_SPAN) return;
        if (this.pinchSpan < MIN_SPAN) {
            this.pinchSpan = span;
            this.pinchMetric = this.zoomMetric;
        }
        this.setAnchor((a.x + b.x) / 2, (a.y + b.y) / 2);
        this.scale = (this.pinchMetric / this.zoomMetric) * (this.pinchSpan / span) ** this.zoomSpeed;
    }

    /** Process each captured pointer once. The centroid moves by delta / contact count. */
    private onMove = (event: PointerEvent) => {
        const point = this.contacts.get(event.pointerId);
        if (!point) {
            if (!event.buttons) this.pointer('onHover', event);
            return;
        }
        const consumed = this.pointer('onPointerMove', event);
        if (this.contacts.get(event.pointerId) !== point) return;
        point.pressure = event.pressure;
        const dx = (event.clientX - point.x) / this.contacts.size;
        const dy = (event.clientY - point.y) / this.contacts.size;
        point.x = event.clientX;
        point.y = event.clientY;
        if (consumed || this.owner || !this.enabled || !this.action || (!dx && !dy)) return;
        if (this.transform) {
            const win = this.domElement?.ownerDocument.defaultView;
            if (this.transform.data.source === 'touch' && win?.requestAnimationFrame) {
                this.touchFrame ??= win.requestAnimationFrame(this.flushTouch);
            } else this.measureTransform();
            return;
        }
        const mode = this.action;
        if (mode === 'dolly' && this.enableZoom) this.wheelScale(dy);
        if ((mode === 'dollyRotate' || mode === 'dollyPan') && this.enableZoom) this.pinch();
        if ((mode === 'rotate' || mode === 'dollyRotate') && this.enableRotate) {
            this.turn(dx, dy, this.rotateSpeed);
        }
        if ((mode === 'pan' || mode === 'dollyPan') && this.enablePan) {
            this.panX += dx * this.panSpeed;
            this.panY += dy * this.panSpeed;
        }
        this.update();
    };

    /** Remove a contact once even when lostpointercapture follows pointerup. */
    private onEnd = (event: PointerEvent) => {
        const point = this.contacts.get(event.pointerId);
        if (!point) return;
        const revision = this.revision;
        const mouseRotation =
            point.pointerType === 'mouse' && !this.owner && (this.action === 'rotate' || this.action === 'roll');
        // Capture can end before pointerup. A released mouse should coast, while
        // losing capture mid-drag or cancelling a tool still aborts the gesture.
        const released = mouseRotation && event.type === 'lostpointercapture' && event.buttons === 0;
        if (event.type !== 'pointerup' && !released) {
            this.pointer('onPointerCancel', event);
            if (revision !== this.revision) return;
            this.cancelInput(event.type === 'pointercancel' ? 'pointercancel' : 'lostpointercapture');
            return;
        }
        this.flushTouch();
        if (revision !== this.revision) return;
        if (!mouseRotation) this.endTransform();
        if (revision !== this.revision) return;
        const consumed = this.pointer('onPointerUp', event);
        if (revision !== this.revision || !this.contacts.has(event.pointerId)) return;
        // Only pointerup supplies a reliable final position. Roll needs the
        // contact and its previous radial vector until the last arc is measured.
        if (mouseRotation && event.type === 'pointerup' && !consumed) {
            const dx = event.clientX - point.x;
            const dy = event.clientY - point.y;
            if (dx || dy) {
                if (this.transform?.data.source === 'mouse') {
                    point.x = event.clientX;
                    point.y = event.clientY;
                    this.measureTransform();
                } else if (this.action === 'rotate' && this.enableRotate) {
                    this.turn(dx, dy, this.rotateSpeed);
                    this.update();
                }
            }
        }
        if (revision !== this.revision) return;
        if (mouseRotation) this.endTransform();
        if (revision !== this.revision || this.contacts.get(event.pointerId) !== point) return;
        this.release(this.domElement!, event.pointerId);
        this.contacts.delete(event.pointerId);
        if (this.owner && !this.contacts.size) {
            const previous = this.owner;
            this.owner = undefined;
            previous.handler.onGestureEnd?.({ pointers: [], pointerCount: 0, captured: true });
            return;
        }
        this.notify(this.contacts.size ? 'onGestureChange' : 'onGestureEnd');
        if (revision !== this.revision || this.owner) return;
        if (this.contacts.size) this.beginTouch();
        else this.finish();
    };

    /** End a gesture once, keeping any remaining inertia. */
    private finish() {
        const active = this.gesture;
        this.gesture = false;
        this.action = undefined;
        this.state = -1;
        this.anchor = undefined;
        if (this.connection && this.style === 'grab') this.refreshCursor();
        if (active) this.dispatchEvent({ type: 'end' });
    }

    private capture(element: Surface, id: number) {
        try {
            element.setPointerCapture(id);
            return element.hasPointerCapture(id);
        } catch (error) {
            if (error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'InvalidStateError'))
                return false;
            throw error;
        }
    }

    private release(element: Surface, id: number) {
        try {
            if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
        } catch (error) {
            // An inactive pointer has already been implicitly released.
            if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
        }
    }

    /** Finish every cleanup step even if a host callback or DOM operation fails. */
    protected cancelInput(reason: GestureCancelReason = 'reset') {
        if (this.cancelling) return;
        this.cancelling = true;
        this.revision++;
        const element = this.domElement;
        const handlers = this.owner ? [this.owner] : this.handlers;
        const errors: unknown[] = [];
        try {
            let data: GestureInput | undefined;
            if (element && handlers.length && this.contacts.size)
                attempt(errors, () => {
                    data = this.snapshot();
                });
            if (element) for (const id of this.contacts.keys()) attempt(errors, () => this.release(element, id));
            this.contacts.clear();
            this.owner = undefined;
            this.clearMotion();
            this.endTransform(reason, errors);
            if (data) {
                const event = { ...data, reason };
                for (const { handler } of handlers) attempt(errors, () => handler.onGestureCancel?.(event));
            }
            attempt(errors, () => this.finish());
        } finally {
            this.cancelling = false;
        }
        reportErrors(errors);
    }

    /** Avoid stuck modifier keys after switching tabs. */
    private onBlur = () => {
        this.controlPressed = false;
        const errors: unknown[] = [];
        attempt(errors, () => this.cancelInput('blur'));
        for (const { handler } of this.handlers) attempt(errors, () => handler.onBlur?.());
        reportErrors(errors);
    };

    /** Convert a client point into normalized device coordinates for cursor zoom. */
    private setAnchor(x: number, y: number) {
        if (!this.zoomToCursor || !this.domElement) return;
        const rect = this.domElement.getBoundingClientRect();
        if (rect.width && rect.height) {
            this.anchor = {
                x: (2 * (x - rect.left)) / rect.width - 1,
                y: 1 - (2 * (y - rect.top)) / rect.height,
            };
        }
    }

    /** Convert signed wheel distance into a multiplicative dolly factor. */
    private wheelScale(pixels: number) {
        this.scale = ZOOM_STEP ** ((-pixels * this.zoomSpeed) / 100);
    }

    /** Normalize line/page units while preserving fractional trackpad movement. */
    private onWheel = (event: WheelEvent) => {
        const revision = this.revision;
        if (!this.enabled || this.dispatchInput(event, (h) => h.onWheel?.(event))) return;
        if (this.owner) {
            event.preventDefault();
            return;
        }
        if (!this.enableZoom || this.gesture) return;
        event.preventDefault();
        const unit = event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? PAGE : 1;
        const gain = event.ctrlKey && !this.controlPressed ? PINCH_GAIN : 1;
        const errors: unknown[] = [];
        attempt(errors, () => {
            this.dispatchEvent({ type: 'start' });
            if (revision !== this.revision) return;
            this.setAnchor(event.clientX, event.clientY);
            this.wheelScale(event.deltaY * unit * gain);
            this.update();
        });
        attempt(errors, () => this.dispatchEvent({ type: 'end' }));
        reportErrors(errors);
    };

    /** Pan by screen pixels. */
    pan(deltaX: number, deltaY: number) {
        this.panX += deltaX;
        this.panY += deltaY;
        this.update();
    }

    /** Multiply perspective distance or inverse orthographic zoom. */
    dollyIn(scale: number) {
        this.scale = scale;
        this.update();
    }
    /** Apply the reciprocal of dollyIn's scale. */
    dollyOut(scale: number) {
        this.dollyIn(1 / scale);
    }
    /** Orbit left by radians. */
    rotateLeft(angle: number) {
        this.left += angle;
        this.update();
    }
    /** Orbit up by radians, including through either pole. */
    rotateUp(angle: number) {
        this.up += angle;
        this.update();
    }

    /** Turn the visible scene clockwise by radians, independent of input bindings. */
    roll(angle: number) {
        this.pendingRoll += angle;
        this.update();
    }

    /** Discard residual rotation, translation and zoom. */
    private clearMotion() {
        this.pendingRoll = 0;
        this.pivot = undefined;
        this.left = this.up = this.panX = this.panY = 0;
        this.scale = 1;
        this.anchor = undefined;
    }

    /** Integrate the unconsumed fraction of the input over elapsed seconds. */
    update(deltaTime: number | null = null): boolean {
        const dt = deltaTime === null ? 1 / FPS : Number.isFinite(deltaTime) ? Math.max(0, deltaTime) : 0;
        const factor = Math.min(1, Math.max(0, this.dampingFactor));
        const decay = this.damping && factor > 0 ? (1 - factor) ** (dt * FPS) : 0;
        const step = this.frame;
        step.roll = this.pendingRoll * (1 - decay);
        this.pendingRoll *= decay;
        if (Math.abs(this.pendingRoll) < ANGLE_EPSILON) this.pendingRoll = 0;
        step.pivot = this.pivot;
        if (this.pivot) this.pivot = this.pendingRoll ? { from: this.pivot.to, to: this.pivot.to } : undefined;
        step.left = this.left * (1 - decay);
        step.up = this.up * (1 - decay);
        step.panX = this.panX * (1 - decay);
        step.panY = this.panY * (1 - decay);
        if (this.autoRotate && !this.gesture && !this.owner) step.left += (TURN * this.autoRotateSpeed * dt) / 60;
        step.scale = Number.isFinite(this.scale) && this.scale > 0 ? this.scale : 1;
        step.anchor = this.zoomToCursor && !step.pivot ? this.anchor : undefined;
        this.left *= decay;
        this.up *= decay;
        this.panX *= decay;
        this.panY *= decay;
        if (Math.abs(this.left) + Math.abs(this.up) < ANGLE_EPSILON) this.left = this.up = 0;
        if (Math.abs(this.panX) + Math.abs(this.panY) < PAN_EPSILON) this.panX = this.panY = 0;
        this.scale = 1;
        if (this.action !== 'dolly') this.anchor = undefined;
        const changed = this.applyFrame(step);
        if (changed) this.dispatchEvent({ type: 'change' });
        return changed;
    }
}
