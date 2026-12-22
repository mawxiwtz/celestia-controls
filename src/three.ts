/**
 * SPDX-License-Identifier: MIT
 * Licensed under the MIT License.
 * Usage:
 *   import { OrbitControls, InputResult } from './three.js';
 *   const controls = new OrbitControls(camera, renderer.domElement);
 *   controls.enableDamping = true;
 *   controls.dampingFactor = 0.05;
 *   // Optional Alt/Option+drag, two-finger twist and WebKit rotation:
 *   controls.enableRoll = controls.enableTouchRoll = controls.enableTrackpadRoll = true;
 *   // For a map, leave touches.TWO at DOLLY_PAN and set:
 *   controls.touchRollPivot = 'follow'; // pinch, twist and drag together
 *   controls.mouseRollPivot = 'start'; // rotate about the clicked point
 *   // Non-target pivots anchor points on the view plane through target.
 *   // For a fixed-center model keep rollPivot='target' and use TOUCH.DOLLY_ROTATE.
 *   // Optional tool, registered before the built-in camera gestures.
 *   const remove = controls.addInputHandler({
 *     onPointerDown(e) {
 *       if (e.button === 0 && selectAt(e.ndcX, e.ndcY)) return InputResult.Capture;
 *     },
 *     onPointerMove(e) { if (e.captured) moveSelection(e.x, e.y); },
 *     onPointerUp(e) { if (e.captured) commitSelection(); },
 *     onGestureCancel() { cancelSelection(); },
 *   }, { priority: 10, capturePolicy: 'single-pointer' });
 *   // In the render loop, before rendering:
 *   controls.update(deltaSeconds);
 *   // On teardown:
 *   remove();
 *   controls.dispose();
 *
 * This adapter accepts
 * three.js perspective and orthographic cameras without importing three at runtime.
 * Public controls follow OrbitControls r183. Tune input speeds on the instance,
 * min/maxDistance for perspective, min/maxZoom for orthographic, and target
 * bounds around cursor. Default polar bounds [0, PI] allow full revolutions.
 * Narrowing them requests conventional bounded orbits about the initial up axis.
 * Free drags use the moving screen axes rather than fixed world yaw. Angle
 * getters always use that initial axis, even when the view is upside down.
 */
import type { Camera, MOUSE, OrthographicCamera, PerspectiveCamera, Quaternion, TOUCH, Vector3 } from 'three';
import { CelestiaControlsCore, type CelestiaFrame, type CelestiaOrbitOptions } from './core.js';
export { InputResult } from './core.js';
export type * from './core.js';
export type { CelestiaControlsEventMap as OrbitControlsEventMap } from './core.js';

/** Numerical guards for coincident points and nearly parallel axes. */
const MIN_RADIUS = 1e-10;
const PARALLEL_SQ = 1e-20;
/** Change notification threshold and polar inset for explicitly bounded mode only. */
const CHANGE_SQ = 1e-12;
const POLAR_INSET = 1e-6;
/** Avoid unstable ground-plane intersections within 20 degrees of the horizon. */
const HORIZON = Math.sin((20 * Math.PI) / 180);
const TURN = 2 * Math.PI;

type Projection = PerspectiveCamera | OrthographicCamera;

/** Initial controls settings. Vectors are copied into the controller. */
export interface CelestiaControlsOptions extends CelestiaOrbitOptions {
    target?: Vector3;
    cursor?: Vector3;
    mouseButtons?: CelestiaControls['mouseButtons'];
    touches?: CelestiaControls['touches'];
}

/** Restrict a scalar to inclusive bounds. */
function clamp(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
}

/** Orbit an unparented camera or one directly attached to an untransformed scene. */
export class CelestiaControls<TCamera extends Camera = Camera> extends CelestiaControlsCore {
    /** Camera being controlled. Runtime projection checks use the camera's own flags. */
    object: TCamera;
    declare mouseButtons: Partial<Record<'LEFT' | 'MIDDLE' | 'RIGHT', MOUSE | null | undefined>>;
    declare touches: Partial<Record<'ONE' | 'TWO', TOUCH | null | undefined>>;

