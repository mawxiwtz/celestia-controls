/** SPDX-License-Identifier: MIT. Usage: npm test. */
import { MapControls } from '../demo/map-controls.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { surface, mockAnimationFrame } from './surface.js';
test('2D image pans with one or two fingers and rolls only on twist', () => {
    const { canvas, pointer } = surface();
    const runFrame = mockAnimationFrame(canvas);
    const image = { style: {} } as HTMLImageElement;
    const controls = new MapControls(image);
    controls.connect(canvas);
    pointer('pointerdown', 180, 190, 1);
    pointer('pointermove', 200, 200, 1);
    assert.equal(image.style.transform, 'translate(20px, 10px) rotate(0rad) scale(1)');
    pointer('pointerdown', 300, 200, 2);
    pointer('pointermove', 230, 240, 1);
    pointer('pointermove', 330, 240, 2);
    runFrame();
    assert.equal(image.style.transform, 'translate(50px, 50px) rotate(0rad) scale(1)');
    pointer('pointermove', 280, 190, 1);
    pointer('pointermove', 280, 290, 2);
    runFrame();
    assert.equal(image.style.transform, `translate(50px, 50px) rotate(${Math.PI / 2}rad) scale(1)`);
    pointer('pointerup', 280, 290, 2);
    pointer('pointermove', 290, 190, 1);
    assert.equal(image.style.transform, `translate(60px, 50px) rotate(${Math.PI / 2}rad) scale(1)`);
    controls.dispose();
});

test('2D image pans on drag, rolls on Alt+drag and resets both transforms', () => {
    const { canvas, pointer, emit } = surface();
    const image = { style: {} } as HTMLImageElement;
    const controls = new MapControls(image);
    controls.connect(canvas);
    pointer('pointerdown', 400, 100);
    pointer('pointermove', 450, 120);
    pointer('pointerup', 450, 120);
    assert.equal(image.style.transform, 'translate(50px, 20px) rotate(0rad) scale(1)');
    for (const y of [100, 300]) {
        emit('pointerdown', {
            clientX: 400,
            clientY: y,
            pointerId: 0,
            pointerType: 'mouse',
            button: 0,
            altKey: true,
        });
        pointer('pointermove', 500, y);
        pointer('pointerup', 500, y);
        const angle = y === 100 ? Math.PI / 4 : 0;
        assert.equal(image.style.transform, `translate(50px, 20px) rotate(${angle}rad) scale(1)`);
    }
    controls.reset();
    assert.equal(image.style.transform, 'translate(0px, 0px) rotate(0rad) scale(1)');
    controls.dispose();
});
