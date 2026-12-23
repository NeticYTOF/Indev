/**
 * Every picture in the app is drawn here, in code, on tiny canvases: one unit
 * is one fat pixel. Sprites are painted the first time they are used, so this
 * module can be loaded where there is no canvas.
 */
export const C = {
  sky: '#f7a93b', h1: '#e08c2f', h2: '#c46a29', h3: '#8c4227', road: '#3a251d', cream: '#fff3d9',
  green: '#17794f', bolt: '#ffd84a', maroon: '#8b1e1e', red: '#e2402f', ink: '#4a2418',
};

type Rect = (x: number, y: number, w: number, h: number, color: string) => void;
export interface Sprite { width: number; height: number; canvas: () => HTMLCanvasElement }

export function sprite(width: number, height: number, paint: (rect: Rect) => void): Sprite {
  let done: HTMLCanvasElement | null = null;
  return {
    width, height,
    canvas: () => {
      if (done) return done;
      done = document.createElement('canvas');
      done.width = width;
      done.height = height;
      const g = done.getContext('2d');
      if (g) paint((x, y, w, h, color) => { g.fillStyle = color; g.fillRect(x, y, w, h); });
      return done;
    },
  };
}

const W='#fff3d9',S='#e9c48a',D='#b98249',P='#ef8f7a',K='#4a2418',G='#17794f';
export const LAND: Record<string, Sprite> = {
 delhi:sprite(18,18,r=>{r(2,3,14,2,S);r(3,1,12,2,W);r(3,5,4,12,S);r(11,5,4,12,S);r(7,5,4,2,S);r(7,7,4,10,K);r(6,17,6,1,D);r(3,5,1,12,W);r(1,17,16,1,D);r(8,14,2,3,'#ff7a2e')}),
 mumbai:sprite(20,18,r=>{r(1,6,18,11,S);r(1,6,18,1,W);r(1,3,2,3,D);r(17,3,2,3,D);r(6,3,2,3,D);r(12,3,2,3,D);r(8,2,4,4,W);r(9,1,2,1,W);r(7,9,6,8,K);r(8,8,4,1,K);r(3,11,2,6,D);r(15,11,2,6,D);r(0,17,20,1,D)}),
 jaipur:sprite(20,18,r=>{([[0,9,20],[2,6,16],[5,3,10],[8,1,4]] as number[][]).forEach(([x = 0, y = 0, w = 0]) => {r(x,y,w,18-y,P);r(x,y,w,1,W)});for(let y=8;y<17;y+=3)for(let x=2+(y%2);x<18;x+=3)if(!(y<9&&(x<4||x>15)))r(x,y,1,2,'#8f3340');r(0,17,20,1,'#c05f57')}),
 ahmedabad:sprite(18,18,r=>{r(1,8,16,9,S);r(5,5,8,3,W);r(7,3,4,2,W);r(8,1,2,2,D);r(1,2,2,15,D);r(15,2,2,15,D);r(1,1,2,1,W);r(15,1,2,1,W);[4,8,12].forEach((x) => {r(x,11,2,6,K)});r(0,17,18,1,D)}),
 bengaluru:sprite(22,17,r=>{r(1,8,20,8,W);r(1,8,20,1,S);r(8,4,6,4,W);r(9,2,4,2,S);r(10,0,2,2,D);r(1,5,3,3,W);r(18,5,3,3,W);for(let x=2;x<21;x+=2)r(x,11,1,5,D);r(9,11,4,5,K);r(0,16,22,1,D)}),
 chennai:sprite(16,20,r=>{const k=['#4bb3b0','#f2c14e','#e2604f','#6d9bd8','#f08fb0'] as const;for(let i=0;i<6;i++){r(6-i,2+i*2.5|0,4+i*2,3,k[i%5]!);r(6-i,2+i*2.5|0,4+i*2,1,W)}r(5,0,6,2,'#f2c14e');r(1,16,14,3,S);r(6,14,4,5,K);r(0,19,16,1,D)}),
 hyderabad:sprite(18,20,r=>{r(3,7,12,12,S);r(3,7,12,1,W);r(3,11,12,1,W);[1,14].forEach((x) => {r(x,3,3,16,S);r(x,3,1,16,W);r(x,1,3,2,D);r(x+1,0,1,1,W)});[5,11].forEach((x) => r(x,4,2,3,D));r(6,13,6,6,K);r(7,12,4,1,K);r(0,19,18,1,D)}),
 kolkata:sprite(26,16,r=>{const s='#7f93a6',l='#b9c8d4';r(0,12,26,2,s);[6,18].forEach((x) => {r(x,1,2,13,l)});for(let i=0;i<6;i++){r(i,11-i*1.8|0,1,2,s);r(25-i,11-i*1.8|0,1,2,s)}for(let x=8;x<18;x++){r(x,Math.round(3+3*Math.sin((x-7)/11*Math.PI)),1,1,s);if(x%2)r(x,6,1,6,l)}r(0,14,26,2,'#3f9cc0')}),
 pune:sprite(18,17,r=>{r(0,8,18,8,D);r(0,8,18,1,S);for(let x=0;x<18;x+=3)r(x,6,2,2,D);r(4,4,10,12,S);r(4,3,2,1,S);r(8,3,2,1,S);r(12,3,2,1,S);r(7,9,4,7,K);r(9,0,1,3,K);r(10,0,4,2,'#ff7a2e');r(0,16,18,1,K)}),
 lucknow:sprite(18,19,r=>{r(1,6,16,12,'#f3dba9');r(3,3,12,3,W);r(6,1,6,2,W);r(8,0,2,1,D);r(5,9,8,9,'#c98848');r(7,11,4,7,K);r(1,4,2,2,D);r(15,4,2,2,D);r(0,18,18,1,D)}),
 bhopal:sprite(20,16,r=>{r(4,5,12,6,W);r(8,2,4,3,'#5bb7a8');r(9,1,2,1,'#5bb7a8');r(2,2,2,9,S);r(16,2,2,9,S);[6,9,12].forEach((x) => r(x,7,2,4,K));r(0,11,20,5,'#3f9cc0');r(3,13,5,1,'#a7dcea');r(12,14,5,1,'#a7dcea')}),
 nagpur:sprite(14,14,r=>{r(3,3,8,10,'#ff8a1f');r(2,5,10,6,'#ff8a1f');r(4,4,3,2,'#ffc06a');r(9,9,2,2,'#d96510');r(6,1,2,2,K);r(8,0,4,2,G)}),
 kochi:sprite(20,18,r=>{r(4,4,2,10,D);r(0,2,5,2,G);r(5,1,5,2,G);r(1,4,2,2,G);r(8,3,2,2,G);r(8,10,10,3,'#8c4227');r(10,7,7,3,S);r(9,6,9,1,D);r(0,13,20,5,'#3f9cc0');r(2,15,5,1,'#a7dcea');r(12,16,5,1,'#a7dcea')}),
 chandigarh:sprite(14,18,r=>{const m='#9fb0bd';([[2,4],[5,1],[8,2],[11,5]] as number[][]).forEach(([x = 0, y = 0]) => r(x-(x>10?1:0),y,2,8,m));r(2,8,9,5,m);r(5,13,3,4,'#6c7f8c');r(3,8,1,5,'#cfdae2');r(2,17,9,1,D)}),
 panaji:sprite(18,18,r=>{r(3,6,12,11,'#f4b8a0');r(3,2,3,15,'#f4b8a0');r(12,2,3,15,'#f4b8a0');r(3,1,3,1,D);r(12,1,3,1,D);r(8,3,2,3,'#f4b8a0');r(8,0,2,1,K);r(8.5|0,0,1,3,K);r(7,11,4,6,'#3c78b5');[4,13].forEach((x) => r(x,6,1,3,'#3c78b5'));r(0,17,18,1,D)}),
};
export const TREE=sprite(7,9,r=>{r(3,6,1,3,'#7a4a2a');r(1,2,5,4,'#2f8a48');r(2,0,3,2,'#46a557');r(1,3,2,1,'#5fbd67')});
export const PALM=sprite(9,11,r=>{r(4,3,1,8,'#8a5a33');r(1,2,3,1,'#2f8a48');r(5,2,3,1,'#2f8a48');r(3,1,3,1,'#46a557');r(0,3,2,1,'#2f8a48');r(7,3,2,1,'#2f8a48')});
export const CACTUS=sprite(7,9,r=>{r(3,0,2,9,'#3f8f4f');r(0,2,1,3,'#3f8f4f');r(0,4,3,1,'#3f8f4f');r(6,1,1,4,'#3f8f4f');r(5,4,2,1,'#3f8f4f')});
export const PEAK=sprite(17,12,r=>{for(let i=0;i<12;i++){const w=1+i*1.4|0;r(8-w/2|0,i,w,1,i<4?'#fffdf5':'#9a86a8');r(8,i,w/2|0,1,i<4?'#dfe6f2':'#77668c')}});
export const HILL=sprite(12,6,r=>{[2,4,6,8,10,12].forEach((w,i)=>{r(6-w/2,i,w,1,'#6fae4f');r(6,i,w/2,1,'#58964a')})});
export const COW=sprite(11,8,r=>{r(1,2,7,4,'#fff');r(3,2,2,2,'#5a3a2a');r(8,1,3,3,'#fff');r(8,0,1,1,'#5a3a2a');r(10,3,1,1,'#f0a0a0');r(1,6,1,2,'#cbb');r(3,6,1,2,'#fff');r(6,6,1,2,'#cbb');r(7,6,1,2,'#fff');r(0,2,1,3,'#cbb')});
export const POST=sprite(12,20,r=>{r(1,0,10,20,C.cream);r(2,1,8,11,C.green);([[6,2,2],[5,3,2],[4,4,2],[3,5,6],[6,6,2],[5,7,2],[4,8,2],[4,9,1]] as number[][]).forEach(([x = 0, y = 0, w = 0]) => r(x,y,w,1,C.bolt));r(1,18,10,2,'#e0cfa8')});
// roof line as [x,height] points, 34 wide
const SH: Record<string, number[][]> = {suv:[[1,6],[3,8],[6,13],[22,13],[27,8],[32,7],[33,4]],hatch:[[2,6],[4,12],[17,12],[23,8],[29,6],[30,4]],coupe:[[1,7],[4,9],[13,12],[18,12],[26,8],[32,6],[33,4]],micro:[[5,5],[6,13],[20,13],[24,8],[26,4]],cross:[[1,6],[3,8],[8,12],[20,12],[26,8],[32,6],[33,4]]};
export function car(shape: string, col: string, dark: string, frame = 0): Sprite {return sprite(35,18,r=>{const p=SH[shape] as number[][],b=15;const top=(x: number): number=>{for(let i=1;i<p.length;i++)if(x<=p[i]![0]!){const[a,h]=p[i-1] as [number,number],[c,k]=p[i] as [number,number];return Math.round(h+(k-h)*(x-a)/(c-a))}return 4};
 const x0=p[0]![0]!,x1=p[p.length-1]![0]!;for(let x=x0;x<=x1;x++){const t=top(x);r(x,b-t,1,t,col);r(x,b-3,1,3,dark);if(t>8&&x>x0+3)r(x,b-t+1,1,t-8,'#3d6f96')}
 for(let x=x0;x<=x1;x++){const t=top(x);if(t>10)r(x,b-t,1,1,'#ffffffaa')}
 const mid=(x0+x1)/2-1|0;r(mid,b-13,1,6,col);r(x0,b-6,2,2,'#e2402f');r(x1-1,b-5,2,2,'#ffe27a');r(mid+3,b-6,2,1,dark);
 [x0+6,x1-7].forEach((x) => {r(x-3,b-3,7,3,'#3a251d');r(x-2,b-2,5,4,'#241512');r(x-1,b-3,3,6,'#241512');r(x,b-1,1,2,'#cfc3b0');frame?r(x-1,b,1,1,'#cfc3b0'):r(x+1,b,1,1,'#cfc3b0')})})}
