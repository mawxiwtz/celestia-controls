import * as THREE from 'three';

export async function createMoon(loader: THREE.TextureLoader) {
    const [color, heights] = await Promise.all([
        loader.loadAsync(import.meta.env.BASE_URL + 'lroc_color_2k.jpg'),
        new THREE.ImageLoader().loadAsync(import.meta.env.BASE_URL + 'ldem_3_8bit.jpg'),
    ]);
    color.colorSpace = THREE.SRGBColorSpace;
    const canvas = document.createElement('canvas');
    const width = (canvas.width = heights.width);
    const height = (canvas.height = heights.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(heights, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);

    // Displace the mesh once so lighting follows the terrain without a bump map.
    const geometry = new THREE.SphereGeometry(1, width, height);
    const position = geometry.getAttribute('position');
    const vertex = new THREE.Vector3();
    for (let y = 0; y <= height; y++) {
        for (let x = 0; x <= width; x++) {
            const i = y * (width + 1) + x;
            // Duplicate vertices along the seam and at each pole share one height.
            const column = y === 0 || y === height ? 0 : x % width;
            const sample = data[4 * (Math.min(y, height - 1) * width + column)];
            const radius = 1 + (sample / 255 - 0.5) * 0.02;
            vertex.fromBufferAttribute(position, i).multiplyScalar(radius);
            position.setXYZ(i, vertex.x, vertex.y, vertex.z);
        }
    }
    geometry.computeVertexNormals();
    const normals = geometry.getAttribute('normal');
    for (let y = 0; y <= height; y++) {
        const first = y * (width + 1);
        const last = first + width;
        if (y === 0 || y === height) {
            for (let i = first; i <= last; i++) normals.setXYZ(i, 0, y === 0 ? 1 : -1, 0);
        } else {
            vertex
                .fromBufferAttribute(normals, first)
                .add(new THREE.Vector3().fromBufferAttribute(normals, last))
                .normalize();
            normals.setXYZ(first, vertex.x, vertex.y, vertex.z);
            normals.setXYZ(last, vertex.x, vertex.y, vertex.z);
        }
    }
    const moon = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ map: color }));
    moon.rotation.y = -Math.PI / 2;
    return moon;
}
