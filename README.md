# The Leftover Oracle

**Send it a photo of your fridge. It invents an overly dramatic recipe, then texts you in character for days.**

> "The rice remembers what you did."

Live: **https://shubu-oracle-b6vfx.sprites.app** (works best on a phone: it opens the camera)

## What it does

1. **You snap your fridge.** The Oracle looks, lists what it sees ("half a lemon", "cooked rice in a tub") and notices the most suspicious item.
2. **It foretells one recipe** that genuinely works with what you have, plus pantry staples: real quantities, temperatures and times, delivered as prophecy. Only the voice is dramatic. If something looks spoiled, it commands you to throw it away.
3. **Then it keeps texting you.** Its messages arrive as push notifications through [ntfy](https://ntfy.sh) (free, open source, no sign-up): after an hour, then on days 1, 2, 3 and 5. The ingredients become characters with feelings. *"The tomatoes weep, their skins bruised by abandonment."*
4. **Report back.** Tap "I cooked it" or "I ordered takeout". The Oracle replies in character and rewrites every text it hasn't sent yet in the new mood: pride, or theatrical betrayal.

There's a **demo mode** that sends the texts a minute apart instead of over five days.

## How it works

```
phone ──photo──► shubu-oracle (Fly.io Sprite)
                  ├─ sees:   glm-5.3-flash  ┐ open models on Ollama,
                  ├─ speaks: gpt-oss:120b   ┘ through the Sprites Ollama connector
                  ├─ keeps every prophecy and its schedule on the Sprite's disk
                  └─ texts:  ntfy push, one private topic per prophecy
```

- **Connector:** Ollama, through the Fly.io Sprites connector gateway. The API key lives in the gateway, never on the Sprite.
- **A Sprite is the right home for it:** the Oracle has to remember each prophecy and keep its promises for days, so it needs a computer that stays put, with a disk and a long-running service. That's what a Sprite is.
- **No accounts:** each prophecy gets its own random ntfy topic, so anyone can follow theirs without signing up.

## Run your own

1. Create a Sprite and add an Ollama connector that the Sprite can use.
2. Copy `server.ts` to `~/oracle/` and start it as a service: `sprite-env services create oracle --cmd node --args /home/sprite/oracle/server.ts --http-port 8080`.
3. Optional settings: `ORACLE_VISION_MODEL`, `ORACLE_VOICE_MODEL`, `ORACLE_NTFY_URL` (point it at your own ntfy server).

Node.js 24, no dependencies, one file.

## Design

The interface follows Emil Kowalski's design-engineering principles: motion only where it carries meaning (a photo preview that fades in, a switch whose thumb slides, a short staggered entrance), animated with transform and opacity on a strong ease-out curve, under about 300 ms for anything you trigger. Buttons respond to a press; hover effects only appear on devices that hover; and everything holds still for people who ask their device for reduced motion. It passes an axe-core WCAG 2.2 AA audit on phone and desktop.

## License

MIT