    /** Orbit center, and the independent center of the permitted target region. */
    target: Vector3;
    cursor: Vector3;
    /** Target radius limits around cursor, in world units. */
    minTargetRadius = 0;
    maxTargetRadius = Infinity;
    /** Perspective dolly limits in world units from target. */
    minDistance = 0;
    maxDistance = Infinity;
    /** Orthographic camera.zoom limits. */
    minZoom = 0;
    maxZoom = Infinity;
    /** Polar radians from the initial up vector. Narrow this interval to lock the horizon. */
    minPolarAngle = 0;
    maxPolarAngle = Math.PI;
    /** Yaw in radians. Set both bounds to finite values to constrain it. */
    minAzimuthAngle = -Infinity;
    maxAzimuthAngle = Infinity;
    /** False pans along the plane perpendicular to camera.up. */
    screenSpacePanning = true;

    /** Public reset state, plus the transported up vector needed after a pole crossing. */
    target0: Vector3;
    position0: Vector3;
    zoom0: number;
    private readonly up0: Vector3;
    /** Fixed reference for geographic angles, independent of the moving screen basis. */
    private readonly north: Vector3;
    private readonly toY: Quaternion;
    private readonly fromY: Quaternion;
    /** Per-instance scratch space, reused on every update. */
    private readonly offset: Vector3;
    private readonly pivotPoint: Vector3;
    private boundedRoll = 0;
    private savedRoll = 0;
    private yaw?: number;
    private savedYaw?: number;
    private readonly right: Vector3;
    private readonly vertical: Vector3;
    private readonly axis: Vector3;
    private readonly local: Vector3;
    private readonly rotation: Quaternion;
    /** Compare with the last emitted change so small steps accumulate. */
    private readonly lastPosition: Vector3;
    private readonly lastTarget: Vector3;
    private readonly lastOrientation: Quaternion;
    private lastZoom: number;
    private readonly lastConstraints = new Float64Array(8);

    /** Build all math objects from the supplied camera so no second three runtime is needed. */
    constructor(
        object: TCamera,
        domElement: HTMLElement | SVGElement | null = null,
        options?: CelestiaControlsOptions,
    ) {
        super();
        this.object = object;
        this.target = object.position.clone().set(0, 0, 0);
        this.cursor = this.target.clone();
        if (options) {
            this.applyOrbitOptions(options);
            if (options.target) this.target.copy(options.target);
            if (options.cursor) this.cursor.copy(options.cursor);
        }
        this.target0 = this.target.clone();
        this.position0 = object.position.clone();
        this.zoom0 = this.camera.zoom;
        this.up0 = object.up.clone();
        this.north = object.up.clone().normalize();
        if (!this.north.lengthSq()) this.north.set(0, 1, 0);
        this.offset = this.target.clone();
        this.pivotPoint = this.target.clone();
        this.right = this.target.clone();
        this.vertical = this.target.clone();
        this.axis = this.target.clone();
        this.local = this.target.clone();
        this.rotation = object.quaternion.clone();
        this.toY = this.rotation.clone().setFromUnitVectors(this.north, this.axis.set(0, 1, 0));
        this.fromY = this.toY.clone().invert();
        this.lastPosition = this.position0.clone();
        this.lastTarget = this.target.clone();
        this.lastOrientation = object.quaternion.clone();
        this.lastZoom = this.zoom0;
        if (domElement) this.connect(domElement);
        if (options) {
            // Apply constraints before saving the reset view, without advancing auto-rotation.
            this.update(0);
            this.saveState();
        } else this.update();
    }

    /** OrbitControls accepts Camera publicly and supports these two projections. */
    private get camera(): Projection {
        const camera: Camera = this.object;
        return camera as Projection;
    }

    /** Perspective dolly and orthographic zoom have inverse scale conventions. */
    protected get zoomMetric() {
        return 'isOrthographicCamera' in this.camera ? 1 / this.camera.zoom : Math.max(MIN_RADIUS, this.getDistance());
    }

    /** Measure the camera-to-target distance in world units. */
    getDistance() {
        return this.object.position.distanceTo(this.target);
    }

    /** Return the polar angle in [0, PI] relative to the original up direction. */
    getPolarAngle() {
        this.local.subVectors(this.object.position, this.target).normalize();
        return Math.acos(clamp(this.local.dot(this.north), -1, 1));
    }

    /** Return the signed longitude relative to the initial Y-up reference frame. */
    getAzimuthalAngle() {
        this.local.subVectors(this.object.position, this.target).applyQuaternion(this.toY);
        return Math.atan2(this.local.x, this.local.z);
    }

