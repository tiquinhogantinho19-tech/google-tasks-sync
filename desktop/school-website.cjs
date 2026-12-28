// Only the trusted app frame can request an anonymous public navigation document.
// No cookies, browser partition, client certificates or automatic redirects.
const dns = require('node:dns');
const https = require('node:https');
const { BlockList } = require('node:net');

const limit = 1024 * 1024;
const local = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3],
]) local.addSubnet(ip, bits);
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  local.addSubnet(ip, bits, 'ipv6');
}

function publicLookup(host, options, done) {
  dns.lookup(host, { ...options, all: true }, (error, records) => {
    if (error) return done(error);
    const available = records.filter(r => !local.check(r.address, r.family === 6 ? 'ipv6' : 'ipv4'));
    if (!available.length) return done(new Error('Non-public address'));
    if (options.all) return done(null, available);
    done(null, available[0].address, available[0].family);
  });
}

function validatePage(hosts, host, raw) {
  if (!hosts.has(host) || typeof raw !== 'string' || raw.length > 1500) return false;
  try {
    const url = new URL(raw);
    const domain = host.replace(/^www\./, '');
    return url.protocol === 'https:' && !url.port && !url.search && !url.hash &&
      !url.username && !url.password && !/[\\\s]/.test(raw) &&
      !/;|%2f|%5c|%00|%3[b-f]/i.test(url.pathname) &&
      (url.hostname === domain || url.hostname.endsWith('.' + domain));
  } catch {
    return false;
  }
}

function createSchoolReader(hosts) {
  const pending = new Map();
  function read({ id, host, url } = {}) {
    if (typeof id !== 'string' || !/^\d{1,16}-\d{1,12}$/.test(id) || pending.has(id) ||
        pending.size >= 4 || !validatePage(hosts, host, url)) return Promise.resolve(null);
    return new Promise(resolve => {
      const cancel = () => finish(null);
      const finish = result => {
        if (pending.get(id) !== cancel) return;
        pending.delete(id);
        clearTimeout(timer);
        request.destroy();
        resolve(result);
      };
      const request = https.get(url, {
        agent: false, lookup: publicLookup,
        headers: { Accept: 'text/html, application/xhtml+xml', 'Accept-Encoding': 'identity', 'User-Agent': 'SchoolWebsite/1.0' },
      }, response => {
        response.on('error', () => finish(null));
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          return finish({ redirect: response.headers.location });
        }
        const contentType = response.headers['content-type'] || '';
        if (response.statusCode !== 200 || Number(response.headers['content-length']) > limit ||
            !/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType)) return finish(null);
        const chunks = [];
        let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > limit) return finish(null);
          chunks.push(chunk);
        });
        response.on('end', () => finish({ contentType, data: Buffer.concat(chunks).toString('base64') }));
      });
      const timer = setTimeout(cancel, 6000);
      pending.set(id, cancel);
      request.on('error', cancel);
    });
  }
  return {
    read,
    cancel: id => pending.get(id)?.(),
    close: () => { for (const cancel of pending.values()) cancel(); },
  };
}

module.exports = { createSchoolReader, validatePage };
