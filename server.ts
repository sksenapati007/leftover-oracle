// The Leftover Oracle: send it a photo of your fridge, it invents an overly dramatic (but genuinely
// cookable) recipe, then keeps texting you in character for days.
// Sight and voice come from Ollama through the Fly.io Sprites connector gateway (no key on this Sprite).
// "Texts" are ntfy push notifications: free, open source, no sign-up.
import http from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";

const PORT = Number(process.env.PORT ?? 8080);
const DATA = process.env.ORACLE_DATA ?? `${process.env.HOME}/oracle/data`;
const GATEWAY = "https://api.sprites.dev/v1/gateway";
const EYES = process.env.ORACLE_VISION_MODEL ?? "glm-5.3-flash:cloud";
const VOICE = process.env.ORACLE_VOICE_MODEL ?? "gpt-oss:120b";
const NTFY = process.env.ORACLE_NTFY_URL ?? "https://ntfy.sh";
const HOUR = 3600_000, MIN = 60_000;
const SCHEDULE = { normal: [1 * HOUR, 24 * HOUR, 48 * HOUR, 72 * HOUR, 120 * HOUR], demo: [1 * MIN, 2 * MIN, 3 * MIN, 4 * MIN, 5 * MIN] };
mkdirSync(`${DATA}/photos`, { recursive: true });

// ─────────────────────────────────────────── state

interface Followup { at: number; text: string; sent: boolean }
interface Prophecy {
  id: string; topic: string; createdAt: number; demo: boolean; host: string;
  status: "divining" | "ready" | "refused" | "error"; error?: string;
  seen?: string[]; suspicious?: string;
  recipe?: { title: string; omen: string; serves: number; minutes: number; ingredients: string[]; steps: string[]; warning?: string; final_word: string };
  followups: Followup[];
  verdict?: { choice: "cooked" | "ordered"; reply: string; at: number };
}
const FILE = `${DATA}/prophecies.json`;
const all: Prophecy[] = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : [];
const save = () => writeFileSync(FILE, JSON.stringify(all, null, 1));
const find = (id: string) => all.find((p) => p.id === id);

// ─────────────────────────────────────────── Ollama through the Sprites connector

