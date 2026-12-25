 ▄▄▄ ▄▄   ▄▄ ▄▄▄▄   ▄▄▄▄▄ ▄▄   ▄▄
  █  ██▄  ██ ██ ▀█  ██▄▄  ▀█▄ ▄█▀
  █  ██ ▀▄██ ██  █  ██      ▀█▀
 ▀▀▀ ▀▀   ▀▀ ▀▀▀▀   ▀▀▀▀▀    ▀

# indev

in india there are a bunch of evs but because of corporate greed the one app that has  most of those is so damn broken man these guys cant even make an app properly which produces them million i mean employ ahckclubbers theyll do it  for like 5 dollars an hour bro anyways so yea either install 15 good apps and switch between the everytime u wnat a charger or use taht one shitty app called statiq so i was like lets just make an app that will plan theroute for u but we needed live charger data remember that greedy app called statiq i scrape it and its very fun so ye we scrape it live on every run its live on indeev.vercel.app not indev bcz it was taken like who names their app indev (me) anyways i was liek what to name ts and lets see india and ev INDEV LETS GOOOOOOO so ye it plans the route for u from a to b or b to a or c to e  or d to h or n to b anyways got a little carried away it also has a ai route planner bcz why not and it allwos me to have custom parameters so yeeee ev planner goo brrrrrr lets hope ts as good as abrp

running it yourself Node 20 or newer get it from nodejs.org 

```
git clone https://github.com/NeticYTOF/Indev.git
cd Indev
npm install
cp .env.example .env
npm run dev
```

Put your statiq token in STATIQ_API_TOKEN in .env, then open http://localhost:5173. The token stays on the server side, is never sent to the browser and is never logged. No token? npm run dev:stack will start up a mock stack with fake chargers and everything in it is going to be labelled as synthetic so you'll never confuse it with the real thing.

there are like 8 popular indian cars here and those are the most sold evs in india the default one is the one my father owns and ye its quite goog tbh
try typing chai.

The MCP server If your ai has MCP you can hook indev up to it and it gets 3 tools

```
node node_modules/tsx/dist/cli.mjs apps/mcp/src/index.ts
```

Don't use the npm shortcut on Windows as it can drop your env vars.



```
npm test
npm run typecheck
npm run test:browser
```

thats all

This project was created 100% by AI. I've put my own effort into it, and it's not slop nor is it one shot.
