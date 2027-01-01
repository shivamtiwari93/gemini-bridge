'use strict';
// Minimal MCP client for testing a stdio server: start it, send requests, collect replies.
const { spawn } = require('node:child_process');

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
    return { text: response.result.content.map((c) => c.text).join('\n'), isError: response.result.isError };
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

module.exports = { startServer, check, sleep, alive, failed: () => failures };
