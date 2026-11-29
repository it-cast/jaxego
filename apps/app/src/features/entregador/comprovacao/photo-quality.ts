/**
 * Confere a foto na hora (wireframe v4 E-Comprovar): brilho e nitidez, no aparelho, sem
 * enviar nada. Reduz a imagem para ~160 px, calcula a luminância média e a variância do
 * laplaciano (borrão = variância baixa). Só avisa: quem decide se manda é o entregador.
 */
export interface PhotoCheck {
  ok: boolean;
  problem: 'escura' | 'estourada' | 'tremida' | null;
  message: string | null;
}

const OK: PhotoCheck = { ok: true, problem: null, message: null };

export async function checkPhotoQuality(file: File): Promise<PhotoCheck> {
  try {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return OK;
    const bmp = await createImageBitmap(file);
    const scale = 160 / Math.max(bmp.width, bmp.height);
    const w = Math.max(8, Math.round(bmp.width * scale));
    const h = Math.max(8, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return OK;
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const { data } = ctx.getImageData(0, 0, w, h);
    return analyze(data, w, h);
  } catch {
    return OK; // sem suporte: não bloqueia nem atrapalha
  }
}

export function analyze(data: ArrayLike<number>, w: number, h: number): PhotoCheck {
  const gray = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    const g = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    gray[i] = g;
    sum += g;
  }
  const mean = sum / (w * h);
  if (mean < 45) return { ok: false, problem: 'escura', message: 'A foto ficou escura. Acenda a luz ou chegue mais perto da porta.' };
  if (mean > 225) return { ok: false, problem: 'estourada', message: 'A foto ficou clara demais. Afaste da luz forte e tire de novo.' };
  let acc = 0;
  let acc2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
      acc += lap;
      acc2 += lap * lap;
      n++;
    }
  }
  const variance = acc2 / n - (acc / n) ** 2;
  if (variance < 25) return { ok: false, problem: 'tremida', message: 'A foto ficou tremida. Segure firme e tire de novo.' };
  return OK;
}