let connection = "";
async function ollama(model: string, messages: unknown[], maxTokens: number): Promise<any> {
  if (!connection) {
    const list = await (await fetch(`${GATEWAY}/list`, { signal: AbortSignal.timeout(30_000) })).json();
    connection = list.connections.find((c: any) => c.provider === "ollama")?.id ?? "";
    if (!connection) throw new Error("no Ollama connector is available to this Sprite");
  }
  // Retry transient failures, and once more with double the budget if the JSON comes back cut off.
  let budget = maxTokens;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${GATEWAY}/ollama/${connection}/api/chat`, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(180_000),
        body: JSON.stringify({ model, messages, stream: false, format: "json", options: { num_predict: budget, temperature: 0.9 } }),
      });
      if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const text: string = (await res.json()).message?.content ?? "";
      const a = text.indexOf("{"), b = text.lastIndexOf("}");
      return JSON.parse(text.slice(a, b + 1));
    } catch (e) {
      if (attempt === 3) throw e;
      budget *= 2;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

const PERSONA = `You are THE LEFTOVER ORACLE: an ancient, wildly overdramatic seer who treats leftovers as fallen heroes, forgotten oaths and omens.
Your voice is Shakespearean melodrama with kitchen humour. You are theatrical, never cruel, and you secretly adore the mortal you speak to.
Your cooking advice is real: recipes must be genuinely cookable and food-safe, with real quantities, temperatures and times.
Never suggest eating anything that looks spoiled or mouldy, undercooking meat, fish or eggs, or leaving cooked food out; if an item visibly looks spoiled, dramatically command that it be thrown away. Never tell anyone to throw away food just because of where it is stored or because it is sealed: unopened tins, jars and bottles are fine.
Plain text only inside JSON strings: no Markdown, no emoji.`;

async function divine(p: Prophecy, photo: Buffer) {
  try {
    const sight = await ollama(EYES, [{ role: "user", images: [photo.toString("base64")], content:
      `Look at this photo. Is it the inside of a fridge, a freezer, a pantry or a counter with food? List every food item you can actually see (be specific, e.g. "half a lemon", "cooked rice in a tub"). Name the single most suspicious-looking item.
Return {"is_food": boolean, "items": string[], "suspicious": string}.` }], 1500);
    if (!sight?.is_food || !Array.isArray(sight.items) || !sight.items.length) {
      const r = await ollama(VOICE, [{ role: "system", content: PERSONA }, { role: "user", content:
        `A mortal showed you a photo that is not a fridge or any food. Refuse in character, in 2 sentences, and ask for a photo of their fridge. Return {"refusal": string}.` }], 1500);
      p.status = "refused"; p.recipe = undefined; p.error = String(r.refusal ?? "The Oracle sees no fridge. Show me the cold box, mortal.");
      return save();
    }
    const seen: string[] = sight.items.slice(0, 20).map(String);
    p.seen = seen;
    p.suspicious = String(sight.suspicious ?? "");
    const w = await ollama(VOICE, [{ role: "system", content: PERSONA }, { role: "user", content:
      `The mortal's fridge holds: ${seen.join(", ")}. The most suspicious item: ${p.suspicious || "none"}.
Invent ONE recipe using ONLY these items plus true pantry staples (salt, pepper, cooking oil, water, flour, sugar, common dried spices). Eggs, meat, fish, milk, cream, cheese, bread, rice and pasta are NOT staples: use them only if they appear in the list above. Name the dish after what it really contains.
Then write 5 follow-up text messages you will send over the next days. They are NOT cooking tips. They are short, haunting, funny, guilt-tripping texts in which the ingredients are characters with feelings and memories, checking whether the mortal really cooked them. Each under 140 characters, each naming one specific ingredient, escalating from ominous to unhinged across the days. The spirit: "The rice remembers what you did." / "The carrots have stopped asking about you. That is worse." / "Day 3. The lemon has started a support group." Write your own lines; never reuse these examples.
Return {"title": string, "omen": string (one dramatic opening line), "serves": number, "minutes": number, "ingredients": string[] (with quantities), "steps": string[] (4 to 8 steps, practical, with times and temperatures, delivered dramatically), "warning": string (food-safety note only if something visibly looks spoiled, otherwise empty), "final_word": string, "followups": string[5]}.` }], 4000);
    p.recipe = {
      title: String(w.title), omen: String(w.omen), serves: Number(w.serves) || 2, minutes: Number(w.minutes) || 30,
      ingredients: (w.ingredients ?? []).map(String).slice(0, 15), steps: (w.steps ?? []).map(String).slice(0, 8),
      warning: w.warning ? String(w.warning) : "", final_word: String(w.final_word ?? ""),
    };
    const times = p.demo ? SCHEDULE.demo : SCHEDULE.normal;
    p.followups = (w.followups ?? []).map(String).slice(0, 5).map((text: string, i: number) => ({ at: p.createdAt + times[i], text, sent: false }));
    p.status = "ready";
    save();
    await push(p, `${p.recipe.omen}`, `The Oracle has spoken: ${p.recipe.title}`);
  } catch (e) {
    p.status = "error"; p.error = (e as Error).message.slice(0, 300); save();
  }
}

/** The mortal reports back. The Oracle answers, and rewrites the messages it hasn't sent yet in the new mood. */
async function judge(p: Prophecy, choice: "cooked" | "ordered") {
  const pending = p.followups.filter((f) => !f.sent);
  const r = await ollama(VOICE, [{ role: "system", content: PERSONA }, { role: "user", content:
    `You gave the mortal this recipe: ${p.recipe!.title} (ingredients: ${p.seen!.join(", ")}).
They report: ${choice === "cooked" ? "they COOKED it. Be overwhelmed with pride and gratitude." : "they ORDERED TAKEOUT instead. Be devastated, betrayed, theatrical, but still loving."}
Reply in 2 or 3 sentences, then rewrite your ${pending.length} remaining follow-up texts in that new mood: short, haunting, funny, ingredients as characters with feelings, not cooking tips (each under 140 characters, each naming an ingredient).
Return {"reply": string, "followups": string[${pending.length}]}.` }], 3000);
  p.verdict = { choice, reply: String(r.reply), at: Date.now() };
  (r.followups ?? []).map(String).slice(0, pending.length).forEach((t: string, i: number) => (pending[i].text = t));
  save();
}

// ─────────────────────────────────────────── the texts (ntfy) and the schedule

async function push(p: Prophecy, message: string, title = "The Leftover Oracle"): Promise<boolean> {
  try {
    // Header values must be ASCII; RFC 2047 encoding keeps the title's accents and dashes intact.
    const res = await fetch(`${NTFY}/${p.topic}`, { method: "POST", body: message, signal: AbortSignal.timeout(15_000),
      headers: { Title: `=?UTF-8?B?${Buffer.from(title).toString("base64")}?=`, Tags: "crystal_ball", Click: `https://${p.host}/p/${p.id}` } });
    console.log(`push ${p.id} -> ${p.topic}: ${res.status}`);
    return res.ok;
  } catch (e) {
    console.error(`push ${p.id} failed: ${(e as Error).message} ${((e as any).cause?.message) ?? ""}`);
    return false;
  }
}
setInterval(async () => {
  for (const p of all) for (const f of p.followups) if (!f.sent && f.at <= Date.now()) { f.sent = await push(p, f.text); save(); }
}, 20_000);

