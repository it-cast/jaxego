import { analyze } from './photo-quality';

function img(w: number, h: number, fn: (x: number, y: number) => number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = fn(x, y);
      const i = (y * w + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
  return d;
}

describe('photo-quality', () => {
  it('avisa foto escura', () => {
    expect(analyze(img(32, 32, () => 10), 32, 32).problem).toBe('escura');
  });
  it('avisa foto estourada', () => {
    expect(analyze(img(32, 32, () => 250), 32, 32).problem).toBe('estourada');
  });
  it('avisa foto sem detalhe (tremida)', () => {
    expect(analyze(img(32, 32, () => 120), 32, 32).problem).toBe('tremida');
  });
  it('aceita foto com contraste', () => {
    expect(analyze(img(32, 32, (x, y) => ((x + y) % 2 ? 60 : 180)), 32, 32).ok).toBeTrue();
  });
});
