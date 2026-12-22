const en = {
    globe: '3D Globe',
    flat: '2D Image',
    controls: 'Controls',
    reset: '↺ Reset',
    model: 'Model',
    earth: 'Earth',
    moon: 'Moon',
    limits: 'Rotation limits',
    pitch: 'Pitch',
    yaw: 'Yaw',
    options: 'Options',
    worldMap: 'World map',
    mapError: 'Could not load the map.',
    globeError: 'Could not display the globe. Check WebGL 2 support and texture loading.',
    loadingMap: 'Loading map…',
    mapHelp:
        'Drag to pan · Alt/Option + drag to roll\nScroll to zoom\nDrag with one or two fingers to pan\nPinch to zoom · Twist to roll',
    globeHelp:
        'Drag to rotate · Right-drag or Shift/Ctrl/Cmd + drag to pan\nAlt/Option + drag to roll\nScroll or pinch to zoom',
    enableRotate: 'Rotate',
    enableZoom: 'Zoom',
    zoomToCursor: 'Zoom to cursor',
    enablePan: 'Pan',
    screenSpacePanning: 'Screen-space panning',
    enableRoll: 'Roll',
    enableDamping: 'Inertia',
    autoRotate: 'Auto-rotate',
    loadingModel: (name: string) => `Loading ${name}…`,
    modelError: (name: string) => `Could not load ${name}. Check texture files.`,
};

const ja: typeof en = {
    globe: '3D 球体',
    flat: '2D 画像',
    controls: '操作設定',
    reset: '↺ リセット',
    model: 'モデル',
    earth: '地球',
    moon: '月',
    limits: '回転角度の制限',
    pitch: 'ピッチ（上下）',
    yaw: 'ヨー（左右）',
    options: 'オプション',
    worldMap: '世界地図',
    mapError: '地図を読み込めませんでした。',
    globeError: '天体を表示できませんでした。WebGL 2 の対応状況とテクスチャの読み込みを確認してください。',
    loadingMap: '地図を読み込んでいます…',
    mapHelp:
        'ドラッグで移動\nAlt／Option＋ドラッグで回転\nスクロールで拡大・縮小\n指1本または2本で移動\nピンチで拡大・縮小、2本指のひねりで回転',
    globeHelp:
        '左ドラッグで回転\n右ドラッグ、または Shift／Ctrl／⌘ を押しながら左ドラッグで移動\nAlt／Option＋左ドラッグでロール\nスクロールまたはピンチで拡大・縮小',
    enableRotate: '回転',
    enableZoom: 'ズーム',
    zoomToCursor: 'カーソル位置を中心にズーム',
    enablePan: 'パン（平行移動）',
    screenSpacePanning: '画面に平行にパン',
    enableRoll: 'ロール',
    enableDamping: '慣性',
    autoRotate: '自動回転',
    loadingModel: (name: string) => `${name}を読み込んでいます…`,
    modelError: (name: string) => `${name}を読み込めませんでした。テクスチャファイルを確認してください。`,
};

const catalogs: Record<string, typeof en> = { en, ja };

export function localize() {
    const language = navigator.language.toLowerCase().split('-')[0];
    const locale = Object.hasOwn(catalogs, language) ? language : 'en';
    const messages = catalogs[locale];
    document.documentElement.lang = locale;
    document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((element) => {
        const id = element.dataset.i18n as keyof typeof en;
        const text = messages[id];
        if (typeof text !== 'string') throw new Error(`Invalid data-i18n ID: ${id}`);
        if (element instanceof HTMLImageElement) element.alt = text;
        else element.textContent = text;
    });
    return messages;
}