export const TRUCK=sprite(38,22,r=>{r(0,3,26,14,'#e8792b');r(0,3,26,2,'#ffd84a');for(let x=2;x<25;x+=4)r(x,8,2,4,['#17794f','#e2402f','#fff3d9'][x%3]!);r(0,14,26,1,'#fff3d9');r(27,6,10,11,'#2f6fb0');r(31,8,5,4,'#bfe6f2');r(36,14,2,2,'#ffe27a');[5,20,31].forEach((x) => {r(x-1,16,6,5,'#241512');r(x+1,18,2,1,'#cfc3b0')})});
export const AUTO=sprite(20,16,r=>{r(2,0,14,4,'#ffd23a');r(2,4,2,9,'#17794f');r(4,4,8,5,'#bfe6f2');r(2,9,16,4,'#17794f');r(15,4,2,6,'#17794f');r(18,10,1,2,'#ffe27a');[3,14].forEach((x) => {r(x,12,4,4,'#241512');r(x+1,13,2,1,'#cfc3b0')})});

/** Any town without its own landmark: a couple of houses and a tree. */
export const TOWN = sprite(18, 14, (r) => {
  r(1, 7, 7, 6, W); r(0, 6, 9, 1, '#c4533a'); r(1, 5, 7, 1, '#c4533a'); r(2, 4, 5, 1, '#e2604f'); r(3, 9, 2, 4, K); r(6, 9, 1, 2, '#6d9bd8');
  r(9, 5, 6, 8, S); r(8, 4, 8, 1, '#2f8fb8'); r(9, 3, 6, 1, '#2f8fb8'); r(11, 9, 2, 4, K); r(10, 6, 1, 2, K); r(13, 6, 1, 2, K);
  r(16, 9, 1, 4, '#7a4a2a'); r(15, 5, 3, 4, '#2f8a48'); r(15, 5, 2, 1, '#46a557'); r(0, 13, 18, 1, D);
});
/** A pin dropped anywhere on the map. */
export const FLAG = sprite(11, 16, (r) => { r(2, 0, 2, 16, K); r(4, 1, 7, 6, C.red); r(4, 1, 7, 1, '#ff7a5c'); r(9, 3, 2, 2, C.red); r(0, 15, 6, 1, K); });
export const DOT = sprite(5, 5, (r) => { r(1, 0, 3, 5, C.ink); r(0, 1, 5, 3, C.ink); r(1, 1, 3, 3, C.cream); });

