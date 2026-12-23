import assert from 'node:assert/strict';
import test from 'node:test';
import { fingerprint, parseURI } from '../src/parser.ts';
import { toLink } from '../src/exporter.ts';

const UUID = '11111111-1111-4111-8111-111111111111';
const PIN = 'ab'.repeat(32);
const alphabet = ['a', 'Z', '0', '-', '_', '.', ' ', '+', '%', '@', ':', '/', '#', '中', '文'];

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function text(next: () => number, min = 1, max = 12): string {
  const length = min + Math.floor(next() * (max - min + 1));
  return Array.from({ length }, () => alphabet[Math.floor(next() * alphabet.length)]).join('');
}

function sampleLinks(seed: number, count: number): Array<{ protocol: string; link: string }> {
  const next = random(seed);
  const rows: Array<{ protocol: string; link: string }> = [];
  const add = (protocol: string, build: (index: number) => string) => {
    for (let index = 0; index < count; index++) rows.push({ protocol, link: build(index) });
  };
  const name = (index: number) => `N${index}-${text(next)}`;
  const host = (index: number) => `edge-${index}.example.invalid`;
  const part = () => text(next).replace(/\s/g, '%20');
  const query = (values: Record<string, string>) => new URLSearchParams(values).toString();

  for (const network of ['tcp', 'ws', 'grpc', 'h2', 'http', 'xhttp']) {
    add(`vless-${network}`, index => {
      const values: Record<string, string> = { security: index % 2 ? 'reality' : 'tls' };
      if (network !== 'tcp') values.type = network;
      if (network === 'ws' || network === 'h2' || network === 'http' || network === 'xhttp') values.path = '/' + part();
      if (network === 'ws' || network === 'h2' || network === 'http' || network === 'xhttp') values.host = `front-${index}.example.invalid`;
      if (network === 'grpc') values.serviceName = `svc-${index}`;
      if (network === 'xhttp') {
        values.mode = ['auto', 'packet-up', 'stream-up', 'stream-one'][index % 4];
        values.extra = JSON.stringify({ headers: { 'X-Test': text(next) }, padding: `${index}-${index + 1}` });
      }
      if (values.security === 'reality') { values.pbk = `key-${index}`; values.sid = index.toString(16).padStart(2, '0'); }
      if (index % 2) values.sni = `tls-${index}.example.invalid`;
      values.fp = ['chrome', 'firefox', 'safari'][index % 3];
      values.alpn = ['h2,http/1.1', 'h2', 'http/1.1'][index % 3];
      return `vless://${UUID}@${host(index)}:443?${query(values)}#${encodeURIComponent(name(index))}`;
    });
  }

  add('hysteria2-pin', index => {
    const pin = index % 2 ? PIN.toUpperCase() : [...PIN.matchAll(/../g)].map(match => match[0]).join(':');
    return `hy2://${encodeURIComponent('pw-' + part())}@${host(index)}:${1 + index % 65535}/?pinSHA256=${encodeURIComponent(pin)}&sni=tls.example.invalid#${encodeURIComponent(name(index))}`;
  });
  add('trojan', index => `trojan://${encodeURIComponent('pw@中 + %' + index)}@${host(index)}:443?${query({
    type: 'ws', path: '/' + text(next), host: 'front.example.invalid', sni: 'tls.example.invalid', allowInsecure: '1',
  })}#${encodeURIComponent(name(index))}`);
  add('vmess', index => {
    const body = { v: '2', ps: name(index), add: host(index), port: 443, id: UUID, aid: index % 5,
      scy: 'auto', net: 'ws', tls: 'tls', sni: `tls-${index}.example.invalid`, host: `front-${index}.example.invalid`, path: '/' + part() };
    return `vmess://${Buffer.from(JSON.stringify(body)).toString('base64')}`;
  });
  add('shadowsocks', index => {
    const auth = Buffer.from(`aes-128-gcm:pw-${part()}`).toString('base64');
    const plugin = encodeURIComponent(`v2ray-plugin;tls;host=front-${index}.example.invalid;mux=false`);
    return `ss://${auth}@${host(index)}:443?plugin=${plugin}#${encodeURIComponent(name(index))}`;
  });
  add('tuic', index => `tuic://${UUID}:${encodeURIComponent('pw-' + text(next))}@${host(index)}:443?congestion_control=bbr&udp_relay_mode=${index % 2 ? 'native' : 'quic'}#${encodeURIComponent(name(index))}`);
  add('anytls', index => `anytls://${encodeURIComponent('pw-' + text(next))}@${host(index)}:443/?sni=tls.example.invalid#${encodeURIComponent(name(index))}`);
  add('hysteria', index => `hysteria://pw-${index}@${host(index)}:443?auth=auth-${index}&upmbps=${1 + index % 100}&downmbps=${1 + (index * 7) % 100}&peer=tls.example.invalid#${encodeURIComponent(name(index))}`);
  return rows;
}

test('seeded supported share links preserve identity and display names through export', async () => {
  const seed = 0x51b7c0de;
  const cases = sampleLinks(seed, 60);
  for (let index = 0; index < cases.length; index++) {
    const item = cases[index];
    const first = parseURI(item.link);
    assert.ok(first, `seed=${seed} case=${index} protocol=${item.protocol}`);
    assert.equal(first.name.length > 0, true, `seed=${seed} case=${index} protocol=${item.protocol}`);
    const exported = toLink(first.detail, first.name);
    assert.ok(exported, `seed=${seed} case=${index} protocol=${item.protocol}`);
    const second = parseURI(exported);
    assert.ok(second, `seed=${seed} case=${index} protocol=${item.protocol}`);
    assert.equal(second.name, first.name, `seed=${seed} case=${index} protocol=${item.protocol}`);
    assert.equal(await fingerprint(second.detail), await fingerprint(first.detail),
      `seed=${seed} case=${index} protocol=${item.protocol}`);
    if (item.protocol === 'hysteria2-pin') assert.equal(second.detail.fingerprint, PIN);
  }
});
