import type { ReactNode } from 'react';

type ConsultantMarkdownProps = {
  readonly text: string;
  readonly className?: string;
};

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let lastIndex = 0;
  let match = pattern.exec(text);
  let index = 0;

  while (match) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    if (match[1] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-b-${index}`}>{match[1]}</strong>);
    } else if (match[2] !== undefined) {
      nodes.push(<em key={`${keyPrefix}-i-${index}`}>{match[2]}</em>);
    }
    lastIndex = match.index + match[0].length;
    index += 1;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderParagraphLines(text: string, key: string): ReactNode {
  const lines = text.split('\n');
  return (
    <p key={key}>
      {lines.map((line, index) => (
        <span key={`${key}-l-${index}`}>
          {index > 0 ? <br /> : null}
          {renderInline(line, `${key}-${index}`)}
        </span>
      ))}
    </p>
  );
}

function unorderedItem(line: string): string | null {
  const match = /^\s*[-*•]\s+(.+)$/.exec(line);
  return match?.[1] ?? null;
}

function orderedItem(line: string): string | null {
  const match = /^\s*\d+[.)]\s+(.+)$/.exec(line);
  return match?.[1] ?? null;
}

/** "### Título" vira linha em negrito: o chat não tem títulos. */
function headingText(line: string): string | null {
  const match = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
  return match?.[1] ?? null;
}

type LineRun = { readonly kind: 'ul' | 'ol' | 'p'; readonly lines: string[] };

/** Bloco misto (título + itens, texto + itens) vira trechos separados em vez de um parágrafo com "- " cru. */
function splitRuns(lines: readonly string[]): LineRun[] {
  const runs: LineRun[] = [];
  for (const raw of lines) {
    const heading = headingText(raw);
    const line = heading === null ? raw : `**${heading.replace(/\*\*/g, '')}**`;
    const kind = unorderedItem(line) !== null ? 'ul' : orderedItem(line) !== null ? 'ol' : 'p';
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) {
      last.lines.push(line);
    } else {
      runs.push({ kind, lines: [line] });
    }
  }
  return runs;
}

export function ConsultantMarkdown({ text, className }: ConsultantMarkdownProps) {
  const normalized = text.replace(/\r\n/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const nodes: ReactNode[] = [];

  blocks.forEach((block, blockIndex) => {
    const lines = block.split('\n').filter((line) => line.trim().length > 0);
    splitRuns(lines).forEach((run, runIndex) => {
      const key = `${blockIndex}-${runIndex}`;
      if (run.kind === 'ul') {
        nodes.push(
          <ul key={`ul-${key}`}>
            {run.lines.map((line, index) => (
              <li key={`ul-${key}-${index}`}>
                {renderInline(unorderedItem(line) ?? line, `ul-${key}-${index}`)}
              </li>
            ))}
          </ul>,
        );
        return;
      }
      if (run.kind === 'ol') {
        nodes.push(
          <ol key={`ol-${key}`}>
            {run.lines.map((line, index) => (
              <li key={`ol-${key}-${index}`}>
                {renderInline(orderedItem(line) ?? line, `ol-${key}-${index}`)}
              </li>
            ))}
          </ol>,
        );
        return;
      }
      nodes.push(renderParagraphLines(run.lines.join('\n'), `p-${key}`));
    });
  });

  return <div className={className}>{nodes}</div>;
}