/** The cars in the garage, by catalogue id. [shape, paint, shade] */
const PAINT: Record<string, readonly [string, string, string]> = {
  'tata-harrier-ev-75': ['suv', '#eef0ea', '#9aa79c'],
  'tata-nexon-ev-lr-45': ['cross', '#2f8fb8', '#1f6485'],
  'tata-punch-ev-lr-35': ['cross', '#f4f1e6', '#3a5a4a'],
  'tata-curvv-ev-55': ['coupe', '#d9a441', '#9c6d20'],
  'tata-tiago-ev-24': ['hatch', '#2a9c93', '#1b6b66'],
  'mg-zs-ev-50': ['suv', '#e2402f', '#9c2419'],
  'mg-windsor-ev-38': ['hatch', '#8fb7a0', '#5a8069'],
  'mg-comet-ev-17': ['micro', '#ffd84a', '#c78d1c'],
  'mahindra-be6-79': ['coupe', '#f0603a', '#a83417'],
  'hyundai-ioniq5-72': ['cross', '#c9d2d8', '#8593a0'],
  custom: ['cross', '#9b7fc4', '#6b4f94'],
};
const garage = new Map<string, readonly [Sprite, Sprite, Sprite]>();

/** Two driving frames and the little one for the map. */
export function carArt(id: string): readonly [Sprite, Sprite, Sprite] {
  const key = PAINT[id] ? id : 'custom';
  let art = garage.get(key);
  if (!art) {
    const [shape, paint, shade] = PAINT[key]!;
    art = [car(shape, paint, shade, 0), car(shape, paint, shade, 1), sprite(19, 11, (r) => {
      r(0, 4, 19, 5, C.ink); r(3, 0, 11, 5, C.ink); r(1, 5, 17, 3, paint); r(4, 1, 9, 3, paint);
      r(5, 2, 3, 2, '#bfe6f2'); r(9, 2, 3, 2, '#bfe6f2'); r(3, 8, 4, 3, C.ink); r(12, 8, 4, 3, C.ink); r(17, 5, 1, 1, '#ffe27a');
    })];
    garage.set(key, art);
  }
  return art;
}

