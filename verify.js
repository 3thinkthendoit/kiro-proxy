// Quick verification script for the esbuild output
const fs = require('fs');
const path = require('path');
const filePath = path.join(__dirname, 'dist', 'extension.js');
const content = fs.readFileSync(filePath, 'utf8');

const checks = [
  { name: 'activate export', test: () => content.includes('activate: () => activate') },
  { name: 'deactivate export', test: () => content.includes('deactivate: () => deactivate') },
  { name: 'class handleMessage', test: () => content.includes('handleMessage(msg)') },
  { name: 'switch activateCdk', test: () => /case ['"]activateCdk['"]/.test(content) },
  { name: 'switch deactivateCdk', test: () => /case ['"]deactivateCdk['"]/.test(content) },
  { name: 'switch getState', test: () => /case ['"]getState['"]/.test(content) },
  { name: 'cdkApiCall function', test: () => content.includes('async function cdkApiCall') || content.includes('function cdkApiCall') },
  { name: 'gatewayRequest function', test: () => content.includes('function gatewayRequest') },
  { name: 'directTlsRequest function', test: () => content.includes('function directTlsRequest') },
  { name: 'buildUpstreamRequest', test: () => content.includes('buildUpstreamRequest') },
  { name: 'KrsProxy class', test: () => /class\s+\w*[Kk]rs/.test(content) },
  { name: 'CpsProxy class', test: () => /class\s+\w*[Cc]ps/.test(content) },
  { name: 'overrideEndpoints', test: () => content.includes('overrideEndpoints') },
  { name: 'postMessage (webview)', test: () => content.includes('postMessage') },
  { name: 'acquireVsCodeApi', test: () => content.includes('acquireVsCodeApi') },
  { name: 'script nonce', test: () => content.includes('<script nonce="') },
  { name: 'crypto.randomBytes', test: () => content.includes('crypto.randomBytes(16)') },
  { name: 'getHtml method', test: () => content.includes('getHtml()') },
  { name: 'DOCTYPE html', test: () => content.includes('<!DOCTYPE html>') },
  { name: 'module.exports set', test: () => content.includes('module.exports = __toCommonJS') },
];

let allPass = true;
for (const check of checks) {
  const result = check.test();
  console.log(result ? ' OK ' : 'FAIL', check.name);
  if (!result) allPass = false;
}

console.log('\n' + (allPass ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'));
