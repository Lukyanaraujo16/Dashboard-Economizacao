import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Regressão: "Falar com Alfred" não abria no primeiro clique.
 * No hover (desktop) o `.fab` passa a `width: auto`; sem `min-width` ele encolhia à largura do
 * ícone (~20px, colado à direita) durante a transição e o clique caía no container.
 * jsdom não calcula layout, então o contrato é verificado no CSS.
 */
const css = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../src/components/consultant/consultant.module.css',
  ),
  'utf8',
);

function ruleBody(selector: string): string {
  const match = new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) {
    throw new Error(`regra ${selector} não encontrada`);
  }
  return match[1] ?? '';
}

function declaration(body: string, property: string): string | null {
  const match = new RegExp(`(?:^|;|\\n)\\s*${property}\\s*:\\s*([^;]+);`).exec(body);
  return match ? (match[1] ?? '').trim() : null;
}

describe('FAB do Consultor — área clicável estável', () => {
  it('o botão nunca fica menor que o tamanho de repouso durante a expansão do hover', () => {
    const fab = ruleBody('.fab');
    const restingWidth = declaration(fab, 'width');
    expect(restingWidth).toBe('3.25rem');
    expect(declaration(fab, 'min-width')).toBe(restingWidth);
  });

  it('o hover expande para width auto (motivo do piso acima)', () => {
    expect(css).toMatch(/\.fab:hover,\s*\n\s*\.fab:focus-visible\s*\{[^}]*width:\s*auto/);
  });
});