interface Place { label: string; lat: number; lon: number }

/** The big cities, each with its own landmark. */
export const CITIES: ReadonlyArray<Place> = [
  ['Delhi', 28.6139, 77.209], ['Mumbai', 19.076, 72.8777], ['Bengaluru', 12.9716, 77.5946],
  ['Chennai', 13.0827, 80.2707], ['Hyderabad', 17.385, 78.4867], ['Kolkata', 22.5726, 88.3639],
  ['Jaipur', 26.9124, 75.7873], ['Ahmedabad', 23.0225, 72.5714], ['Pune', 18.5204, 73.8567],
  ['Lucknow', 26.8467, 80.9462], ['Bhopal', 23.2599, 77.4126], ['Nagpur', 21.1458, 79.0882],
  ['Kochi', 9.9312, 76.2673], ['Chandigarh', 30.7333, 76.7794], ['Panaji', 15.4909, 73.8278],
].map(([label, lat, lon]) => ({ label: label as string, lat: lat as number, lon: lon as number }));

/** Classic drives, one tap each. */
export const CLASSICS: ReadonlyArray<readonly [Place, Place]> = ([
  ['Delhi', 'Jaipur'], ['Mumbai', 'Pune'], ['Bengaluru', 'Mysuru', 12.2958, 76.6394],
  ['Chennai', 'Puducherry', 11.9416, 79.8083], ['Delhi', 'Agra', 27.1767, 78.0081], ['Ahmedabad', 'Vadodara', 22.3072, 73.1812],
] as Array<[string, string, number?, number?]>).map(([from, to, lat, lon]) => {
  const city = (label: string): Place => CITIES.find((c) => c.label === label) as Place;
  return [city(from), lat == null || lon == null ? city(to) : { label: to, lat, lon }] as const;
});

/** The landmark of the city a place is in, or a small town. */
export function placeArt(at: { label: string; lat: number; lon: number }): Sprite {
  if (at.label.startsWith('Pin at')) return FLAG;
  const city = CITIES.find((c) => Math.hypot(c.lat - at.lat, (c.lon - at.lon) * Math.cos((at.lat * Math.PI) / 180)) < 0.22);
  return (city && LAND[city.label.toLowerCase()]) || TOWN;
}
