export interface PubPeerComment {
  id: number;
  number: number;
  user: string;
  createdAt: string;
  markdown: string;
  isAuthorResponse: boolean;
  isEditorResponse: boolean;
  source?: string;
}

export interface PubPeerCommentsRequest {
  type: "FLORA_PUBPEER_COMMENTS";
  url: string;
}

export interface PubPeerCommentsResponse {
  type: "FLORA_PUBPEER_COMMENTS_RESULT";
  comments: PubPeerComment[] | null;
  error: string | null;
}

// The worker's host permission covers pubpeer.com only, so a www. link is fetched from the bare host.
export function pubPeerThreadUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    if (parsed.protocol !== "https:" || (host !== "pubpeer.com" && !host.endsWith(".pubpeer.com"))) return null;
    return /^\/publications\/[A-Za-z0-9]+\/?$/.test(parsed.pathname) ? `https://pubpeer.com${parsed.pathname}` : null;
  } catch {
    return null;
  }
}

export function isPubPeerThreadUrl(url: string): boolean {
  return pubPeerThreadUrl(url) !== null;
}

export function isPubPeerCommentsRequest(msg: unknown): msg is PubPeerCommentsRequest {
  if (typeof msg !== "object" || msg === null) return false;
  const record = msg as Record<string, unknown>;
  return record.type === "FLORA_PUBPEER_COMMENTS" &&
    typeof record.url === "string" &&
    isPubPeerThreadUrl(record.url);
}

const PAGE_DATA = /<script\b[^>]*\bdata-page="app"[^>]*>([\s\S]*?)<\/script>/i;

function isPublished(raw: unknown): boolean {
  const status = typeof raw === "object" && raw !== null ? (raw as {status?: unknown}).status : undefined;
  return status === undefined || status === "published";
}

function toComment(raw: unknown): PubPeerComment | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== "number" || typeof c.contentMarkdown !== "string") return null;
  return {
    id: c.id,
    number: typeof c.number === "number" ? c.number : 0,
    user: typeof c.user === "string" ? c.user : "",
    createdAt: typeof c.createdAt === "string" ? c.createdAt : "",
    markdown: c.contentMarkdown,
    isAuthorResponse: c.isAuthorResponse === true,
    isEditorResponse: c.isEditorResponse === true,
  };
}

const URL_TOKEN = /(https?:\/\/[^\s<>]+)/;

const escapeMarkdown = (text: string): string =>
  text.split(URL_TOKEN).map((part, i) => i % 2 ? part : part.replace(/[\\`*_[\]~#]/g, "\\$&")).join("");

const HTML_BLOCK_END = new Set(["p", "div", "blockquote", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "table", "tr"]);

const PRE_ENTITIES: Record<string, string> = {amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " "};

const decodePreText = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return PRE_ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

function codeBlock(text: string): string {
  const body = text.replace(/^\n/, "").replace(/\s+$/, "");
  const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `\n\n${fence}\n${body}\n${fence}\n\n`;
}

const tidyProse = (text: string): string => text.replace(/[ \t]*\n[ \t]*/g, "\n");

export function commentHtmlToMarkdown(html: string): string {
  const parts: string[] = [];
  let out = "";
  let href: string | null = null;
  let pre: string | null = null;
  for (const token of html.split(/(<[^>]*>)/)) {
    const tag = /^<\s*(\/?)\s*([a-z0-9]+)([^>]*)>$/i.exec(token);
    if (pre !== null) {
      if (!tag) pre += decodePreText(token);
      else if (tag[2].toLowerCase() === "br") pre += "\n";
      else if (tag[2].toLowerCase() === "pre" && tag[1]) {
        parts.push(tidyProse(out), codeBlock(pre));
        out = "";
        pre = null;
      }
      continue;
    }
    if (tag && tag[2].toLowerCase() === "pre" && !tag[1]) {
      pre = "";
      continue;
    }
    if (!tag) {
      if (!token.startsWith("<")) out += escapeMarkdown(token.replace(/\s+/g, " "));
      continue;
    }
    const [, closing, rawName, attrs] = tag;
    const name = rawName.toLowerCase();
    if (name === "br") out += "\n";
    else if (name === "li" && !closing) out += "\n- ";
    else if (HTML_BLOCK_END.has(name)) out += "\n\n";
    else if (name === "strong" || name === "b") out += "**";
    else if (name === "em" || name === "i") out += "*";
    else if (name === "a" && !closing) {
      const target = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      const value = target ? (target[1] ?? target[2]).trim() : "";
      href = /^https?:\/\//i.test(value) ? value.replace(/[()\s<>]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`) : null;
      if (href) out += "[";
    } else if (name === "a" && closing && href) {
      out += `](${href})`;
      href = null;
    }
  }
  if (pre !== null) parts.push(tidyProse(out), codeBlock(pre));
  else parts.push(tidyProse(out));
  return parts.map((part, i) => {
    if (i % 2) return part;
    let prose = part.replace(/\n{3,}/g, "\n\n");
    if (i > 0) prose = prose.replace(/^\s+/, "");
    if (i < parts.length - 1) prose = prose.replace(/\s+$/, "");
    return prose;
  })
    .join("").replace(/^\n+|\s+$/g, "").replace(/^[ \t]+/, "");
}

function toThirdPartyComment(raw: unknown): PubPeerComment | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== "number" || typeof c.contentHtml !== "string") return null;
  return {
    id: c.id,
    number: 0,
    user: typeof c.user === "string" ? c.user : "",
    createdAt: typeof c.createdAt === "string" ? c.createdAt : "",
    markdown: commentHtmlToMarkdown(c.contentHtml),
    isAuthorResponse: false,
    isEditorResponse: false,
    ...(typeof c.sourceLabel === "string" && c.sourceLabel ? {source: c.sourceLabel} : {}),
  };
}

function oldestFirst(comments: PubPeerComment[]): PubPeerComment[] {
  let last = -Infinity;
  const keyed = comments.map((comment) => {
    const time = Date.parse(comment.createdAt);
    if (!Number.isNaN(time)) last = time;
    return {comment, time: last};
  });
  return keyed.sort((a, b) => a.time - b.time).map(({comment}) => comment);
}

export function extractPubPeerComments(html: string): PubPeerComment[] | null {
  const match = PAGE_DATA.exec(html);
  if (!match) return null;
  let page: unknown;
  try {
    page = JSON.parse(match[1]);
  } catch {
    return null;
  }
  const props = (page as {props?: {comments?: unknown; thirdPartyComments?: unknown}} | null)?.props;
  const comments = props?.comments;
  if (!Array.isArray(comments)) return null;
  const thirdParty = Array.isArray(props?.thirdPartyComments) ? props.thirdPartyComments : [];
  const published = comments.filter(isPublished);
  const parsed = oldestFirst([...published.map(toComment), ...thirdParty.map(toThirdPartyComment)]
    .filter((c): c is PubPeerComment => c !== null));
  return published.length + thirdParty.length > 0 && parsed.length === 0 ? null : parsed;
}
