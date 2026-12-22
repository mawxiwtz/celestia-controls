/** SPDX-License-Identifier: MIT. Usage: npm test. */
/** Supply a minimal capture-capable surface without requiring a WebGL context. */
export function surface() {
    const captures = new Set<number>();
    const root = new EventTarget();
    const canvas = Object.assign(new EventTarget(), {
        clientWidth: 800,
        clientHeight: 400,
        ownerDocument: root,
        style: { cursor: 'pointer', touchAction: 'pan-y' },
        getRootNode: () => root,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
        setPointerCapture: (id: number) => captures.add(id),
        hasPointerCapture: (id: number) => captures.has(id),
        releasePointerCapture: (id: number) => captures.delete(id),
    }) as unknown as HTMLCanvasElement;
    const emit = (type: string, fields: object) =>
        canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
    const pointer = (type: string, x: number, y: number, id = 0, button = 0) =>
        emit(type, {
            clientX: x,
            clientY: y,
            pointerId: id,
            pointerType: id ? 'touch' : 'mouse',
            button,
        });
    return { canvas, captures, pointer, emit };
}

export function mockAnimationFrame(canvas: HTMLCanvasElement) {
    let frame: FrameRequestCallback | undefined;
    Object.assign(canvas.ownerDocument, {
        defaultView: Object.assign(new EventTarget(), {
            requestAnimationFrame(fn: FrameRequestCallback) {
                frame = fn;
                return 1;
            },
            cancelAnimationFrame() {
                frame = undefined;
            },
        }),
    });
    return () => frame?.(16);
}
