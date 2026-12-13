const http = require("http"), fs = require("fs"), path = require("path");
const { WebSocketServer } = require("ws");
const CARS = require("./cars.js");
const html = fs.readFileSync(path.join(__dirname, "index.html"));
const server = http.createServer((q, r) => { r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); r.end(html); });
const wss = new WebSocketServer({ server });
const rooms = new Map(), ROLES = ["Enrico Papi", "Proprietario", "Cugino"];

const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
const mkCode = () => { let c; do c = Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ"[Math.random() * 24 | 0]).join(""); while (rooms.has(c)); return c; };
const by = (r, role) => r.players.find(p => p.role === role);
const guessers = r => r.players.filter(p => p.role === "Valutatore" || p.role === "Cugino");
const send = (p, m) => { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(m)); };

function newTurn(r) {
  const ro = shuffle(ROLES.concat(Array(Math.max(0, r.players.length - 3)).fill("Valutatore")));
  r.players.forEach((p, i) => p.role = ro[i]);
  if (!r.deck.length) r.deck = shuffle(CARS);
  r.car = r.deck.pop(); r.round++; r.guesses = {}; r.phase = "ask";
  r.owner = null; r.exposed = false; r.blocked = false;
  const o = (Math.random() * 15 | 0) * 100, lo = Math.max(0, Math.floor((r.car.p - o) / 100) * 100);
  r.range = [lo, lo + 1500];
}
function check(r) {
  if (r.phase !== "guess") return;
  if (guessers(r).every(g => r.guesses[g.id] !== undefined)) r.phase = "found";
}
function resolve(r) {
  const cu = by(r, "Cugino"), pr = by(r, "Proprietario");
  let w = null, wc = null;
  for (const p of guessers(r)) {
    const v = r.guesses[p.id];
    if (v === undefined || v > r.car.p) continue;
    if (!wc || v > r.guesses[wc.id]) wc = p;
    if (r.exposed && p === cu) continue;
    if (!w || v > r.guesses[w.id]) w = p;
  }
  r.blocked = !!(r.exposed && wc === cu);
  r.owner = w || pr; r.owner.garage.push(r.car); r.phase = "result";
}
function view(r, me) {
  const v = { code: r.code, phase: r.phase, host: r.host === me.id,
    players: r.players.map(p => ({ name: p.name, on: !!p.on, n: p.garage.length, cars: p.garage.map(c => c.d + " (" + c.p + " €)") })) };
  if (r.phase === "lobby") return v;
  v.me = me.role; v.round = r.round; v.en = by(r, "Enrico Papi").name; v.pr = by(r, "Proprietario").name;
  if (r.phase === "end") return v;
  const { p: _p, ...nop } = r.car;
  if (r.phase !== "result") {
    if (me.role === "Proprietario") v.front = nop;
    if (me.role === "Enrico Papi") v.front = r.car;
    if (me.role === "Cugino") v.range = r.range;
  }
  v.mine = r.guesses[me.id];
  const gs = guessers(r);
  if (r.phase === "guess") v.done = gs.map(g => ({ name: g.name, ok: r.guesses[g.id] !== undefined }));
  if (r.phase === "found" || r.phase === "result") v.est = gs.filter(g => r.guesses[g.id] !== undefined).map(g => ({ name: g.name, v: r.guesses[g.id] }));
  if (r.phase === "result") { v.car = r.car; v.owner = r.owner.name; v.exposed = r.exposed; v.blocked = r.blocked; if (r.exposed) v.cugino = by(r, "Cugino").name; }
  return v;
}
const push = r => r.players.forEach(p => send(p, { t: "state", s: view(r, p) }));

wss.on("connection", ws => {
  let r = null, me = null;
  const err = s => ws.send(JSON.stringify({ t: "err", m: s }));
  ws.on("message", raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === "hello") {
      const name = String(m.name || "").trim().slice(0, 20), id = String(m.token || "").slice(0, 40);
      if (!name || !id) return err("Scrivi il tuo nome.");
      if (m.code) {
        r = rooms.get(String(m.code).trim().toUpperCase());
        if (!r) return err("Stanza non trovata.");
        me = r.players.find(p => p.id === id);
        if (!me) {
          if (r.phase !== "lobby") return err("La partita è già iniziata.");
          if (r.players.length >= 12) return err("La stanza è piena.");
          me = { id, name, garage: [] }; r.players.push(me);
        }
      } else {
        me = { id, name, garage: [] };
        r = { code: mkCode(), host: id, players: [me], phase: "lobby", round: 0, deck: [], car: null, range: null, guesses: {}, owner: null, exposed: false, blocked: false, last: Date.now() };
        rooms.set(r.code, r);
      }
      me.ws = ws; me.on = true; me.name = name;
      return push(r);
    }
    if (!r || !me) return;
    const host = r.host === me.id;
    if (m.t === "close" && host) { r.players.forEach(p => send(p, { t: "closed" })); rooms.delete(r.code); return; }
    if (m.t === "leave") {
      if (r.phase === "lobby" && !host) r.players = r.players.filter(p => p !== me);
      me.on = false; me.ws = null; r.last = Date.now(); check(r); push(r); me = null; r = null; return;
    }
    if (m.t === "start" && host && r.phase === "lobby") { if (r.players.length < 4) return err("Servono almeno 4 giocatori."); newTurn(r); }
    else if (m.t === "guessStart" && host && r.phase === "ask") r.phase = "guess";
    else if (m.t === "guess" && r.phase === "guess" && (me.role === "Valutatore" || me.role === "Cugino")) {
      const v = parseInt(m.v, 10); if (!(v >= 0 && v < 1e7)) return;
      r.guesses[me.id] = v; check(r);
    }
    else if (m.t === "closeGuess" && host && r.phase === "guess" && Object.keys(r.guesses).length) r.phase = "found";
    else if (m.t === "found" && host && r.phase === "found") { r.exposed = !!m.yes; resolve(r); }
    else if (m.t === "next" && host && r.phase === "result") newTurn(r);
    else if (m.t === "end" && host && ["ask", "guess", "found", "result"].includes(r.phase)) r.phase = "end";
    else if (m.t === "again" && host && r.phase === "end") { r.players.forEach(p => p.garage = []); r.phase = "lobby"; r.round = 0; r.deck = []; }
    else return;
    push(r);
  });
  ws.on("close", () => { if (me && me.ws === ws) { me.on = false; me.ws = null; r.last = Date.now(); check(r); push(r); } });
});
setInterval(() => { for (const [c, r] of rooms) if (!r.players.some(p => p.on) && Date.now() - r.last > 36e5) rooms.delete(c); }, 6e5);
server.listen(process.env.PORT || 3000, () => console.log("Server avviato"));
