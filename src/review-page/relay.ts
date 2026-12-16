export const RELAY = "https://ore-translation-feedback.translation-feedback-worker.workers.dev";
const TURNSTILE_SITEKEY = "0x4AAAAAAGHA58g-Hyf0_z7d";
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_KEY = "ore-translation-reviewer-email";
const MESSAGE_KEY = `ore-translation-message-${new URLSearchParams(location.search).get("lang") ?? ""}`;

export function savedEmail(): string {
  try { return localStorage.getItem(EMAIL_KEY) ?? ""; } catch { return ""; }
}

export function rememberEmail(email: string): void {
  try {
    if (email) localStorage.setItem(EMAIL_KEY, email); else localStorage.removeItem(EMAIL_KEY);
  } catch { /* the email still applies for this visit */ }
}

interface Turnstile {
  render(el: string | HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
}
declare global { interface Window { turnstile?: Turnstile } }

export interface SendOptions {
  title: string;
  summary: Node[];
  messageRequired: boolean;
  defaultName: string;
  doneText: string;
  path: "/review" | "/feedback";
  payload: (fields: { name: string; email: string; message: string; website: string; turnstileToken: string }) => unknown;
  onSent: (name: string) => void;
  onFailed: () => string;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
let widget: string | null = null;
let token = "";
let current: SendOptions | null = null;

function loadTurnstile(): Promise<void> {
  if (window.turnstile?.render) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("turnstile"));
    document.head.append(s);
  });
}

function showError(text: string): void {
  const e = $("send-error");
  e.hidden = !text;
  e.textContent = text;
}

function rememberMessage(text: string): void {
  try {
    if (text) localStorage.setItem(MESSAGE_KEY, text); else localStorage.removeItem(MESSAGE_KEY);
  } catch { /* the message still applies for this visit */ }
}

export function messageDraft(): string {
  return $<HTMLTextAreaElement>("send-message").value.trim();
}

export async function openSend(options: SendOptions): Promise<void> {
  current = options;
  $("send-title").textContent = options.title;
  $("send-summary").replaceChildren(...options.summary);
  $("send-optional").hidden = options.messageRequired;
  const name = $<HTMLInputElement>("send-name");
  if (!name.value) name.value = options.defaultName;
  const emailInput = $<HTMLInputElement>("send-email");
  if (!emailInput.value) emailInput.value = savedEmail();
  $<HTMLFormElement>("send-form").hidden = false;
  $("send-done").hidden = true;
  showError("");
  $<HTMLDialogElement>("send-dialog").showModal();
  (!name.value ? name : !emailInput.value ? emailInput : $<HTMLTextAreaElement>("send-message")).focus();
  try {
    await loadTurnstile();
    widget ??= window.turnstile!.render("#send-turnstile", {
      sitekey: TURNSTILE_SITEKEY,
      callback: (t: string) => { token = t; },
      "expired-callback": () => { token = ""; },
    });
  } catch {
    showError("The spam check could not load. Use Download instead, or try again later.");
  }
}

async function submit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (!current) return;
  const name = $<HTMLInputElement>("send-name").value.trim();
  const email = $<HTMLInputElement>("send-email").value.trim();
  const message = messageDraft();
  if (!name) return showError("Please enter your name.");
  if (!EMAIL.test(email)) return showError("Please enter a valid email address so we can reach you.");
  if (current.messageRequired && message.length < 3) return showError("Please write your feedback.");
  if (!token) return showError("Please wait for the check that you are not a bot to finish.");
  const button = $<HTMLButtonElement>("send-submit");
  button.disabled = true;
  showError("");
  try {
    const res = await fetch(`${RELAY}${current.path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(current.payload({ name, email, message, website: $<HTMLInputElement>("send-website").value, turnstileToken: token })),
    }).catch(() => { throw new Error("The server could not be reached."); });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error || "This could not be sent. Please try again.");
    $<HTMLTextAreaElement>("send-message").value = "";
    rememberMessage("");
    $("send-done-text").textContent = current.doneText;
    $<HTMLFormElement>("send-form").hidden = true;
    $("send-done").hidden = false;
    $("send-close").focus();
    rememberEmail(email);
    current.onSent(name);
  } catch (err) {
    const reason = (err as Error).message.replace(/ Your work is still saved in this browser; please try again later\.$/, "");
    showError(`${reason} ${current.onFailed()}`);
  } finally {
    button.disabled = false;
    token = "";
    if (widget != null) window.turnstile?.reset(widget);
  }
}

try { $<HTMLTextAreaElement>("send-message").value = localStorage.getItem(MESSAGE_KEY) ?? ""; } catch { /* start empty */ }
$("send-message").addEventListener("input", () => rememberMessage(messageDraft()));
$<HTMLFormElement>("send-form").addEventListener("submit", (e) => void submit(e));
$("send-cancel").addEventListener("click", () => $<HTMLDialogElement>("send-dialog").close());
$("send-close").addEventListener("click", () => $<HTMLDialogElement>("send-dialog").close());
