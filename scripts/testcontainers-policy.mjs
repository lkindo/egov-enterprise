// 원장 검사는 JS·Gradle·셸 소스에도 이 마스크를 쓴다. 이관 시험의 Java 스캔은 백틱을 구분자로 쓰지 않는다.
export function javaCodeMask(source, { templates = true } = {}) {
  const output = source.split('');
  let state = 'code';
  for (let index = 0; index < source.length; index += 1) {
    const current = source[index];
    const next = source[index + 1];
    const third = source[index + 2];
    if (state === 'line') {
      if (current === '\n') state = 'code';
      else output[index] = ' ';
      continue;
    }
    if (state === 'block') {
      if (current === '*' && next === '/') {
        output[index] = output[index + 1] = ' ';
        index += 1;
        state = 'code';
      } else if (current !== '\n' && current !== '\r') output[index] = ' ';
      continue;
    }
    if (state === 'string' || state === 'character' || state === 'template') {
      if (current === '\\') {
        output[index] = ' ';
        if (index + 1 < output.length) output[index + 1] = ' ';
        index += 1;
      } else if ((state === 'string' && current === '"')
        || (state === 'character' && current === "'")
        || (state === 'template' && current === '`')) {
        output[index] = ' ';
        state = 'code';
      } else if (current !== '\n' && current !== '\r') output[index] = ' ';
      continue;
    }
    if (state === 'text-block') {
      if (current === '"' && next === '"' && third === '"') {
        output[index] = output[index + 1] = output[index + 2] = ' ';
        index += 2;
        state = 'code';
      } else if (current !== '\n' && current !== '\r') output[index] = ' ';
      continue;
    }
    if (current === '/' && next === '/') {
      output[index] = output[index + 1] = ' ';
      index += 1;
      state = 'line';
    } else if (current === '/' && next === '*') {
      output[index] = output[index + 1] = ' ';
      index += 1;
      state = 'block';
    } else if (current === '"' && next === '"' && third === '"') {
      output[index] = output[index + 1] = output[index + 2] = ' ';
      index += 2;
      state = 'text-block';
    } else if (current === '"') {
      output[index] = ' ';
      state = 'string';
    } else if (current === "'") {
      output[index] = ' ';
      state = 'character';
    } else if (templates && current === '`') {
      output[index] = ' ';
      state = 'template';
    }
  }
  return output.join('');
}

function stripOuterParens(expr) {
  let current = expr.trim();
  while (current.startsWith('(') && current.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < current.length; i += 1) {
      if (current[i] === '(') depth += 1;
      else if (current[i] === ')') depth -= 1;
      if (depth === 0 && i < current.length - 1) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll || depth !== 0) break;
    current = current.slice(1, -1).trim();
  }
  return current;
}

function decodeJavaUnicodeEscapes(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    if (source[i] !== '\\') {
      out += source[i];
      i += 1;
      continue;
    }
    let slashEnd = i;
    while (slashEnd < source.length && source[slashEnd] === '\\') slashEnd += 1;
    const count = slashEnd - i;
    if (count % 2 === 1 && source[slashEnd] === 'u') {
      let uEnd = slashEnd;
      while (uEnd < source.length && source[uEnd] === 'u') uEnd += 1;
      const hex = source.slice(uEnd, uEnd + 4);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += '\\'.repeat(count - 1) + String.fromCharCode(parseInt(hex, 16));
        i = uEnd + 4;
        continue;
      }
    }
    out += source.slice(i, slashEnd);
    i = slashEnd;
  }
  return out;
}

export function hasDisabledWithoutDocker(source, options) {
  const code = javaCodeMask(decodeJavaUnicodeEscapes(source), options);
  const re = /@\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)*Testcontainers\b/g;
  let match;
  while ((match = re.exec(code)) !== null) {
    let cursor = re.lastIndex;
    while (cursor < code.length && /\s/.test(code[cursor])) cursor += 1;
    if (code[cursor] !== '(') continue;
    let depth = 0;
    let end = -1;
    for (let i = cursor; i < code.length; i += 1) {
      if (code[i] === '(') depth += 1;
      else if (code[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) return true;
    const inner = code.slice(cursor + 1, end);
    const args = [];
    let argDepth = 0;
    let start = 0;
    for (let i = 0; i < inner.length; i += 1) {
      if (inner[i] === '(' || inner[i] === '{') argDepth += 1;
      else if (inner[i] === ')' || inner[i] === '}') argDepth -= 1;
      else if (inner[i] === ',' && argDepth === 0) {
        args.push(inner.slice(start, i));
        start = i + 1;
      }
    }
    args.push(inner.slice(start));
    for (const arg of args) {
      const kv = /^\s*disabledWithoutDocker\s*=\s*([\s\S]+?)\s*$/.exec(arg);
      if (kv && stripOuterParens(kv[1]) !== 'false') return true;
    }
  }
  return false;
}
