 ▄▄▄ ▄▄   ▄▄ ▄▄▄▄   ▄▄▄▄▄ ▄▄   ▄▄
  █  ██▄  ██ ██ ▀█  ██▄▄  ▀█▄ ▄█▀
  █  ██ ▀▄██ ██  █  ██      ▀█▀
 ▀▀▀ ▀▀   ▀▀ ▀▀▀▀   ▀▀▀▀▀    ▀

# indev

Indev is an EV route planner for India. You enter your start and end point, select your car and how much battery it has and it plans the whole trip for you with real charging stops pulled live from Statiq along the way. It's ABRP for Indian roads and Indian cars and the whole thing is pixel art.

There's a map of India with a few little landmarks on it, two road signs you have to fill in and your car waiting on the road at the bottom.

How to use it? Just open https://indeev.vercel.app in any browser, on your phone or laptop, that's it, nothing to install. Tap the green sign for where you're starting and the red one for where you're going. Type in any location, tap on a city or just tap anywhere on the map to drop a pin. Tap the car to switch it, drag the battery to your current charge level and hit Go. Your car will then drive the trip both on the map and on the road, stopping at every charger. All the details opens the trip book with every stop, the battery chart, the timetable and the downloads.

Running it yourself. Node 20 or newer, get it from nodejs.org if you don't have it. Then

```
git clone https://github.com/NeticYTOF/Indev.git
cd Indev
npm install
cp .env.example .env
npm run dev
```

Put your statiq token in STATIQ_API_TOKEN in .env, then open http://localhost:5173. The token stays on the server side, is never sent to the browser and is never logged. No token? npm run dev:stack will start up a mock stack with fake chargers and everything in it is going to be labelled as synthetic so you'll never confuse it with the real thing.

The cars. 8 Indian market EVs to start: Tata Harrier EV 75, Tata Curvv EV 55, Tata Punch EV LR 35, Tata Tiago EV 24, Mahindra BE6 79, MG ZS EV 50, MG Comet EV 17, Hyundai Ioniq 5 72. The company range claims are kept separate from your own real world range so you tell it how far your car actually goes and it plans around that rather than the brochure number.

Tap any charging stop (on the map, on the road, in the trip book) and a card appears with the battery you arrive with and leave with, the wait, the cost and the plugs. Everything about the stop opens the rest: its power, its tariff, where the info came from. Between stops there are little distance pills so you can see how far each hop is at a glance.

Two search modes. Smart is the default (it checks the most promising chargers first so you get a plan pretty quickly). Thorough is under more ways to plan: it checks way more chargers along the route, slower but it leaves less on the table.

AI planning is there, you bring your own key. More ways to plan, then AI settings: pick a provider (Hack Club AI, OpenAI, OpenRouter, Groq, Google Gemini), paste in your key and if you want you can write custom instructions e.g. avoid slow chargers or I want a long lunch stop. The key is encrypted and resides solely on your device. It's attached to your AI plan requests and that's it, the server uses it for that one run and never saves it or logs it at all. The AI can only pick from the real chargers that the planner has already found, it can't invent any stations.

Saved trips. On the website they live in your browser so they're on that device. If you run it yourself they're saved on the server and shared with the MCP server so an assistant can see them too.

Keys. / jumps to the from box, up and down to go through the suggestions, enter to pick or plan, esc to close things, ? to show the card. There are a couple of easter eggs, try typing chai.

The MCP server. If your assistant speaks MCP you can hook indev up to it and it gets 3 tools: plan_trip, list_saved_trips and get_station. Start it with

```
node node_modules/tsx/dist/cli.mjs apps/mcp/src/index.ts
```

Don't use the npm shortcut on Windows as it can drop your env vars.

The limits on the hosted one are pretty restrictive. It's on the free Vercel plan, so every plan has to finish in 300 seconds and very long, thorough or AI-driven searches can easily hit that wall. No background jobs, a plan runs in one go. Saved trips don't sync across devices. The charger counter resets every time Vercel spins up a new server.

How it's built. TypeScript. Planning lives in packages/core. It talks to the statiq charger API via a Cloudflare worker, gets the road route from OSRM and uses Photon to turn place names into coordinates. It then scans a corridor along the route for chargers, works out the battery for each leg, picks the stops that will actually get you there and if it can't prove a plan works then it just says so rather than trying to guess. If one road route can't be charged it doesn't stop there, it will go on to the next route that OSRM offered and will tell you which ones it dropped and why. Both modes do that and in AI mode it will only ever try one alternative so a fallback can't double your model spend more than once. apps/server is the API on Hono, apps/web is the site drawn with MapLibre and OpenFreeMap data (repainted as pixel art on every refresh), and apps/mcp is the MCP server. The hosted version bundles the server into a single file with esbuild and runs that as a Vercel function with the site served next to it. Charger data is always fetched live, only a count of chargers seen is ever stored (never station data) and the logs never contain tokens, coordinates or your route.

The docs folder has the long explanations: what a plan costs in requests, the trip briefing and export, editing saved routes, the charger evidence panel and comparing two saved trips.

Testing.

```
npm test
npm run typecheck
npm run test:browser
```

test:browser requires npm run test:browser:setup to be run once first and it runs against a mock stack.

This project was created 100% by AI. I've put my own effort into it, and it's not slop nor is it one shot.