    /** Save the current view, including its roll. */
    saveState() {
        this.position0.copy(this.object.position);
        this.savedRoll = this.boundedRoll;
        this.savedYaw = this.yaw;
        this.target0.copy(this.target);
        this.up0.copy(this.object.up);
        this.zoom0 = this.camera.zoom;
    }

    /** Restore the saved view without injecting automatic rotation or residual input. */
    reset() {
        this.cancelInput();
        this.boundedRoll = this.savedRoll;
        this.yaw = this.savedYaw;
        this.target.copy(this.target0);
        this.object.position.copy(this.position0);
        this.object.up.copy(this.up0);
        this.camera.zoom = this.zoom0;
        this.camera.updateProjectionMatrix();
        this.applyFrame({ left: 0, up: 0, panX: 0, panY: 0, scale: 1 });
        this.dispatchEvent({ type: 'change' });
    }

    /** Reconstruct the screen axes. At an initial pole preserve the previous camera right. */
    private basis() {
        const up = this.object.up;
        this.right.crossVectors(up, this.offset);
        if (this.right.lengthSq() < PARALLEL_SQ) {
            this.right.set(1, 0, 0).applyQuaternion(this.object.quaternion).projectOnPlane(this.offset);
            if (this.right.lengthSq() < PARALLEL_SQ) {
                this.right.set(0, 1, 0).applyQuaternion(this.object.quaternion).projectOnPlane(this.offset);
            }
            up.crossVectors(this.offset, this.right).normalize();
        }
        this.right.normalize();
        this.vertical.crossVectors(this.offset, this.right).normalize();
    }

    /** Rotate the eye and its up reference together, never reconstructing roll from latitude. */
    private transport(axis: Vector3, radians: number) {
        this.rotation.setFromAxisAngle(axis, radians);
        this.offset.applyQuaternion(this.rotation).normalize();
        this.object.up.applyQuaternion(this.rotation).normalize();
    }

    /** Clamp longitude, including permitted intervals that cross the +/- PI seam. */
    private longitude(theta: number) {
        let min = this.minAzimuthAngle,
            max = this.maxAzimuthAngle;
        if (!Number.isFinite(min) || !Number.isFinite(max)) return theta;
        if (min < -Math.PI) min += TURN;
        if (min > Math.PI) min -= TURN;
        if (max < -Math.PI) max += TURN;
        if (max > Math.PI) max -= TURN;
        if (min <= max) return clamp(theta, min, max);
        theta = Math.atan2(Math.sin(theta), Math.cos(theta));
        return theta > (min + max) / 2 ? Math.max(min, theta) : Math.min(max, theta);
    }

    /** Only explicit polar limits use spherical coordinates to bound pitch. */
    private orbit(left: number, up: number) {
        if (this.minPolarAngle > 0 || this.maxPolarAngle < Math.PI) {
            this.yaw = undefined;
            this.local.copy(this.offset).applyQuaternion(this.toY);
            const theta = this.longitude(Math.atan2(this.local.x, this.local.z) - left);
            const phi = clamp(Math.acos(clamp(this.local.y, -1, 1)) - up, this.minPolarAngle, this.maxPolarAngle);
            const bounded = clamp(phi, POLAR_INSET, Math.PI - POLAR_INSET);
            this.offset.setFromSphericalCoords(1, bounded, theta).applyQuaternion(this.fromY);
            this.object.up.copy(this.north);
            return;
        }
        if (Number.isFinite(this.minAzimuthAngle) && Number.isFinite(this.maxAzimuthAngle)) {
            // Longitude jumps by PI at a pole. Keep the heading of the pitch
            // plane until an external camera move takes us out of that plane.
            const { x, z } = this.local.copy(this.offset).applyQuaternion(this.toY);
            let heading = this.yaw;
            if (heading === undefined || Math.abs(x * Math.cos(heading) - z * Math.sin(heading)) > 1e-10) {
                if (x * x + z * z < PARALLEL_SQ) {
                    this.local.copy(this.right).applyQuaternion(this.toY);
                    heading = Math.atan2(-this.local.z, this.local.x);
                } else {
                    const sign = this.vertical.dot(this.north) < 0 ? -1 : 1;
                    heading = Math.atan2(sign * x, sign * z);
                }
            }
            // Reverse the yaw input on the far side to retain screen-left motion.
            const inverted = x * Math.sin(heading) + z * Math.cos(heading) < -1e-10;
            const yaw = this.longitude(heading + (inverted ? left : -left));
            this.yaw = yaw;
            if (yaw !== heading) this.transport(this.north, yaw - heading);
            if (up) {
                this.axis.set(Math.cos(yaw), 0, -Math.sin(yaw)).applyQuaternion(this.fromY);
                this.transport(this.axis, -up);
            }
            return;
        }
        this.yaw = undefined;
        const angle = Math.hypot(left, up);
        if (angle > 0) {
            // One rotation about the normal to the drag, expressed in camera space.
            this.axis.copy(this.right).multiplyScalar(-up).addScaledVector(this.vertical, -left).normalize();
            this.transport(this.axis, angle);
        }
    }