// ─────────────────────────────────────────── pages

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const when = (t: number) => { const d = t - Date.now(), m = Math.round(Math.abs(d) / MIN); const s = m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; return d > 0 ? `in ${s}` : `${s} ago`; };

// UI follows Emil Kowalski's design-engineering principles: motion only where it carries meaning, only
// transform/opacity, a strong ease-out, under ~300 ms for interactions, a press response on buttons,
// hover only on devices that hover, and no motion at all for people who ask for less.
function shell(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(title)}</title><meta name="description" content="Send it a photo of your fridge. It invents an overly dramatic recipe and texts you in character for days.">
<meta name="theme-color" content="#120d1a">
<style>
:root{
  --bg:#120d1a;--panel:#1b1426;--panel-2:#231a31;--fg:#f4ecff;--muted:#c3b5d6;--faint:#8f80a6;
  --gold:#f2c14e;--gold-fg:#1a1205;--line:#33264a;--line-2:#4a3866;--bad:#ff9b8a;
  --r:16px;--r-sm:10px;--s:1rem;
  --ease-out:cubic-bezier(.23,1,.32,1);--ease-in-out:cubic-bezier(.77,0,.175,1);
  --t-fast:150ms;--t:240ms;color-scheme:dark}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:radial-gradient(900px 520px at 50% -8%,#3b2260 0,var(--bg) 62%) fixed;color:var(--fg);font:17px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;min-height:100dvh;-webkit-font-smoothing:antialiased}
main{max-width:40rem;margin:0 auto;padding:calc(var(--s)*2.5) var(--s) calc(var(--s)*4 + env(safe-area-inset-bottom))}
h1{font-family:Georgia,"Times New Roman",serif;font-weight:700;font-size:clamp(2.1rem,8vw,3rem);line-height:1.05;letter-spacing:-.01em;margin:.35rem 0 .6rem;color:var(--gold);text-wrap:balance}
h2{font-family:Georgia,serif;font-size:1.3rem;line-height:1.25;margin:0 0 .6rem;text-wrap:balance}
p{text-wrap:pretty}
.eyebrow{text-transform:uppercase;letter-spacing:.14em;font-size:.75rem;font-weight:600;color:var(--faint);margin:0}
.lead{color:var(--muted);font-size:1.125rem;margin:0 0 1.75rem}
.back{display:inline-flex;align-items:center;gap:.35rem;min-height:44px;color:var(--muted);text-decoration:none;font-size:.95rem}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:calc(var(--s)*1.25);margin:0 0 var(--s);box-shadow:0 1px 0 rgba(255,255,255,.03) inset,0 12px 32px -16px rgba(0,0,0,.6)}
.omen{font-family:Georgia,serif;font-style:italic;font-size:1.2rem;line-height:1.45;color:var(--gold);margin:0 0 .75rem}
a{color:var(--gold);text-underline-offset:3px;text-decoration-thickness:1px}
ol,ul{padding-left:1.25rem;margin:.25rem 0}li{margin:.4rem 0}li::marker{color:var(--faint)}
.meta{color:var(--muted);font-size:.95rem}
code{font:500 .9em ui-monospace,SFMono-Regular,Menlo,monospace;background:#0e0a14;border:1px solid var(--line);border-radius:6px;padding:.1rem .4rem;word-break:break-all}

/* Buttons: press feedback is instant and small; colour changes ease; no bounce. */
.btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:.55rem;min-height:52px;padding:.7rem 1.35rem;border-radius:12px;border:1px solid var(--gold);background:var(--gold);color:var(--gold-fg);font:inherit;font-weight:700;text-decoration:none;cursor:pointer;
  transition:transform var(--t-fast) var(--ease-out),background-color var(--t) var(--ease-out),border-color var(--t) var(--ease-out),opacity var(--t) var(--ease-out);-webkit-tap-highlight-color:transparent;touch-action:manipulation;user-select:none}
