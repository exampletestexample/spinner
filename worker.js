// 1ルーム = 1 Durable Object。WebSocketで参加者をつなぎ、スコアを中継して勝敗を判定する。
const MAX = 4;
const ROOMS = ['ROOM1', 'ROOM2', 'ROOM3', 'ROOM4', 'ROOM5']; // ロビーに常時表示する公開ルーム

export class Room {
  constructor() { this.pl = new Map(); this.phase = 'lobby'; this.host = 0; this.seq = 0; this.n = 0; }

  async fetch(req) {
    if (new URL(req.url).pathname === '/info') return Response.json({ n: this.pl.size, phase: this.phase });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket only', { status: 426 });
    const pair = new WebSocketPair();
    const client = pair[0], ws = pair[1];
    ws.accept();
    if (this.phase === 'play' || this.pl.size >= MAX) {
      ws.send(JSON.stringify({ t: 'err', msg: this.pl.size >= MAX ? 'ルームが満員です' : '対戦中のルームです' }));
      ws.close(1000, 'rejected');
      return new Response(null, { status: 101, webSocket: client });
    }
    const id = ++this.seq;
    // URLから受け取ったプレイヤー名を使用。空欄・制御文字は除去する。
    const requestedName = (new URL(req.url).searchParams.get('name') || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 12);
    const p = { id, ws, name: requestedName || ('プレイヤー' + id), score: 0, alive: true, dead: 0 };
    this.pl.set(id, p);
    if (!this.host) this.host = id;
    ws.addEventListener('message', (e) => this.msg(p, e.data));
    const bye = () => this.leave(p);
    ws.addEventListener('close', bye);
    ws.addEventListener('error', bye);
    this.sync();
    return new Response(null, { status: 101, webSocket: client });
  }

  list() { return [...this.pl.values()].map((p) => ({ id: p.id, name: p.name, score: p.score, alive: p.alive })); }
  to(p, o) { try { p.ws.send(JSON.stringify(o)); } catch (e) {} }
  all(o) { for (const p of this.pl.values()) this.to(p, o); }
  sync() {
    for (const p of this.pl.values())
      this.to(p, { t: 'room', you: p.id, host: this.host, phase: this.phase, players: this.list() });
  }

  msg(p, raw) {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.t === 'start' && p.id === this.host && this.phase === 'lobby' && this.pl.size >= 2) {
      this.phase = 'play'; this.n = 0;
      for (const q of this.pl.values()) { q.score = 0; q.alive = true; q.dead = 0; }
      this.sync();
      this.all({ t: 'start', seed: 1 + Math.floor(Math.random() * 2147483647) });
    } else if (this.phase === 'play' && (m.t === 's' || m.t === 'dead') && p.alive) {
      p.score = Math.max(p.score, Math.min(1e7, +m.score || 0));
      if (m.t === 'dead') { p.alive = false; p.dead = ++this.n; }
      this.all({ t: 'p', id: p.id, score: p.score, dead: m.t === 'dead' });
      this.check();
    }
  }

  // 全員クラッシュ、または生き残り1人が脱落者の最高点を超えたら終了
  check() {
    const all = [...this.pl.values()];
    const alive = all.filter((p) => p.alive), dead = all.filter((p) => !p.alive);
    const top = dead.reduce((m, p) => Math.max(m, p.score), 0);
    if (alive.length === 0 || (alive.length === 1 && dead.length && alive[0].score >= top)) this.end();
  }

  end() {
    const rank = [...this.pl.values()]
      .sort((x, y) => y.score - x.score || (y.alive ? 1e9 : y.dead) - (x.alive ? 1e9 : x.dead))
      .map((p) => ({ id: p.id, name: p.name, score: p.score }));
    this.phase = 'lobby';
    this.all({ t: 'result', ranking: rank });
    this.sync();
  }

  leave(p) {
    if (!this.pl.delete(p.id)) return;
    if (this.host === p.id) this.host = this.pl.keys().next().value || 0;
    if (this.pl.size === 0) { this.phase = 'lobby'; return; }
    if (this.phase === 'play') { if (this.pl.size < 2) return this.end(); this.check(); }
    this.sync();
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/ws') {
      const room = (url.searchParams.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (!room) return new Response('room required', { status: 400 });
      return env.ROOM.get(env.ROOM.idFromName(room)).fetch(req);
    }
    if (url.pathname === '/rooms') {
      const list = await Promise.all(ROOMS.map(async (name) => {
        try {
          const r = await env.ROOM.get(env.ROOM.idFromName(name)).fetch('https://room/info');
          return { name, ...(await r.json()), max: MAX };
        } catch (e) { return { name, n: 0, phase: 'lobby', max: MAX }; }
      }));
      return Response.json(list, { headers: { 'cache-control': 'no-store' } });
    }
    return env.ASSETS.fetch(req);
  },
};
