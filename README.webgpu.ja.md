# CelestiaControls for WebGPU

[English](README.webgpu.md) · [Celestia Controls](README.ja.md)

`webgpu.ts` のカメラは単体でビュー・射影行列を計算し、座標変換とピッキングを行えます。
`CelestiaControls` は three.js 版と共通の `CelestiaControlsCore`（`core.ts`）から操作量を受け取り、
制限を適用してカメラと行列を更新します。
この2ファイルだけで利用できます。Three.js や外部の行列ライブラリは不要です。
GPU デバイス、バッファ、描画ループの管理はアプリケーション側で行います。

## 最小構成

`npm install @moonglow/celestia-controls` でインストールします。
TypeScript で `GPUBufferUsage` などの型が見つからない場合は、`@webgpu/types` を開発用にインストールし、`tsconfig.json` の `compilerOptions.types` に `"@webgpu/types"` を追加してください。
次の例では `canvas` と `device` を作成済みとします。

```ts
import { CelestiaControls, CelestiaPerspectiveCamera } from '@moonglow/celestia-controls/webgpu';

const camera = new CelestiaPerspectiveCamera(50, 1, 0.01, 100);
camera.position = [0, 2, 8];
camera.up = [0, 1, 0];
const controls = new CelestiaControls(camera, canvas, {
    target: [0, 0, 0],
    screenSpacePanning: false,
    enableDamping: true,
    minDistance: 1,
    maxDistance: 100,
    handedness: 'right',
    reversedZ: false,
});

const cameraBuffer = device.createBuffer({
    size: 64,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
});
const observer = new ResizeObserver(() => {
    if (canvas.clientWidth && canvas.clientHeight) {
        camera.setViewport(canvas.clientWidth, canvas.clientHeight);
    }
});
observer.observe(canvas);

let last = performance.now();
function render(now: number) {
    controls.update((now - last) / 1000);
    last = now;
    device.queue.writeBuffer(cameraBuffer, 0, camera.viewProjectionMatrix);
    // cameraBuffer をバインドして描画
    requestAnimationFrame(render);
}
requestAnimationFrame(render);
```

WGSL では次のようにワールド座標の左側から行列を掛けます。

```wgsl
@group(0) @binding(0) var<uniform> viewProjection: mat4x4<f32>;

@vertex fn vertex(@location(0) world: vec3f) -> @builtin(position) vec4f {
    return viewProjection * vec4f(world, 1.);
}
```

終了時は描画ループを停止し、`observer.disconnect()`、`controls.dispose()`、`cameraBuffer.destroy()` を呼びます。

## カメラと controls の使い分け

