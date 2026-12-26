// История одного проекта. Фон остаётся на холсте. Для каждого слоя храним
// его положение и ссылку на исходную ткань, без повторного кодирования фото.
function createEditorHistory(canvas, { restoreZoom, notify }) {
  const states = [];
  const limit = 20;
  const zoom = document.getElementById('bgZoom');
  const back = document.getElementById('btnUndo');
  const forward = document.getElementById('btnRedo');
  let index = -1;

  function snapshot() {
    const layers = canvas.getObjects().map(obj => {
      // В групповом выделении координаты заданы относительно группы.
      const group = obj.group?.type === 'activeSelection' ? obj.group : null;
      const relative = fabric.util.saveObjectTransform(obj);
      if (group) fabric.util.addTransformToObject(obj, group.calcOwnMatrix());
      const props = {
        ...fabric.util.saveObjectTransform(obj),
        opacity: obj.opacity,
        shadow: obj.shadow,
        _shadowPercent: obj._shadowPercent ?? (obj.shadow ? Math.round(obj.shadow.blur * 2.5) : 0),
        _curtainColor: obj._curtainColor,
      };
      if (group) obj.set(relative);
      return { obj, props, base: obj.type === 'image' ? layerSource(obj._curtainOriginal || obj.getElement()) : null };
    });
    return { layers, zoom: zoom?.value, color: currentColor, selected: canvas.getActiveObject() || eraserLockedTarget };
  }

  function sameScene(a, b) {
    return a && a.zoom === b.zoom && a.layers.length === b.layers.length &&
      a.layers.every(({ obj, props, base }, i) => {
        const other = b.layers[i];
        return obj === other.obj && base === other.base &&
          JSON.stringify(props) === JSON.stringify(other.props);
      });
  }

  function updateButtons() {
    back.disabled = index <= 0;
    forward.disabled = index >= states.length - 1;
    for (const button of [back, forward]) {
      button.style.opacity = button.disabled ? '0.4' : '1';
    }
  }

  function save() {
    if (historyPaused || perspMode || isErasing) return;
    const next = snapshot();
    if (sameScene(states[index], next)) return;
    states.splice(index + 1);
    states.push(next);
    if (states.length > limit + 1) states.shift();
    index = states.length - 1;
    updateButtons();
  }

  function reset() {
    states.length = 0;
    index = -1;
    // В JSON-проекте сохранены уже окрашенные пиксели.
    for (const obj of canvas.getObjects()) {
      if (!obj._curtainOriginal && obj.type === 'image') {
        obj._curtainOriginal = obj.getElement();
        layerSource(obj._curtainOriginal).color = obj._curtainColor;
      }
    }
    save();
    updateButtons();
  }

  function step(delta) {
    const next = states[index + delta];
    if (!next || historyPaused || isErasing) return;
    const erasing = eraserActive;
    const locked = eraserLockedTarget;
    if (currentTool !== 'select') setTool('select');
    canvas.discardActiveObject();
    canvas.remove(...canvas.getObjects());
    for (const { obj, props, base } of next.layers) {
      const current = base && layerSource(obj._curtainOriginal || obj.getElement());
      const repaint = base && (current !== base || obj._curtainColor !== props._curtainColor);
      obj.set(props);
      if (repaint) {
        if (current !== base) obj._curtainOriginal = rebuildSource(base);
        applyTintToImage(obj, props._curtainColor);
      }
      obj.set({ selectable: true, evented: true, dirty: true });
      canvas.add(obj);
      obj.setCoords();
    }
    if (zoom && zoom.value !== next.zoom) {
      zoom.value = next.zoom;
      restoreZoom(next.zoom);
    }
    currentColor = next.color;
    const selected = erasing ? locked : next.selected;
    if (selected && canvas.contains(selected)) canvas.setActiveObject(selected);
    if (erasing) setTool('eraser');
    index += delta;
    updateButtons();
    canvas.renderAll();
    notify(delta < 0 ? 'Отменено' : 'Возвращено');
  }

  // input обновляет предпросмотр, change завершает одно движение ползунка.
  for (const id of ['opacitySlider', 'shadowSlider', 'customColor', 'bgZoom']) {
    document.getElementById(id)?.addEventListener('change', save);
  }
  canvas.on('object:modified', save);
  // На компьютере разрешено добавить штору и до загрузки фотографии.
  queueMicrotask(reset);
  return { save, reset, undo: () => step(-1), redo: () => step(1) };
}

