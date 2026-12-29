import React from 'react';
import { parseMarkdownBlocks, tokenizeInlineMarkdown } from '../lib/sanitize';

interface SafeMarkdownProps {
  content: string;
  className?: string;
}

function renderInline(text: string): React.ReactNode[] {
  return tokenizeInlineMarkdown(text).map((token, idx) => {
    switch (token.type) {
      case 'bold':
        return (
          <strong key={idx} className="font-semibold text-white">
            {token.value}
          </strong>
        );
      case 'italic':
        return (
          <em key={idx} className="italic text-slate-200">
            {token.value}
          </em>
        );
      case 'code':
        return (
          <code
            key={idx}
            dir="ltr"
            className="font-mono-code text-[0.88em] px-1.5 py-0.5 rounded bg-white/10 text-cyan-300 inline-block"
          >
            {token.value}
          </code>
        );
      case 'link':
        return (
          <a
            key={idx}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-cyan-300 underline underline-offset-2 hover:text-cyan-200"
          >
            {token.label}
          </a>
        );
      default:
        return <React.Fragment key={idx}>{token.value}</React.Fragment>;
    }
  });
}

const SafeMarkdownBase: React.FC<SafeMarkdownProps> = ({ content, className = '' }) => {
  const blocks = React.useMemo(() => parseMarkdownBlocks(content), [content]);

  return (
    <div className={`space-y-2.5 leading-relaxed break-words ${className}`}>
      {blocks.map((block, i) => {
        if (block.type === 'heading') {
          return (
            <h4 key={i} className="font-semibold text-white text-[15px] pt-1">
              {renderInline(block.text)}
            </h4>
          );
        }
        if (block.type === 'codeblock') {
          return (
            <pre
              key={i}
              dir="ltr"
              className="font-mono-code text-xs leading-6 overflow-x-auto rounded-xl bg-[#0b0f16] border border-white/10 p-3.5 text-cyan-200"
            >
              <code>{block.code}</code>
            </pre>
          );
        }
        if (block.type === 'list') {
          const Tag = block.ordered ? 'ol' : 'ul';
          return (
            <Tag
              key={i}
              className={`space-y-1.5 ps-5 ${block.ordered ? 'list-decimal' : 'list-disc'} marker:text-cyan-400`}
            >
              {block.items.map((item, j) => (
                <li key={j} className="text-slate-200">
                  {renderInline(item)}
                </li>
              ))}
            </Tag>
          );
        }
        return (
          <p key={i} className="whitespace-pre-line text-slate-100">
            {renderInline(block.text)}
          </p>
        );
      })}
    </div>
  );
};

export const SafeMarkdown = React.memo(SafeMarkdownBase);