抽象クラス `CelestiaCamera` の派生クラスを選び、`new CelestiaControls(camera, element, options)` に渡します。
`controls.camera` は渡したインスタンスです。第2引数は HTMLElement、SVGElement、または null です。
要素を省略すると DOM なしで計算でき、後から `controls.connect(element)` で入力を接続できます。
省略可能な第3引数 `CelestiaControlsOptions` には、three.js 版と共通の[操作設定や角度制限](README.ja.md#オプション)を指定できます。
`target` と `cursor` には `[x, y, z]` を渡します。`target`、`handedness`、`reversedZ` は指定した項目だけがカメラに反映されます。
生成後も `controls.enableDamping` や `controls.minDistance` などのプロパティを変更できます。

| カメラのプロパティ | 初期値     | 意味                                                                     |
| ------------------ | ---------- | ------------------------------------------------------------------------ |
| position           | [0, 0, 5]  | 視点。左手系の既定位置は [0, 0, -5]                                      |
| target             | [0, 0, 0]  | 視点と異なる注視点                                                       |
| up                 | [0, 1, 0]  | カメラの上方向。初期の方向が極角の基準になる                             |
| zoom               | 1          | 正の投影倍率                                                             |
| near / far         | 0.1 / 1000 | 有限のクリップ距離。透視投影は 0 < near < far、平行投影は 0 ≤ near < far |
| handedness         | right      | 右手系は right、左手系は left                                            |
| reversedZ          | false      | true で手前を1、奥を0に割り当てる                                        |

`position`、`target`、`up` は数値3要素のタプルです。操作後は最新の値をプロパティから取得してください。
カメラ生成時と `setViewport()` 呼び出し時には行列が更新されます。値を直接変更した場合は
`camera.updateMatrices()` または `camera.updateProjectionMatrix()` で全行列を更新します。
操作制限も適用する場合は `controls.update(0)` を使います。

### 透視投影

`new CelestiaPerspectiveCamera(fov = 45, aspect = 1, near = 0.1, far = 1000)` は遠くの物体ほど小さく表示します。
`fov` は倍率1での垂直視野角（度、0より大きく180未満）、`aspect` は幅を高さで割った値です。
`camera.zoomMode` は既定の `'dolly'` で距離を変更し、`'zoom'` で距離を保ったまま倍率を変更します。

```ts
const camera = new CelestiaPerspectiveCamera(50, 10, 0.01, 100);
camera.zoomMode = 'zoom';
camera.setViewport(800, 400); // 垂直視野角を維持し、aspect を 10 から 2 に更新
```

### 平行投影

`new CelestiaOrthographicCamera(left, right, top, bottom, near, far)` は距離によらず同じ大きさで表示します。
既定の範囲は左右が −1〜1、上下が 1〜−1 です。左右非対称の範囲も使えます。
ズーム操作は常に `camera.zoom` を変更し、表示範囲の中心を保ちます。

```ts
import { CelestiaOrthographicCamera } from '@moonglow/celestia-controls/webgpu';

const camera = new CelestiaOrthographicCamera(-2, 2, 1, -1, 0, 100);
function resize(width: number, height: number) {
    // 表示高を固定し、横幅を表示領域に合わせる場合
    const halfWidth = ((camera.top - camera.bottom) / 2) * (width / height);
    camera.left = -halfWidth;
    camera.right = halfWidth;
    camera.setViewport(width, height);
}
```

### viewport

幅と高さが正の要素をコンストラクターに渡すと、初期サイズに `clientWidth` と `clientHeight` を使います。
リサイズ時や後から接続したときは `camera.setViewport(width, height)` に CSS ピクセルで指定します。
透視投影では `aspect` も変わります。平行投影ではパンの換算サイズが変わり、上下左右の範囲は維持されます。
描画バッファのサイズはアプリ側で変更してください。

## 座標系と深度の選択

右手系では視線がカメラのローカル −Z、左手系では +Z を向きます。どちらも既定の視点から原点を見ると
+X が右、+Y が上です。明示した position、target、up は指定した座標系の値として扱います。
モデルの頂点、法線、頂点の巻き順は自動変換しません。既存の右手系のシーンを左手系に移す場合は、
カメラも含めて軸を揃え、面のカリングを使用する場合は表裏を確認してください。

```ts
const camera = new CelestiaPerspectiveCamera(45, 1, 0.1, 1000);
camera.position = [0, 0, -5];
const controls = new CelestiaControls(camera, canvas, {
    handedness: 'left',
    reversedZ: true,
});
```

透視投影と平行投影のどちらでも、座標系と深度の向きを独立に選べます。
Reversed-Z でも値を入れ替える必要はありません。

| reversedZ | 手前の NDC Z | 奥の NDC Z | depthCompare | depthClearValue |
| --------- | ------------ | ---------- | ------------ | --------------- |
| false     | 0            | 1          | less         | 1               |
| true      | 1            | 0          | greater      | 0               |

表の深度テスト設定は通常の不透明描画の例です。ライブラリは GPU のパイプラインやレンダーパスを管理しません。
アプリ側で depthStencil.depthCompare と depthStencilAttachment.depthClearValue を揃えてください。
実行中に `camera.reversedZ` を変更するときは `controls.update(0)` を呼び、対応するパイプラインとクリア値に切り替えます。

## 座標変換とピッキング

NDC の X は右、Y は上が正で、画面の範囲は両軸とも −1〜1 です。深度の範囲は0〜1で、透視投影では視点からの距離に比例しません。
`project()` と `unproject()` は選択した深度規約を使い、`getRay()` は Reversed-Z でも手前から奥を向きます。

| メソッド                   | 動作                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| setViewport(width, height) | CSS ピクセルで正の幅と高さを指定し、透視投影の縦横比と両カメラのパン換算を更新。描画バッファのサイズは変更しない |
| project([x, y, z])         | ワールド座標を透視除算後の NDC に変換。画面外も返すため、可視判定は呼び出し側で行う                              |
| unproject([x, y, depth])   | NDC からワールド座標を復元                                                                                       |
| getRay(ndcX, ndcY)         | ワールド座標の origin と単位ベクトル direction を返す。起点は透視投影では視点、平行投影では手前のクリップ面      |

`viewMatrix`、`projectionMatrix`、`viewProjectionMatrix`（P × V）、`inverseViewProjectionMatrix` は列優先の
16要素の Float32Array です。配列は再利用します。CPU での座標変換には同じ変換の倍精度版を用います。
同次座標の w が0の点は変換できず RangeError になります。

```ts
canvas.addEventListener('click', (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = (2 * (event.clientX - rect.left)) / rect.width - 1;
    const y = 1 - (2 * (event.clientY - rect.top)) / rect.height;
    const { origin, direction } = camera.getRay(x, y);
    // レイ上の点は origin + t * direction（t >= 0）
    const depth = camera.project(camera.target)[2];
    const pointOnTargetPlane = camera.unproject([x, y, depth]);
});
```

NDC は描画領域の中心が原点です。独自の射影や表示位置のオフセットを使う場合は、
ポインター座標と描画の両方に同じ変換を適用してください。

## 操作と制限

- 左ドラッグまたは1本指で回転、ホイール・中ドラッグ・ピンチでズーム、右ドラッグでパンします。2本指ではパンとズームを組み合わせます。
- `enabled`、`enableRotate`、`enablePan`、`enableZoom` は初期値 true。感度は `rotateSpeed`、`panSpeed`、`zoomSpeed` で調整します。
- `screenSpacePanning` は既定で `true` です。画面に平行にパンします。`false` にすると、注視点を通りカメラの上方向に垂直な面に沿ってパンします。第3引数で指定でき、生成後も `controls.screenSpacePanning` で切り替えられます。
- `zoomToCursor` を有効にすると、パンの基準面上でカーソルの下にある点を基準にズームします。`screenSpacePanning` が `false` で視線が基準面とほぼ平行なときは、注視点が大きく移動しないよう補正を抑えます。
- `enableRoll` は Option（Alt）＋左ドラッグのロールを有効にします。マウスの修飾キーは [panModifier と rollModifier](./README.ja.md#マウスの修飾キー) で変更できます。タッチとトラックパッドの回転にはそれぞれ `enableTouchRoll`、`enableTrackpadRoll` も有効にします。
- `minDistance` / `maxDistance` と `minZoom` / `maxZoom` は距離と倍率を制限します。既定範囲は0〜Infinityで、ゼロへの到達を防ぎます。
- `cursor` を中心に `minTargetRadius` / `maxTargetRadius` で注視点の移動範囲を制限します。
- `minPolarAngle` / `maxPolarAngle` の既定値は0〜πです。既定では極を越えて自由に回転できます。範囲を狭めると基準の上方向を保ちながら極角を制限します。
- `minAzimuthAngle` / `maxAzimuthAngle` は既定では無制限です。制限する場合は −π〜π 内の連続した区間を指定します。
- 極角が既定範囲のときは、左右の回転を制限しても極を越えて上下に回転できます。両端を指定した範囲は左右操作によるヨーに適用されます。`getAzimuthalAngle()` はカメラ位置の経度を返すため、極を越えると値がπだけ変わり、ヨーの設定範囲を外れることがあります。
- `getDistance()`、`getPolarAngle()`、`getAzimuthalAngle()` で距離と角度を取得できます。角度は fov を除きラジアンです。
- `rotateLeft(angle)`、`rotateUp(angle)`、`roll(angle)`、`pan(dx, dy)`（CSS ピクセル）、`dollyIn(scale)`、`dollyOut(scale)` は呼び出し時に更新します。`dollyIn(0.5)` は距離を半減、倍率方式では倍率を2倍にします。
- `enableDamping` と `autoRotate` は既定で無効です。有効時は毎フレーム `update(deltaSeconds)` を呼び、`dampingFactor`、`autoRotateSpeed`（回転/分）で調整します。
- `saveState()` で視点、注視点、向き、倍率を保存します。`reset()` は進行中の入力と慣性を止め、保存した状態へ戻します。保存前は生成時の状態に戻ります。設定や表示サイズは維持します。

## イベントと独自操作

`addEventListener` / `removeEventListener` で start、change、end を購読・解除できます。
指の本数が変わっても一連の標準操作では start と end が各1回発生します。
入力イベント内でも更新が発生します。`update()` の戻り値はその呼び出し中の変更だけを表すため、
必要時だけ再描画するときは change を購読してください。
カメラを直接更新した場合は次の `controls.update(0)` で変更が通知されます。

```ts
import { InputResult } from '@moonglow/celestia-controls/webgpu';

const remove = controls.addInputHandler({
    onPointerDown(e) {
        if (e.button === 0 && e.originalEvent.shiftKey) return InputResult.Capture;
    },
    onPointerMove(e) {
        if (e.captured) console.log(camera.getRay(e.ndcX, e.ndcY));
    },
    onGestureCancel() {
        // 操作途中の状態を破棄
    },
});
// 不要になったときに remove() を呼ぶ
```

Capture は最初のポインターダウンで操作を取得します。Consume はそのイベントのみ標準操作を抑止します。
何も返さない場合は標準処理に進みます。キーボード操作は `listenToKeyEvents(window)` で有効になります。

キャンセル理由やキャプチャ失敗時の動作は[共通の入力仕様](README.ja.md#入力の開始終了と独自ハンドラー)を参照してください。
