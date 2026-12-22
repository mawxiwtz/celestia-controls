/** SPDX-License-Identifier: MIT */
import { CelestiaControlsCore, type CelestiaFrame, type CelestiaOrbitOptions } from './core.js';
export { InputResult } from './core.js';
export type * from './core.js';

export type Vec3 = [number, number, number];
type Point = readonly [number, number, number];
export interface CelestiaControlsOptions extends CelestiaOrbitOptions {
    /** Initial camera target and center of the permitted target region. */
    target?: Point;
    cursor?: Point;
    /** Local forward is -Z for right-handed cameras and +Z for left-handed cameras. */
    handedness?: 'right' | 'left';
    /** Map the near plane to 1 and the far plane to 0. */
    reversedZ?: boolean;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
// Match the three.js adapter's cutoff for unstable ground-plane intersections.
const HORIZON = Math.sin((20 * Math.PI) / 180);
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const add = (a: Point, b: Point, k = 1): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const unit = (v: Point): Vec3 => {
    const length = Math.hypot(...v);
    if (!length || !Number.isFinite(length)) throw new RangeError('Invalid camera direction');
    return [v[0] / length, v[1] / length, v[2] / length];
};
function perpendicular(up: Point, back: Point) {
    const r = cross(up, back);
    if (dot(r, r) > 1e-20) return unit(r);
    return unit(cross(Math.abs(back[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], back));
}
// Rodrigues rotation transports both the view direction and the local up axis.
function turn(v: Point, axis: Point, angle: number): Vec3 {
    const c = Math.cos(angle);
    const axial = dot(axis, v) * (1 - c);
    const tangent = cross(axis, v);
    const s = Math.sin(angle);
    return [
        v[0] * c + axis[0] * axial + tangent[0] * s,
        v[1] * c + axis[1] * axial + tangent[1] * s,
        v[2] * c + axis[2] * axial + tangent[2] * s,
    ];
}
function transform(m: Float64Array, v: Point): Vec3 {
    const row = (i: number) => m[i] * v[0] + m[i + 4] * v[1] + m[i + 8] * v[2] + m[i + 12];
    const w = row(3);
    if (!w) throw new RangeError('Point at infinity');
    return [row(0) / w, row(1) / w, row(2) / w];
}

/** WebGPU camera with column-major matrices and NDC depth [0, 1]. */
export abstract class CelestiaCamera {
    private readonly initialPosition: Vec3 = [0, 0, 5];
    position: Vec3 = this.initialPosition;
    target: Vec3 = [0, 0, 0];
    up: Vec3 = [0, 1, 0];
    zoom = 1;
    reversedZ = false;
    private convention: 'right' | 'left' = 'right';
    abstract readonly projection: 'perspective' | 'orthographic';
    abstract readonly zoomMode: 'dolly' | 'zoom';

    readonly viewMatrix = new Float32Array(16);
    readonly projectionMatrix = new Float32Array(16);
    readonly viewProjectionMatrix = new Float32Array(16);
    readonly inverseViewProjectionMatrix = new Float32Array(16);
    // Keep CPU picking accurate even when far/near is large.
    private readonly worldToClip = new Float64Array(16);
    private readonly clipToWorld = new Float64Array(16);
    private width = 1;
    private height = 1;
    private revision = 0;
    private readonly state = new Float64Array(20);
    private readonly projectionState = this.state.subarray(16);
    private readonly last = new Float64Array(this.state.length);

    protected constructor(
        public near: number,
        public far: number,
    ) {}

    get handedness() {
        return this.convention;
    }
    set handedness(value: 'right' | 'left') {
        if (value === this.convention) return;
        // Mirror only the untouched default eye. User coordinates are already in the chosen system.
        const p = this.position;
        if (p === this.initialPosition && p[0] === 0 && p[1] === 0 && p[2] === 5 * this.zSign) p[2] = -p[2];
        this.convention = value;
    }
    get zSign() {
        return this.handedness === 'right' ? 1 : -1;
    }
    get viewportWidth() {
        return this.width;
    }
    get viewportHeight() {
        return this.height;
    }
    /** CSS pixels for pointer-to-world conversion. Orthographic bounds stay explicit. */
    setViewport(width: number, height: number) {
        if (!(width > 0 && height > 0 && Number.isFinite(width + height))) throw new RangeError('Invalid viewport');
        this.width = width;
        this.height = height;
        this.resizeProjection(width / height);
        this.updateMatrices();
    }
    protected resizeProjection(_aspect: number) {}

    /** World-space extents in the camera plane at a given distance from the eye. */
    abstract getViewBounds(distance: number): {
        halfWidth: number;
        halfHeight: number;
        centerX: number;
        centerY: number;
    };

    /** World to NDC, without clipping or testing visibility. */
    project(worldPosition: Point) {
        return transform(this.worldToClip, worldPosition);
    }
    /** NDC to world. Depth at near is 1 with reversedZ, otherwise 0. */
    unproject(ndcPosition: Point) {
        return transform(this.clipToWorld, ndcPosition);
    }
    /** Unit world ray from the eye (perspective) or near plane (orthographic). */
    getRay(ndcX: number, ndcY: number) {
        const origin: Vec3 =
            this.projection === 'perspective'
                ? [...this.position]
                : this.unproject([ndcX, ndcY, this.reversedZ ? 1 : 0]);
        const direction = unit(add(this.unproject([ndcX, ndcY, 0.5]), origin, -1));
        return { origin, direction };
    }

    /** Version also tracks explicit camera updates between controls frames. */
    get version() {
        return this.revision;
    }
    /** Include in-place edits to the public vectors in change detection. */
    get needsUpdate() {
        const state = this.state;
        state.set(this.position, 0);
        state.set(this.target, 3);
        state.set(this.up, 6);
        state[9] = this.near;
        state[10] = this.far;
        state[11] = this.width;
        state[12] = this.height;
        state[13] = this.zoom;
        state[14] = this.zSign;
        state[15] = +this.reversedZ;
        this.writeProjectionState(this.projectionState);
        return !state.every((v, i) => v === this.last[i]);
    }
    /** Record the projection parameters used to detect direct property edits. */
    protected abstract writeProjectionState(state: Float64Array): void;

    updateProjectionMatrix() {
        return this.updateMatrices();
    }

    /** Refresh all dependent transforms together, even without controls attached. */
    updateMatrices() {
        if (!this.needsUpdate) return false;
        const { position: p, target, up, near: n, far: f, zoom, zSign } = this;
        const perspective = this.projection === 'perspective';
        if (!this.state.every(Number.isFinite) || !(f > n && zoom > 0 && (perspective ? n > 0 : n >= 0)))
            throw new RangeError('Invalid camera parameters');
        const b = unit(add(p, target, -1)),
            z: Vec3 = [zSign * b[0], zSign * b[1], zSign * b[2]],
            r = perpendicular(unit(up), z),
            u = cross(z, r);
        const { halfWidth, halfHeight, centerX, centerY } = this.getViewBounds(1);
        const x = 1 / halfWidth,
            y = 1 / halfHeight;
        const dx = -centerX * x,
            dy = -centerY * y;
        // At distances start/end, NDC depth must be 0/1 respectively.
        const start = this.reversedZ ? f : n,
            end = this.reversedZ ? n : f;
        const a = -(perspective ? end : 1) / (end - start),
            d = start * a;
        const tx = -dot(r, p),
            ty = -dot(u, p),
            tz = -dot(b, p);
        // prettier-ignore
        this.viewMatrix.set([
            r[0], u[0], z[0], 0,
            r[1], u[1], z[1], 0,
            r[2], u[2], z[2], 0,
            tx, ty, zSign * tz, 1,
        ]);
        // prettier-ignore
        this.projectionMatrix.set([
            x, 0, 0, 0,
            0, y, 0, 0,
            0, 0, zSign * a, perspective ? -zSign : 0,
            dx, dy, d, perspective ? 0 : 1,
        ]);
        // Compose P*V and V^-1*P^-1 directly, including orthographic center offsets.
        const m = this.worldToClip,
            inv = this.clipToWorld;
        for (let i = 0; i < 3; i++) {
            m[4 * i] = x * r[i];
            m[4 * i + 1] = y * u[i];
            m[4 * i + 2] = a * b[i];
            m[4 * i + 3] = perspective ? -b[i] : 0;
            inv[i] = r[i] / x;
            inv[i + 4] = u[i] / y;
            inv[i + 8] = perspective ? p[i] / d : b[i] / a;
            inv[i + 12] = perspective ? (p[i] * a) / d - b[i] : p[i] - start * b[i] + centerX * r[i] + centerY * u[i];
        }
        m.set([x * tx + dx, y * ty + dy, a * tz + d, perspective ? -tz : 1], 12);
        inv[11] = perspective ? 1 / d : 0;
        inv[15] = perspective ? a / d : 1;
        this.viewProjectionMatrix.set(m);
        this.inverseViewProjectionMatrix.set(inv);
        this.last.set(this.state);
        this.revision++;
        return true;
    }
}

export class CelestiaPerspectiveCamera extends CelestiaCamera {
    readonly projection = 'perspective';
    zoomMode: 'dolly' | 'zoom' = 'dolly';

    /** Vertical field of view in degrees, width/height, and clip distances. */
    constructor(
        public fov = 45,
        public aspect = 1,
        near = 0.1,
        far = 1000,
    ) {
        super(near, far);
        this.updateMatrices();
    }
    protected override resizeProjection(aspect: number) {
        this.aspect = aspect;
    }
    protected writeProjectionState(state: Float64Array) {
        state[0] = this.fov;
        state[1] = this.aspect;
    }
    getViewBounds(distance: number) {
        if (!(this.fov > 0 && this.fov < 180 && this.aspect > 0)) throw new RangeError('Invalid perspective frustum');
        const halfHeight = (distance * Math.tan((this.fov * Math.PI) / 360)) / this.zoom;
        return { halfWidth: halfHeight * this.aspect, halfHeight, centerX: 0, centerY: 0 };
    }
}

export class CelestiaOrthographicCamera extends CelestiaCamera {
    readonly projection = 'orthographic';
    readonly zoomMode = 'zoom';

    constructor(
        public left = -1,
        public right = 1,
        public top = 1,
        public bottom = -1,
        near = 0.1,
        far = 1000,
    ) {
        super(near, far);
        this.updateMatrices();
    }
    protected writeProjectionState(state: Float64Array) {
        state[0] = this.left;
        state[1] = this.right;
        state[2] = this.top;
        state[3] = this.bottom;
    }
    getViewBounds(_distance: number) {
        const { left, right, top, bottom, zoom } = this;
        if (!(right > left && top > bottom)) throw new RangeError('Invalid orthographic frustum');
        return {
            halfWidth: (right - left) / (2 * zoom),
            halfHeight: (top - bottom) / (2 * zoom),
            centerX: (left + right) / 2,
            centerY: (top + bottom) / 2,
        };
    }
}

/** Apply orbit gestures and constraints to a caller-owned WebGPU camera. */
export class CelestiaControls<TCamera extends CelestiaCamera = CelestiaCamera> extends CelestiaControlsCore {
    minDistance = 0;
    maxDistance = Infinity;
    minZoom = 0;
    maxZoom = Infinity;
    minPolarAngle = 0;
    maxPolarAngle = Math.PI;
    minAzimuthAngle = -Infinity;
    maxAzimuthAngle = Infinity;
    cursor: Vec3 = [0, 0, 0];
    minTargetRadius = 0;
    maxTargetRadius = Infinity;
    /** False pans in the plane perpendicular to the camera's up reference. */
    screenSpacePanning = true;

    private readonly north: Vec3;
    private readonly east: Vec3;
    private readonly meridian: Vec3;
    // Screen up is projected onto the view plane. Retain the original tilt
    // separately so switching pan modes after an orbit preserves the ground plane.
    private panUp: Vec3;
    private lastUp: Vec3;
    private saved!: { position: Vec3; target: Vec3; up: Vec3; panUp: Vec3; zoom: number; roll: number; yaw?: number };
    private yaw?: number;
    private bank = 0;
    private lastVersion = -1;
    private readonly constraints = new Float64Array(13);
    private readonly lastConstraints = new Float64Array(13);

    constructor(
        readonly camera: TCamera,
        domElement: HTMLElement | SVGElement | null = null,
        options: CelestiaControlsOptions = {},
    ) {
        super();
        this.applyOrbitOptions(options);
        if (options.target) camera.target = [...options.target];
        if (options.cursor) this.cursor = [...options.cursor];
        if (options.handedness !== undefined) camera.handedness = options.handedness;
        if (options.reversedZ !== undefined) camera.reversedZ = options.reversedZ;
        this.north = unit(camera.up);
        this.panUp = this.north;
        this.lastUp = [...camera.up];
        this.east = perpendicular(this.north, [0, 0, 1]);
        this.meridian = unit(cross(this.east, this.north));
        if (domElement?.clientWidth && domElement.clientHeight)
            camera.setViewport(domElement.clientWidth, domElement.clientHeight);
        this.update(0);
        this.saveState();
        if (domElement) this.connect(domElement);
    }
    private oriented(v: Vec3): Vec3 {
        return this.camera.zSign === 1 ? v : [-v[0], -v[1], -v[2]];
    }
    getDistance() {
        return Math.hypot(...add(this.camera.position, this.camera.target, -1));
    }
    getPolarAngle() {
        return Math.acos(clamp(dot(unit(add(this.camera.position, this.camera.target, -1)), this.north), -1, 1));
    }
    getAzimuthalAngle() {
        const offset = add(this.camera.position, this.camera.target, -1);
        return Math.atan2(dot(offset, this.east), dot(offset, this.oriented(this.meridian)));
    }
    protected get zoomMetric() {
        return this.camera.zoomMode === 'zoom' ? 1 / this.camera.zoom : this.getDistance();
    }
    saveState() {
        const { position, target, up, zoom } = this.camera;
        this.saved = {
            position: [...position],
            target: [...target],
            up: [...up],
            panUp: [...this.panUp],
            zoom,
            roll: this.bank,
            yaw: this.yaw,
        };
    }
    reset() {
        this.cancelInput();
        const s = this.saved;
        this.camera.position = [...s.position];
        this.camera.target = [...s.target];
        this.camera.up = [...s.up];
        this.lastUp = [...s.up];
        this.panUp = [...s.panUp];
        this.camera.zoom = s.zoom;
        this.bank = s.roll;
        this.yaw = s.yaw;
        this.update(0);
    }
    private constrainTarget() {
        if (this.minTargetRadius === 0 && this.maxTargetRadius === Infinity) return;
        const offset = add(this.camera.target, this.cursor, -1);
        const radius = Math.hypot(...offset);
        const bounded = clamp(radius, this.minTargetRadius, this.maxTargetRadius);
        if (bounded === radius) return;
        // At the center there is no radial direction, so use the initial east axis.
        this.camera.target = radius ? add(this.cursor, offset, bounded / radius) : add(this.cursor, this.east, bounded);
    }

    /** Intersect the cursor ray with the pan plane, starting at target depth. */
    private groundPoint(point: Vec3, back: Vec3, distance: number) {
        const offset = add(point, this.camera.target, -1);
        const ray = this.camera.projection === 'perspective' ? unit(add(back, offset, -1 / distance)) : back;
        const slope = dot(ray, this.panUp);
        if (Math.abs(slope) < HORIZON || slope * dot(back, this.panUp) <= 0) return;
        return add(point, ray, -dot(offset, this.panUp) / slope);
    }

    protected applyFrame(step: CelestiaFrame) {
        const { left, up, panX, panY, scale, anchor, pivot, roll = 0 } = step;
        const camera = this.camera;
        const constraints = this.constraints;
        constraints[0] = this.minDistance;
        constraints[1] = this.maxDistance;
        constraints[2] = this.minZoom;
        constraints[3] = this.maxZoom;
        constraints[4] = this.minPolarAngle;
        constraints[5] = this.maxPolarAngle;
        constraints[6] = this.minAzimuthAngle;
        constraints[7] = this.maxAzimuthAngle;
        constraints[8] = this.minTargetRadius;
        constraints[9] = this.maxTargetRadius;
        constraints.set(this.cursor, 10);
        if (
            !left &&
            !up &&
            !panX &&
            !panY &&
            !roll &&
            scale === 1 &&
            !pivot &&
            constraints.every((v, i) => v === this.lastConstraints[i]) &&
            camera.version === this.lastVersion &&
            !camera.needsUpdate
        )
            return false;

        let distance = this.getDistance();
        let back = unit(add(camera.position, camera.target, -1));
        // Honor direct edits, including changes made in place to camera.up.
        if (camera.up.some((v, i) => v !== this.lastUp[i])) this.panUp = unit(camera.up);
        let right = perpendicular(this.screenSpacePanning ? camera.up : this.panUp, this.oriented(back)),
            vertical = cross(this.oriented(back), right);
        const transport = (axis: Vec3, angle: number) => {
            back = turn(back, axis, angle);
            vertical = turn(vertical, axis, angle);
            this.panUp = turn(this.panUp, axis, angle);
        };
        const plane = ({ x, y }: { x: number; y: number }) => {
            const b = camera.getViewBounds(distance);
            return add(add(camera.target, right, b.centerX + b.halfWidth * x), vertical, b.centerY + b.halfHeight * y);
        };
        const groundAnchor = !this.screenSpacePanning && !pivot && scale !== 1 ? anchor : undefined;
        const from = pivot?.from ?? (this.screenSpacePanning ? anchor : undefined),
            to = pivot?.to ?? from;
        const fixed = from && plane(from);
        if (panX || panY) {
            const { halfWidth, halfHeight } = camera.getViewBounds(distance);
            camera.target = add(
                add(camera.target, right, (-2 * panX * halfWidth) / camera.viewportWidth),
                this.screenSpacePanning ? vertical : this.oriented(cross(this.panUp, right)),
                (2 * panY * halfHeight) / camera.viewportHeight,
            );
        }
        const { zSign } = camera;
        const meridian = this.oriented(this.meridian);
        const bounded = this.minPolarAngle > 0 || this.maxPolarAngle < Math.PI;
        if (bounded) {
            this.yaw = undefined;
            const theta = clamp(
                Math.atan2(dot(back, this.east), dot(back, meridian)) - left,
                this.minAzimuthAngle,
                this.maxAzimuthAngle,
            );
            const phi = clamp(
                Math.acos(clamp(dot(back, this.north), -1, 1)) - up,
                Math.max(1e-6, this.minPolarAngle),
                Math.min(Math.PI - 1e-6, this.maxPolarAngle),
            );
            const radial = turn(meridian, this.north, zSign * theta);
            back = add(add([0, 0, 0], this.north, Math.cos(phi)), radial, Math.sin(phi));
            right = perpendicular(this.north, this.oriented(back));
            this.bank += roll;
            vertical = turn(cross(this.oriented(back), right), this.oriented(back), this.bank);
            this.panUp = this.bank ? vertical : this.north;
        } else if (Number.isFinite(this.minAzimuthAngle) && Number.isFinite(this.maxAzimuthAngle)) {
            // Track the pitch plane across pole crossings, independent of roll.
            const x = dot(back, this.east);
            const z = dot(back, meridian);
            let heading = this.yaw;
            if (heading === undefined || Math.abs(x * Math.cos(heading) - z * Math.sin(heading)) > 1e-10) {
                if (x * x + z * z < 1e-20) {
                    heading = Math.atan2(-dot(right, meridian), dot(right, this.east));
                } else {
                    const sign = dot(vertical, this.north) < 0 ? -1 : 1;
                    heading = Math.atan2(sign * x, sign * z);
                }
            }
            const inverted = x * Math.sin(heading) + z * Math.cos(heading) < -1e-10;
            const yaw = clamp(heading + (inverted ? left : -left), this.minAzimuthAngle, this.maxAzimuthAngle);
            this.yaw = yaw;
            if (yaw !== heading) transport(this.north, zSign * (yaw - heading));
            if (up) {
                const axis = turn(this.east, this.north, zSign * yaw);
                transport(axis, -zSign * up);
            }
        } else {
            this.yaw = undefined;
            if (left || up) {
                const axis = unit(add(add([0, 0, 0], right, -up), vertical, -left));
                const angle = zSign * Math.hypot(left, up);
                transport(axis, angle);
            }
            const az = Math.atan2(dot(back, this.east), dot(back, meridian));
            const correction = clamp(az, this.minAzimuthAngle, this.maxAzimuthAngle) - az;
            if (correction) transport(this.north, zSign * correction);
        }
        if (!bounded && roll) {
            vertical = turn(vertical, this.oriented(back), roll);
            this.panUp = vertical;
        }
        right = perpendicular(vertical, this.oriented(back));
        const optical = camera.zoomMode === 'zoom';
        // Optical zoom keeps the eye-target distance fixed. Translate both by
        // the difference between the cursor's two ground-plane intersections.
        const before = groundAnchor && plane(groundAnchor);
        const groundBefore = optical && before && this.groundPoint(before, back, distance);
        const previousDistance = distance;
        const minDistance = Math.max(1e-8, this.minDistance);
        distance = clamp(distance * (optical ? 1 : scale), minDistance, this.maxDistance);
        camera.zoom = clamp(camera.zoom / (optical ? scale : 1), Math.max(1e-8, this.minZoom), this.maxZoom);
        if (fixed && to) camera.target = add(camera.target, add(fixed, plane(to), -1));
        if (groundAnchor && groundBefore) {
            const after = this.groundPoint(plane(groundAnchor), back, distance);
            if (after) camera.target = add(camera.target, add(groundBefore, after, -1));
        } else if (!optical && before) {
            // Dolly along the cursor ray and intersect the new view axis
            // with the plane through the previous target.
            const eye = add(camera.target, back, previousDistance);
            const moved = add(eye, unit(add(before, eye, -1)), previousDistance - distance);
            const offset = add(moved, camera.target, -1);
            const tilt = dot(this.panUp, back);
            const depth = Math.abs(tilt) >= HORIZON ? dot(offset, this.panUp) / tilt : 0;
            if (depth > 1e-8) {
                camera.target = add(moved, back, -depth);
                distance = clamp(depth, minDistance, this.maxDistance);
            } else {
                // Near the horizon keep looking at the old target.
                back = unit(offset);
                distance = clamp(Math.hypot(...offset), minDistance, this.maxDistance);
            }
        }
        this.constrainTarget();
        camera.position = add(camera.target, back, distance);
        // At a pole use the screen axis for rendering but retain the pan plane.
        const atPole = Math.abs(dot(this.panUp, back)) >= 1 - 1e-14;
        camera.up = this.screenSpacePanning || atPole ? vertical : [...this.panUp];
        this.lastUp = [...camera.up];
        camera.updateMatrices();
        this.lastConstraints.set(constraints);
        const changed = camera.version !== this.lastVersion;
        this.lastVersion = camera.version;
        return changed;
    }
}
