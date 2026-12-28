import assert from 'node:assert/strict';
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createSchoolReader } from '../desktop/school-website.cjs';

const host = 'www.example.edu.cn';
const page = { host, url: 'https://' + host + '/', id: '123-1' };

function setup(t) {
  const requests = [];
  t.mock.method(https, 'get', (url, options, cb) => {
    const request = new EventEmitter();
    request.destroy = () => { request.closed = true; };
    request.reply = (statusCode, headers, body = '') => {
      const response = new PassThrough();
      cb(Object.assign(response, { statusCode, headers }));
      response.end(body);
    };
    requests.push(Object.assign(request, { url, options }));
    return request;
  });
  const reader = createSchoolReader(new Set([host]));
  t.after(() => reader.close());
  return { reader, requests };
}

test('桌面读取器只接收限长的公开 HTML，重定向会交回前端复查', async t => {
  const { reader, requests } = setup(t);
  const html = { 'content-type': 'text/html; charset=utf-8' };
  const data = '<a href="/system">教务管理系统</a>';
  for (const [status, headers, body, expected] of [
    [200, html, data, { contentType: html['content-type'], data: Buffer.from(data).toString('base64') }],
    [302, { location: 'https://outside.test/' }, '', { redirect: 'https://outside.test/' }],
    [403, html, data, null],
    [200, { 'content-type': 'application/pdf' }, data, null],
    [200, { ...html, 'content-length': '1048577' }, '', null],
    [200, html, Buffer.alloc(1048577), null],
  ]) {
    const pending = reader.read(page);
    const request = requests.at(-1);
    assert.equal(request.url, page.url);
    assert.equal(request.options.agent, false);
    assert.ok(!Object.keys(request.options.headers).some(k => /cookie|referer|authorization/i.test(k)));
    request.reply(status, headers, body);
    assert.deepEqual(await pending, expected);
    assert.ok(request.closed);
  }
  assert.equal(requests.length, 6);
});

test('桌面读取器重复请求、取消、页面关闭和迟到回调不会串校', async t => {
  const { reader, requests } = setup(t);
  const first = reader.read(page);
  assert.equal(await reader.read(page), null);
  assert.equal(requests.length, 1);
  reader.cancel(page.id);
  assert.equal(await first, null);
  const others = [1, 2, 3, 4].map(id => reader.read({ ...page, id: '123-' + id }));
  assert.equal(await reader.read({ ...page, id: '123-5' }), null);
  requests[0].emit('error', new Error('old request cancelled'));
  assert.ok(!requests[1].closed);
  reader.close();
  assert.deepEqual(await Promise.all(others), [null, null, null, null]);
  assert.ok(requests.every(request => request.closed));
});

test('桌面读取器过滤本机、内网和链路本地地址', async t => {
  const { reader, requests } = setup(t);
  const pending = reader.read(page);
  const lookup = requests[0].options.lookup;
  const addresses = ['127.0.0.1', '192.168.0.18', '10.10.10.10', '169.254.2.3', '::1', 'fc00::2', 'fe80::2', '::ffff:127.0.0.1'];
  t.mock.method(dns, 'lookup', (_, options, done) => {
    assert.equal(options.all, true);
    done(null, addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 })));
  });
  function resolve(all) {
    return new Promise((ok, fail) => {
      lookup(host, { all }, (error, result) => error ? fail(error) : ok(result));
    });
  }
  await assert.rejects(resolve(true), /Non-public address/);
  addresses.push('203.0.113.25');
  assert.deepEqual(await resolve(true), [{ address: '203.0.113.25', family: 4 }]);
  assert.equal(await resolve(false), '203.0.113.25');
  reader.close();
  assert.equal(await pending, null);
});
