import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import { Lexer, walkTokens, type MarkedToken, type Token, type Tokens } from 'marked';
import type { HelpManualShot } from '@/services/business/user/help/HelpUserService';
import { ManualShot } from './ManualShot';

const isInternalPath = (href: string) => href.startsWith('/') && !href.startsWith('//') && !href.includes('\\');

function renderInline(tokens: Token[] | undefined): ReactNode[] {
  return ((tokens ?? []) as MarkedToken[]).map((token, index) => {
    switch (token.type) {
      case 'text':
        return <Fragment key={index}>{token.tokens ? renderInline(token.tokens) : token.text}</Fragment>;
      case 'strong':
        return <strong key={index}>{renderInline(token.tokens)}</strong>;
      case 'em':
        return <em key={index}>{renderInline(token.tokens)}</em>;
      case 'del': {
        // 물결표 하나는 취소선이 아니라 범위(1~4차, 5~6차)로 쓴 글자다.
        const mark = token.raw.startsWith('~~') ? '' : '~';
        return <Fragment key={index}>{mark}{renderInline(token.tokens)}{mark}</Fragment>;
      }
      case 'codespan':
        return <code key={index} className="break-words rounded bg-muted px-1 font-sans">{token.text}</code>;
      case 'link':
        return isInternalPath(token.href)
          ? <Link key={index} href={token.href} className="text-primary underline underline-offset-2">{renderInline(token.tokens)}</Link>
          : <Fragment key={index}>{renderInline(token.tokens)}</Fragment>;
      case 'br':
        return <br key={index} />;
      case 'escape':
        return <Fragment key={index}>{token.text}</Fragment>;
      default:
        return <Fragment key={index}>{token.raw}</Fragment>;
    }
  });
}

function ManualTable({ table, label }: { table: Tokens.Table; label: string }) {
  return (
    <div className="my-4 overflow-x-auto" role="region" aria-label={label} tabIndex={0}>
      <table className="w-full min-w-160 border-collapse text-sm">
        <thead>
          <tr>
            {table.header.map((cell, index) => (
              <th key={index} scope="col" className="border border-border bg-muted px-3 py-2 text-left align-top font-semibold">
                {renderInline(cell.tokens)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, index) => (
                <td key={index} className="border border-border px-3 py-2 align-top">{renderInline(cell.tokens)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 사진을 그리는 데 필요한 것과 표의 이름. */
interface ManualContext {
  label: string;
  documentId: string;
  shots: readonly HelpManualShot[];
}

function renderBlocks(tokens: Token[], context: ManualContext): ReactNode[] {
  let tables = 0;
  return (tokens as MarkedToken[]).map((token, index) => {
    switch (token.type) {
      case 'space':
      case 'hr':
        return null;
      case 'heading':
        return <p key={index} className="my-3 font-semibold">{renderInline(token.tokens)}</p>;
      case 'paragraph': {
        const picture = token.tokens[0] as MarkedToken | undefined;
        if (picture?.type === 'image') {
          const shot = context.shots.find((item) => picture.href === `shot:${item.shotId}`);
          return shot ? <ManualShot key={index} documentId={context.documentId} shot={shot} alt={picture.text.replace(/[`*]/g, '')} caption={<ManualInline markdown={picture.text} />} /> : null;
        }
        return <p key={index} className="my-3 leading-relaxed">{renderInline(token.tokens)}</p>;
      }
      case 'text':
        return <Fragment key={index}>{token.tokens ? renderInline(token.tokens) : token.text}</Fragment>;
      case 'list': {
        const List = token.ordered ? 'ol' : 'ul';
        return (
          <List
            key={index}
            {...(token.ordered && typeof token.start === 'number' ? { start: token.start } : {})}
            className={token.ordered ? 'my-3 list-decimal space-y-1 pl-6' : 'my-3 list-disc space-y-1 pl-6'}
          >
            {token.items.map((item, itemIndex) => <li key={itemIndex}>{renderBlocks(item.tokens, context)}</li>)}
          </List>
        );
      }
      case 'table':
        tables += 1;
        return <ManualTable key={index} table={token} label={`${context.label} 표 ${tables}`} />;
      case 'blockquote':
        return (
          <blockquote key={index} className="my-3 border-l-4 border-primary bg-primary/5 px-4 py-1">
            {renderBlocks(token.tokens, context)}
          </blockquote>
        );
      case 'code':
        return <pre key={index} className="my-3 overflow-x-auto rounded-md bg-muted p-3 font-mono text-sm">{token.text}</pre>;
      default:
        return <p key={index} className="my-3 leading-relaxed">{token.raw}</p>;
    }
  });
}

/** 제목처럼 한 줄인 글을 그린다. */
export function ManualInline({ markdown }: { markdown: string }) {
  return <>{renderInline(Lexer.lexInline(markdown))}</>;
}

/** 매뉴얼 본문을 화면 요소로 그린다. HTML 문자열을 거치지 않으므로 본문에 적힌 태그는 글자로 보인다. */
export function ManualMarkdown({ markdown, ...context }: { markdown: string } & ManualContext) {
  return <>{renderBlocks(Lexer.lex(markdown), context)}</>;
}

/** 굵게 표시의 안쪽 양 끝에 읽는 동안만 넣는 글자. */
const BOLD_EDGE = '\uE000';

/**
 * 도우미의 답을 화면 요소로 그린다. 답에 든 링크는 열 권한이 있는지 모르므로 글자로만 두고, 이동은 근거 문서 목록에 맡긴다.
 *
 * 마크다운은 `**1단계(작성)**에서`처럼 문장 부호와 글자 사이에 낀 별표를 굵게로 읽지 않는다. 한국어는 닫는 괄호에 조사를
 * 바로 붙여 쓰므로, 읽는 동안 별표 안쪽에 부호가 아닌 글자를 넣었다가 뺀다. `12**-**34`처럼 가린 자리의 별표는 건드리지 않는다.
 */
export function AnswerMarkdown({ markdown }: { markdown: string }) {
  const tokens = Lexer.lex(markdown.replace(/\*\*(?=\S)(?=[^*\n]*[\p{L}\p{N}])([^*\n]+?)(?<=\S)\*\*/gu, `**${BOLD_EDGE}$1${BOLD_EDGE}**`));
  walkTokens(tokens, (token) => {
    if (token.type === 'link' || token.type === 'image') token.type = 'text';
    token.raw = token.raw.replaceAll(BOLD_EDGE, '');
    if ('text' in token && typeof token.text === 'string') token.text = token.text.replaceAll(BOLD_EDGE, '');
  });
  return <>{renderBlocks(tokens, { label: '답변', documentId: '', shots: [] })}</>;
}
