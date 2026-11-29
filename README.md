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

## Demo test

A real run in demo mode, on an iPhone. The Oracle read a fridge photo, saw 20 items and foretold one recipe built from them:

<p>
  <img src="docs/demo-prophecy.jpg" alt="The prophecy page: Garland of Sausage and Garden Roast with Cheesy Yogurt Drizzle, serves 4, about 45 minutes, above the fridge photo the Oracle read" width="260">
  <img src="docs/demo-texts.jpg" alt="The Oracle's five texts, each marked sent: the sausage, broccoli, yogurt, carrots and cheese speaking in character" width="260">
</p>

The five texts then arrived on the phone as ntfy push notifications, in character:

<p><img src="docs/demo-ntfy.jpg" alt="iPhone ntfy notifications from The Leftover Oracle: the yogurt sighs, its creamy heart broken by your silence; the broccoli crowns weep, recalling the oven's heat you promised" width="300"></p>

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

## License

MIT
