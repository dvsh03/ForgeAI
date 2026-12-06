import type { ReactNode } from 'react';

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={keyIdx++} className="font-semibold text-zinc-100">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={keyIdx++}
          className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[11px] text-amber-300"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (linkMatch) {
        parts.push(
          <a
            key={keyIdx++}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-violet-400 underline hover:text-violet-300"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        parts.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export function downloadDeliverableReport(title: string, content: string, asHtml = false) {
  const safeBase =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'forgeai-deliverable';
  const ext = asHtml ? 'html' : 'md';
  const mime = asHtml ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeBase}.${ext}`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Clean, XSS-safe Markdown report renderer for issue deliverables.
 */
export default function MarkdownReportView({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx];

    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      idx += 1;
      while (idx < lines.length && !lines[idx].trim().startsWith('```')) {
        codeLines.push(lines[idx]);
        idx += 1;
      }
      blocks.push(
        <pre
          key={blocks.length}
          className="my-2 overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-emerald-300"
        >
          {codeLines.join('\n')}
        </pre>,
      );
      idx += 1;
      continue;
    }

    if (line.startsWith('### ')) {
      blocks.push(
        <h4 key={blocks.length} className="mt-2.5 text-xs font-semibold text-zinc-100">
          {renderInline(line.slice(4))}
        </h4>,
      );
    } else if (line.startsWith('## ')) {
      blocks.push(
        <h3 key={blocks.length} className="mt-3 border-b border-zinc-800 pb-1 text-[13px] font-semibold text-violet-300">
          {renderInline(line.slice(3))}
        </h3>,
      );
    } else if (line.startsWith('# ')) {
      blocks.push(
        <h2 key={blocks.length} className="mt-2 text-sm font-bold text-zinc-50">
          {renderInline(line.slice(2))}
        </h2>,
      );
    } else if (/^[-*]\s+/.test(line.trim())) {
      const items: string[] = [];
      while (idx < lines.length && /^[-*]\s+/.test(lines[idx].trim())) {
        items.push(lines[idx].trim().replace(/^[-*]\s+/, ''));
        idx += 1;
      }
      blocks.push(
        <ul key={blocks.length} className="my-1.5 list-disc space-y-1 pl-4 text-xs text-zinc-300">
          {items.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    } else if (/^\d+\.\s+/.test(line.trim())) {
      const items: string[] = [];
      while (idx < lines.length && /^\d+\.\s+/.test(lines[idx].trim())) {
        items.push(lines[idx].trim().replace(/^\d+\.\s+/, ''));
        idx += 1;
      }
      blocks.push(
        <ol key={blocks.length} className="my-1.5 list-decimal space-y-1 pl-4 text-xs text-zinc-300">
          {items.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
      continue;
    } else if (line.startsWith('> ')) {
      blocks.push(
        <blockquote
          key={blocks.length}
          className="my-1.5 border-l-2 border-violet-500 pl-2.5 text-xs italic text-zinc-400"
        >
          {renderInline(line.slice(2))}
        </blockquote>,
      );
    } else if (line.trim()) {
      blocks.push(
        <p key={blocks.length} className="my-1 text-xs leading-relaxed text-zinc-300">
          {renderInline(line)}
        </p>,
      );
    }

    idx += 1;
  }

  return (
    <div className="max-h-72 overflow-y-auto rounded border border-zinc-800 bg-zinc-950/90 p-3">
      {blocks.length > 0 ? blocks : <p className="text-xs text-zinc-500">Empty report.</p>}
    </div>
  );
}
