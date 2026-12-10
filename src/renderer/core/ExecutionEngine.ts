import {
  containsDangerousCode,
  areBracketsBalanced,
  hasIncompleteStatement,
  looksLikeIncompleteTyping,
} from "../utils/codeGuards";
import { transpileTS, createSource } from "../utils/tsHelpers";
import * as ts from "typescript";
import { EXECUTION_TIMEOUT, MAX_OUTPUT_LINES } from "../config/constants";
import { codeFrameColumns } from "@babel/code-frame";
import { t } from "i18next";

export type LogSink = (
  type: "log" | "error" | "warn" | "info" | "result" | "security",
  args: any[]
) => void;

export class ExecutionEngine {
  private abortCtrl: AbortController | null = null;

  // Public method to abort the current execution
  abort() {
    if (this.abortCtrl) {
      this.abortCtrl.abort();
      this.abortCtrl = null;
    }
  }

  isReady(code: string) {
    const c = code.trim();
    if (!c) return false;
    if (hasIncompleteStatement(c)) return false;
    if (!areBracketsBalanced(c)) return false;
    if (looksLikeIncompleteTyping(c)) return false;
    return true;
  }

  private isTS(code: string) {
    return /\b(interface|type|enum|implements|extends|abstract|public|private|protected|readonly|declare)\b|:\s*(string|number|boolean|any|void|never|unknown)\b|<[^>]+>/.test(
      code
    );
  }

