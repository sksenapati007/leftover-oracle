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
Invent ONE recipe using mainly these items, plus pantry staples only (salt, pepper, oil, butter, water, flour, sugar, common dried spices).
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

async function push(p: Prophecy, message: string, title = "The Leftover Oracle") {
  try {
    await fetch(`${NTFY}/${p.topic}`, { method: "POST", body: message, signal: AbortSignal.timeout(15_000),
      // Header values must be ASCII; RFC 2047 encoding keeps the title's accents and dashes intact.
      headers: { Title: `=?UTF-8?B?${Buffer.from(title).toString("base64")}?=`, Tags: "crystal_ball", Click: `https://${p.host}/p/${p.id}` } });
  } catch { /* a missed push is retried by nothing; the message still shows on the prophecy page */ }
}
setInterval(async () => {
  for (const p of all) for (const f of p.followups) if (!f.sent && f.at <= Date.now()) { f.sent = true; save(); await push(p, f.text); }
}, 20_000);

// ─────────────────────────────────────────── pages

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const when = (t: number) => { const d = t - Date.now(), m = Math.round(Math.abs(d) / MIN); const s = m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; return d > 0 ? `in ${s}` : `${s} ago`; };

function shell(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="Send it a photo of your fridge. It invents an overly dramatic recipe and texts you in character for days.">
<style>
:root{--bg:#120d1a;--panel:#1d1528;--fg:#f4ecff;--muted:#c3b5d6;--gold:#f2c14e;--gold-fg:#1a1205;--line:#3a2c4d;--bad:#ff9b8a;--r:14px;--s:1rem;color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(1200px 600px at 50% -10%,#3b2260 0,var(--bg) 60%);color:var(--fg);font:17px/1.55 system-ui,sans-serif;min-height:100vh}
main{max-width:42rem;margin:0 auto;padding:calc(var(--s)*2) var(--s) calc(var(--s)*3)}
h1{font-family:Georgia,"Times New Roman",serif;font-size:clamp(2rem,7vw,2.75rem);line-height:1.1;margin:.25rem 0 .5rem;color:var(--gold)}
h2{font-family:Georgia,serif;font-size:1.375rem;margin:0 0 .5rem}
.eyebrow{text-transform:uppercase;letter-spacing:.12em;font-size:.8rem;color:var(--muted);margin:0}
.lead{color:var(--muted);font-size:1.125rem;margin:0 0 1.5rem}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:calc(var(--s)*1.25);margin:0 0 var(--s)}
.omen{font-family:Georgia,serif;font-style:italic;font-size:1.25rem;color:var(--gold);margin:0 0 .75rem}
label{display:block;font-weight:600;margin:0 0 .5rem}
input[type=file]{width:100%;font:inherit;color:var(--fg);padding:.75rem;border:1px dashed var(--line);border-radius:10px;background:#0e0a14}
.check{display:flex;gap:.6rem;align-items:flex-start;font-weight:400;margin:1rem 0}.check input{width:1.5rem;height:1.5rem;margin-top:.1rem;flex:none;accent-color:var(--gold)}
button,.button{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:.6rem 1.25rem;border-radius:10px;border:1px solid var(--gold);background:var(--gold);color:var(--gold-fg);font:inherit;font-weight:700;text-decoration:none;cursor:pointer}
button.secondary,.button.secondary{background:transparent;color:var(--fg);border-color:var(--line)}
button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid var(--gold);outline-offset:2px}
button[disabled]{opacity:.6;cursor:progress}
.actions{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1rem}
a{color:var(--gold);text-underline-offset:2px}
ol,ul{padding-left:1.25rem}li{margin:.35rem 0}
.meta{color:var(--muted);font-size:.95rem}
.warning{border-left:4px solid var(--bad);padding-left:.75rem;color:var(--fg)}
.photo{width:100%;max-height:22rem;object-fit:cover;border-radius:10px;border:1px solid var(--line)}
.timeline{list-style:none;padding:0}.timeline li{border-top:1px solid var(--line);padding:.6rem 0}.timeline li:first-child{border-top:0}
.sealed{color:var(--muted);font-style:italic}
code{background:#0e0a14;border:1px solid var(--line);border-radius:6px;padding:.05rem .35rem;font-size:.95em}
.status{min-height:1.5rem;color:var(--muted)}
footer{color:var(--muted);font-size:.875rem;text-align:center;margin-top:2rem}
@media (prefers-reduced-motion:no-preference){.pulse{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.45}}}
</style></head><body><main>${body}
<footer>Sight and voice: open models on Ollama via a <a href="https://sprites.dev">Fly.io Sprites</a> connector · Texts: <a href="https://ntfy.sh">ntfy</a></footer></main></body></html>`;
}

function home() {
  return shell("The Leftover Oracle", `
<p class="eyebrow">Consult the cold box</p>
<h1>The Leftover Oracle</h1>
<p class="lead">Show it your fridge. It will foretell a recipe of terrible grandeur, and then it will keep texting you about it. For days.</p>
<form class="panel" id="f">
<label for="photo">A photo of your fridge</label>
<input id="photo" name="photo" type="file" accept="image/*" capture="environment" required>
<label class="check"><input type="checkbox" id="demo" name="demo"> <span>Demo mode: the Oracle texts every minute instead of over five days</span></label>
<button type="submit" id="go">Consult the Oracle</button>
<p class="status" id="status" role="status" aria-live="polite"></p>
</form>
<section class="panel" aria-labelledby="how"><h2 id="how">How it works</h2><ol>
<li>Snap your fridge. The Oracle looks, names what it sees, and notices the most suspicious item.</li>
<li>It foretells one recipe that really works with what you have (plus salt, oil and the usual staples).</li>
<li>Follow its prophecy in the free <a href="https://ntfy.sh">ntfy</a> app, and it texts you in character after an hour, then on days 1, 2, 3 and 5.</li>
<li>Tell it whether you cooked it or ordered takeout. It will take that personally.</li>
</ol></section>
<script>
const f = document.getElementById("f"), st = document.getElementById("status"), go = document.getElementById("go");
function shrink(file) {
  return new Promise((ok, bad) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const s = Math.min(1, 1024 / Math.max(img.width, img.height)); const c = document.createElement("canvas");
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); ok(c.toDataURL("image/jpeg", 0.82)); };
    img.onerror = () => bad(new Error("That file isn't an image the Oracle can read."));
    img.src = url;
  });
}
f.addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = document.getElementById("photo").files[0]; if (!file) return;
  go.disabled = true; st.textContent = "The Oracle is gazing into your fridge…"; st.classList.add("pulse");
  try {
    const image = await shrink(file);
    const r = await fetch("/api/consult", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image, demo: document.getElementById("demo").checked }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || "The Oracle is indisposed.");
    location.href = "/p/" + j.id;
  } catch (err) { st.classList.remove("pulse"); st.textContent = err.message; go.disabled = false; }
});
</script>`);
}

function prophecyPage(p: Prophecy) {
  const follow = `<section class="panel" aria-labelledby="t"><h2 id="t">Get its texts</h2>