    /** Translate the target by the world-space footprint of a screen displacement. */
    private translate(x: number, y: number, distance: number) {
        const element = this.domElement;
        if (!element?.clientWidth || !element.clientHeight || (!x && !y)) return;
        const camera = this.camera;
        if ('isPerspectiveCamera' in camera) {
            const units = (2 * distance * Math.tan((camera.fov * Math.PI) / 360)) / element.clientHeight;
            x *= units;
            y *= units;
        } else {
            x *= (camera.right - camera.left) / (camera.zoom * element.clientWidth);
            y *= (camera.top - camera.bottom) / (camera.zoom * element.clientHeight);
        }
        if (!this.screenSpacePanning) this.vertical.crossVectors(camera.up, this.right);
        this.target.addScaledVector(this.right, -x).addScaledVector(this.vertical, y);
    }

    /** Recenter a cursor dolly on the view plane or the configured ground plane. */
    private recenter(distance: number) {
        const camera = this.camera;
        if (this.screenSpacePanning) {
            this.target.copy(camera.position).addScaledVector(this.offset, -distance);
        } else {
            const tilt = camera.up.dot(this.offset);
            if (Math.abs(tilt) < HORIZON) {
                camera.lookAt(this.target);
                return;
            }
            const depth = this.local.subVectors(camera.position, this.target).dot(camera.up) / tilt;
            if (depth >= 0) this.target.copy(camera.position).addScaledVector(this.offset, -depth);
        }
    }

    /** Apply projection-specific zoom. Unprojection handles asymmetric frusta as well. */
    private zoom(distance: number, step: CelestiaFrame) {
        const camera = this.camera;
        const anchor = step.scale === 1 ? undefined : step.anchor;
        if (anchor) camera.updateMatrixWorld();
        if ('isPerspectiveCamera' in camera) {
            const radius = clamp(distance * step.scale, Math.max(MIN_RADIUS, this.minDistance), this.maxDistance);
            if (anchor) {
                this.local.set(anchor.x, anchor.y, 1).unproject(camera).sub(camera.position).normalize();
                camera.position.addScaledVector(this.local, distance - radius);
                this.recenter(radius);
            } else camera.position.copy(this.target).addScaledVector(this.offset, radius);
        } else {
            const zoom = clamp(camera.zoom / step.scale, Math.max(MIN_RADIUS, this.minZoom), this.maxZoom);
            if (zoom === camera.zoom) return;
            if (anchor) this.local.set(anchor.x, anchor.y, 0).unproject(camera);
            camera.zoom = zoom;
            camera.updateProjectionMatrix();
            if (anchor) {
                this.axis.set(anchor.x, anchor.y, 0).unproject(camera);
                camera.position.add(this.local.sub(this.axis));
                this.recenter(distance);
            }
        }
        if (anchor) camera.updateMatrixWorld();
    }

    /** Screen point at target depth for either projection, including off-center frusta. */
    private onTargetPlane(point: { x: number; y: number }, out: Vector3) {
        this.camera.updateMatrixWorld();
        const depth = out.copy(this.target).project(this.camera).z;
        return out.set(point.x, point.y, depth).unproject(this.camera);
    }