  private normalizeForDeclarations(src: string) {
    return src
      .replace(
        /for\s*\(\s*(?!var|let|const)([A-Za-z_$][\w$]*)\s+of\s+([^)]*)\)/g,
        "for (let $1 of $2)"
      )
      .replace(
        /for\s*\(\s*(?!var|let|const)([A-Za-z_$][\w$]*)\s+in\s+([^)]*)\)/g,
        "for (let $1 in $2)"
      );
  }

  private injectForInOfGuards(code: string): string {
    // Find for...in/of and add a guard after the opening brace
    const forInOfRegex = /\bfor\s*\(/g;
    let result = "";
    let lastIndex = 0;
    let match;
    
    while ((match = forInOfRegex.exec(code)) !== null) {
      const afterParen = forInOfRegex.lastIndex; // position after the (
      
      // Find the matching closing parenthesis
      let depth = 1;
      let i = afterParen;
      while (i < code.length && depth > 0) {
        const ch = code[i];
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') depth--;
        i++;
      }
      
      // Extract the contents of the for(...)
      const forContent = code.slice(afterParen, i - 1);
      
      // Check whether it is for...in or for...of (not a classic for with ;)
      if (!/\b(in|of)\b/.test(forContent) || forContent.includes(';')) {
        continue; // It is a classic for, handled by the other regex
      }
      
      // Find the opening brace {
      let bracePos = i;
      while (bracePos < code.length && /\s/.test(code[bracePos])) bracePos++;
      
      if (code[bracePos] === '{') {
        // Add the code up to after the brace, then the guard
        result += code.slice(lastIndex, bracePos + 1);
        result += " __loopGuard();";
        lastIndex = bracePos + 1;
      }
      
      forInOfRegex.lastIndex = bracePos + 1;
    }
    
    result += code.slice(lastIndex);
    return result;
  }

  // Instrument ALL console.log/warn/error/info calls to include the line number
  private instrumentConsoleCalls(code: string): string {
    const lines = code.split('\n');
    return lines.map((line, idx) => {
      const lineNo = idx + 1;
      // Find console.log/warn/error/info and locate the correct closing parenthesis
      const consoleRegex = /\b(console\s*\.\s*(?:log|warn|error|info))\s*\(/g;
      let result = line;
      let match;
      let offset = 0;
      
      while ((match = consoleRegex.exec(line)) !== null) {
        const methodEnd = consoleRegex.lastIndex; // position after the (
        
        // Find the matching closing parenthesis
        let depth = 1;
        let i = methodEnd;
        while (i < line.length && depth > 0) {
          if (line[i] === '(') depth++;
          else if (line[i] === ')') depth--;
          i++;
        }
        
        if (depth === 0) {
          const args = line.slice(methodEnd, i - 1);
          const lineArg = `{__line:${lineNo}}`;
          const newCall = args.trim()
            ? `${match[1]}(${lineArg}, ${args})`
            : `${match[1]}(${lineArg})`;
          
          const before = result.slice(0, match.index + offset);
          const after = result.slice(i + offset);
          result = before + newCall + after;
          offset += newCall.length - (i - match.index);
        }
      }
      
      return result;
    }).join('\n');
  }

  // Instrument top-level expressions in the original TypeScript/JavaScript code
  // Runs BEFORE transpiling to preserve line numbers
  private instrumentTopLevelExpressions(code: string) {
    try {
      // Use ScriptKind.TS to support TypeScript
      const source = createSource(code, ts.ScriptKind.TS);
      const statements = source.statements;
      if (!statements.length) return code;
      let out = "";
      let cursor = 0;
      for (const stmt of statements) {
        const start = stmt.getStart(source),
          end = stmt.end;
        out += code.slice(cursor, start);
        if (stmt.kind === ts.SyntaxKind.ExpressionStatement) {
          const txt = code
            .slice(start, end)
            .trim()
            .replace(/;+\s*$/, "");
          const lc = source.getLineAndCharacterOfPosition(start).line + 1;
          
          // Do not instrument console.* (already instrumented in instrumentConsoleCalls)
          if (/^console\s*\./.test(txt)) {
            out += code.slice(start, end);
          } 
          // No instrumentar llamadas a funciones simples (evitar undefined)
          else if (this.isVoidFunctionCall(txt)) {
            out += code.slice(start, end);
          } else {
            out += `recordResult(${txt}, ${lc});`;
          }
        } else {
          out += code.slice(start, end);
        }
        cursor = end;
      }
      out += code.slice(cursor);
      return out;
    } catch {
      return code;
    }
  }

  // Detect whether it is a function call that probably returns no value
  private isVoidFunctionCall(txt: string): boolean {
    const simpleCallPattern = /^[a-zA-Z_$][a-zA-Z0-9_$]*\s*\(/;
    const methodCallPattern = /^[a-zA-Z_$][a-zA-Z0-9_$]*\s*\.\s*[a-zA-Z_$][a-zA-Z0-9_$]*\s*\(/;
    
    if (simpleCallPattern.test(txt) || methodCallPattern.test(txt)) {
      // Exceptions: constructors and functions that typically return a value
      const exceptions = /^(new\s|Array|Object|String|Number|Boolean|Date|Math\.|JSON\.|parseInt|parseFloat|eval|prompt|confirm)/;
      if (!exceptions.test(txt)) {
        return true;
      }
    }
    return false;
  }

  private wrap(code: string): { wrapped: string; userStartLine: number } {
    const normalized = this.normalizeForDeclarations(code);
    // console.log and expression instrumentation already happened before transpiling (in run())
    const USER_START = "/*__USER_CODE_START__*/";
    
    let withGuards = normalized;
    
    // 1. Inyectar guard en while loops
    // Only replace if the while has a body (followed by { or a statement)
    withGuards = withGuards.replace(
      /\bwhile\s*\(([^)]*)\)\s*(\{|[^;\s])/g, 
      (match, cond, body) => `while((__loopGuard()) && (${cond})) ${body}`
    );
    // Handle a while with no explicit body (while(cond);)
    withGuards = withGuards.replace(
      /\bwhile\s*\(([^)]*)\)\s*;/g,
      (match, cond) => `while((__loopGuard()) && (${cond}));`
    );
    
    // 2. Inyectar guard en for...in/of loops
    // Use a function to find the correct closing parenthesis (handling nested arrays/objects)
    withGuards = this.injectForInOfGuards(withGuards);
    
    // 3. Inject a guard into the classic for (init; cond; incr)
    withGuards = withGuards.replace(
      /\bfor\s*\(([^;]+);([^;]*);([^)]*)\)/g, 
      (_m, init, cond, incr) => {
        // Make sure it is not a wrongly captured for...in/of
        if (/\b(in|of)\b/.test(init)) return _m;
        const c = (cond || "").trim();
        const gc = c ? `(__loopGuard()) && (${c})` : `(__loopGuard()) && true`;
        return `for(${init}; ${gc}; ${incr})`;
      }
    );

    const prefix = `
let __loopCount=0;
const __maxLoops=100000;
function __loopGuard(){
  if(++__loopCount>=__maxLoops) throw new Error('Infinite loop detected');
  return true;
}
const __original = function(){
${USER_START}
`;
    const suffix = `
};
try { __original(); } catch(e){ throw e; }
//# sourceURL=playground.js
`;
    const wrapped = `${prefix}${withGuards}\n${suffix}`.trim();
    const userStartLine = prefix.split("\n").length; // first user line (1-based)
    return { wrapped, userStartLine };
  }

  async run(rawCode: string, sink: LogSink) {
    if (containsDangerousCode(rawCode)) {
      sink("security", [t('potentiallyDangerousCode')]);
      return;
    }
    
    // Detect loops with no body (e.g. a bare while(true))
    const loopWithoutBody = this.detectLoopWithoutBody(rawCode);
    if (loopWithoutBody) {
      sink("error", [this.formatLoopError(rawCode, loopWithoutBody)]);
      return;
    }
    
    // abort anterior
    this.abortCtrl?.abort();
    const abortCtrl = new AbortController();
    this.abortCtrl = abortCtrl;

    const isTS = this.isTS(rawCode);
    // Instrument BEFORE transpiling to preserve the original line numbers
    const withConsoleInstrumented = this.instrumentConsoleCalls(rawCode);
    const withExpressionsInstrumented = this.instrumentTopLevelExpressions(withConsoleInstrumented);
    const code = isTS ? transpileTS(withExpressionsInstrumented) : withExpressionsInstrumented;
    const { wrapped: safeCode, userStartLine } = this.wrap(code);

    const logs: Array<{ type: any; args: any[] }> = [];
    let lines = 0;
    const started = Date.now();
    const mockConsole = ["log", "error", "warn", "info"].reduce(
      (acc: any, k) => {
        acc[k] = (...args: any[]) => {
          if (abortCtrl.signal.aborted) return;
          if (lines >= MAX_OUTPUT_LINES) {
            sink("security", [
              t('outputLimitReached', { count: MAX_OUTPUT_LINES }),
            ]);
            abortCtrl.abort();
            return;
          }
          if (Date.now() - started > EXECUTION_TIMEOUT) {
            sink("security", [t('executionStoppedByTimeout')]);
            abortCtrl.abort();
            return;
          }
          
          // Extract the line from the first argument if it is our marker
          let lineNo: number | undefined;
          let realArgs = args;
          if (args[0] && typeof args[0] === "object" && "__line" in args[0]) {
            lineNo = args[0].__line;
            realArgs = args.slice(1);
          }
          
          logs.push({ type: k, args: lineNo !== undefined ? [lineNo, ...realArgs] : realArgs });
          lines++;
        };
        return acc;
      },
      {}
    );
    const recordResult = (val: any, line?: number) => {
      if (abortCtrl.signal.aborted) return;
      if (lines >= MAX_OUTPUT_LINES) {
        sink("security", [
          t('outputLimitReached', { count: MAX_OUTPUT_LINES }),
        ]);
        abortCtrl.abort();
        return;
      }
      if (Date.now() - started > EXECUTION_TIMEOUT) {
        sink("security", [t('executionStoppedByTimeout')]);
        abortCtrl.abort();
        return;
      }
      logs.push({ type: "result", args: [line, val] });
      lines++;
    };

    const timeout = setTimeout(() => {
      if (!abortCtrl.signal.aborted) {
        sink("security", [
          t('executionStoppedByTimeoutSeconds', { seconds: EXECUTION_TIMEOUT / 1000 }),
        ]);
        abortCtrl.abort();
      }
    }, EXECUTION_TIMEOUT);

    try {
      const fn = new Function(
        "console",
        "AbortSignal",
        "recordResult",
        safeCode
      );
      fn(mockConsole, abortCtrl.signal, recordResult);
      if (abortCtrl.signal.aborted) return;
      for (const l of logs) sink(l.type, l.args);
    } catch (e) {
      const err = e as any; // if you want to treat it as any
      sink("error", [this.friendly(err, rawCode, userStartLine)]);
    } finally {
      clearTimeout(timeout);
      this.abortCtrl = null;
    }
  }

  private friendly(error: Error, rawCode: string, userStartLine?: number) {
    const msg = error.message || String(error);
    const errorName = error.name || 'Error';
    
    // Detectar error de bucle infinito (nuestro guard)
    if (msg.includes('Infinite loop detected') || msg.includes('infinite loop')) {
      const translatedMsg = t('infiniteLoopDetected');
      const loopLoc = this.findLoopLocation(rawCode);
      if (loopLoc) {
        const frame = codeFrameColumns(
          rawCode,
          { start: { line: loopLoc.line, column: loopLoc.column } },
          { linesAbove: 1, linesBelow: 1, highlightCode: false }
        );
        return `${errorName}: ${translatedMsg}\n\n${frame}`;
      }
      return `${errorName}: ${translatedMsg}`;
    }

    // Try to extract the error location
    const wrappedLoc = this.extractLocation(error);
    const mapped = userStartLine ? this.mapWrappedToRaw(wrappedLoc, userStartLine) : null;
    const loc = mapped || wrappedLoc;
    
    if (loc?.line && loc?.column && loc.line > 0 && loc.line <= rawCode.split('\n').length) {
      try {
        const frame = codeFrameColumns(
          rawCode,
          { start: { line: loc.line, column: Math.max(1, loc.column) } },
          { linesAbove: 2, linesBelow: 2, highlightCode: false }
        );
        return `${errorName}: ${msg}\n\n${frame}`;
      } catch {
        // fallback
      }
    }

    // Buscar variable no definida
    const notDefined = msg.match(/(\w+) is not defined/);
    if (notDefined) {
      const varName = notDefined[1];
      const varLoc = this.findVariableUsage(rawCode, varName);
      if (varLoc) {
        const frame = codeFrameColumns(
          rawCode,
          { start: { line: varLoc.line, column: varLoc.column } },
          { linesAbove: 1, linesBelow: 1, highlightCode: false }
        );
        return `ReferenceError: ${msg}\n\n${frame}`;
      }
      return `ReferenceError: '${varName}' is not defined`;
    }

    // Variable redeclaration
    const redecl = msg.match(/Identifier ['"]?([A-Za-z_$][\w$]*)['"]? has already been declared/);
    if (redecl) {
      const name = redecl[1];
      const declLoc = this.findLastDeclaration(rawCode, name);
      if (declLoc) {
        const frame = codeFrameColumns(
          rawCode,
          { start: { line: declLoc.line, column: declLoc.column } },
          { linesAbove: 1, linesBelow: 1, highlightCode: false }
        );
        return `SyntaxError: ${msg}\n\n${frame}`;
      }
    }

    // Syntax error - find the problematic token
    if (msg.includes("Unexpected token") || msg.includes("Unexpected end")) {
      const syntaxLoc = this.findSyntaxErrorLocation(rawCode, msg);
      if (syntaxLoc) {
        const frame = codeFrameColumns(
          rawCode,
          { start: { line: syntaxLoc.line, column: syntaxLoc.column } },
          { linesAbove: 1, linesBelow: 1, highlightCode: false }
        );
        return `SyntaxError: ${msg}\n\n${frame}`;
      }
    }

    // Generic fallback
    return `${errorName}: ${msg}`;
  }

  // Find the location of a loop (while, for)
  private findLoopLocation(code: string): { line: number; column: number } | null {
    const lines = code.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(/\b(while|for)\s*\(/);
      if (match) {
        return { line: i + 1, column: (match.index || 0) + 1 };
      }
    }
    return null;
  }

  // Find a variable usage
  private findVariableUsage(code: string, varName: string): { line: number; column: number } | null {
    const lines = code.split('\n');
    const regex = new RegExp(`\\b${varName}\\b`);
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(regex);
      if (match) {
        return { line: i + 1, column: (match.index || 0) + 1 };
      }
    }
    return null;
  }

  // Find the last variable declaration
  private findLastDeclaration(code: string, name: string): { line: number; column: number } | null {
    const lines = code.split('\n');
    const declRx = new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`);
    let result: { line: number; column: number } | null = null;
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(declRx);
      if (match) {
        result = { line: i + 1, column: (match.index || 0) + 1 };
      }
    }
    return result;
  }

  // Find the syntax error location
  private findSyntaxErrorLocation(code: string, msg: string): { line: number; column: number } | null {
    // Try to extract (line:column) from the message
    const locMatch = msg.match(/\((\d+):(\d+)\)/);
    if (locMatch) {
      return { line: parseInt(locMatch[1]), column: parseInt(locMatch[2]) };
    }
    // If there is no location, point to the last non-empty line
    const lines = code.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].trim()) {
        return { line: i + 1, column: 1 };
      }
    }
    return { line: 1, column: 1 };
  }

  private extractLocation(error: any): { line?: number; column?: number } {
    const st = String(error?.stack || "");
    // Prefer frames pointing at our named script
    const re = /playground\.js:(\d+):(\d+)/g;
    let m: RegExpExecArray | null;
    let last: RegExpExecArray | null = null;
    while ((m = re.exec(st))) last = m;
    if (last) return { line: Number(last[1]), column: Number(last[2]) };

    // 1) Via direct properties
    const ln = Number((error?.lineNumber ?? error?.line ?? error?.loc?.line));
    const cn = Number((error?.columnNumber ?? error?.column ?? error?.loc?.column));
    if (Number.isFinite(ln) && Number.isFinite(cn)) return { line: ln, column: cn };

    // 2) Message with a "(line:column)" pattern
    const msg = String(error?.message || "");
    const mm = msg.match(/\((\d+):(\d+)\)/);
    if (mm) return { line: Number(mm[1]), column: Number(mm[2]) };

    // 3) Generic stack with a ":line:column" pattern
    const s = st.match(/:(\d+):(\d+)\b/);
    if (s) return { line: Number(s[1]), column: Number(s[2]) };

    return {};
  }

  private mapWrappedToRaw(
    loc: { line?: number; column?: number },
    userStartLine: number
  ): { line: number; column: number } | null {
    if (!loc?.line || !loc?.column) return null;
    const rawLine = loc.line - userStartLine + 1; // convert from the start of the user block
    if (rawLine < 1) return null;
    return { line: rawLine, column: loc.column };
  }

  // Detect loops with no body (while(true), for(...) without {})
  private detectLoopWithoutBody(code: string): { type: string; line: number; column: number } | null {
    const lines = code.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      
      // Detect while(...) or for(...) at end of line with no body
      const whileMatch = trimmed.match(/^(while\s*\([^)]+\))\s*$/);
      if (whileMatch) {
        // Check whether the next line holds the body
        const nextLine = lines[i + 1]?.trim() || '';
        if (!nextLine.startsWith('{') && !nextLine.match(/^[a-zA-Z_$]/)) {
          return { type: 'while', line: i + 1, column: (line.indexOf('while') || 0) + 1 };
        }
      }
      
      // Detectar for incompleto
      const forIncomplete = trimmed.match(/^for\s*(\(.*)?$/);
      if (forIncomplete && !trimmed.includes(')')) {
        return { type: 'for', line: i + 1, column: (line.indexOf('for') || 0) + 1 };
      }
    }
    return null;
  }

  // Format the bodyless-loop error
  private formatLoopError(code: string, loc: { type: string; line: number; column: number }): string {
    const msg = loc.type === 'while'
      ? `SyntaxError: ${t('infiniteLoopWithoutBody')}`
      : `SyntaxError: ${t('incompleteControlStructure')}`;

    const frame = codeFrameColumns(
      code,
      { start: { line: loc.line, column: loc.column } },
      { linesAbove: 1, linesBelow: 1, highlightCode: false }
    );

    return `${msg}\n\n${frame}`;
  }
}
