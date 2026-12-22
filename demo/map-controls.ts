import { CelestiaControlsCore, type CelestiaFrame } from '../src/core.js';

export class MapControls extends CelestiaControlsCore {
    private angle = 0;
    private magnification = 1;
    private x = 0;
    private y = 0;

    constructor(private readonly image: HTMLImageElement) {
        super();
        // Use the default right-button pan binding for left drags too.
        this.mouseButtons.LEFT = this.mouseButtons.RIGHT;
        this.touches.ONE = 1; // TOUCH.PAN; TWO defaults to DOLLY_PAN.
        this.enableRoll = this.enableTouchRoll = this.enableTrackpadRoll = true;
    }

    reset() {
        this.cancelInput();
        this.x = this.y = this.angle = 0;
        this.magnification = 1;
        this.update();
    }

    protected get zoomMetric() {
        return 1 / this.magnification;
    }

    protected applyFrame(frame: CelestiaFrame) {
        // Keep pan in screen pixels regardless of rotation or zoom.
        this.x += frame.panX;
        this.y += frame.panY;
        this.angle += frame.roll ?? 0;
        this.magnification = Math.min(12, Math.max(0.3, this.magnification / frame.scale));
        this.image.style.transform = `translate(${this.x}px, ${this.y}px) rotate(${this.angle}rad) scale(${this.magnification})`;
        return true;
    }
}
