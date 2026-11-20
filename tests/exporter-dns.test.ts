import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig } from '../src/exporter.ts';

test('Clash export keeps DNS disabled unless explicitly enabled', () => {
  const defaultConfig = buildConfig([]).config;
  const disabledConfig = buildConfig([], false, false).config;
  const enabledConfig = buildConfig([], false, true).config;

  assert.equal(Object.hasOwn(defaultConfig, 'dns'), false);
  assert.equal(Object.hasOwn(disabledConfig, 'dns'), false);
  assert.deepEqual(enabledConfig.dns, {
    enable: true,
    ipv6: false,
    'enhanced-mode': 'fake-ip',
    'fake-ip-range': '198.18.0.1/16',
    'fake-ip-filter': ['*.lan', '*.local', '+.stun.*.*'],
    'default-nameserver': ['223.5.5.5', '119.29.29.29'],
    nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
  });
});
