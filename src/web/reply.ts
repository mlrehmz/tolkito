import { marked, type Token, type Tokens } from "marked";
import { markMentions } from "./mentions.js";

// Only local, inert elements. Never interpret provider HTML or fetch linked resources.
function render(parent: HTMLElement | DocumentFragment, tokens: Token[]) {
  for (const token of tokens) {
    const element = (name: string) => {
      const node = document.createElement(name);
      parent.append(node);
      return node;
    };
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "heading":
        render(element(`h${token.depth}`), token.tokens ?? []);
        break;
      case "paragraph":
      case "blockquote":
      case "strong":
      case "em":
      case "del":
        render(element(token.type === "paragraph" ? "p" : token.type), token.tokens ?? []);
        break;
      case "br":
      case "hr":
        element(token.type);
        break;
      case "list": {
        const list = element(token.ordered ? "ol" : "ul");
        if (typeof token.start === "number") list.setAttribute("start", String(token.start));
        for (const item of token.items) {
          const li = document.createElement("li");
          list.append(li);
          if (item.task) li.append(item.checked ? "☑ " : "☐ ");
          render(li, item.tokens);
        }
        break;
      }
      case "table": {
        const table = document.createElement("table");
        element("div").append(table);
        const row = (cells: Tokens.TableCell[]) => {
          const tr = table.insertRow();
          for (const cell of cells) {
            const node = document.createElement(cell.header ? "th" : "td");
            tr.append(node);
            render(node, cell.tokens);
          }
        };
        row(token.header);
        for (const cells of token.rows) row(cells);
        break;
      }
      case "code":
      case "codespan": {
        const code = document.createElement("code");
        code.textContent = token.text;
        (token.type === "code" ? element("pre") : parent).append(code);
        break;
      }
      case "text":
      case "escape":
        if ("tokens" in token && token.tokens) render(parent, token.tokens);
        else if (token.type === "text" && token.text.includes("@")) {
          const span = document.createElement("span");
          span.textContent = token.text;
          markMentions(span);
          parent.append(span);
        } else parent.append(token.text);
        break;
      default:
        parent.append(token.raw);
    }
  }
}

export function formatReply(target: HTMLElement, source: string) {
  const content = document.createDocumentFragment();
  try {
    render(content, marked.lexer(source, { gfm: true, breaks: true }));
    target.replaceChildren(content);
  } catch {
    target.textContent = source;
  }
}

// Pace only the view. The feed cursor and durable text never wait on animation.
export function wordStream(paint: (text: string) => void, initial = "") {
  let shown = initial,
    pending = "",
    timer: number | undefined,
    ended = false,
    waitingForBoundary = false;
  function flush() {
    window.clearTimeout(timer);
    timer = undefined;
    waitingForBoundary = false;
    if (!pending) return;
    shown += pending;
    pending = "";
    paint(shown);
  }
  function tick() {
    timer = undefined;
    if (document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return flush();
    const next = /^\s*\S+\s*/u.exec(pending)?.[0];
    if (!next || next.length === pending.length) {
      if (ended || !next || /[\s.!?。！？…]$/u.test(next)) flush();
      else {
        // Allow split words to rejoin without hiding a paused or unspaced stream indefinitely.
        waitingForBoundary = true;
        timer = window.setTimeout(flush, 650);
      }
      return;
    }
    shown += next;
    pending = pending.slice(next.length);
    paint(shown);
    timer = window.setTimeout(tick, Math.max(16, 58 - pending.length / 8));
  }
  return {
    get pending() {
      return pending.length > 0;
    },
    append(chunk: string) {
      pending += chunk;
      if (waitingForBoundary) {
        if (!/[\s.!?。！？…]/u.test(chunk)) return;
        window.clearTimeout(timer);
        timer = undefined;
        waitingForBoundary = false;
      }
      if (timer === undefined) timer = window.setTimeout(tick, 32);
    },
    finish() {
      ended = true;
      if (waitingForBoundary || timer === undefined) flush();
    },
    flush,
    cancel() {
      window.clearTimeout(timer);
      pending = "";
      timer = undefined;
    },
  };
}
