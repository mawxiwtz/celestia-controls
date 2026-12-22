import { execSync } from 'node:child_process';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'vite';

if (!process.argv.includes('--library-only')) {
    await rm('dist', { recursive: true, force: true });
    await build({ base: './', build: { outDir: 'dist/demo' } });
}

execSync('tsc -p tsconfig.lib.json', { stdio: 'inherit' });

const globals = {
    core: 'CelestiaCore',
    three: 'CelestiaThree',
    webgpu: 'CelestiaWebGPU',
};

// UMD needs one entry per bundle so each script can be used on its own.
for (const [entry, name] of Object.entries(globals)) {
    const source = `src/${entry}.ts`;
    await build({
        configFile: false,
        publicDir: false,
        build: {
            emptyOutDir: false,
            lib: { entry: source, name, formats: ['umd'], fileName: () => `${entry}.umd.js` },
        },
    });
    // UMD declarations must resolve references within the CommonJS package.
    const declarations = await readFile(`dist/esm/${entry}.d.ts`, 'utf8');
    const umd = declarations.replaceAll("from './core.js'", "from './core.umd.js'");
    await writeFile(`dist/${entry}.umd.d.ts`, `${umd}\nexport as namespace ${name};\n`);
    await copyFile(source, `dist/${entry}.ts`);
}

// Publish from dist so CDN paths start at the package root.
const pkg = JSON.parse(await readFile('package.json', 'utf8'), (_, value) =>
    typeof value === 'string' ? value.replace(/^\.\/dist\//, './') : value,
);
delete pkg.private;
delete pkg.scripts;
delete pkg.devDependencies;
pkg.files = pkg.files.map((path) => path.replace(/^dist\//, ''));
// Node loads the UMD files as CommonJS and the JS files under esm/ as ES modules.
pkg.type = 'commonjs';
await writeFile('dist/esm/package.json', '{ "type": "module" }\n');
for (const file of ['LICENSE', 'README.md', 'README.ja.md', 'README.webgpu.md', 'README.webgpu.ja.md']) {
    await copyFile(file, `dist/${file}`);
}
await writeFile('dist/package.json', JSON.stringify(pkg, null, 2) + '\n');
