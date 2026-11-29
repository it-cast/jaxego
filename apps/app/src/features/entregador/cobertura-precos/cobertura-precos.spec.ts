import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { CoberturaPrecosPage } from './cobertura-precos.page';

interface Internals {
  zones: { set: (z: unknown[]) => void; (): { draft: number; floorError: string | null }[] };
  step: (z: unknown, dir: 1 | -1) => void;
  dirty: () => boolean;
}

describe('CoberturaPrecosPage (v4)', () => {
  function build(): Internals {
    TestBed.configureTestingModule({
      imports: [CoberturaPrecosPage],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    return TestBed.createComponent(CoberturaPrecosPage).componentInstance as unknown as Internals;
  }

  it('o + e o − mexem de R$ 0,50 em R$ 0,50 e liberam o Salvar', () => {
    const page = build();
    const z = { zona_id: 1, zona_nome: 'Centro', ativo: true, draft: 600, original: 600, median: null, floorError: null };
    page.zones.set([z]);
    expect(page.dirty()).toBeFalse();
    page.step(z, 1);
    expect(page.zones()[0].draft).toBe(650);
    expect(page.dirty()).toBeTrue();
    page.step(page.zones()[0], -1);
    expect(page.dirty()).toBeFalse();
  });

  it('o preço nunca fica negativo', () => {
    const page = build();
    const z = { zona_id: 1, zona_nome: 'Centro', ativo: true, draft: 0, original: 0, median: null, floorError: null };
    page.zones.set([z]);
    page.step(z, -1);
    expect(page.zones()[0].draft).toBe(0);
  });
});
