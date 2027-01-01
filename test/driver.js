'use strict';
// Minimal MCP client for testing a stdio server: start it, send requests, collect replies.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

// A real PNG of random dots. Noise does not compress, so it takes about side * side * 3 bytes.
// A large one has fainter dots, which makes it a quarter of that and, like a photo, small as a JPEG.
function noisePicture(side) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const frame = Buffer.alloc(8);
    frame.writeUInt32BE(data.length, 0);
    frame.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2], 8); // 8 bits, RGB
  const dots = () => crypto.randomBytes(side * 3).map((byte) => (side > 1000 ? 128 + (byte & 3) : byte));
  const rows = Array.from({ length: side }, () => Buffer.concat([Buffer.alloc(1), dots()]));
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
function crc32(data) {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function startServer(serverPath, env = {}) {
  const child = spawn(process.execPath, [serverPath], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  const notifications = [];
  let nextId = 1;
  let exited = false;
  const exit = new Promise((resolve) => child.on('exit', (code) => { exited = true; resolve(code); }));

  const onMessage = (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined && message.id !== null && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    } else {
      notifications.push(message);
    }
  };
  let rest = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    lines.forEach(onMessage);
  });

  const request = (method, params) => {
    const id = nextId++;
    const promise = new Promise((resolve) => pending.set(id, resolve));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return { id, promise };
  };
  const rpc = (method, params) => request(method, params).promise;
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  const call = async (name, args, meta) => {
    const response = await rpc('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
    if (response.error) return { rpcError: response.error, text: '', isError: true };
    const { content, isError } = response.result;
    return { text: content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), pictures: content.filter((c) => c.type === 'image'), isError, bytes: Buffer.byteLength(JSON.stringify(response)) };
  };
  const init = async () => {
    const response = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'harness', version: '0' } });
    notify('notifications/initialized');
    return response;
  };

  return { child, rpc, request, notify, call, init, notifications, exit, pending, isExited: () => exited, close: () => child.stdin.end() };
}

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `\n      ${String(detail).slice(0, 600)}` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

module.exports = { noisePicture, startServer, check, sleep, alive, failed: () => failures };
