import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const packageName = '@moonglow/celestia-controls';
const fromProject = createRequire(import.meta.url);
const fromPackage = createRequire(new URL('../dist/package.json', import.meta.url));

test('the package root and esm directory require an explicit module name', async () => {
    const notExported = { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' };
    for (const specifier of [packageName, `${packageName}/esm`]) {
        await assert.rejects(import(specifier), notExported);
        assert.throws(() => fromProject(specifier), notExported);
        assert.throws(() => fromPackage(specifier), notExported);
    }
});

for (const [entry, globalName] of [
    ['core', 'CelestiaCore'],
    ['three', 'CelestiaThree'],
    ['webgpu', 'CelestiaWebGPU'],
]) {
    test(`${entry} exposes the same API via npm, ESM and standalone UMD`, async () => {
        const specifier = `${packageName}/${entry}`;
        const esmSpecifier = `${packageName}/esm/${entry}`;
        const esm = await import(`../dist/esm/${entry}.js`);
        assert.equal(await import(specifier), esm);
        assert.equal(await import(esmSpecifier), esm);
        assert.equal(await import(`${esmSpecifier}.js`), esm);
        const umd = fromPackage(`./${entry}.umd.js`);
        for (const load of [fromProject, fromPackage]) {
            assert.equal(load(specifier), umd);
            assert.equal(load(`${packageName}/${entry}.umd.js`), umd);
            assert.equal(load.resolve(esmSpecifier), fromPackage.resolve(`./esm/${entry}.js`));
        }
        assert.deepEqual(Object.keys(umd).sort(), Object.keys(esm).sort());
        const browser = {};
        runInNewContext(await readFile(`dist/${entry}.umd.js`, 'utf8'), browser);
        assert.deepEqual(Object.keys(browser[globalName]).sort(), Object.keys(esm).sort());
        assert.deepEqual(await readFile(`dist/${entry}.ts`), await readFile(`src/${entry}.ts`));
        assert.ok((await readFile(`dist/esm/${entry}.d.ts`)).length);
        assert.ok((await readFile(`dist/${entry}.umd.d.ts`, 'utf8')).includes(`export as namespace ${globalName};`));
    });
}

test('demo assets and public files are served under demo/', async () => {
    const html = await readFile('dist/demo/index.html', 'utf8');
    assert.match(html, /src="\.\/assets\//);
    for (const [, path] of html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)) {
        await access(`dist/demo/${path}`);
    }
    const root = await readdir('dist');
    for (const file of ['assets', 'index.html', 'cdn', ...(await readdir('public'))]) {
        assert.ok(!root.includes(file), `unexpected dist/${file}`);
    }
    for (const file of await readdir('public', { recursive: true })) {
        await access(`dist/demo/${file}`);
    }
});