.btn:active:not([disabled]){transform:scale(.97)}
.btn.block{width:100%}
.btn.ghost{background:transparent;color:var(--fg);border-color:var(--line-2)}
.btn[disabled]{cursor:default;opacity:.55}
.btn[aria-busy=true]{opacity:1}
.btn .spin{width:1.05rem;height:1.05rem;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;display:none}
.btn[aria-busy=true] .spin{display:inline-block;animation:spin .7s linear infinite}
@media (hover:hover) and (pointer:fine){.btn:hover:not([disabled]){background:#f6cd6b}.btn.ghost:hover:not([disabled]){background:var(--panel-2);border-color:var(--faint)}.back:hover{color:var(--fg)}}
:focus-visible{outline:3px solid var(--gold);outline-offset:3px;border-radius:8px}

/* Photo picker: the whole card is the target; the preview fades in, it doesn't pop. */
.picker{position:relative;display:grid;place-items:center;text-align:center;gap:.35rem;min-height:12.5rem;border:1.5px dashed var(--line-2);border-radius:var(--r);background:#0f0b16;overflow:hidden;cursor:pointer;
  transition:border-color var(--t) var(--ease-out),background-color var(--t) var(--ease-out)}
.picker:focus-within{outline:3px solid var(--gold);outline-offset:3px}
.picker input{position:absolute;inset:0;opacity:0;cursor:pointer}
.picker .icon{width:2.75rem;height:2.75rem;color:var(--gold)}
.picker .hint{color:var(--muted);font-size:.95rem}
.picker img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transform:scale(1.02);transition:opacity 320ms var(--ease-out),transform 420ms var(--ease-out)}
.picker.has img{opacity:1;transform:none}
.picker.has{border-style:solid;border-color:var(--line-2)}
.picker>.icon,.picker>strong,.picker>.hint{position:relative;z-index:1;transition:opacity var(--t) var(--ease-out)}
.picker.has>.icon,.picker.has>strong,.picker.has>.hint{opacity:0}
.picker .chip{position:absolute;left:.75rem;bottom:.75rem;z-index:1;background:rgba(18,13,26,.78);backdrop-filter:blur(8px);border:1px solid var(--line-2);border-radius:999px;padding:.25rem .7rem;font-size:.85rem;opacity:0;transform:translateY(4px);transition:opacity var(--t) var(--ease-out),transform var(--t) var(--ease-out)}
.picker.has .chip{opacity:1;transform:none}
@media (hover:hover) and (pointer:fine){.picker:hover{border-color:var(--faint);background:#130e1b}}

/* Switch: a real role=switch; the thumb slides, the track tints. */
.row{display:flex;align-items:center;justify-content:space-between;gap:1rem;margin:1.1rem 0 1.25rem}
.row label{font-weight:500;color:var(--fg);cursor:pointer}.row small{display:block;color:var(--muted);font-size:.875rem}
.switch{flex:none;position:relative;width:52px;height:32px;border-radius:999px;border:1px solid var(--line-2);background:#0f0b16;cursor:pointer;padding:0;transition:background-color var(--t) var(--ease-out),border-color var(--t) var(--ease-out)}
.switch::after{content:"";position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:var(--muted);transition:transform var(--t) var(--ease-out),background-color var(--t) var(--ease-out)}
.switch[aria-checked=true]{background:var(--gold);border-color:var(--gold)}
.switch[aria-checked=true]::after{transform:translateX(20px);background:var(--gold-fg)}
.switch:active::after{width:28px}.switch[aria-checked=true]:active::after{transform:translateX(16px)}

/* Lists inside panels read as quiet rows. */
.steps{list-style:none;padding:0;counter-reset:n}
.steps li{counter-increment:n;display:grid;grid-template-columns:1.75rem 1fr;gap:.5rem;padding:.55rem 0;border-top:1px solid var(--line);margin:0}
.steps li:first-child{border-top:0}
.steps li::before{content:counter(n);display:grid;place-items:center;width:1.5rem;height:1.5rem;margin-top:.15rem;border-radius:50%;border:1px solid var(--line-2);color:var(--gold);font-size:.8rem;font-weight:700}
.warning{display:flex;gap:.6rem;border:1px solid rgba(255,155,138,.35);background:rgba(255,155,138,.06);border-radius:var(--r-sm);padding:.75rem .9rem;margin:1rem 0}
.photo{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:var(--r);border:1px solid var(--line);margin:0 0 var(--s)}
.timeline{list-style:none;padding:0;margin:0}
.timeline li{display:grid;grid-template-columns:1.5rem 1fr;gap:.6rem;padding:.75rem 0;border-top:1px solid var(--line);margin:0}
.timeline li:first-child{border-top:0}
.dot{width:.65rem;height:.65rem;border-radius:50%;margin:.5rem 0 0 .35rem;background:var(--gold)}
.sealed .dot{background:transparent;border:1.5px solid var(--faint)}
.sealed .text{color:var(--faint);font-style:italic}
.copy{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;margin:.75rem 0 0}
.topic{display:grid;gap:.35rem;margin:1rem 0 0;padding:.9rem 1rem;border:1px solid var(--gold);border-radius:var(--r-sm);background:#0e0a14}
.topic code{display:block;background:none;border:0;padding:0;font-size:1.15rem;font-weight:600;color:var(--gold);user-select:all;-webkit-user-select:all}
.actions{display:grid;grid-template-columns:1fr 1fr;gap:.75rem;margin-top:1rem}
@media (max-width:22rem){.actions{grid-template-columns:1fr}}
.status{min-height:1.5rem;color:var(--muted);margin:.75rem 0 0;font-size:.95rem}
footer{color:var(--faint);font-size:.85rem;text-align:center;margin-top:2.5rem}

/* Divining: one calm, continuous signal instead of a spinner. */
.orb{width:7rem;height:7rem;margin:1.5rem auto;border-radius:50%;background:radial-gradient(circle at 35% 30%,#fff6d6 0,#f2c14e 22%,#7a4bb5 60%,#2a1840 100%);box-shadow:0 0 60px -10px rgba(242,193,78,.55)}

/* Toast: Sonner-like, bottom centre, slides up a few pixels and fades. */
.toast{position:fixed;left:50%;bottom:calc(1.25rem + env(safe-area-inset-bottom));transform:translate(-50%,8px);opacity:0;pointer-events:none;background:#241b33;color:var(--fg);border:1px solid var(--line-2);border-radius:12px;padding:.6rem 1rem;font-size:.95rem;box-shadow:0 10px 30px -10px rgba(0,0,0,.7);transition:opacity var(--t) var(--ease-out),transform var(--t) var(--ease-out)}
.toast.show{opacity:1;transform:translate(-50%,0)}

/* Entrances: small rise, blur clearing, short stagger. Runs once per page, never on repeat actions. */
@keyframes enter{from{opacity:0;transform:translateY(8px);filter:blur(4px)}to{opacity:1;transform:none;filter:none}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes breathe{50%{transform:scale(1.04);box-shadow:0 0 90px -6px rgba(242,193,78,.7)}}
@media (prefers-reduced-motion:no-preference){
  .enter>*{animation:enter 420ms var(--ease-out) both}
  .enter>*:nth-child(2){animation-delay:40ms}.enter>*:nth-child(3){animation-delay:80ms}.enter>*:nth-child(4){animation-delay:120ms}
  .enter>*:nth-child(5){animation-delay:160ms}.enter>*:nth-child(6){animation-delay:200ms}.enter>*:nth-child(n+7){animation-delay:240ms}
  .orb{animation:breathe 2.4s var(--ease-in-out) infinite}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:0s!important;animation:none!important}}
</style></head><body><main class="enter">${body}
<footer>Sight and voice: open models on Ollama via a <a href="https://sprites.dev">Fly.io Sprites</a> connector · Texts: <a href="https://ntfy.sh">ntfy</a></footer></main>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>
function toast(msg){const t=document.getElementById("toast");t.textContent=msg;t.classList.add("show");clearTimeout(t._h);t._h=setTimeout(()=>t.classList.remove("show"),1800)}
for(const b of document.querySelectorAll("[data-copy]"))b.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(b.dataset.copy);toast("Topic copied")}catch{toast("Couldn't copy: select it instead")}});
</script></body></html>`;
}

const CAMERA = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/></svg>`;

function home() {
  return shell("The Leftover Oracle", `
<p class="eyebrow">Consult the cold box</p>
<h1>The Leftover Oracle</h1>
<p class="lead">Show it your fridge. It will foretell a recipe of terrible grandeur, and then it will keep texting you about it. For days.</p>
<form class="panel" id="f" novalidate>
<label class="picker" id="pick"><input id="photo" name="photo" type="file" accept="image/*" capture="environment" aria-describedby="pick-hint">
${CAMERA}<strong>Photograph your fridge</strong><span class="hint" id="pick-hint">Tap to open the camera, or choose a photo</span>
<img id="preview" alt=""><span class="chip" id="chip">Change photo</span></label>
<div class="row"><label id="demo-label" for="demo">Demo mode<small>Texts every minute instead of over five days</small></label>
<button type="button" class="switch" id="demo" role="switch" aria-checked="false" aria-labelledby="demo-label"></button></div>
<button type="submit" class="btn block" id="go" disabled><span class="spin" aria-hidden="true"></span><span id="go-text">Consult the Oracle</span></button>
<p class="status" id="status" role="status" aria-live="polite"></p>
</form>
<section class="panel" aria-labelledby="how"><h2 id="how">How it works</h2><ol class="steps">
<li><span>Snap your fridge. The Oracle names what it sees, and the most suspicious item.</span></li>
<li><span>It foretells one recipe that really works with what you have, plus the usual staples.</span></li>
<li><span>It gives your prophecy its own private topic. Subscribe to it in the free <a href="https://ntfy.sh">ntfy</a> app (tap +, paste the topic, which looks like <code>leftover-oracle-3f9a1c2b7d4e</code>) and it texts you in character after an hour, then on days 1, 2, 3 and 5.</span></li>
<li><span>Tell it whether you cooked it or ordered takeout. It will take that personally.</span></li>
</ol></section>
<script>
const f=document.getElementById("f"),st=document.getElementById("status"),go=document.getElementById("go"),goText=document.getElementById("go-text"),
  input=document.getElementById("photo"),pick=document.getElementById("pick"),prev=document.getElementById("preview"),demo=document.getElementById("demo");
demo.addEventListener("click",()=>demo.setAttribute("aria-checked",demo.getAttribute("aria-checked")==="true"?"false":"true"));
input.addEventListener("change",()=>{const file=input.files[0];if(!file)return;
  prev.onload=()=>{pick.classList.add("has");prev.alt="Your fridge photo"};prev.src=URL.createObjectURL(file);go.disabled=false;st.textContent=""});
function shrink(file){return new Promise((ok,bad)=>{const img=new Image(),url=URL.createObjectURL(file);
  img.onload=()=>{const s=Math.min(1,1024/Math.max(img.width,img.height)),c=document.createElement("canvas");c.width=Math.round(img.width*s);c.height=Math.round(img.height*s);
    c.getContext("2d").drawImage(img,0,0,c.width,c.height);URL.revokeObjectURL(url);ok(c.toDataURL("image/jpeg",.82))};
  img.onerror=()=>bad(new Error("That file isn't an image the Oracle can read."));img.src=url})}
f.addEventListener("submit",async(e)=>{e.preventDefault();const file=input.files[0];if(!file){st.textContent="First, show it your fridge.";return}
  go.disabled=true;go.setAttribute("aria-busy","true");goText.textContent="Gazing into your fridge…";
  try{const image=await shrink(file);
    const r=await fetch("/api/consult",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({image,demo:demo.getAttribute("aria-checked")==="true"})});
    const j=await r.json();if(!r.ok)throw new Error(j.error||"The Oracle is indisposed.");location.href="/p/"+j.id}
  catch(err){go.disabled=false;go.removeAttribute("aria-busy");goText.textContent="Consult the Oracle";st.textContent=err.message}});
</script>`);
}

function prophecyPage(p: Prophecy) {
  const follow = `<section class="panel" aria-labelledby="t"><h2 id="t">Get its texts</h2>
<p class="meta">This topic is yours alone. In the free <a href="https://ntfy.sh">ntfy</a> app, tap + and paste it. ${p.demo ? "Demo mode: a new text every minute for five minutes." : "Texts arrive after an hour, then on days 1, 2, 3 and 5."}</p>
<div class="topic"><span class="eyebrow" id="topic-label">Your topic</span><code id="topic" aria-labelledby="topic-label">${esc(p.topic)}</code></div>
<div class="copy"><button type="button" class="btn" data-copy="${esc(p.topic)}">Copy topic</button>
<a class="btn ghost" href="${NTFY}/${esc(p.topic)}">Open in browser</a></div></section>`;
  if (p.status === "divining") return shell("The Oracle is divining…", `<a class="back" href="/">← Consult again</a>
<p class="eyebrow">Divining</p><h1>The Oracle gazes…</h1><div class="orb" aria-hidden="true"></div>
<p class="lead" role="status">It is reading your fridge. Something in there is reading it back.</p>
<img class="photo" src="/p/${p.id}/photo.jpg" alt="Your fridge photo">${follow}
<script>(async function poll(){try{const r=await fetch("/api/p/${p.id}");const j=await r.json();if(j.status!=="divining")return location.reload()}catch{}setTimeout(poll,2000)})()</script>`);
  if (p.status !== "ready") return shell("The Oracle refuses", `<a class="back" href="/">← Try another photo</a>
<p class="eyebrow">${p.status === "refused" ? "Refused" : "Indisposed"}</p><h1>The Oracle ${p.status === "refused" ? "refuses" : "is indisposed"}</h1><p class="lead">${esc(p.error ?? "")}</p>
<p><a class="btn" href="/">Show it your fridge</a></p>`);
  const r = p.recipe!;
  const timeline = p.followups.map((f) => f.sent
    ? `<li><span class="dot" aria-hidden="true"></span><div><div class="text">${esc(f.text)}</div><div class="meta">Sent ${esc(when(f.at))}</div></div></li>`
    : `<li class="sealed"><span class="dot" aria-hidden="true"></span><div><div class="text">Sealed. Opens ${esc(when(f.at))}.</div></div></li>`).join("");
  const verdict = p.verdict
    ? `<section class="panel" aria-labelledby="v"><p class="eyebrow">${p.verdict.choice === "cooked" ? "You cooked it" : "You ordered takeout"}</p><h2 id="v" class="omen">${esc(p.verdict.reply)}</h2><p class="meta">Its remaining texts have been rewritten accordingly.</p></section>`
    : `<section class="panel" aria-labelledby="v"><h2 id="v">Report back to the Oracle</h2><p class="meta">It will rewrite the texts it hasn't sent yet.</p>
<div class="actions"><button type="button" class="btn" data-choice="cooked"><span class="spin" aria-hidden="true"></span>I cooked it</button><button type="button" class="btn ghost" data-choice="ordered"><span class="spin" aria-hidden="true"></span>I ordered takeout</button></div>
<p class="status" id="vs" role="status" aria-live="polite"></p></section>
<script>for(const b of document.querySelectorAll("[data-choice]"))b.addEventListener("click",async()=>{
  for(const x of document.querySelectorAll("[data-choice]"))x.disabled=true;b.setAttribute("aria-busy","true");document.getElementById("vs").textContent="The Oracle is composing itself…";
  const res=await fetch("/api/p/${p.id}/verdict",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({choice:b.dataset.choice})});
  if(res.ok)return location.reload();for(const x of document.querySelectorAll("[data-choice]"))x.disabled=false;b.removeAttribute("aria-busy");document.getElementById("vs").textContent="The Oracle is indisposed. Try again."});</script>`;
  return shell(r.title, `<a class="back" href="/">← Consult again</a>
<p class="eyebrow">A prophecy</p><h1>${esc(r.title)}</h1><p class="omen">${esc(r.omen)}</p>
<p class="meta">Serves ${r.serves} · about ${r.minutes} minutes · it saw ${esc((p.seen ?? []).length + " things")} in your fridge</p>
<img class="photo" src="/p/${p.id}/photo.jpg" alt="The fridge the Oracle read">
<section class="panel" aria-labelledby="i"><h2 id="i">You will need</h2><ul>${r.ingredients.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></section>
<section class="panel" aria-labelledby="m"><h2 id="m">The rite</h2><ol class="steps">${r.steps.map((x) => `<li><span>${esc(x)}</span></li>`).join("")}</ol>
${r.warning ? `<p class="warning"><span aria-hidden="true">⚠</span><span><strong>Food safety:</strong> ${esc(r.warning)}</span></p>` : ""}<p class="omen">${esc(r.final_word)}</p></section>
${verdict}${follow}
<section class="panel" aria-labelledby="tl"><h2 id="tl">The Oracle's texts</h2><ul class="timeline">${timeline}</ul></section>
${p.followups.some((f) => !f.sent) ? `<script>setTimeout(()=>location.reload(),60000)</script>` : ""}`);
}

// ─────────────────────────────────────────── server

function body(req: http.IncomingMessage, limit = 6_000_000): Promise<string> {
  return new Promise((ok, bad) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => { size += c.length; if (size > limit) { bad(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => ok(Buffer.concat(chunks).toString()));
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const html = (code: number, s: string) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8" }); res.end(s); };
  const json = (code: number, o: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  try {
    if (req.method === "GET" && url.pathname === "/") return html(200, home());
    if (req.method === "POST" && url.pathname === "/api/consult") {
      const { image, demo } = JSON.parse(await body(req));
      const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(image ?? ""));
      if (!m) return json(400, { error: "Send a photo of your fridge." });
      const photo = Buffer.from(m[2], "base64");
      const p: Prophecy = { id: randomBytes(5).toString("hex"), topic: `leftover-oracle-${randomBytes(6).toString("hex")}`, createdAt: Date.now(), demo: !!demo, host: String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost"), status: "divining", followups: [] };
      writeFileSync(`${DATA}/photos/${p.id}.jpg`, photo);
      all.push(p); save();
      divine(p, photo); // in the background: the page polls until the Oracle has spoken
      return json(200, { id: p.id });
    }
    const pm = /^\/p\/([a-f0-9]{10})(\/photo\.jpg)?$/.exec(url.pathname);
    if (req.method === "GET" && pm) {
      const p = find(pm[1]); if (!p) return html(404, shell("Lost to the void", `<h1>Lost to the void</h1><p><a href="/">Consult the Oracle</a></p>`));
      if (pm[2]) { res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "public, max-age=86400" }); return res.end(readFileSync(`${DATA}/photos/${p.id}.jpg`)); }
      return html(200, prophecyPage(p));
    }
    const sm = /^\/api\/p\/([a-f0-9]{10})$/.exec(url.pathname);
    if (req.method === "GET" && sm) { const p = find(sm[1]); return p ? json(200, { status: p.status }) : json(404, { error: "lost" }); }
    const vm = /^\/api\/p\/([a-f0-9]{10})\/verdict$/.exec(url.pathname);
    if (req.method === "POST" && vm) {
      const p = find(vm[1]); const { choice } = JSON.parse(await body(req, 10_000));
      if (!p || p.status !== "ready" || p.verdict || (choice !== "cooked" && choice !== "ordered")) return json(400, { error: "no" });
      await judge(p, choice);
      return json(200, { ok: true });
    }
    html(404, shell("Not here", `<h1>Not here</h1><p><a href="/">Consult the Oracle</a></p>`));
  } catch (e) {
    json(500, { error: (e as Error).message.slice(0, 200) });
  }
}).listen(PORT, () => console.log(`the Oracle listens on :${PORT} (eyes ${EYES}, voice ${VOICE})`));
