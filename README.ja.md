# Celestia Controls

[English](README.md)

マウス操作やタッチ操作による3Dカメラの回転、平行移動、ズームをサポートします。three.js 版は OrbitControls と互換性のある API を備えています。既定では画面の軸に沿って極を越え、上下に360°回転できます。

- WebGPU ネイティブ版は three.js に依存せず、コンピュートシェーダーで生成したモデルの表示にも使えます。
- ロールを有効にすると、Alt キー＋左ドラッグや2本指のひねりで視線を軸に回転できます。
- カーソル位置を基準にしたズームや、指定した点を中心とするロールが可能です。
- WebGPU ネイティブ版では、座標系（左手系・右手系）と深度の割り当て（通常・反転）を選択できます。

[Celestia Controlsのデモ](https://mawxiwtz.github.io/celestia-controls/)

## インストール

```sh
npm install @moonglow/celestia-controls
```

three.js 版を使う場合は、次のパッケージもインストールします。TypeScript では `three` と `@types/three` のリビジョンを揃えてください。

```sh
npm install three
npm install -D @types/three
```

| 用途                    | インポート元                         | 使用するクラス                                                                        |
| ----------------------- | ------------------------------------ | ------------------------------------------------------------------------------------- |
| 3D（three.js）          | `@moonglow/celestia-controls/three`  | `CelestiaControls`（別名 `OrbitControls`）                                            |
| 3D（WebGPU ネイティブ） | `@moonglow/celestia-controls/webgpu` | `CelestiaControls` と `CelestiaPerspectiveCamera` または `CelestiaOrthographicCamera` |
| 2D・独自の描画環境      | `@moonglow/celestia-controls/core`   | 抽象クラス `CelestiaControlsCore` を継承                                              |

用途に応じて `/three`、`/webgpu`、`/core` のいずれかを指定してください。パッケージ名だけ、または `/esm` までの指定ではインポートできません。

`import` は ESM、`require()` は UMD の CommonJS 形式を読み込みます。ESM を明示する場合は `/esm/three`、`/esm/webgpu`、`/esm/core` を使えます。

## デモの操作

以下の操作でデモを起動します。

```
npm ci
npm run dev
```

ブラウザでhttp://localhost:5173/に接続してください。ブラウザで自動的に開きたい場合は次の様に実行してください。

```
npm run dev -- --open
```

タブレットなどでlocalhost以外からアクセスしたい時は、以下を実行し、表示されるURLに接続してください。

```
npm run dev -- --host
```

デモの初期表示モデルは URL のクエリで指定できます。`?model=earth` で地球、`?model=moon` で月を表示します。既定では地球を表示します。

デモの操作は次の通りです。

| 操作                                     | 3D Globe                   | 2D Image                |
| ---------------------------------------- | -------------------------- | ----------------------- |
| 左ドラッグ、1本指のドラッグ              | 天体を回転                 | 地図を移動              |
| 右ドラッグ、2本指のドラッグ              | Pan がオンのときに平行移動 | 地図を移動              |
| ホイール、ピンチ                         | 拡大・縮小                 | 拡大・縮小（0.3〜12倍） |
| Option（Alt）＋左ドラッグ、2本指のひねり | 視線を軸に回転（ロール）   | 地図を回転              |

**Pan（平行移動）**について、右ドラッグまたは Shift、Ctrl、Command のいずれかを押しながらの左ドラッグで天体を移動できます。

## three.jsで使う

three.jsの `OrbitControls` から置き換える場合は、インポート元を `three/addons/controls/OrbitControls.js` から `@moonglow/celestia-controls/three` に変更するだけで良いです。透視投影と平行投影に対応しています。

次の例では `renderer` と `scene` を作成済みとします。視点が注視点（既定では原点）と重ならないように、先にカメラの位置を設定します。

```ts
import * as THREE from 'three';
import { CelestiaControls } from '@moonglow/celestia-controls/three';

const canvas = renderer.domElement;
const camera = new THREE.PerspectiveCamera(40, canvas.clientWidth / canvas.clientHeight, 0.01, 100);
camera.position.set(0, 2, 8);
const controls = new CelestiaControls(camera, canvas);
controls.enableDamping = true;

let previous = performance.now();
renderer.setAnimationLoop((now) => {
    controls.update((now - previous) / 1000);
    previous = now;
    renderer.render(scene, camera);
});
```

なお、CelestiaControlsではオプションを第３引数にまとめて指定することも可能です。

```ts
const controls = new CelestiaControls(camera, canvas, { enableDamping: true });
```

## WebGPUで使う

WebGPU ネイティブ版は three.js に依存しません。次の例では `canvas`、`device`、行列を書き込む `cameraBuffer` を作成済みとします。

```ts
import { CelestiaControls, CelestiaPerspectiveCamera } from '@moonglow/celestia-controls/webgpu';

// 垂直視野角（度）、縦横比、near、far の順
const camera = new CelestiaPerspectiveCamera(50, 1, 0.01, 100);
camera.position = [0, 2, 8];
const controls = new CelestiaControls(camera, canvas, {
    enableDamping: true,
    maxDistance: 100,
    handedness: 'right',
});

const observer = new ResizeObserver(() => {
    if (canvas.clientWidth && canvas.clientHeight) {
        camera.setViewport(canvas.clientWidth, canvas.clientHeight);
    }
});
observer.observe(canvas);

// 描画ループから毎フレーム呼び出す
function updateCamera(deltaSeconds: number) {
    controls.update(deltaSeconds);
    device.queue.writeBuffer(cameraBuffer, 0, camera.viewProjectionMatrix);
}

// 注視点と同じ深度で画面中央のワールド座標とレイを取得
const depth = camera.project(camera.target)[2];
const point = camera.unproject([0, 0, depth]);
const ray = camera.getRay(0, 0);
```

`setViewport(width, height)` には CSS ピクセル単位のサイズを渡します。透視投影では垂直視野角を保って `aspect` を更新し、平行投影（`CelestiaOrthographicCamera`）では上下左右の範囲を保ちます。カメラの値を直接変更したら、`camera.updateMatrices()` で行列を更新します。操作制限も適用する場合は `controls.update(0)` を呼びます。

[WebGPU 版の詳細](README.webgpu.ja.md)にバッファの作成、WGSL、ピッキング、リサイズの例があります。

## オプション

three.js 版と WebGPU ネイティブ版のどちらも `new CelestiaControls(camera, element, options)` で生成できます。第3引数は省略可能です。たとえば `{ enableRoll: true }` を渡すと、生成時からロールが有効になります。生成後も `controls.enableRoll = false` のように変更できます。

three.js 版の別名 `OrbitControls` でも第3引数を使えます。従来の `new OrbitControls(camera)` と `new OrbitControls(camera, element)` はそのまま動作します。第3引数はこのパッケージ独自の拡張です。

第2引数は入力を受け取る `HTMLElement` または `SVGElement` です。省略時は `null` です。`new CelestiaControls(camera, null, options)` で設定を先に渡し、後から `controls.connect(element)` で接続できます。接続先は `controls.domElement`、渡したカメラは three.js 版では `controls.object`、WebGPU 版では `controls.camera` から参照できます。

TypeScript では、使用するクラスと同じ `/three` または `/webgpu` から `CelestiaControlsOptions` 型をインポートできます。両版で設定を共有する場合は、`/core` の `CelestiaOrbitOptions` 型に共通の操作設定と数値制限をまとめられます。

表の「共通」は three.js 版、WebGPU ネイティブ版で使える `CelestiaControlsCore` のオプションです。

### 操作のスイッチ

| プロパティ           | 初期値  | 対象 | 動作                                                                                                     |
| -------------------- | ------- | ---- | -------------------------------------------------------------------------------------------------------- |
| `enabled`            | `true`  | 共通 | 入力を受け付ける。`false` にすると進行中の操作と慣性を停止                                               |
| `enableRotate`       | `true`  | 共通 | ドラッグやキーで上下・左右に回転                                                                         |
| `enablePan`          | `true`  | 共通 | パン（平行移動）を許可                                                                                   |
| `enableZoom`         | `true`  | 共通 | ホイール、中ドラッグ、ピンチでズーム                                                                     |
| `zoomToCursor`       | `false` | 共通 | カーソル位置またはピンチの中点をズームの基準にする                                                       |
| `screenSpacePanning` | `true`  | 共通 | 画面に平行にパン。`false` ではカメラの上方向に垂直な面に沿ってパン。カーソルズーム時の注視点補正にも使用 |
| `enableRoll`         | `false` | 共通 | ロールを許可。マウスでは既定で Alt＋左ドラッグ                                                           |
| `enableTouchRoll`    | `false` | 共通 | `enableRoll` と併用して2本指のひねりを有効化                                                             |
| `enableTrackpadRoll` | `false` | 共通 | `enableRoll` と併用して WebKit のトラックパッド回転ジェスチャーを有効化                                  |
| `enableDamping`      | `false` | 共通 | 回転、パン、ロールに慣性を付ける                                                                         |
| `autoRotate`         | `false` | 共通 | 操作していない間に左右方向へ自動回転                                                                     |

たとえば Y 軸を上にして地面を見下ろすとき、`{ screenSpacePanning: false }` を渡すと、上下のドラッグでも高さを保って XZ 平面に沿ってパンできます。生成後は `controls.screenSpacePanning = true` で画面に平行なパンに戻せます。

2D で画像を面内回転させるには `enableRoll` を使い、`applyFrame()` で `frame.roll` を反映します。`enableRotate` は `frame.left` と `frame.up`、`autoRotate` は `frame.left`、`zoomToCursor` は `frame.anchor` を使う実装で効果があります。

### 回転範囲・ズーム・注視点

| プロパティ                            | 初期値                                         | 対象     | 意味                                                                       |
| ------------------------------------- | ---------------------------------------------- | -------- | -------------------------------------------------------------------------- |
| `minPolarAngle` / `maxPolarAngle`     | `0` / `Math.PI`                                | 共通     | ピッチ（上下）を制限する極角。初期の上方向が 0、水平が π/2、真下が π       |
| `minAzimuthAngle` / `maxAzimuthAngle` | `-Infinity` / `Infinity`                       | 共通     | ヨー（左右）の範囲。制限する場合は両端を有限値で指定                       |
| `minDistance` / `maxDistance`         | `0` / `Infinity`                               | 共通     | 視点から注視点までの距離。透視投影の既定のズーム範囲                       |
| `minZoom` / `maxZoom`                 | `0` / `Infinity`                               | 共通     | 平行投影の倍率。WebGPU 版では透視投影の `zoomMode = 'zoom'` にも適用       |
| `minTargetRadius` / `maxTargetRadius` | `0` / `Infinity`                               | 共通     | `cursor` から注視点までの距離                                              |
| `cursor`                              | 原点                                           | 共通     | 注視点の移動範囲の中心。three.js は `THREE.Vector3`、WebGPU は `[x, y, z]` |
| `target`                              | 原点                                           | three.js | 注視点。`THREE.Vector3` で指定し、生成後は `controls.target` で変更        |
| `target`                              | `camera.target` の現在値（初期値 `[0, 0, 0]`） | WebGPU   | 注視点。`[x, y, z]` で指定し、生成後は `camera.target` で変更              |

`target` と `cursor` は渡した座標をコピーします。WebGPU 版の `zoomMode` はカメラ側で設定します。透視投影では距離を変える `'dolly'`（既定）と倍率を変える `'zoom'` を選べます。平行投影では `'zoom'` 固定です。

角度はラジアンで指定します。水平からのピッチを ±p に制限するには、極角の下限を `Math.PI / 2 - p`、上限を `Math.PI / 2 + p` にします。ヨーは通常、−π〜π の範囲で指定します。three.js 版では下限を上限より大きくすると、±π をまたぐ範囲も指定できます。

極角が既定の範囲なら、ヨーに制限があっても極を越えて上下に360°回転できます。ヨーの両端を `0` にするとドラッグの左右成分を無視します。`getAzimuthalAngle()` は視点の経度を返すため、極を越えると値が π だけ変わり、ヨーの設定範囲を外れることがあります。

第3引数で指定した制限や注視点は初期表示から反映されます。生成後に変更したら `controls.update(0)` を呼びます。`controls.saveState()` で現在の視点、向き、注視点、倍率を保存し、`controls.reset()` で戻せます。保存前は生成時の設定を反映した状態に戻ります。three.js 版では `position0`、`target0`、`zoom0` から保存した位置、注視点、倍率を参照できます。

### 感度と慣性（共通）

| プロパティ        | 初期値 | 意味                                                                                        |
| ----------------- | ------ | ------------------------------------------------------------------------------------------- |
| `rotateSpeed`     | `1`    | ドラッグ回転の感度。既定では操作領域の高さに相当する移動で1回転                             |
| `panSpeed`        | `1`    | ドラッグによるパンの移動量に掛ける倍率                                                      |
| `zoomSpeed`       | `1`    | ホイール、中ドラッグ、ピンチのズーム感度                                                    |
| `rollSpeed`       | `1`    | ロールの入力角度に掛ける倍率                                                                |
| `keyPanSpeed`     | `7`    | キー入力1回あたりのパン量（CSS ピクセル）                                                   |
| `keyRotateSpeed`  | `1`    | キー入力1回あたりの回転量（ドラッグの CSS ピクセル相当）                                    |
| `dampingFactor`   | `0.05` | 60 fps 換算で1フレームに反映する操作残量の割合。0 より大きく 1 以下で調整し、0 では即時反映 |
| `autoRotateSpeed` | `2`    | 自動回転の速さ（回転/分）                                                                   |

慣性または自動回転を使うときは、毎フレーム `controls.update(deltaSeconds)` を呼びます。引数は前フレームからの経過秒数で、省略時は 1/60 秒です。

### マウス・タッチ・キーの割り当て（共通）

| プロパティ     | 初期値                                                                           | 意味                                                                           |
| -------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `mouseButtons` | `{ LEFT: 0, MIDDLE: 1, RIGHT: 2 }`                                               | 左・中・右ボタンの操作。回転は `0`、ズームは `1`、パンは `2`                   |
| `touches`      | `{ ONE: 0, TWO: 2 }`                                                             | 1本指は回転 `0` またはパン `1`。2本指はズーム＋パン `2` またはズーム＋回転 `3` |
| `keys`         | `{ LEFT: 'ArrowLeft', UP: 'ArrowUp', RIGHT: 'ArrowRight', BOTTOM: 'ArrowDown' }` | キーごとの `KeyboardEvent.code`                                                |
| `cursorStyle`  | `''`                                                                             | `''` でインライン指定を解除。 `'grab'` で操作中に `'grabbing'` に切り替わる   |

第3引数の `mouseButtons`、`touches`、`keys` は指定した項目だけを上書きします。たとえば `{ mouseButtons: { MIDDLE: null } }` は左・右の設定を保ち、中ボタンの割り当てを解除します。`touches` でも個別の解除には `null` を使います。three.js 版では `THREE.MOUSE.PAN` や `THREE.TOUCH.DOLLY_ROTATE` などの定数を使えます。

キー操作は `controls.listenToKeyEvents(window)` で開始し、`controls.stopListenToKeyEvents()` で解除します。既定では矢印キーでパン、Shift・Control・Meta のいずれかと矢印キーで回転します。

### マウスの修飾キー

| プロパティ     | 初期値                               | 対象 | 動作                                                                         |
| -------------- | ------------------------------------ | ---- | ---------------------------------------------------------------------------- |
| `panModifier`  | `[['Shift'], ['Control'], ['Meta']]` | 共通 | 回転とパンを入れ替える。既定の割り当てでは左ドラッグでパン、右ドラッグで回転 |
| `rollModifier` | `'Alt'`                              | 共通 | `enableRoll` が有効なとき、左ドラッグでロール                                |

`'Shift'`、`'Control'`、`'Alt'`、`'Meta'` を指定できます。Mac の Option は `'Alt'`、Command は `'Meta'` です。`['Shift', 'Alt']` は同時押し、`[['Shift'], ['Alt']]` はどちらか一方を表します。`null` でその修飾キー操作を無効にできます。

ドラッグ開始時に完全一致した組み合わせだけを使います。未割り当ての組み合わせでは操作を開始しません。両方に一致すると、`enableRoll` が有効な場合はロールが優先されます。キー操作やタッチの割り当てには影響しません。

### ロールの操作方法と中心（共通）

| プロパティ          | 初期値           | 意味                                                                           |
| ------------------- | ---------------- | ------------------------------------------------------------------------------ |
| `mouseRollMode`     | `'circular'`     | `'circular'` は操作領域の中心を回る角度、`'horizontal'` は左右の移動量でロール |
| `rollThreshold`     | `0.035`          | 2本指のひねりでロールを開始する角度（ラジアン、約2°）                          |
| `rollDeadZone`      | `12`             | 円を描くマウス操作で回転を無視する中心からの半径（CSS ピクセル）               |
| `rollPivot`         | `'target'`       | 全入力に共通のロール中心                                                       |
| `mouseRollPivot`    | `undefined`      | マウス用の中心。省略時は `rollPivot` を使用                                    |
| `touchRollPivot`    | `undefined`      | 2本指用の中心。省略時は `rollPivot` を使用                                     |
| `trackpadRollPivot` | `undefined`      | トラックパッド用の中心。省略時は `rollPivot` を使用                            |
| `customRollPivot`   | `{ x: 0, y: 0 }` | `'custom'` の中心。操作領域の左上を原点とする CSS ピクセル座標（右・下が正）   |

中心には注視点の `'target'`、操作開始位置の `'start'`、操作位置に追従する `'follow'`、指定座標の `'custom'` を選べます。`'follow'` は `enablePan` が無効な場合に `'start'` と同じ動作になります。2D では `applyFrame()` で `frame.pivot` を反映してください。

### WebGPU ネイティブ版専用のオプション（3D のみ）

WebGPU ネイティブ版では、次の2項目も第3引数で指定できます。指定した項目だけがカメラに反映されます。

| オプション   | 省略時の値                         | 意味                                   |
| ------------ | ---------------------------------- | -------------------------------------- |
| `handedness` | カメラの現在値（初期値 `'right'`） | 右手系 `'right'` または左手系 `'left'` |
| `reversedZ`  | カメラの現在値（初期値 `false`）   | `true` で手前の深度を 1、奥を 0 に設定 |

### 設定例

three.js 版でピッチを ±30°、ヨーを ±45° に制限し、Shift＋Alt＋左ドラッグでロールできるようにします。この例の第3引数は WebGPU ネイティブ版でも使えます。

```ts
import { PerspectiveCamera } from 'three';
import { CelestiaControls } from '@moonglow/celestia-controls/three';

const canvas = document.querySelector('canvas')!;
const camera = new PerspectiveCamera(50, canvas.clientWidth / canvas.clientHeight);
camera.position.z = 5;
const controls = new CelestiaControls(camera, canvas, {
    minPolarAngle: Math.PI / 2 - Math.PI / 6,
    maxPolarAngle: Math.PI / 2 + Math.PI / 6,
    minAzimuthAngle: -Math.PI / 4,
    maxAzimuthAngle: Math.PI / 4,
    enableRoll: true,
    rollModifier: ['Shift', 'Alt'],
});
```

## CDN

jsDelivr では、パッケージ名とバージョンに続けて次のパスを指定します。

| 用途 | ESM | UMD | UMD のグローバル変数 |
| --- | --- | --- | --- |
| 2D・独自の描画環境 | `esm/core.js` | `core.umd.js` | `CelestiaCore` |
| three.js | `esm/three.js` | `three.umd.js` | `CelestiaThree` |
| WebGPU ネイティブ | `esm/webgpu.js` | `webgpu.umd.js` | `CelestiaWebGPU` |

### ESM

`three.js` と `webgpu.js` は同じディレクトリの `core.js` を読み込みます。自分で配信する場合は一緒に配置してください。

```js
import { CelestiaControls } from 'https://cdn.jsdelivr.net/npm/@moonglow/celestia-controls@0.1.0/esm/three.js';
```

### UMD

各ファイルにコアを含むため、使いたいモジュールを1つの `<script>` タグで読み込めます。

```html
<script src="https://cdn.jsdelivr.net/npm/@moonglow/celestia-controls@0.1.0/three.umd.js"></script>
<script>
    const { CelestiaControls } = CelestiaThree;
</script>
```

### ビルドと npm への公開

`npm run build` で UMD を `dist/` 直下に、ESM を `dist/esm/` に生成します。型定義はそれぞれの JavaScript と同じ場所に出力します。GitHub Pages には `dist/demo/` の内容だけをデプロイします。

npm には `dist/` をパッケージのルートとして公開します。ビルド時に `package.json` の参照先から `dist/` を取り除いて `dist/package.json` を生成するため、CDN の URL に `dist/` は含まれません。デモと TypeScript ソースは配布対象から除外しています。

公開には `npm run release` を使います。ビルドが成功すると `npm publish ./dist --access public` を実行します。プロジェクト直下の `package.json` には誤公開を防ぐため `"private": true` を設定しています。

```sh
# 公開せずに配布ファイルを確認
npm run release -- --dry-run

# npm に公開
npm run release
```

## 2Dと独自の描画環境

地図表示などの2D操作には、`@moonglow/celestia-controls/core` の抽象クラス `CelestiaControlsCore` を継承した独自クラスを作成します。

```ts
import { CelestiaControlsCore, type CelestiaFrame } from '@moonglow/celestia-controls/core';
```

`CelestiaControlsCore` を継承したクラスの `zoomMetric` ゲッターで倍率の逆数を返します。`applyFrame(frame)` で移動量（`panX`、`panY`）、回転角（`roll`）、拡縮率（`scale`）を反映し、表示が変わったかどうかを返します。倍率は現在値を `frame.scale` で割って更新します。入力の接続には `connect(element)` を使います。[2Dデモの実装](demo/map-controls.ts)も参照してください。

なお、次のオプションは `CelestiaControlsCore` の機能ではないためサポートされません。

- `screenSpacePanning`
- 「回転範囲・ズーム・注視点」に関するオプション

## 入力の開始・終了と独自ハンドラー

2D・3D 共通で `controls.addEventListener()` を使い、`start`、`change`、`end` を購読できます。入力処理中にも更新が発生するため、必要なときだけ再描画する場合は `change` を購読します。`InputResult` とイベント型 `CelestiaControlsEventMap` は `/core`、`/three`、`/webgpu` のいずれからもインポートできます。

`controls.addInputHandler(handler, options)` の第2引数には次の項目を指定できます。

| オプション      | 初期値             | 意味                                                              |
| --------------- | ------------------ | ----------------------------------------------------------------- |
| `priority`      | `0`                | 数値が大きい順に処理。同じ値なら登録順                            |
| `capturePolicy` | `'single-pointer'` | 2本目の接触で操作を引き渡す。`'gesture'` は最後の指を離すまで保持 |

- 標準操作の `start` は最初に操作が有効になった時点で、`end` は最後の指を離した時点または中断時に各1回発生します。指の本数が変わるたびに処理したい場合は `addInputHandler()` の `onGestureChange` を使います。
- 通常の `pointerup` では残った指で操作を続けられます。3本指以上では標準のタッチ操作を休止し、2本指に戻った位置をピンチの基準にします。
- `pointercancel`、操作中のキャプチャ喪失、フォーカス喪失では操作全体と慣性を停止します。マウスの回転・ロールでボタン解放後のキャプチャ喪失が先に届いた場合は通常終了として慣性を維持します。
- 最初の `onPointerDown` が `InputResult.Capture` を返すと独自ハンドラーが操作を取得します。既定の `single-pointer` では2本目の接触で `additional-pointer` が通知され、標準操作へ移行できます。`capturePolicy: 'gesture'` では最後の指を離すまで操作を保持します。
- DOM のキャプチャ取得に失敗した場合は `onGestureCancel` に `capture-failed` が届きます。`onGestureStart` より前の失敗もあるため、`onPointerDown` で始めた仮操作も取り消せるようにします。
- 入力処理中にハンドラーが同期例外を投げた場合は進行中の操作を中断し、後始末の後に例外を再送出します。中断理由は `error` です。複数の例外は `AggregateError` で報告します。非同期処理の失敗はアプリケーション側で処理してください。
- 要素の交換は `connect(newElement)`、削除前の解放は `disconnect()` または `dispose()` を使います。ハンドラーの登録は再接続後も維持され、登録時の戻り値を呼ぶと解除されます。