// Не держим в памяти полноразмерный холст на каждый взмах ластика.
// История хранит исходник и последовательность штрихов в координатах ткани.
const layerSources = new WeakMap();
function layerSource(image) {
  if (!layerSources.has(image)) layerSources.set(image, { image, strokes: [] });
  return layerSources.get(image);
}

function eraseSurface(image) {
  const surface = document.createElement('canvas');
  surface.width = image.naturalWidth || image.width;
  surface.height = image.naturalHeight || image.height;
  const ctx = surface.getContext('2d');
  ctx.drawImage(image, 0, 0);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.lineCap = 'round';
  return ctx;
}

function eraseSegment(ctx, { last, x, y, radius }) {
  ctx.beginPath();
  if (last) {
    ctx.lineWidth = 2 * radius;
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(x, y);
    ctx.stroke();
  } else {
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

function rebuildSource(base) {
  if (!base.strokes.length) return base.image;
  const ctx = eraseSurface(base.image);
  for (const stroke of base.strokes) {
    for (const segment of stroke) eraseSegment(ctx, segment);
  }
  layerSources.set(ctx.canvas, base);
  return ctx.canvas;
}

function startEraseStroke(obj) {
  const source = obj.getElement();
  const base = obj._curtainOriginal || source;
  const w = source.naturalWidth || source.width;
  const h = source.naturalHeight || source.height;
  const preview = eraseSurface(source);
  const segments = [];
  let last = null;
  return {
    draw(x, y, size) {
      const inv = fabric.util.invertTransform(obj.calcTransformMatrix());
      const pt = fabric.util.transformPoint({ x, y }, inv);
      const px = (pt.x / obj.width + 0.5) * w;
      const py = (pt.y / obj.height + 0.5) * h;
      const radius = size * w / (obj.width * obj.scaleX);
      if (px < -radius || py < -radius || px > w + radius || py > h + radius) {
        last = null;
        return;
      }
      if (!segments.length) obj.setElement(preview.canvas);
      const segment = { last, x: px, y: py, radius };
      segments.push(segment);
      eraseSegment(preview, segment);
      last = { x: px, y: py };
      obj.dirty = true;
    },
    finish() {
      if (!segments.length) return false;
      const previous = layerSource(base);
      const original = base === source ? preview : eraseSurface(base);
      if (original !== preview) {
        for (const segment of segments) eraseSegment(original, segment);
      }
      layerSources.set(original.canvas, { ...previous, strokes: [...previous.strokes, segments] });
      obj._curtainOriginal = original.canvas;
      applyTintToImage(obj, obj._curtainColor);
      obj.canvas.renderAll();
      return true;
    },
  };
}

function applyTintToImage(fabricImg, color) {
  if (!fabricImg._curtainOriginal) fabricImg._curtainOriginal = fabricImg.getElement();
  const orig = fabricImg._curtainOriginal;
  if (layerSource(orig).color === color) {
    fabricImg.setElement(orig);
    fabricImg.dirty = true;
    return;
  }
  const w = orig.naturalWidth || orig.width;
  const h = orig.naturalHeight || orig.height;

  if (!w || !h) return;

  const offscreen = document.createElement('canvas');
  offscreen.width = w;
  offscreen.height = h;
  const ctx = offscreen.getContext('2d');

  // Рисуем оригинал
  ctx.drawImage(orig, 0, 0, w, h);

  // Накладываем цвет через multiply только если не белый
  if (color && color !== '#ffffff' && color !== '#FFFFFF') {
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);

    // Восстанавливаем прозрачность оригинала
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(orig, 0, 0, w, h);
  }

  // Слой готов сразу. Поздний onload не перезапишет уже отменённый цвет.
  fabricImg.filters = [];
  fabricImg.setElement(offscreen);
  fabricImg.dirty = true;
}