<p>Install the free <a href="https://ntfy.sh">ntfy</a> app (iPhone or Android) and subscribe to the topic <code>${esc(p.topic)}</code>, or <a href="${NTFY}/${esc(p.topic)}">follow it in your browser</a>. ${p.demo ? "Demo mode: a new message every minute for five minutes." : "Messages arrive after an hour, then on days 1, 2, 3 and 5."}</p></section>`;
  if (p.status === "divining") return shell("The Oracle is divining…", `<p><a href="/">← Consult again</a></p>
<h1>The Oracle is divining…</h1><p class="lead pulse" role="status">It gazes into your fridge. Something in there is gazing back.</p>
<img class="photo" src="/p/${p.id}/photo.jpg" alt="Your fridge photo">${follow}<script>setTimeout(() => location.reload(), 4000)</script>`);
  if (p.status !== "ready") return shell("The Oracle refuses", `<p><a href="/">← Try another photo</a></p>
<h1>The Oracle ${p.status === "refused" ? "refuses" : "is indisposed"}</h1><p class="lead">${esc(p.error ?? "")}</p>
<p><a class="button" href="/">Show it your fridge</a></p>`);
  const r = p.recipe!;
  const timeline = p.followups.map((f) => `<li>${f.sent ? esc(f.text) : `<span class="sealed">Sealed until ${esc(when(f.at))}</span>`}<div class="meta">${f.sent ? `Sent ${esc(when(f.at))}` : ""}</div></li>`).join("");
  const verdict = p.verdict
    ? `<section class="panel" aria-labelledby="v"><h2 id="v">${p.verdict.choice === "cooked" ? "You cooked it" : "You ordered takeout"}</h2><p class="omen">${esc(p.verdict.reply)}</p></section>`
    : `<section class="panel" aria-labelledby="v"><h2 id="v">Report back to the Oracle</h2><p class="meta">It will rewrite its remaining texts accordingly.</p>
<div class="actions"><button data-choice="cooked">I cooked it</button><button class="secondary" data-choice="ordered">I ordered takeout</button></div><p class="status" id="vs" role="status" aria-live="polite"></p></section>
<script>for (const b of document.querySelectorAll("[data-choice]")) b.addEventListener("click", async () => {
  for (const x of document.querySelectorAll("[data-choice]")) x.disabled = true; document.getElementById("vs").textContent = "The Oracle is composing itself…";
  const res = await fetch("/api/p/${p.id}/verdict", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ choice: b.dataset.choice }) });
  if (res.ok) location.reload(); else document.getElementById("vs").textContent = "The Oracle is indisposed. Try again.";
});</script>`;
  return shell(r.title, `<p><a href="/">← Consult again</a></p>
<p class="eyebrow">A prophecy</p><h1>${esc(r.title)}</h1><p class="omen">${esc(r.omen)}</p>
<p class="meta">Serves ${r.serves} · about ${r.minutes} minutes · the Oracle saw: ${esc((p.seen ?? []).join(", "))}</p>
<img class="photo" src="/p/${p.id}/photo.jpg" alt="The fridge the Oracle read">
<section class="panel" aria-labelledby="i"><h2 id="i">You will need</h2><ul>${r.ingredients.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></section>
<section class="panel" aria-labelledby="m"><h2 id="m">The rite</h2><ol>${r.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>
${r.warning ? `<p class="warning"><strong>Food safety:</strong> ${esc(r.warning)}</p>` : ""}<p class="omen">${esc(r.final_word)}</p></section>
${verdict}${follow}
<section class="panel" aria-labelledby="tl"><h2 id="tl">The Oracle's texts</h2><ul class="timeline">${timeline}</ul></section>
${p.followups.some((f) => !f.sent) ? `<script>setTimeout(() => location.reload(), 60000)</script>` : ""}`);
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