    /** Integrate a frame and compare against the last reported pose, allowing q and -q. */
    protected applyFrame(step: CelestiaFrame): boolean {
        const camera = this.camera;
        const constraintsUnchanged =
            this.lastConstraints[0] === this.minDistance &&
            this.lastConstraints[1] === this.maxDistance &&
            this.lastConstraints[2] === this.minZoom &&
            this.lastConstraints[3] === this.maxZoom &&
            this.lastConstraints[4] === this.minPolarAngle &&
            this.lastConstraints[5] === this.maxPolarAngle &&
            this.lastConstraints[6] === this.minAzimuthAngle &&
            this.lastConstraints[7] === this.maxAzimuthAngle;
        if (
            !step.left &&
            !step.up &&
            !step.panX &&
            !step.panY &&
            step.scale === 1 &&
            !step.pivot &&
            !step.roll &&
            constraintsUnchanged &&
            this.lastZoom === camera.zoom &&
            this.lastPosition.distanceToSquared(camera.position) <= CHANGE_SQ &&
            this.lastTarget.distanceToSquared(this.target) <= CHANGE_SQ &&
            8 * (1 - Math.abs(this.lastOrientation.dot(camera.quaternion))) <= CHANGE_SQ
        )
            return false;
        this.offset.subVectors(camera.position, this.target);
        const length = this.offset.length();
        if (length > 0) this.offset.normalize();
        else this.offset.set(0, 0, 1).applyQuaternion(camera.quaternion);
        if (step.pivot) this.onTargetPlane(step.pivot.from, this.pivotPoint);
        this.basis();
        this.translate(step.panX, step.panY, length);
        this.target.sub(this.cursor).clampLength(this.minTargetRadius, this.maxTargetRadius).add(this.cursor);
        this.orbit(step.left, step.up);
        // The camera's positive local Z points toward the eye. Rotating up
        // about it produces clockwise screen motion without moving the eye.
        let roll = step.roll ?? 0;
        if (this.minPolarAngle > 0 || this.maxPolarAngle < Math.PI) {
            this.boundedRoll = (this.boundedRoll + roll) % TURN;
            roll = this.boundedRoll;
        }
        if (roll) camera.up.projectOnPlane(this.offset).normalize().applyAxisAngle(this.offset, roll);
        const distance = clamp(length, Math.max(MIN_RADIUS, this.minDistance), this.maxDistance);
        camera.position.copy(this.target).addScaledVector(this.offset, distance);
        camera.lookAt(this.target);
        this.zoom(distance, step);
        if (step.pivot) {
            const shift = this.pivotPoint.sub(this.onTargetPlane(step.pivot.to, this.local));
            this.axis.copy(this.target);
            this.target
                .add(shift)
                .sub(this.cursor)
                .clampLength(this.minTargetRadius, this.maxTargetRadius)
                .add(this.cursor);
            camera.position.add(this.axis.subVectors(this.target, this.axis));
            camera.updateMatrixWorld();
        }
        if (
            this.lastZoom === camera.zoom &&
            this.lastPosition.distanceToSquared(camera.position) <= CHANGE_SQ &&
            this.lastTarget.distanceToSquared(this.target) <= CHANGE_SQ &&
            8 * (1 - Math.abs(this.lastOrientation.dot(camera.quaternion))) <= CHANGE_SQ
        ) {
            this.lastConstraints[0] = this.minDistance;
            this.lastConstraints[1] = this.maxDistance;
            this.lastConstraints[2] = this.minZoom;
            this.lastConstraints[3] = this.maxZoom;
            this.lastConstraints[4] = this.minPolarAngle;
            this.lastConstraints[5] = this.maxPolarAngle;
            this.lastConstraints[6] = this.minAzimuthAngle;
            this.lastConstraints[7] = this.maxAzimuthAngle;
            return false;
        }
        this.lastPosition.copy(camera.position);
        this.lastOrientation.copy(camera.quaternion);
        this.lastTarget.copy(this.target);
        this.lastZoom = camera.zoom;
        this.lastConstraints[0] = this.minDistance;
        this.lastConstraints[1] = this.maxDistance;
        this.lastConstraints[2] = this.minZoom;
        this.lastConstraints[3] = this.maxZoom;
        this.lastConstraints[4] = this.minPolarAngle;
        this.lastConstraints[5] = this.maxPolarAngle;
        this.lastConstraints[6] = this.minAzimuthAngle;
        this.lastConstraints[7] = this.maxAzimuthAngle;
        return true;
    }
}

export { CelestiaControls as OrbitControls };
