 ▄▄▄ ▄▄   ▄▄ ▄▄▄▄   ▄▄▄▄▄ ▄▄   ▄▄
  █  ██▄  ██ ██ ▀█  ██▄▄  ▀█▄ ▄█▀
  █  ██ ▀▄██ ██  █  ██      ▀█▀
 ▀▀▀ ▀▀   ▀▀ ▀▀▀▀   ▀▀▀▀▀    ▀

# indev

indev is an ev route planner for india. you put in where you're starting and where you're going, pick your car and how much battery it has, and it plans the whole trip with real charging stops pulled live from statiq along the way. it's abrp but for indian roads and indian cars, and the whole thing is pixel art.

theres a map of india with little landmarks on it, two road signs you fill in, and your car waiting on the road at the bottom.

how to use it. open https://indeev.vercel.app in any browser, phone or laptop, thats it, nothing to install. tap the green sign for where you're starting and the red one for where you're going. type any place, tap a city, or tap anywhere on the map to drop a pin. tap the car to swap it, drag the battery to your current charge, hit go. your car drives the trip on the map and on the road, stopping at every charger. all the details opens the trip book with every stop, the battery chart, the timetable and the downloads.

running it yourself. node 20 or newer, get it from nodejs.org if you don't have it. then

```
git clone https://github.com/NeticYTOF/Indev.git
cd Indev
npm install
cp .env.example .env
npm run dev
```

put your statiq token in STATIQ_API_TOKEN in .env, then open http://localhost:5173. the token stays server side, never sent to the browser, never logged. no token? npm run dev:stack starts a mock stack with fake chargers, and everything in it is labelled synthetic so you never mistake it for real.

the cars. 8 indian market evs to start: tata harrier ev 75, tata curvv ev 55, tata punch ev lr 35, tata tiago ev 24, mahindra be6 79, mg zs ev 50, mg comet ev 17, hyundai ioniq 5 72. the company range claims are kept seperate from your own real world range, so you tell it how far your car actually goes and it plans with that instead of the brochure number.

tap any charging stop, on the map, on the road, or in the trip book, and a card opens with the battery you arrive with and leave with, the wait, the cost and the plugs. everything about the stop opens the rest: its power, its tariff, where the info came from. between stops there are little distance pills so you can see how far each hop is at a glance.

two search modes. smart is the default, it checks the most promising chargers first so you get a plan fast. thorough is under more ways to plan, it checks way more chargers along the route, slower but it leaves less on the table.

ai planning is there, you bring your own key. more ways to plan, then ai settings, pick a provider (hack club ai, openai, openrouter, groq, google gemini), paste the key, and write custom instructions if you want, like avoid slow chargers or i want a long lunch stop. the key is encrypted and stored on your device only. it goes with your ai plan requests and thats it, the server uses it for that run and never saves it or logs it. the ai only picks between real chargers the planner already found, it can't invent stations.

saved trips. on the website they live in your browser, so they stay on that device. run it yourself and they're saved on the server and shared with the mcp server, so an assistant can see them too.

keys. / jumps to the from box, up and down move through suggestions, enter picks or plans, esc closes things, ? shows the card. there are a couple of easter eggs, try typing chai.

the mcp server. if your assistant speaks mcp you can hook indev up to it and it gets 3 tools: plan_trip, list_saved_trips, get_station. start it with

```
node node_modules/tsx/dist/cli.mjs apps/mcp/src/index.ts
```

dont use the npm shortcut on windows, it can drop your env vars.

the limits on the hosted one. free vercel plan, so every plan has to finish in 300 seconds, and really long thorough or ai searches can hit that wall. no background jobs, a plan runs in one go. saved trips don't sync between devices. the charger counter resets whenever vercel spins up a fresh server.

how it's built. typescript. planning lives in packages/core, it talks to the statiq charger api through a cloudflare worker, gets the road route from osrm and turns place names into coordinates with photon. it scans a corridor along the route for chargers, works out the battery for every leg, picks stops that actually get you there, and if it can't prove a plan works it says so instead of guessing. when one road route can't be charged it doesn't stop there, it moves on to the next route osrm offered and tells you which ones it dropped and why. both modes do that, and ai mode only ever tries one alternative so a fallback can't double your model spend more than once. apps/server is the api on hono, apps/web is the site drawn with maplibre and openfreemap data, repainted as pixel art on every refresh, apps/mcp is the mcp server. the hosted version bundles the server into one file with esbuild and runs it as a vercel function, site served next to it. charger data is always fetched live, only a count of chargers seen is ever stored, never station data, and the logs never contain tokens, coordinates or your route.

the docs folder has the long explanations: what a plan costs in requests, the trip briefing and export, editing saved routes, the charger evidence panel, comparing two saved trips.

testing.

```
npm test
npm run typecheck
npm run test:browser
```

test:browser needs npm run test:browser:setup once first, and it runs against a mock stack.

this project was create 100% by ai although i have put in my own efforts in this and this is not slop nor is it one shot.
