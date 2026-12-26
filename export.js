// Сохраняем точный масштаб фона и объектов в истории и JSON-проектах.
fabric.Object.NUM_FRACTION_DIGITS = 8;

function renderResult(canvas) {
  const bg = canvas.backgroundImage;
  if (!bg) throw new Error('Нет фотографии комнаты');
  const longest = Math.max(bg.width, bg.height);
  const ratio = Math.min(1, 1920 / longest);
  const width = Math.max(1, Math.round(bg.width * ratio));
  const height = Math.max(1, Math.round(bg.height * ratio));

  // При подгонке под экран короткая сторона округляется (например, до 295).
  // Вычисляем масштаб по длинной стороне, а границы кадра — по оригиналу.
  const multiplier = Math.max(width, height) / Math.max(canvas.getWidth(), canvas.getHeight());
  // Canvas отбрасывает дробную часть размера. Учитываем погрешность деления.
  return canvas.toCanvasElement(multiplier, {
    width: (width + 1e-7) / multiplier,
    height: (height + 1e-7) / multiplier,
  });
}

function resultJpeg(canvas, quality = 0.94) {
  const output = renderResult(canvas);
  try {
    const url = output.toDataURL('image/jpeg', quality);
    if (url === 'data:,') throw new Error('Не удалось сохранить изображение');
    return url;
  } finally {
    output.width = output.height = 0;
  }
}
